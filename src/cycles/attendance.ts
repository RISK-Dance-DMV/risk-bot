/**
 * Attendance (piece 4). Pure.
 *
 * Within about 15 minutes of a session's end, coaches get a checklist of every
 * active trainee, already ticked for whoever said they'd come. They untick
 * anyone who didn't and tick anyone who came without saying, then confirm. A
 * day later, if nobody has confirmed, one reminder. Trainees never see it.
 *
 * People are Discord accounts, not names: piece 5 counts cycles per trainee
 * from this, and "Mimi" in a poll and "mimi" on the list must not become two
 * people, or one person counted twice.
 */
import { slotInstant } from "../applications/interviewSlot";
import { ButtonStyle, ComponentType, type MessagePayload } from "../discord/types";
import type { TraineeRecord } from "../trainees/roster";
import {
  formatCycleDate,
  type CycleRecord,
  type CycleSession,
  type SessionAttendance,
} from "./cycle";

const HOUR = 60 * 60 * 1000;

/** How long after a session its checklist may still first go out. */
export const LATE_POST_HOURS = 48;
/** How long an unconfirmed checklist waits before its one reminder. */
export const REMIND_AFTER_HOURS = 24;
/** A select holds 25 options; a message holds 5 rows, one of them buttons. */
export const PER_SELECT = 25;
export const MAX_SELECTS = 4;

/** When a session ends, as an instant: its date and end time on the crew's clock. */
export function sessionEnd(session: CycleSession, timeZone: string): Date {
  return slotInstant(session.date, session.end, timeZone);
}

/**
 * Sessions that have ended recently enough for a checklist: not so long ago
 * that switching the feature on would flood coaches with old sessions. Whether
 * one has gone out already is the caller's check, against its own record.
 */
