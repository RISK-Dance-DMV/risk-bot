/**
 * Training cycles (design doc rank 7, reordered). Pure.
 *
 * A coach sets each cycle's exact dates. There's no fixed grid and no built-in
 * break: about two months is usual, and breaks fall wherever the schedule puts
 * them (the maintainer's spec, piece 2 "cycle calendar").
 *
 * The next cycle's dates are set ahead with `/cycle next`, or from the question
 * the bot asks when a cycle closes. The planning reminder is counted back from
 * that start date, not from the end of the cycle running now — a break of any
 * length then needs no special case.
 *
 * Older records were named and keyed on the old two-month grid ("SEP–OCT
 * 2026", "2026-sep-oct"). They keep those: an id is only ever minted when a
 * record is created, never recomputed.
 */

/**
 * What a cycle is *about*. Exactly one per cycle — the point is that a block of
 * eight weeks trains one thing, so a cycle with two focuses has neither.
 */
export const CYCLE_FOCUSES = [
  "Isolations & Body Control",
  "Power & Dynamics",
  "Lines & Pictures",
  "Groove",
  "Footwork",
] as const;

export type CycleFocus = (typeof CYCLE_FOCUSES)[number];

export function isCycleFocus(value: string): value is CycleFocus {
  return (CYCLE_FOCUSES as readonly string[]).includes(value);
}

const MONTH_NAMES = [
  "JAN", "FEB", "MAR", "APR", "MAY", "JUN",
  "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
];

export type CycleStatus =
  /** Proposed; the coach is settling which dates to ask about. */
  | "draft"
  /** Waiting on trainees to answer the availability poll. */
  | "polling"
  /** Poll closed; the coach is picking dates and times. */
  | "scheduling"
  /** Running. */
  | "active"
  | "closed";

import type { SessionBooking } from "./booking";

export interface CycleSession {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM, 24h, local to config:timezone. */
  start: string;
  end: string;
  /**
   * Who's leading this one, as typed. A cycle has a main coach, but coaches
   * cover for each other, and "who was actually there" is the thing people
   * reconstruct wrongly a month later.
   *
   * Stored raw so a Discord mention stays a mention and a plain name stays a
   * name — both render correctly without the bot having to resolve anything.
   */
  lead?: string;
  /** How many said they could make it — from the poll, or from attendees. */
  votes?: number;
  /** Set once a room is booked for it (rank 9). */
  booking?: SessionBooking;
  /** Stamps so each reminder goes out once, not every morning. */
  remindedSessionAt?: string;
  remindedVideoAt?: string;
  /**
   * Who is expected. Free text until there's a Trainees table to resolve
   * against; recorded because a cost split needs a headcount and "who was
   * called" is the thing people forget by the following week.
   */
  attendees?: string[];
  /**
   * Who's expected, as the poll knew them: each name with its Discord account
   * where the poll had one. Names alone can't be matched to the trainee list
   * reliably; accounts can. Absent for a schedule typed without a poll.
   */
  expectedPeople?: { name: string; id?: string }[];
}

/**
 * One session's checklist of who came. Stored under its own key
 * (`cycle:att:<cycleId>:<date>`), not on the cycle record, so the timer, two
 * coaches ticking, a schedule save and a booking can't overwrite each other.
 */
export interface SessionAttendance {
  cycleId: string;
  date: string;
  /** Discord accounts ticked as having come. */
  came: string[];
  /** Expected names that matched nobody on the trainee list. */
  unmatched?: string[];
  postedAt: string;
  channelId: string;
  messageId: string;
  updatedBy?: string;
  updatedAt?: string;
  confirmedBy?: string;
  confirmedAt?: string;
  remindedAt?: string;
}

export interface CycleDeadline {
  date: string;
  title: string;
}

export interface CycleRecord {
  cycleId: string;
  /** "SEP–OCT 2026" */
  name: string;
  startsOn: string;
  endsOn: string;
  /**
   * True when a human set startsOn/endsOn rather than them being inferred from
   * the sessions. A cycle often starts before its first practice — a learning
   * week, choreo drops — and that start is a fact about the cycle, not
   * something to be recomputed every time the schedule is edited.
   */
  datesDeclared?: boolean;
  status: CycleStatus;
  coachDiscordId?: string;
  /** One of CYCLE_FOCUSES. */
  focus?: string;
  /** The focus was the bot's suggestion and no coach has picked one yet. */
  focusSuggested?: boolean;
  choreo?: string;
  sessions?: CycleSession[];
  deadlines?: CycleDeadline[];

