/**
 * Closing a cycle (piece 5): posting the close-out card, its ticks, and
 * [Close cycle]. The rules are in closeout.ts.
 *
 * The card lives under `cycle:closeout:<cycleId>`, and each person's tick
 * under `cycle:closeout:<cycleId>:p:<discordId>` ("completed" or "excused";
 * no key is skipped). Separate keys so two coaches ticking different people
 * at once never undo each other — KV has no compare-and-set. Counting is
 * guarded per trainee (`countedCycles` on their record), so pressing [Close
 * cycle] twice, or again after a failure part-way, never counts anyone twice.
 */
import { isEnabled } from "../config/flags";
import { postToChannelByName } from "../discord/rest";
import type { MessagePayload } from "../discord/types";
import type { Env } from "../env";
import type { TraineeRecord } from "../trainees/roster";
import { countCycle, listTrainees } from "../trainees/rosterFlow";
import { auditionsForCycle } from "../trainees/auditionFlow";
import { graduateButtons } from "../trainees/graduation";
import { PER_SELECT } from "./attendance";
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

const PREFIX = "cycle:closeout:";
const LOCK_PREFIX = "cycle:closing:";
/** Kept as long as the cycle records themselves. */
const TTL = 400 * 24 * 60 * 60;

const keyFor = (cycleId: string) => `${PREFIX}${cycleId}`;
const tickPrefix = (cycleId: string) => `${PREFIX}${cycleId}:p:`;

async function readTicks(env: Env, cycleId: string): Promise<{ completed: string[]; excused: string[] }> {
  const completed: string[] = [];
  const excused: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: tickPrefix(cycleId), cursor });
    const values = await Promise.all(page.keys.map((k) => env.KV.get(k.name)));
    page.keys.forEach((k, i) => {
      const id = k.name.slice(tickPrefix(cycleId).length);
      if (values[i] === "completed") completed.push(id);
      else if (values[i] === "excused") excused.push(id);
    });
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return { completed, excused: excused.filter((id) => !completed.includes(id)) };
}

/** The card's record with everyone's ticks, or null if there's no card. */
export async function getCloseout(env: Env, cycleId: string): Promise<CycleCloseout | null> {
  const [meta, ticks] = await Promise.all([
    env.KV.get<CycleCloseout>(keyFor(cycleId), "json"),
    readTicks(env, cycleId),
  ]);
  if (!meta) return null;
  // Once closed, the record keeps what was counted; ticks no longer matter.
  return meta.closedAt ? { ...meta, completed: meta.completed ?? [], excused: meta.excused ?? [] } : { ...meta, ...ticks };
}

/** Writes the card's own fields. Ticks are kept only once it has closed. */
async function putCloseout(env: Env, co: CycleCloseout): Promise<void> {
  const stored = co.closedAt ? co : { ...co, completed: [], excused: [] };
  await env.KV.put(keyFor(co.cycleId), JSON.stringify(stored), { expirationTtl: TTL });
}

/** One person's tick, on its own key. */
async function putTick(env: Env, cycleId: string, id: string, outcome: CloseOutcome): Promise<void> {
  const key = `${tickPrefix(cycleId)}${id}`;
  if (outcome === "skipped") await env.KV.delete(key);
  else await env.KV.put(key, outcome, { expirationTtl: TTL });
}

