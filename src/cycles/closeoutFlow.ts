/**
 * Closing a cycle (piece 5): posting the close-out card, its ticks, and
 * [Close cycle]. The rules are in closeout.ts.
 *
 * The card's ticks live under `cycle:closeout:<cycleId>`. Counting is guarded
 * per trainee (`countedCycles` on their record), so pressing [Close cycle]
 * twice, or again after a failure part-way, never counts anyone twice.
 */
import { isEnabled } from "../config/flags";
import { postToChannelByName } from "../discord/rest";
import type { MessagePayload } from "../discord/types";
import type { Env } from "../env";
import type { TraineeRecord } from "../trainees/roster";
import { countCycle, listTrainees } from "../trainees/rosterFlow";
import { applyTicks } from "./attendance";
import { listAttendance } from "./attendanceFlow";
import {
  closeoutCard,
  closeoutDigest,
  closeoutPeople,
  CYCLES_TO_GRADUATE,
  excusable,
  outcomeOf,
  summarizeAttendance,
  type CloseOutcome,
  type CloseoutList,
  type CycleCloseout,
} from "./closeout";
import { isOverdueToClose, type CycleRecord } from "./cycle";
import { askAfterClose, closeCycle, getCycle, listOpenCycles } from "./cycleFlow";
import { PER_SELECT } from "./attendance";

const PREFIX = "cycle:closeout:";
const LOCK_PREFIX = "cycle:closing:";
/** Kept as long as the cycle records themselves. */
const TTL = 400 * 24 * 60 * 60;

const keyFor = (cycleId: string) => `${PREFIX}${cycleId}`;

export async function getCloseout(env: Env, cycleId: string): Promise<CycleCloseout | null> {
  return env.KV.get<CycleCloseout>(keyFor(cycleId), "json");
}

async function putCloseout(env: Env, co: CycleCloseout): Promise<void> {
  await env.KV.put(keyFor(co.cycleId), JSON.stringify(co), { expirationTtl: TTL });
}

async function drawCard(
  env: Env,
  cycle: CycleRecord,
  co: CycleCloseout,
  trainees?: TraineeRecord[],
  opts: { warning?: string; footer?: string[] } = {},
): Promise<MessagePayload> {
  const [people, records] = await Promise.all([
    trainees ?? listTrainees(env),
    listAttendance(env, cycle.cycleId),
  ]);
  return closeoutCard(cycle, co, people, summarizeAttendance(cycle, records), opts);
}

/** Whether `/cycle close` should open the card rather than close outright. */
export async function closeoutOn(env: Env): Promise<boolean> {
  const [program, closeout] = await Promise.all([
    isEnabled(env, "trainee_program"),
    isEnabled(env, "cycle_closeout"),
  ]);
  return program && closeout;
}

export type CloseoutPostResult =
  | { ok: true; channelId: string; messageId: string }
  | { ok: false; reason: string };

/**
 * Posts the close-out card for a running cycle, keeping any ticks already
 * made. Posting again (from `/cycle close`) gives a fresh card at the bottom
 * of the channel; the older one keeps working, since both read the same record.
 */
export async function postCloseout(env: Env, cycleId: string, now = new Date()): Promise<CloseoutPostResult> {
  const cycle = await getCycle(env, cycleId);
  if (!cycle) return { ok: false, reason: "That cycle is no longer on file." };
  if (cycle.status === "closed") return { ok: false, reason: `**${cycle.name}** is already closed.` };
  if (cycle.status !== "active") return { ok: false, reason: `**${cycle.name}** hasn't started.` };

  const existing = await getCloseout(env, cycleId);
  const base: CycleCloseout = existing ?? {
    cycleId,
    completed: [],
    excused: [],
    postedAt: now.toISOString(),
    channelId: "",
    messageId: "",
  };
  // Claimed before posting, so a daily run that fails after the post can't
  // post a second card tomorrow.
  if (!existing) await putCloseout(env, base);

  let message: { id: string; channelId: string };
  try {
    message = await postToChannelByName(
      env,
      env.GUILD_DANCE_ID,
      env.CH_COACHES_CONFIRMATION,
      await drawCard(env, cycle, base),
    );
  } catch (err) {
    if (!existing) await env.KV.delete(keyFor(cycleId));
    throw err;
  }
  const fresh = (await getCloseout(env, cycleId)) ?? base;
  await putCloseout(env, { ...fresh, channelId: message.channelId, messageId: message.id });
  return { ok: true, channelId: message.channelId, messageId: message.id };
}

export interface CloseoutCheckResult {
  posted: number;
  failed: number;
  skipped?: "flag_off";
}

/**
 * The daily job: a close-out card for each running cycle whose last day has
 * passed, once. Nothing closes until a coach presses the button.
 */
export async function runCloseoutCheck(env: Env, now = new Date()): Promise<CloseoutCheckResult> {
  if (!(await closeoutOn(env))) return { posted: 0, failed: 0, skipped: "flag_off" };
  const result: CloseoutCheckResult = { posted: 0, failed: 0 };
  for (const cycle of await listOpenCycles(env)) {
    if (!isOverdueToClose(cycle, now)) continue;
    if (await getCloseout(env, cycle.cycleId)) continue;
    try {
      const posted = await postCloseout(env, cycle.cycleId, now);
      if (posted.ok) result.posted++;
    } catch (err) {
      console.error("couldn't post the close-out card", cycle.cycleId, err);
      result.failed++;
    }
  }
  return result;
}