  /** The availability poll, while there is one. */
  pollMessageId?: string;
  pollChannelId?: string;
  pollClosesAt?: string;
  /**
   * What the poll offered, in order, so answers can be mapped back: each
   * "2027-01-16 13:00-15:00", or just the date on records from older code.
   */
  pollDates?: string[];
  /**
   * Each poll posted, when the dates took more than one (Discord's 10-answer
   * cap). Absent on a single poll and on records from older code, which use
   * pollMessageId / pollChannelId with all of pollDates — see pollPartsOf.
   */
  pollParts?: { messageId: string; channelId: string; dates: string[] }[];
  /**
   * What the poll came back with. Stored rather than re-read, so [Use these
   * dates] can open a prefilled modal inside the 3s a modal has to answer in —
   * fetching voters per answer would never make it.
   */
  pollResults?: { date: string; start?: string; end?: string; names: string[]; ids?: string[]; unread?: boolean }[];
  /** The block this cycle would occupy, before the schedule narrows it. */
  proposedStartsOn?: string;
  proposedEndsOn?: string;

  /** Written by older code, which reminded from this cycle's end. Unused now. */
  nextPromptedAt?: string;
  /** When the booking list was last posted, so a daily run doesn't nag daily. */
  bookingPostedAt?: string;
  /** Set once the audition window has been announced, so it's announced once. */
  auditionsAnnouncedAt?: string;
  /** When the schedule last went to #club-announcements. */
  schedulePostedAt?: string;
  /** The digest of the version that went out, so the same one can't go twice. */
  schedulePostedDigest?: string;
  /** The cycle's thread in the places channel, once the schedule has gone out. */
  placesThreadId?: string;
  createdBy?: string;
  createdAt?: string;
  closedAt?: string;
}

// ------------------------------------------------------------- date helpers

/** YYYY-MM-DD, which is how every date in a cycle is stored. */
export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function parseIsoDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * "SEP–OCT 2026", from the months the cycle actually covers. "SEP 2027" when it
 * starts and ends in one month, "DEC 2027–FEB 2028" across a new year. An en
 * dash, because that's what a range takes.
 *
 * Without an end it assumes the old two-month block, which is what records
 * written before coaches set the dates were named for.
 */
export function cycleName(startsOn: string, endsOn?: string): string {
  const start = parseIsoDate(startsOn);
  if (!start) return "";
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth();

  const end = endsOn ? parseIsoDate(endsOn) : null;
  if (!end || end < start) {
    return `${MONTH_NAMES[month]}–${MONTH_NAMES[(month + 1) % 12]} ${year}`;
  }
  const endYear = end.getUTCFullYear();
  const endMonth = end.getUTCMonth();
  if (endYear !== year) {
    return `${MONTH_NAMES[month]} ${year}–${MONTH_NAMES[endMonth]} ${endYear}`;
  }
  if (endMonth === month) return `${MONTH_NAMES[month]} ${year}`;
  return `${MONTH_NAMES[month]}–${MONTH_NAMES[endMonth]} ${year}`;
}

/** The old grid's id, "2026-sep-oct". Kept for reading older records' tests. */
export function cycleIdFor(startsOn: string): string {
  return cycleName(startsOn).toLowerCase().replace("–", "-").split(" ").reverse().join("-");
}

/**
 * The id a new cycle gets: its first day, "2027-01-09". Unique as long as two
 * cycles never start on the same day, which the overlap check guarantees;
 * the grid's month-based id stopped being unique once dates became free.
 */
export function datedCycleId(startsOn: string): string {
  return startsOn;
}

/**
 * Every Saturday in the block, which is what the poll offers.
 *
 * A native Discord poll caps at 10 answers and a two-month block never has
 * more than 9 Saturdays, so the whole block always fits — but the cap is
 * checked rather than assumed, because a stretched cycle would break it
 * silently.
 */