export function recentlyEnded(
  sessions: readonly CycleSession[],
  now: Date,
  timeZone: string,
): CycleSession[] {
  return sessions
    .filter((s) => {
      const end = sessionEnd(s, timeZone).getTime();
      return end <= now.getTime() && now.getTime() - end <= LATE_POST_HOURS * HOUR;
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function reminderDue(a: SessionAttendance | null | undefined, now: Date): boolean {
  if (!a || !a.messageId || a.confirmedAt || a.remindedAt) return false;
  return now.getTime() - new Date(a.postedAt).getTime() >= REMIND_AFTER_HOURS * HOUR;
}

const norm = (name: string) => name.trim().toLowerCase();

/**
 * Who starts ticked. Each expected person by their account when the poll gave
 * one, otherwise by name against the trainee list. Anyone who matches nobody —
 * a typed name, or a voter not on the list — is kept aside to show, not dropped.
 */
export function expectedFor(
  session: CycleSession,
  trainees: readonly TraineeRecord[],
): { ids: string[]; unmatched: string[] } {
  const known = new Set(trainees.map((t) => t.discordId));
  const byName = new Map<string, string>();
  for (const t of trainees) byName.set(norm(t.name), t.discordId);

  const people =
    session.expectedPeople ?? (session.attendees ?? []).map((name) => ({ name, id: undefined }));
  const ids: string[] = [];
  const unmatched: string[] = [];
  for (const person of people) {
    const id = person.id && known.has(person.id) ? person.id : byName.get(norm(person.name));
    if (id) {
      if (!ids.includes(id)) ids.push(id);
    } else {
      unmatched.push(person.name);
    }
  }
  return { ids, unmatched };
}

/**
 * Who the checklist lists: active trainees, plus anyone already ticked who has
 * since stopped being active, so a tick never silently vanishes. By name.
 */
export function checklistPeople(
  trainees: readonly TraineeRecord[],
  came: readonly string[],
): TraineeRecord[] {
  return trainees
    .filter((t) => t.status === "active" || came.includes(t.discordId))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** One select's ticks replace that select's people, leaving the others alone. */
export function applyTicks(
  came: readonly string[],
  shown: readonly string[],
  ticked: readonly string[],
): string[] {
  const kept = came.filter((id) => !shown.includes(id));
  const added = ticked.filter((id) => shown.includes(id));
  return [...kept, ...added.filter((id) => !kept.includes(id))];
}

/** The custom id field for one select: the session date and which chunk. */
export function tickExtra(date: string, chunk: number): string {
  return `${date}~${chunk}`;
}

export function parseTickExtra(extra: string): { date: string; chunk: number } | null {
  const [date, chunk] = extra.split("~");
  const n = Number(chunk);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(n) || n < 0) return null;
  return { date, chunk: n };
}

/** The people one select shows, so a change can be applied to just them. */
export function chunkOf(people: readonly TraineeRecord[], chunk: number): TraineeRecord[] {
  return people.slice(chunk * PER_SELECT, (chunk + 1) * PER_SELECT);
}

export function checklistCard(
  cycle: CycleRecord,
  session: CycleSession,
  a: SessionAttendance,
  trainees: readonly TraineeRecord[],
  warning?: string,
): MessagePayload {
  const came = a.came;
  const people = checklistPeople(trainees, came);
  const ticked = people.filter((p) => came.includes(p.discordId)).length;
  const status = a.confirmedAt
    ? `✅ Confirmed by <@${a.confirmedBy}>`
    : "_Not confirmed yet._";

  const content = [
    `📋 **Attendance — ${formatCycleDate(session.date)}, ${session.start}–${session.end}**` +
      (session.lead ? ` · led by ${session.lead}` : "") +
      ` · ${cycle.name}`,
    "Ticked = came. Untick anyone who didn't come; tick anyone who came without saying.",
    ...(a.unmatched?.length
      ? [`_Expected but not on the trainee list: ${a.unmatched.join(", ")}_`]
      : []),
    ...(people.length === 0 ? ["⚠️ Nobody is on the trainee list yet — `/coach list` shows it."] : []),
    ...(people.length > PER_SELECT * MAX_SELECTS
      ? [`⚠️ Only the first ${PER_SELECT * MAX_SELECTS} trainees fit here.`]
      : []),
    "",
    `**${ticked} of ${people.length}** ticked · ${status}`,
    ...(warning ? ["", `⚠️ ${warning}`] : []),
  ].join("\n");

  const selects = [];
  for (let chunk = 0; chunk < MAX_SELECTS && chunk * PER_SELECT < people.length; chunk++) {
    const shown = chunkOf(people, chunk);
    selects.push({
      type: ComponentType.ACTION_ROW,
      components: [
        {
          type: ComponentType.STRING_SELECT,
          custom_id: `cyc|att|${cycle.cycleId}|${tickExtra(session.date, chunk)}`,
          placeholder:
            people.length > PER_SELECT
              ? `Who came — ${shown[0]?.name} to ${shown.at(-1)?.name}`.slice(0, 150)
              : "Who came",
          min_values: 0,
          max_values: shown.length,
          options: shown.map((p) => ({
            label: p.name.slice(0, 100) || p.discordId,
            value: p.discordId,
            ...(came.includes(p.discordId) ? { default: true } : {}),
          })),
        },
      ],
    });
  }

  return {
    content,
    allowed_mentions: { parse: [] },
    components: [
      ...selects,
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.BUTTON,
            style: a.confirmedAt ? ButtonStyle.SECONDARY : ButtonStyle.SUCCESS,
            label: a.confirmedAt ? "Confirmed — confirm again" : "Confirm",
            custom_id: `cyc|att-ok|${cycle.cycleId}|${session.date}`,
          },
        ],
      },
    ],
  };
}

export function attendanceReminder(a: SessionAttendance, guildId: string): MessagePayload {
  const link = a.messageId ? `https://discord.com/channels/${guildId}/${a.channelId}/${a.messageId}` : "";
  return {
    content:
      `⏰ Attendance for **${formatCycleDate(a.date)}** isn't confirmed yet.` +
      (link ? ` Tick who came and confirm: ${link}` : ""),
    allowed_mentions: { parse: [] },
  };
}
