/**
 * Closing a cycle (piece 5). Pure.
 *
 * The day after a cycle's last day, coaches get a close-out card: every
 * trainee, how many sessions each came to, and two lists to tick — who
 * completed the cycle, and who is excused. Everyone not ticked counts as
 * skipped. The bot suggests nothing: whether someone completed is the coach's
 * call, made with the attendance in front of them. Pressing [Close cycle]
 * closes it and adds one to each trainee's count. Trainees never see it.
 */
import { ButtonStyle, ComponentType, type MessagePayload } from "../discord/types";
import type { TraineeRecord } from "../trainees/roster";
import { auditionState, isUnresolved, type AuditionRecord } from "../trainees/audition";
import { escapeMd } from "../applications/text";
import { textDigest } from "./announce";
import { PER_SELECT } from "./attendance";
import { formatCycleDate, type CycleRecord, type SessionAttendance } from "./cycle";

export type CloseOutcome = "completed" | "skipped" | "excused";

/**
 * The close-out of one cycle. Its card and outcome are stored under
 * `cycle:closeout:<cycleId>`; each person's tick under a key of their own
 * (see closeoutFlow.ts), so two coaches ticking different people at once
 * can't overwrite each other. `completed` and `excused` are read back from those.
 */
export interface CycleCloseout {
  cycleId: string;
  /** Discord accounts ticked as having completed. */
  completed: string[];
  /** Discord accounts ticked as excused. Never also in completed. */
  excused: string[];
  postedAt: string;
  channelId: string;
  messageId: string;
  updatedBy?: string;
  updatedAt?: string;
  closedBy?: string;
  closedAt?: string;
  /** What each person was counted as, once it closed. */
  counted?: Record<string, CloseOutcome>;
  /** Names of anyone this close brought to five completed cycles. */
  reachedFive?: string[];
  /** Their accounts, for the [Graduate …] buttons (piece 7). */
  reachedFiveIds?: string[];
}

/** Completed-tick selects, then the excused one, then the button: 5 rows. */
export const MAX_COMPLETED_SELECTS = 3;
/** Five completed cycles is when someone has done the program. */
export const CYCLES_TO_GRADUATE = 5;

/** Which list a select ticks, and which slice of people it shows. */
export type CloseoutList = "c" | "x";

export function closeoutExtra(list: CloseoutList, chunk: number): string {
  return `${list}~${chunk}`;
}

export function parseCloseoutExtra(extra: string): { list: CloseoutList; chunk: number } | null {
  const [list, chunk] = extra.split("~");
  const n = Number(chunk);
  if ((list !== "c" && list !== "x") || !Number.isInteger(n) || n < 0) return null;
  return { list, chunk: n };
}

/**
 * Who the card lists: every active trainee — including anyone who joined
 * partway through, which coaches asked for — plus anyone already ticked who
 * has since stopped being active, so a tick never silently vanishes.
 */