export function saturdaysBetween(startsOn: string, endsOn: string): string[] {
  const start = parseIsoDate(startsOn);
  const end = parseIsoDate(endsOn);
  if (!start || !end || start > end) return [];

  const out: string[] = [];
  const cursor = new Date(start);
  // 6 = Saturday.
  cursor.setUTCDate(cursor.getUTCDate() + ((6 - cursor.getUTCDay() + 7) % 7));

  while (cursor <= end) {
    out.push(isoDate(cursor));
    cursor.setUTCDate(cursor.getUTCDate() + 7);
  }
  return out;
}

// ------------------------------------------------ dates and times as typed

/** Said wherever a date didn't read, so the way out is always on screen. */
export const DATE_EXAMPLES = "Try `Jan 16`, `16 Jan`, `1/16` or `2027-01-16`.";

const MONTH_PREFIXES = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const MONTH_WORDS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

/** Jan, jan., January, Sept — a month's short form or its full name, nothing else. */
function monthFrom(word: string): number | null {
  const w = word.toLowerCase().replace(/\.$/, "");
  if (w === "sept") return 8;
  const i = MONTH_WORDS.findIndex((m) => w === m || w === m.slice(0, 3));
  return i >= 0 ? i : null;
}

const WEEKDAY_WORDS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function realDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
  return isoDate(date);
}

/**
 * A date as a coach types it: 2027-01-16, Jan 16, January 16 2027, 16 Jan,
 * 1/16 or 1/16/27 (month first), with or without a weekday in front. With no
 * year, the one nearest today, or with onOrAfter, the first on or after it.
 */
export function readDate(text: string, today = new Date(), onOrAfter?: string): string | null {
  // A weekday in front must be one, and must be right: "Fri Jan 16" when the
  // 16th is a Saturday is a typo in one or the other, so neither is guessed.
  const named = text.trim().match(/^([a-z]+)\.?,?\s+/i);
  const weekdayWord = named?.[1]?.toLowerCase() ?? "";
  const weekday = named
    ? WEEKDAY_WORDS.findIndex(
        (w) => weekdayWord === w || weekdayWord === w.slice(0, 3) || (w.startsWith(weekdayWord) && ["tues", "thur", "thurs"].includes(weekdayWord)),
      )
    : -1;
  const iso = readBareDate(weekday >= 0 ? text.trim().slice(named![0].length) : text, today, onOrAfter);
  if (!iso || weekday < 0) return iso;
  return (parseIsoDate(iso) as Date).getUTCDay() === weekday ? iso : null;
}

/** Whether a typed date says its year. */
export function saysYear(text: string): boolean {
  return /\d{4}/.test(text) || /\d{1,2}\/\d{1,2}\/\d{2}/.test(text);
}

function readBareDate(text: string, today: Date, onOrAfter?: string): string | null {
  const t = text
    .trim()
    .replace(/(\d)(st|nd|rd|th)\b/gi, "$1")
    .replace(/,/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  let year: number | null = null;
  let month: number | null = null;
  let day: number | null = null;
  let m: RegExpMatchArray | null;
  if ((m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) {
    return realDate(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  } else if ((m = t.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/))) {
    month = Number(m[1]) - 1;
    day = Number(m[2]);
    if (m[3]) year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  } else if ((m = t.match(/^([a-z.]+) (\d{1,2})(?: (\d{4}))?$/i))) {
    month = monthFrom(m[1] as string);
    day = Number(m[2]);
    if (m[3]) year = Number(m[3]);
  } else if ((m = t.match(/^(\d{1,2}) ([a-z.]+)(?: (\d{4}))?$/i))) {
    month = monthFrom(m[2] as string);
    day = Number(m[1]);
    if (m[3]) year = Number(m[3]);
  }
  if (month === null || day === null || month < 0 || month > 11) return null;
  if (year !== null) return realDate(year, month, day);

  // After a given date (an end after its start): the first one on or after it.
  if (onOrAfter) {
    const y0 = Number(onOrAfter.slice(0, 4));
    for (const y of [y0, y0 + 1]) {
      const iso = realDate(y, month, day);
      if (iso && iso >= onOrAfter) return iso;
    }
    return null;
  }
  // Otherwise the one nearest today: Jan 16 typed in December is next month,
  // Oct 5 typed in December is the October just gone.
  const now = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  let best: string | null = null;
  for (const y of [today.getUTCFullYear() - 1, today.getUTCFullYear(), today.getUTCFullYear() + 1]) {
    const iso = realDate(y, month, day);
    if (!iso) continue;
    if (!best || Math.abs((parseIsoDate(iso) as Date).getTime() - now) < Math.abs((parseIsoDate(best) as Date).getTime() - now)) best = iso;
  }
  return best;
}

/** "13:00", "1pm", "1:30 pm" → "13:00". No am/pm means the 24-hour clock. */
function readClock(text: string, suffix?: string): string | null {
  const m = text.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?m?\.?$/i);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const half = (m[3] ?? suffix ?? "").toLowerCase();
  if (minute > 59) return null;
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === "p" ? 12 : 0);
  } else if (hour > 23) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

