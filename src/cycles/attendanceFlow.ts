/**
 * Attendance (piece 4): the 15-minute timer's work, and the checklist's
 * selects and button. The rules are in attendance.ts.
 *
 * Each session's checklist lives under its own key, `cycle:att:<cycleId>:<date>`,
 * not on the cycle record: the timer, two coaches ticking, a schedule save and
 * a booking all write at different moments, and KV has no compare-and-set — on
 * one shared record, any of them could undo another. Two coaches ticking the
 * same select at the same instant can still have the later one win for that
 * select; that's the limit KV leaves.
 */
import { isEnabled } from "../config/flags";
import { getTimeZone } from "../config/settings";
import { postToChannelByName } from "../discord/rest";
import type { MessagePayload } from "../discord/types";
import type { Env } from "../env";
import type { TraineeRecord } from "../trainees/roster";
import { listTrainees } from "../trainees/rosterFlow";
import {
  applyTicks,
  attendanceReminder,
  checklistCard,
  checklistPeople,
  chunkOf,
  expectedFor,
  recentlyEnded,
  reminderDue,
} from "./attendance";
import type { CycleRecord, SessionAttendance } from "./cycle";
import { getCycle, listOpenCycles } from "./cycleFlow";

const PREFIX = "cycle:att:";
/** Kept as long as the cycle records themselves. */
const TTL = 400 * 24 * 60 * 60;

const keyFor = (cycleId: string, date: string) => `${PREFIX}${cycleId}:${date}`;

export async function getAttendance(
  env: Env,
  cycleId: string,
  date: string,
): Promise<SessionAttendance | null> {
  return env.KV.get<SessionAttendance>(keyFor(cycleId, date), "json");
}

async function putAttendance(env: Env, a: SessionAttendance): Promise<void> {
  await env.KV.put(keyFor(a.cycleId, a.date), JSON.stringify(a), { expirationTtl: TTL });
}