async function drawCard(
  env: Env,
  cycle: CycleRecord,
  co: CycleCloseout,
  trainees?: TraineeRecord[],
  opts: { warning?: string; footer?: string[] } = {},
): Promise<MessagePayload> {
  const [people, records, auditions] = await Promise.all([
    trainees ?? listTrainees(env),
    listAttendance(env, cycle.cycleId),
    auditionsForCycle(env, cycle.cycleId),
  ]);
  // Closed: a [Graduate …] button for each person who reached five and is
  // still training, while graduation is switched on.
  const closedComponents =
    co.closedAt && co.reachedFiveIds?.length && (await isEnabled(env, "graduation"))
      ? graduateButtons(people.filter((p) => co.reachedFiveIds?.includes(p.discordId) && p.status === "active"))
      : undefined;
  return closeoutCard(cycle, co, people, summarizeAttendance(cycle, records), {
    ...opts,
    auditions,
    ...(closedComponents ? { closedComponents } : {}),
  });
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
  await putCloseout(env, { ...base, channelId: message.channelId, messageId: message.id });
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
  const people = closeoutPeople(trainees, found.co, found.cycle);
  const offered =
    shown ??
    (list === "c"
      ? people.slice(chunk * PER_SELECT, (chunk + 1) * PER_SELECT)
      : excusable(people, found.co.completed)
    ).map((t) => t.discordId);

  // Only the people this select showed change, each on their own key.
  const changes: [string, CloseOutcome][] = [];
  for (const id of offered) {
    const was = outcomeOf(found.co, id);
    const on = ticked.includes(id);
    let next: CloseOutcome = was;
    if (list === "c") next = on ? "completed" : was === "completed" ? "skipped" : was;
    else if (was !== "completed") next = on ? "excused" : was === "excused" ? "skipped" : was;
    if (next !== was) changes.push([id, next]);
  }
  await Promise.all(changes.map(([id, outcome]) => putTick(env, cycleId, id, outcome)));

  const completed = new Set(found.co.completed);
  const excused = new Set(found.co.excused);
  for (const [id, outcome] of changes) {
    completed.delete(id);
    excused.delete(id);
    if (outcome === "completed") completed.add(id);
    if (outcome === "excused") excused.add(id);
  }
  const updated: CycleCloseout = {
    ...found.co,
    completed: [...completed],
    excused: [...excused],
    updatedBy: userId,
    updatedAt: now.toISOString(),
  };
  return { ok: true, card: await drawCard(env, found.cycle, updated, trainees) };
}

/**
 * [Close cycle]: counts each person, then closes the cycle. `digest` is the
 * ticks and people as the card showed them; if what's stored differs (a read
 * a moment behind, another coach's change, someone new on the list), nothing
 * happens.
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

  const trainees = await listTrainees(env);
  // A retry after a failure part-way counts the same people as the first try.
  const people = co.closedAt
    ? trainees.filter((t) => co.counted && t.discordId in co.counted)
    : closeoutPeople(trainees, co, cycle);
  if (!co.closedAt && closeoutDigest(co, people) !== digest) {
    return {
      ok: false,
      reason:
        "Not closed — the card changed a moment ago (a tick, or someone new on the trainee list) " +
        "and I haven't caught up. Try again in a minute.",
    };
  }

  // Two coaches pressing at once: the second waits rather than racing.
  const lockKey = `${LOCK_PREFIX}${cycleId}`;
  if (await env.KV.get(lockKey)) {
    return { ok: false, reason: "Someone is closing this cycle right now. Give it a minute." };
  }
  await env.KV.put(lockKey, userId, { expirationTtl: 60 });

  try {
    const counted: Record<string, CloseOutcome> = {};
    const reachedFive: string[] = [];
    const reachedFiveIds: string[] = [];
    const outcomeFor = (id: string) => co.counted?.[id] ?? outcomeOf(co, id);
    // In parallel: each is a different trainee's record.
    const results = await Promise.all(
      people.map((p) => countCycle(env, p.discordId, cycleId, outcomeFor(p.discordId), userId, now)),
    );
    people.forEach((p, i) => {
      const res = results[i];
      if (!res) return;
      const outcome = outcomeFor(p.discordId);
      counted[p.discordId] = outcome;
      if (outcome === "completed" && res.record.cyclesCompleted === CYCLES_TO_GRADUATE) {
        reachedFive.push(res.record.name);
        reachedFiveIds.push(res.record.discordId);
      }
    });

    // Saved before the cycle closes, so a failure in between leaves a record
    // that says what was counted, and pressing again finishes the close.
    const final: CycleCloseout = {
      ...co,
      closedBy: userId,
      closedAt: co.closedAt ?? now.toISOString(),
      counted,
      reachedFive,
      reachedFiveIds,
    };
    await putCloseout(env, final);

    const closed = await closeCycle(env, cycleId);
    if (!closed.ok) return { ok: false, reason: closed.reason };

    const next = await askAfterClose(env, closed.cycle);
    return { ok: true, card: await drawCard(env, closed.cycle, final, undefined, { footer: [next] }) };
  } finally {
    await env.KV.delete(lockKey);
  }
}