const HALF = /([ap])\.?m?\.?\s*$/i;

/**
 * "13:00-15:00", "1pm-3pm", "1-3pm" (the pm carries back, unless that would
 * put the start after the end: "11-1pm" is 11am to 1pm).
 */
export function readTimeRange(text: string): { start: string; end: string } | { error: string } {
  const parts = text.split(/\s*(?:-|–|—|\bto\b)\s*/i);
  if (parts.length !== 2) return { error: `\`${text}\` isn't a time range. Try \`13:00-15:00\` or \`1pm-3pm\`.` };
  const [a, b] = parts as [string, string];
  const end = readClock(b);
  const endHalf = b.match(HALF)?.[1];
  let start = readClock(a);
  if (start && endHalf && !HALF.test(a)) {
    const carried = readClock(a, endHalf);
    if (carried && end && carried < end) start = carried;
  }
  if (!start || !end) return { error: `\`${text}\` isn't a time range. Try \`13:00-15:00\` or \`1pm-3pm\`.` };
  if (end <= start) {
    return {
      error: `\`${text}\` ends before it starts${HALF.test(b) ? "" : " — with no am/pm it's the 24-hour clock, so write `1pm` or `13:00`"}.`,
    };
  }
  // No am/pm is the 24-hour clock, so 1:00 is 1 in the morning. Nobody
  // practises then; it's a missing pm.
  if (start < "06:00") {
    return { error: `\`${text}\` starts at ${start}, in the night. Write \`1pm\` or \`13:00\` for the afternoon.` };
  }
  return { start, end };
}

/**
 * One poll option: a date, then its time if it isn't the usual. Stored as
 * "2027-01-16 13:00-15:00". Records from older code hold just the date, which
 * reads as the usual time but is shown, as it always was, without one.
 */
export function pollOption(date: string, start: string, end: string): string {
  return `${date} ${start}-${end}`;
}

export function splitPollOption(option: string): { date: string; start: string; end: string; timed: boolean } {
  const m = option.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})-(\d{2}:\d{2})$/);
  if (m) return { date: m[1] as string, start: m[2] as string, end: m[3] as string, timed: true };
  return { date: option, start: DEFAULT_SESSION_START, end: DEFAULT_SESSION_END, timed: false };
}

/** "Sat 16 Jan · 13:00–15:00" — what trainees see as a poll answer. */
export function formatPollOption(option: string): string {
  const o = splitPollOption(option);
  return o.timed ? `${formatCycleDate(o.date)} · ${o.start}–${o.end}` : formatCycleDate(o.date);
}

/** A line of the Edit dates form, as a poll option, or why it isn't one. */
export function readPollLine(line: string, today = new Date()): { option: string } | { error: string } {
  const whole = readDate(line, today);
  if (whole) return { option: pollOption(whole, DEFAULT_SESSION_START, DEFAULT_SESSION_END) };

  const range = line.match(
    /(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m?\.?)?)\s*(?:-|–|—|\bto\b)\s*(\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m?\.?)?)\s*$/i,
  );
  if (!range || range.index === undefined || range.index === 0) {
    // A date, then something that was meant as a time but didn't read.
    const loose = line.match(/^(.*?)\s+(\S+\s*(?:-|–|—|\bto\b)\s*\S+)$/i);
    if (loose && readDate(loose[1] as string, today)) {
      return { error: `\`${loose[2]}\` isn't a time range I can read. Try \`13:00-15:00\` or \`1pm-3pm\`.` };
    }
    return { error: `\`${line}\` isn't a date I can read. ${DATE_EXAMPLES}` };
  }
  const date = readDate(line.slice(0, range.index), today);
  if (!date) return { error: `\`${line.slice(0, range.index).trim()}\` isn't a date I can read. ${DATE_EXAMPLES}` };
  const times = readTimeRange(range[0].trim());
  if ("error" in times) return times;
  return { option: pollOption(date, times.start, times.end) };
}

