/**
 * Attendance (piece 4): the 15-minute timer's work, and the checklist's
 * selects and button. The rules are in attendance.ts.
 *
 * Every write goes onto the record as it is now, one session's attendance at a
 * time (patchCycle), so two coaches ticking at once, or a tick and a reminder
 * stamp, don't undo each other — within what KV allows: no compare-and-set,
 * and a read can be up to a minute stale.
 */
import { isEnabled } from "../config/flags";
import { getTimeZone } from "../config/settings";
import { postToChannelByName } from "../discord/rest";
import type { MessagePayload } from "../discord/types";
import type { Env } from "../env";
import { listTrainees } from "../trainees/rosterFlow";
import {
  applyTicks,
  attendanceReminder,
  checklistCard,
  checklistPeople,
  checklistsDue,
  chunkOf,
  expectedFor,
  reminderDue,
} from "./attendance";
import type { CycleRecord, SessionAttendance } from "./cycle";
import { currentCycle, getCycle, patchCycle } from "./cycleFlow";

export interface AttendanceTickResult {
  skipped?: "flag_off" | "no_cycle";
  posted: number;
  reminded: number;
}

/** Sets one session's attendance, onto the fresh record. */
async function patchAttendance(
  env: Env,
  cycleId: string,
  date: string,
  change: (current: SessionAttendance | undefined) => SessionAttendance | undefined,
): Promise<CycleRecord | null> {
  return patchCycle(env, cycleId, (fresh) => ({
    sessions: (fresh.sessions ?? []).map((s) => {
      if (s.date !== date) return s;
      const next = change(s.attendance);
      return next ? { ...s, attendance: next } : s;
    }),
  }));
}

/**
 * Every 15 minutes: a checklist for each session that has just ended, and the
 * one reminder for a checklist left unconfirmed for a day.
 */
export async function runAttendanceTick(env: Env, now = new Date()): Promise<AttendanceTickResult> {
  const [program, attendance] = await Promise.all([
    isEnabled(env, "trainee_program"),
    isEnabled(env, "attendance"),
  ]);
  if (!program || !attendance) return { skipped: "flag_off", posted: 0, reminded: 0 };

  const cycle = await currentCycle(env);
  if (!cycle || cycle.status !== "active") return { skipped: "no_cycle", posted: 0, reminded: 0 };

  const timeZone = await getTimeZone(env);
  const sessions = cycle.sessions ?? [];
  const due = checklistsDue(sessions, now, timeZone);
  const reminders = sessions.filter((s) => reminderDue(s, now));
  if (due.length === 0 && reminders.length === 0) return { posted: 0, reminded: 0 };

  const trainees = await listTrainees(env);
  let posted = 0;
  let reminded = 0;

  for (const session of due) {
    const expected = expectedFor(session, trainees);
    const draft: SessionAttendance = {
      came: expected.ids,
      ...(expected.unmatched.length ? { unmatched: expected.unmatched } : {}),
      postedAt: now.toISOString(),
      channelId: "",
      messageId: "",
    };
    const message = await postToChannelByName(
      env,
      env.GUILD_DANCE_ID,
      env.CH_COACHES_CONFIRMATION,
      checklistCard(cycle, { ...session, attendance: draft }, trainees),
    );
    await patchAttendance(env, cycle.cycleId, session.date, (current) =>
      // Another run got there first: keep its card, not a second one.
      current ?? { ...draft, channelId: message.channelId, messageId: message.id },
    );
    posted++;
  }

  for (const session of reminders) {
    await postToChannelByName(
      env,
      env.GUILD_DANCE_ID,
      env.CH_COACHES_CONFIRMATION,
      attendanceReminder(session, env.GUILD_DANCE_ID),
    );
    await patchAttendance(env, cycle.cycleId, session.date, (current) =>
      current ? { ...current, remindedAt: now.toISOString() } : current,
    );
    reminded++;
  }

  return { posted, reminded };
}

export type AttendanceResult = { ok: true; card: MessagePayload } | { ok: false; reason: string };

async function load(env: Env, cycleId: string, date: string) {
  const cycle = await getCycle(env, cycleId);
  if (!cycle) return { ok: false as const, reason: "That cycle is no longer on file." };
  if (cycle.status === "closed") {
    return { ok: false as const, reason: `**${cycle.name}** is closed, so its attendance is final.` };
  }
  const session = (cycle.sessions ?? []).find((s) => s.date === date);
  if (!session?.attendance) return { ok: false as const, reason: "That session's checklist is no longer on file." };
  return { ok: true as const, cycle, session };
}

/** A change to one of the checklist's selects: saved straight away. */
export async function setTicks(
  env: Env,
  cycleId: string,
  date: string,
  chunk: number,
  ticked: readonly string[],
  userId: string,
  now = new Date(),
): Promise<AttendanceResult> {
  const found = await load(env, cycleId, date);
  if (!found.ok) return found;

  const trainees = await listTrainees(env);
  const shown = chunkOf(checklistPeople(trainees, found.session.attendance?.came ?? []), chunk).map(
    (t) => t.discordId,
  );
  const updated = await patchAttendance(env, cycleId, date, (current) =>
    current
      ? {
          ...current,
          came: applyTicks(current.came, shown, ticked),
          updatedBy: userId,
          updatedAt: now.toISOString(),
        }
      : current,
  );
  const session = updated?.sessions?.find((s) => s.date === date);
  if (!updated || !session) return { ok: false, reason: "That session is no longer on file." };
  return { ok: true, card: checklistCard(updated, session, trainees) };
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
  const updated = await patchAttendance(env, cycleId, date, (current) =>
    current ? { ...current, confirmedBy: userId, confirmedAt: now.toISOString() } : current,
  );
  const session = updated?.sessions?.find((s) => s.date === date);
  if (!updated || !session) return { ok: false, reason: "That session is no longer on file." };
  return { ok: true, card: checklistCard(updated, session, await listTrainees(env)) };
}