export function closeoutPeople(
  trainees: readonly TraineeRecord[],
  co: Pick<CycleCloseout, "completed" | "excused">,
  cycle?: Pick<CycleRecord, "endsOn">,
): TraineeRecord[] {
  const ticked = new Set([...co.completed, ...co.excused]);
  return trainees
    .filter((t) => ticked.has(t.discordId) || (t.status === "active" && !joinedAfter(t, cycle)))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Joined once the cycle was over: it isn't theirs to complete or skip. */
function joinedAfter(t: TraineeRecord, cycle?: Pick<CycleRecord, "endsOn">): boolean {
  return !!cycle?.endsOn && !!t.startedOn && t.startedOn > cycle.endsOn;
}

export function outcomeOf(co: Pick<CycleCloseout, "completed" | "excused">, id: string): CloseOutcome {
  if (co.completed.includes(id)) return "completed";
  if (co.excused.includes(id)) return "excused";
  return "skipped";
}

/** The people the excused select offers: everyone not ticked as completed. */
export function excusable(people: readonly TraineeRecord[], completed: readonly string[]): TraineeRecord[] {
  return people.filter((p) => !completed.includes(p.discordId)).slice(0, PER_SELECT);
}

/**
 * Stands for the ticks as the card showed them. Carried on the button, so a
 * close never acts on a read that's a moment behind the coach's last tick.
 */
export function closeoutDigest(
  co: Pick<CycleCloseout, "completed" | "excused">,
  people: readonly Pick<TraineeRecord, "discordId">[] = [],
): string {
  return textDigest(
    JSON.stringify([
      [...co.completed].sort(),
      [...co.excused].sort(),
      people.map((p) => p.discordId).sort(),
    ]),
  );
}

export interface AttendanceSummary {
  /** Sessions with a checklist, of the cycle's sessions as they stand now. */
  counted: number;
  /** How many of those each account was ticked at. */
  came: Map<string, number>;
  /** Dates whose checklist nobody confirmed: counted as ticked. */
  unconfirmed: string[];
  /** Dates with no checklist at all. */
  missing: string[];
}

/**
 * Tallies attendance across the cycle. Only sessions still on the schedule
 * count: a checklist for a session later moved or removed is left out.
 */
export function summarizeAttendance(
  cycle: CycleRecord,
  records: readonly SessionAttendance[],
): AttendanceSummary {
  const byDate = new Map(records.filter((r) => r.cycleId === cycle.cycleId).map((r) => [r.date, r]));
  const came = new Map<string, number>();
  const unconfirmed: string[] = [];
  const missing: string[] = [];
  let counted = 0;
  const dates = [...new Set((cycle.sessions ?? []).map((s) => s.date))].sort();
  for (const date of dates) {
    const r = byDate.get(date);
    if (!r) {
      missing.push(date);
      continue;
    }
    counted++;
    if (!r.confirmedAt) unconfirmed.push(date);
    for (const id of new Set(r.came)) came.set(id, (came.get(id) ?? 0) + 1);
  }
  return { counted, came, unconfirmed, missing };
}

const AUDITION_STATE: Record<string, string> = {
  proposed: "waiting on a coach",
  approved: "waiting on their video",
  submitted: "waiting on the directors",
};
/** Enough to see at a glance; the audition cards have the rest. */
const MAX_AUDITION_LINES = 5;

/**
 * The cycle's auditions, for the close-out card: who passed (for the record —
 * counts don't change), and what's still going (it carries on after the close).
 */
export function auditionLines(auditions: readonly AuditionRecord[]): string[] {
  const who = (a: AuditionRecord) => (a.displayName ? escapeMd(a.displayName) : `<@${a.discordId}>`);
  const list = (items: string[]) =>
    items.length > MAX_AUDITION_LINES
      ? [...items.slice(0, MAX_AUDITION_LINES), `…and ${items.length - MAX_AUDITION_LINES} more`]
      : items;
  const passed = auditions
    .filter((a) => auditionState(a) === "passed")
    .map((a) => `🎤 **${who(a)}** passed into ${(a.subunits?.length ? a.subunits : [a.targetSubunit]).join(" and ")} (proposed this cycle).`);
  const open = auditions
    .filter(isUnresolved)
    .map((a) => `• ${who(a)} — ${a.targetSubunit}, ${AUDITION_STATE[auditionState(a)] ?? auditionState(a)}`);
  return [
    ...list(passed),
    ...(open.length
      ? ["🎤 **Auditions still going** (they carry on after the close):", ...list(open)]
      : []),
  ];
}

const ICON: Record<CloseOutcome, string> = {
  completed: "✅ completed",
  skipped: "➖ skipped",
  excused: "🟡 excused",
};

/** Discord's limit is 2000; a little room for the warning line. */
const MAX_CONTENT = 1900;

function fitLines(head: string[], rows: string[], tail: string[]): string {
  const rest = (n: number) => (n > 0 ? [`_…and ${n} more — the lists below have everyone._`] : []);
  let shown = rows.length;
  for (;;) {
    const text = [...head, ...rows.slice(0, shown), ...rest(rows.length - shown), ...tail].join("\n");
    if (text.length <= MAX_CONTENT || shown === 0) return text.slice(0, 2000);
    shown--;
  }
}

/**
 * The card. Open: ticks and [Close cycle]. Closed: what each person was
 * counted as, with no controls left to press.
 */
export function closeoutCard(
  cycle: CycleRecord,
  co: CycleCloseout,
  trainees: readonly TraineeRecord[],
  summary: AttendanceSummary,
  opts: {
    warning?: string;
    footer?: string[];
    auditions?: readonly AuditionRecord[];
    /** Buttons left on the closed card: [Graduate …] for who reached five. */
    closedComponents?: unknown[];
  } = {},
): MessagePayload {
  const closed = !!co.closedAt;
  const people = closed
    ? trainees
        .filter((t) => co.counted && t.discordId in co.counted)
        .sort((a, b) => a.name.localeCompare(b.name))
    : closeoutPeople(trainees, co, cycle);
  const result = (id: string): CloseOutcome =>
    closed ? (co.counted?.[id] ?? "skipped") : outcomeOf(co, id);

  const sessions = cycle.sessions?.length ?? 0;
  const head = [
    `${closed ? "🔒" : "🏁"} **${closed ? "Closed" : "Close"} ${cycle.name}** · ` +
      `${formatCycleDate(cycle.startsOn)} to ${formatCycleDate(cycle.endsOn)} · ${sessions} session(s)`,
    ...(closed
      ? [`Closed by <@${co.closedBy}>. Each trainee's count on the list went up by one.`]
      : ["Tick who **completed** this cycle, and who is **excused**. Everyone else counts as **skipped**."]),
    ...(summary.unconfirmed.length
      ? [`⚠️ Attendance never confirmed: ${summary.unconfirmed.map(formatCycleDate).join(", ")} — counted as ticked.`]
      : []),
    ...(summary.missing.length && summary.counted
      ? [`⚠️ No checklist: ${summary.missing.map(formatCycleDate).join(", ")}.`]
      : []),
    ...(people.length === 0 ? ["⚠️ Nobody is on the trainee list — `/coach list` shows it."] : []),
    "",
  ];

  const rows = people.map((p) => {
    const came = summary.counted
      ? ` — came ${summary.came.get(p.discordId) ?? 0} of ${summary.counted}`
      : "";
    return `${p.name}${came} · ${ICON[result(p.discordId)]}`;
  });

  const tally = { completed: 0, skipped: 0, excused: 0 };
  for (const p of people) tally[result(p.discordId)]++;
  const tail = [
    "",
    `**${tally.completed} completed · ${tally.skipped} skipped · ${tally.excused} excused**`,
    ...(!closed && people.length > PER_SELECT * MAX_COMPLETED_SELECTS
      ? [`⚠️ Only the first ${PER_SELECT * MAX_COMPLETED_SELECTS} fit the lists; use \`/coach edit\` for the rest.`]
      : []),
    ...(!closed && people.length - co.completed.length > PER_SELECT
      ? [`⚠️ The excused list shows the first ${PER_SELECT} not ticked as completed. Tick who completed first, and the rest will appear.`]
      : []),
    ...(closed
      ? (co.reachedFive ?? []).map((name) => `🎓 **${name}** has now completed ${CYCLES_TO_GRADUATE} cycles.`)
      : []),
    // After the tally, so they never push trainees off the card or cut it off.
    ...(opts.auditions?.length && auditionLines(opts.auditions).length
      ? ["", ...auditionLines(opts.auditions)]
      : []),
    ...(opts.footer?.length ? ["", ...opts.footer] : []),
    ...(opts.warning ? ["", `⚠️ ${opts.warning}`] : []),
  ];

  const content = fitLines(head, rows, tail);
  if (closed) {
    return { content, allowed_mentions: { parse: [] }, components: opts.closedComponents ?? [] } as MessagePayload;
  }

  const components: unknown[] = [];
  for (let chunk = 0; chunk < MAX_COMPLETED_SELECTS && chunk * PER_SELECT < people.length; chunk++) {
    const shown = people.slice(chunk * PER_SELECT, (chunk + 1) * PER_SELECT);
    components.push({
      type: ComponentType.ACTION_ROW,
      components: [
        {
          type: ComponentType.STRING_SELECT,
          custom_id: `cyc|co|${cycle.cycleId}|${closeoutExtra("c", chunk)}`,
          placeholder:
            people.length > PER_SELECT
              ? `Completed — ${shown[0]?.name} to ${shown.at(-1)?.name}`.slice(0, 150)
              : "Who completed",
          min_values: 0,
          max_values: shown.length,
          options: shown.map((p) => ({
            label: p.name.slice(0, 100) || p.discordId,
            value: p.discordId,
            ...(co.completed.includes(p.discordId) ? { default: true } : {}),
          })),
        },
      ],
    });
  }
  const excuse = excusable(people, co.completed);
  if (excuse.length) {
    components.push({
      type: ComponentType.ACTION_ROW,
      components: [
        {
          type: ComponentType.STRING_SELECT,
          custom_id: `cyc|co|${cycle.cycleId}|${closeoutExtra("x", 0)}`,
          placeholder: "Who is excused",
          min_values: 0,
          max_values: excuse.length,
          options: excuse.map((p) => ({
            label: p.name.slice(0, 100) || p.discordId,
            value: p.discordId,
            ...(co.excused.includes(p.discordId) ? { default: true } : {}),
          })),
        },
      ],
    });
  }
  components.push({
    type: ComponentType.ACTION_ROW,
    components: [
      {
        type: ComponentType.BUTTON,
        style: ButtonStyle.DANGER,
        label: "Close cycle",
        custom_id: `cyc|co-ok|${cycle.cycleId}|${closeoutDigest(co, people)}`,
      },
    ],
  });
  return { content, allowed_mentions: { parse: [] }, components } as MessagePayload;
}

/** What one close adds to a trainee's counts. */
export function countPatch(
  record: Pick<TraineeRecord, "cyclesCompleted" | "cyclesSkipped" | "excusedSkips">,
  outcome: CloseOutcome,
): Pick<TraineeRecord, "cyclesCompleted" | "cyclesSkipped" | "excusedSkips"> {
  return {
    cyclesCompleted: record.cyclesCompleted + (outcome === "completed" ? 1 : 0),
    cyclesSkipped: record.cyclesSkipped + (outcome === "completed" ? 0 : 1),
    excusedSkips: record.excusedSkips + (outcome === "excused" ? 1 : 0),
  };
}