/** "Sat 12 Sep" — a label, not an instant, so no timezone is involved. */
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

export function formatCycleDate(value: string): string {
  const date = parseIsoDate(value);
  if (!date) return value;
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS_SHORT[date.getUTCMonth()]}`;
}

// ----------------------------------------------------- planning the next one

const DAY = 24 * 60 * 60 * 1000;

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY);
}

/**
 * The next cycle's dates, set ahead of time by a coach. Lives on its own until
 * somebody starts planning it, when it becomes a cycle record.
 */
export interface NextCyclePlan {
  startsOn: string;
  endsOn: string;
  setBy: string;
  setAt: string;
  /** Stamped once the planning reminder has gone out, so it goes out once. */
  remindedAt?: string;
}

/** The day the planning reminder goes out: promptDays before the start. */
export function planReminderOn(plan: { startsOn: string }, promptDays: number): string | null {
  const start = parseIsoDate(plan.startsOn);
  return start ? isoDate(addDays(start, -promptDays)) : null;
}

/**
 * Whether it's time to remind coaches to plan the next cycle.
 *
 * Counted back from the next cycle's start. Fires once — the plan carries the
 * stamp — because a coach who hasn't answered yet doesn't need asking again
 * every morning.
 */
export function needsPlanReminder(plan: NextCyclePlan, promptDays: number, now: Date): boolean {
  if (plan.remindedAt) return false;
  const on = planReminderOn(plan, promptDays);
  return !!on && isoDate(now) >= on;
}

/** How often to ask again when nobody has set the next cycle's dates. */
export const ASK_AGAIN_DAYS = 7;

export function needsAskAgain(lastAskedAt: string | null, now: Date): boolean {
  if (!lastAskedAt) return true;
  const last = new Date(lastAskedAt).getTime();
  if (Number.isNaN(last)) return true;
  return now.getTime() - last >= ASK_AGAIN_DAYS * DAY - 60 * 60 * 1000;
}

/**
 * A first guess for the next cycle's dates, for the form to start from: the
 * first Saturday after the last one ends, since cycles run nearly back to back
 * (never in the past), running two months.
 */
export function guessNextDates(
  lastEndsOn: string | undefined,
  now: Date,
): { startsOn: string; endsOn: string } {
  const today = parseIsoDate(isoDate(now)) as Date;
  const afterLast = lastEndsOn ? parseIsoDate(lastEndsOn) : null;
  // The day after the last one, or two weeks out when nothing has run; never
  // before tomorrow. Then the first Saturday from there.
  let start = afterLast ? addDays(afterLast, 1) : addDays(today, 14);
  if (start <= today) start = addDays(today, 1);
  start = addDays(start, (6 - start.getUTCDay() + 7) % 7);

  // Two calendar months, less a day: 9 Jan → 8 Mar. The day is clamped so 31
  // Dec doesn't roll past the end of February.
  const year = start.getUTCFullYear();
  const month = start.getUTCMonth() + 2;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const end = addDays(
    new Date(Date.UTC(year, month, Math.min(start.getUTCDate(), lastDay))),
    -1,
  );
  return { startsOn: isoDate(start), endsOn: isoDate(end) };
}

/**
 * Checks a coach's next-cycle dates: real, in order, not already past, and not
 * overlapping the cycle that's running.
 */
export function validateNextDates(
  startsOn: string,
  endsOn: string,
  now: Date,
  running?: { name: string; endsOn: string } | null,
): CycleDatesResult {
  const valid = validateCycleDates(startsOn, endsOn);
  if (!valid.ok) return valid;

  // A day's slack: "today" in Discord's evening is already tomorrow in UTC.
  if (valid.startsOn < isoDate(addDays(now, -1))) {
    return { ok: false, reason: `${formatCycleDate(valid.startsOn)} has already passed.` };
  }
  if (running && valid.startsOn <= running.endsOn) {
    return {
      ok: false,
      reason:
        `**${running.name}** runs until ${formatCycleDate(running.endsOn)}, so the next cycle ` +
        "has to start after that.",
    };
  }
  return valid;
}

/**
 * The focus to suggest next: the one after whatever the last cycle trained, in
 * the fixed order, round again after Footwork. Follows what was actually
 * picked, so a coach who rearranges the order isn't fought every cycle.
 */
export function suggestedFocus(previous?: string): CycleFocus {
  const at = previous ? CYCLE_FOCUSES.indexOf(previous as CycleFocus) : -1;
  return CYCLE_FOCUSES[(at + 1) % CYCLE_FOCUSES.length] as CycleFocus;
}

/** A cycle whose end has passed and which nothing has closed yet. */
export function isOverdueToClose(cycle: CycleRecord, now: Date): boolean {
  if (cycle.status !== "active") return false;
  const end = parseIsoDate(cycle.endsOn);
  return !!end && now.getTime() > end.getTime() + 24 * 60 * 60 * 1000;
}

/**
 * Whether to ask "when does the next cycle run?" about a running cycle: from
 * askDays before its end (cycles run nearly back to back, so the close is too
 * late), and still once its end has passed unclosed.
 */
export function isDueToAskForNext(cycle: CycleRecord, askDays: number, now: Date): boolean {
  if (cycle.status !== "active") return false;
  const end = parseIsoDate(cycle.endsOn);
  // No readable end (very old records): never asked about, as before.
  if (!end) return false;
  return isoDate(now) >= isoDate(addDays(end, -askDays));
}

// ------------------------------------------------------------- validation

export type CycleDatesResult =
  | { ok: true; startsOn: string; endsOn: string }
  | { ok: false; reason: string };

/** The bootstrap command's input, checked rather than trusted. */
export function validateCycleDates(startsOn: string, endsOn: string, today = new Date()): CycleDatesResult {
  const startIso = readDate(startsOn, today);
  const start = startIso ? parseIsoDate(startIso) : null;
  // A yearless end is the first such date after the start.
  const endIso = startIso && !saysYear(endsOn) ? readDate(endsOn, today, startIso) : readDate(endsOn, today);
  const end = endIso ? parseIsoDate(endIso) : null;

  if (!start) return { ok: false, reason: `\`${startsOn.trim()}\` isn't a date I can read. ${DATE_EXAMPLES}` };
  if (!end) return { ok: false, reason: `\`${endsOn.trim()}\` isn't a date I can read. ${DATE_EXAMPLES}` };
  if (end <= start) return { ok: false, reason: "The end has to come after the start." };

  const days = (end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000);
  if (days > 200) {
    return { ok: false, reason: "That's longer than six months — check the dates." };
  }

  return { ok: true, startsOn: isoDate(start), endsOn: isoDate(end) };
}