/** Every checklist for a cycle — what piece 5 counts from. */
export async function listAttendance(env: Env, cycleId?: string): Promise<SessionAttendance[]> {
  const out: SessionAttendance[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: cycleId ? `${PREFIX}${cycleId}:` : PREFIX, cursor });
    for (const key of page.keys) {
      const a = await env.KV.get<SessionAttendance>(key.name, "json");
      if (a) out.push(a);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

export interface AttendanceTickResult {
  skipped?: "flag_off";
  posted: number;
  reminded: number;
  failed: number;
}

/**
 * Every 15 minutes: a checklist for each session that has just ended, in every
 * running cycle — not just the current one, because the next cycle becomes
 * current as soon as it's scheduled, while this one still has sessions — and
 * the one reminder for a checklist left unconfirmed for a day.
 *
 * Each checklist is claimed (its record written) before it's posted, so a
 * second run can't post it again; a post that fails gives the claim back for
 * the next run. One failure is logged and the rest carry on.
 */
export async function runAttendanceTick(env: Env, now = new Date()): Promise<AttendanceTickResult> {
  const [program, attendance] = await Promise.all([
    isEnabled(env, "trainee_program"),
    isEnabled(env, "attendance"),
  ]);
  const result: AttendanceTickResult = { posted: 0, reminded: 0, failed: 0 };
  if (!program || !attendance) return { ...result, skipped: "flag_off" };

  const timeZone = await getTimeZone(env);
  const running = (await listOpenCycles(env)).filter((c) => c.status === "active");
  let trainees: TraineeRecord[] | null = null;

  for (const cycle of running) {
    for (const session of recentlyEnded(cycle.sessions ?? [], now, timeZone)) {
      if (await getAttendance(env, cycle.cycleId, session.date)) continue;
      trainees ??= await listTrainees(env);

      const expected = expectedFor(session, trainees);
      const claim: SessionAttendance = {
        cycleId: cycle.cycleId,
        date: session.date,
        came: expected.ids,
        ...(expected.unmatched.length ? { unmatched: expected.unmatched } : {}),
        postedAt: now.toISOString(),
        channelId: "",
        messageId: "",
      };
      try {
        await putAttendance(env, claim);
      } catch (err) {
        console.error("couldn't claim the checklist", cycle.cycleId, session.date, err);
        result.failed++;
        continue;
      }

      let message: { id: string; channelId: string };
      try {
        message = await postToChannelByName(
          env,
          env.GUILD_DANCE_ID,
          env.CH_COACHES_CONFIRMATION,
          checklistCard(cycle, session, claim, trainees),
        );
      } catch (err) {
        console.error("couldn't post the checklist", cycle.cycleId, session.date, err);
        await env.KV.delete(keyFor(cycle.cycleId, session.date)).catch(() => undefined);
        result.failed++;
        continue;
      }
      result.posted++;
      try {
        // Onto whatever's there now: a coach may already have ticked.
        const now2 = (await getAttendance(env, cycle.cycleId, session.date)) ?? claim;
        await putAttendance(env, { ...now2, channelId: message.channelId, messageId: message.id });
      } catch (err) {
        // The card is up and claimed; only the reminder's link is lost.
        console.error("couldn't record the checklist's message", cycle.cycleId, session.date, err);
      }
    }
  }

  const open = new Map(running.map((c) => [c.cycleId, c]));
  for (const a of await listAttendance(env)) {
    if (!open.has(a.cycleId) || !reminderDue(a, now)) continue;
    try {
      // Stamped first: a reminder missed is better than one sent every 15 minutes.
      await putAttendance(env, { ...a, remindedAt: now.toISOString() });
      await postToChannelByName(
        env,
        env.GUILD_DANCE_ID,
        env.CH_COACHES_CONFIRMATION,
        attendanceReminder(a, env.GUILD_DANCE_ID),
      );
      result.reminded++;
    } catch (err) {
      console.error("couldn't remind about the checklist", a.cycleId, a.date, err);
      result.failed++;
    }
  }

  return result;
}

export type AttendanceResult =
  | { ok: true; card: MessagePayload }
  | { ok: false; reason: string; card?: MessagePayload };

async function load(env: Env, cycleId: string, date: string) {
  const cycle = await getCycle(env, cycleId);
  if (!cycle) return { ok: false as const, reason: "That cycle is no longer on file." };
  const session = (cycle.sessions ?? []).find((s) => s.date === date);
  const a = await getAttendance(env, cycleId, date);
  if (!session || !a) {
    // Usually a read a few seconds behind the post, from a far data centre.
    return { ok: false as const, reason: "Not saved — I couldn't find this checklist just now. Try again in a minute." };
  }
  return { ok: true as const, cycle, session, a };
}

function closedResult(cycle: CycleRecord, session: CycleRecord["sessions"], a: SessionAttendance, trainees: TraineeRecord[]): AttendanceResult {
  const s = (session ?? []).find((x) => x.date === a.date);
  return {
    ok: false,
    reason: `Not saved — **${cycle.name}** is closed, so its attendance is final.`,
    ...(s ? { card: checklistCard(cycle, s, a, trainees, "Not saved: the cycle is closed.") } : {}),
  };
}

/**
 * A change to one of the checklist's selects, saved straight away. `shown` is
 * who that select offered, as the coach saw it — read from the message, since
 * the list may have changed since the card was drawn.
 */
export async function setTicks(
  env: Env,
  cycleId: string,
  date: string,
  chunk: number,
  ticked: readonly string[],
  userId: string,
  shown?: readonly string[],
  now = new Date(),
): Promise<AttendanceResult> {
  const found = await load(env, cycleId, date);
  if (!found.ok) return found;
  const trainees = await listTrainees(env);
  if (found.cycle.status === "closed") {
    return closedResult(found.cycle, found.cycle.sessions, found.a, trainees);
  }

  const offered =
    shown ?? chunkOf(checklistPeople(trainees, found.a.came), chunk).map((t) => t.discordId);
  const updated: SessionAttendance = {
    ...found.a,
    came: applyTicks(found.a.came, offered, ticked),
    updatedBy: userId,
    updatedAt: now.toISOString(),
  };
  await putAttendance(env, updated);
  return { ok: true, card: checklistCard(found.cycle, found.session, updated, trainees) };
}

/** [Confirm]: the session's attendance is done. It can still be changed until the cycle closes. */
export async function confirmAttendance(
  env: Env,
  cycleId: string,
  date: string,
  userId: string,
  now = new Date(),
): Promise<AttendanceResult> {
  const found = await load(env, cycleId, date);
  if (!found.ok) return found;
  const trainees = await listTrainees(env);
  if (found.cycle.status === "closed") {
    return closedResult(found.cycle, found.cycle.sessions, found.a, trainees);
  }
  const updated: SessionAttendance = { ...found.a, confirmedBy: userId, confirmedAt: now.toISOString() };
  await putAttendance(env, updated);
  return { ok: true, card: checklistCard(found.cycle, found.session, updated, trainees) };
}