export type CloseoutResult =
  | { ok: true; card: MessagePayload }
  | { ok: false; reason: string; card?: MessagePayload };

async function load(env: Env, cycleId: string) {
  const cycle = await getCycle(env, cycleId);
  if (!cycle) return { ok: false as const, reason: "That cycle is no longer on file." };
  const co = await getCloseout(env, cycleId);
  if (!co) {
    // Usually a read a few seconds behind the post, from a far data centre.
    return { ok: false as const, reason: "Not saved — I couldn't find this card just now. Try again in a minute." };
  }
  return { ok: true as const, cycle, co };
}

/** A tick on a closed cycle: redraw it as it closed, so nothing looks changed. */
async function closedResult(env: Env, cycle: CycleRecord, co: CycleCloseout): Promise<CloseoutResult> {
  if (co.closedAt) {
    return {
      ok: false,
      reason: `**${cycle.name}** is closed.`,
      card: await drawCard(env, cycle, co),
    };
  }
  return { ok: false, reason: `**${cycle.name}** was closed without this card, so nothing was counted from it.` };
}

/**
 * One of the card's selects, saved straight away. `shown` is who that select
 * offered, as the coach saw it — read from the message, since the list may
 * have changed since the card was drawn.
 */
export async function setCloseoutTicks(
  env: Env,
  cycleId: string,
  list: CloseoutList,
  chunk: number,
  ticked: readonly string[],
  userId: string,
  shown?: readonly string[],
  now = new Date(),
): Promise<CloseoutResult> {
  const found = await load(env, cycleId);
  if (!found.ok) return found;
  if (found.cycle.status === "closed") return closedResult(env, found.cycle, found.co);
  const trainees = await listTrainees(env);
  const people = closeoutPeople(trainees, found.co);

  let { completed, excused } = found.co;
  if (list === "c") {
    const offered =
      shown ?? people.slice(chunk * PER_SELECT, (chunk + 1) * PER_SELECT).map((t) => t.discordId);
    completed = applyTicks(completed, offered, ticked);
    // Completed wins: someone can't be both.
    excused = excused.filter((id) => !completed.includes(id));
  } else {
    const offered = shown ?? excusable(people, completed).map((t) => t.discordId);
    excused = applyTicks(excused, offered, ticked).filter((id) => !completed.includes(id));
  }

  const updated: CycleCloseout = {
    ...found.co,
    completed,
    excused,
    updatedBy: userId,
    updatedAt: now.toISOString(),
  };
  await putCloseout(env, updated);
  return { ok: true, card: await drawCard(env, found.cycle, updated, trainees) };
}

/**
 * [Close cycle]: counts each person, then closes the cycle. `digest` is the
 * ticks as the card showed them; if the stored ticks differ (a read a moment
 * behind, or another coach's change), nothing happens.
 */
export async function finishCloseout(
  env: Env,
  cycleId: string,
  digest: string,
  userId: string,
  now = new Date(),
): Promise<CloseoutResult> {
  const found = await load(env, cycleId);
  if (!found.ok) return found;
  const { cycle, co } = found;
  if (cycle.status === "closed") return closedResult(env, cycle, co);
  if (cycle.status !== "active") return { ok: false, reason: `**${cycle.name}** hasn't started.` };
  if (closeoutDigest(co) !== digest) {
    return {
      ok: false,
      reason: "Not closed — the ticks changed a moment ago and I haven't caught up. Try again in a minute.",
    };
  }

  // Two coaches pressing at once: the second waits rather than racing.
  const lockKey = `${LOCK_PREFIX}${cycleId}`;
  if (await env.KV.get(lockKey)) {
    return { ok: false, reason: "Someone is closing this cycle right now. Give it a minute." };
  }
  await env.KV.put(lockKey, userId, { expirationTtl: 60 });

  try {
    const trainees = await listTrainees(env);
    const people = closeoutPeople(trainees, co);
    const counted: Record<string, CloseOutcome> = {};
    const reachedFive: string[] = [];
    for (const person of people) {
      const outcome = outcomeOf(co, person.discordId);
      const res = await countCycle(env, person.discordId, cycleId, outcome, userId, now);
      if (!res) continue;
      counted[person.discordId] = outcome;
      if (
        res.counted &&
        outcome === "completed" &&
        res.record.cyclesCompleted >= CYCLES_TO_GRADUATE &&
        res.record.status === "active"
      ) {
        reachedFive.push(res.record.name);
      }
    }

    const closed = await closeCycle(env, cycleId);
    if (!closed.ok) return { ok: false, reason: closed.reason };

    const final: CycleCloseout = {
      ...((await getCloseout(env, cycleId)) ?? co),
      completed: co.completed,
      excused: co.excused,
      closedBy: userId,
      closedAt: now.toISOString(),
      counted,
    };
    await putCloseout(env, final);

    const next = await askAfterClose(env, closed.cycle);
    const footer = [
      ...reachedFive.map(
        (name) => `🎓 **${name}** has now completed ${CYCLES_TO_GRADUATE} cycles.`,
      ),
      next,
    ];
    return { ok: true, card: await drawCard(env, closed.cycle, final, undefined, { footer }) };
  } finally {
    await env.KV.delete(lockKey);
  }
}