// --------------------------------------------------------- manual scheduling

/** What a session defaults to when the line doesn't say. Doc §0c's standard. */
export const DEFAULT_SESSION_START = "10:15";
export const DEFAULT_SESSION_END = "12:15";

export type SessionParseResult =
  | { ok: true; sessions: CycleSession[] }
  | { ok: false; reason: string };

/**
 * One session per line, for a cycle scheduled without a poll:
 *
 *   2027-01-02 10:15-12:15 Ashna | Mimi, Tay  ← lead, then who's coming
 *   2027-01-09 11:00-13:00 | 8                ← just a headcount
 *   2027-01-16 Alina                          ← times default, lead given
 *   2027-01-23                                ← nothing but the date
 *
 * Either side of the pipe is accepted because both are real: a coach reading a
 * reaction poll has counts and no names, and a coach who called specific people
 * has names and no need to count them.
 *
 * Names are free text on purpose. There is no Trainees table to resolve them
 * against (rank 7's own data model, not built), and a name that doesn't resolve
 * is more useful written down than rejected.
 */
export function parseSessionLines(text: string): SessionParseResult {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length === 0) return { ok: false, reason: "Add at least one session." };

  const sessions: CycleSession[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const [left, right] = line.split("|");
    const parts = (left ?? "").trim().split(/\s+/);
    const date = parts[0] ?? "";

    if (!parseIsoDate(date)) {
      return { ok: false, reason: `\`${line}\` — the date must start the line, as YYYY-MM-DD.` };
    }
    if (seen.has(date)) {
      return { ok: false, reason: `${formatCycleDate(date)} is listed twice.` };
    }
    seen.add(date);

    // The times are optional, so whatever follows the date is either a time
    // range or the start of the lead's name — decided by shape, not position.
    let start = DEFAULT_SESSION_START;
    let end = DEFAULT_SESSION_END;
    let rest = parts.slice(1);

    const times = (rest[0] ?? "").match(/^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/);
    if (times) {
      start = (times[1] as string).padStart(5, "0");
      end = (times[2] as string).padStart(5, "0");
      if (end <= start) {
        return { ok: false, reason: `${formatCycleDate(date)} ends before it starts.` };
      }
      rest = rest.slice(1);
    } else if (rest[0] && /^\d/.test(rest[0])) {
      // Starts with a digit but isn't a time range — almost always a typo in
      // the times rather than somebody named "11-1".
      return { ok: false, reason: `\`${rest[0]}\` isn't a time range. Use 11:00-13:00.` };
    }

    const lead = rest.join(" ").trim();

    const tail = (right ?? "").trim();
    const bareCount = /^\d+$/.test(tail) ? Number.parseInt(tail, 10) : null;
    const attendees = bareCount === null
      ? tail.split(",").map((name) => name.trim()).filter(Boolean)
      : [];

    sessions.push({
      date,
      start,
      end,
      ...(lead ? { lead } : {}),
      ...(bareCount !== null ? { votes: bareCount } : {}),
      ...(attendees.length > 0 ? { attendees, votes: attendees.length } : {}),
    });
  }

  sessions.sort((a, b) => a.date.localeCompare(b.date));
  return { ok: true, sessions };
}

/** The span a set of sessions covers, for a cycle whose dates follow its schedule. */
export function sessionSpan(
  sessions: readonly CycleSession[],
): { startsOn: string; endsOn: string } | null {
  if (sessions.length === 0) return null;
  const dates = sessions.map((s) => s.date).sort();
  return { startsOn: dates[0] as string, endsOn: dates[dates.length - 1] as string };
}

/**
 * The dates a cycle runs, given what was declared and what the sessions say.
 *
 * Declared dates win where they're wider — a learning week with no session is
 * still part of the cycle, and that's the whole reason not to just take the
 * span. But they only win if they still *describe* the sessions: a schedule
 * replaced with dates outside the old range means the cycle moved, and keeping
 * the old header there leaves a card claiming January over a list of October.
 */
export function cycleRangeFor(
  declared: { startsOn: string; endsOn: string },
  span: { startsOn: string; endsOn: string },
  wasDeclared = false,
): { startsOn: string; endsOn: string } {
  // Dates somebody stated are never thrown away, only widened to fit a session
  // that falls outside them. Editing the schedule is not a claim about when the
  // cycle began.
  if (wasDeclared) {
    return {
      startsOn: span.startsOn < declared.startsOn ? span.startsOn : declared.startsOn,
      endsOn: span.endsOn > declared.endsOn ? span.endsOn : declared.endsOn,
    };
  }

  const overlaps = span.startsOn <= declared.endsOn && span.endsOn >= declared.startsOn;
  if (!overlaps) return span;

  return {
    startsOn: span.startsOn < declared.startsOn ? span.startsOn : declared.startsOn,
    endsOn: span.endsOn > declared.endsOn ? span.endsOn : declared.endsOn,
  };
}

/**
 * When audition proposals open and close, per design doc §12.
 *
 * Counted back from the cycle's end rather than forward from its start: the
 * point of the window is to leave time between a proposal and the end of the
 * cycle, so a coach can ask for a different song and the trainee can still
 * learn it.
 */
/**
 * The cycle running on a day: active, and the day within its dates. The next
 * cycle is marked active (and current) as soon as it's scheduled, often while
 * the last one still has a week to go, so "current" alone isn't the answer.
 * Failing that, the most recent active one that has started (one left
 * running past its end). A cycle that hasn't started isn't running.
 */
export function runningCycle(
  open: readonly CycleRecord[],
  today: string,
): CycleRecord | null {
  const started = open
    .filter((c) => c.status === "active" && c.startsOn <= today)
    .sort((a, b) => b.startsOn.localeCompare(a.startsOn));
  return started.find((c) => today <= c.endsOn) ?? started[0] ?? null;
}

export function auditionWindow(
  cycle: { endsOn: string },
  openDays: number,
  closeDays: number,
): { opensOn: string; closesOn: string } | null {
  const end = parseIsoDate(cycle.endsOn);
  if (!end) return null;
  const back = (days: number) =>
    new Date(end.getTime() - days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return { opensOn: back(openDays), closesOn: back(closeDays) };
}