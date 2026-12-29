/**
 * Dance leader tools, build step 4: the booking sheet. Pure.
 *
 * The spec is "4. Schedule and confirm, by hand" in the "One process" tab of
 * the Majors doc. Leaders log every booked studio in the booking sheet with
 * the dance's name in the Dance column. From it the bot:
 *
 * - puts every row (skipping rows more than 3 months old) on the shared
 *   RISK Dances Google Calendar, titled "Genie rehearsal · Dance Loft", with a
 *   colour per dance that no other ongoing dance is using (a free space shows
 *   the Where column instead: "IRIS rehearsal · Katzen");
 * - shows the running studio cost on the dance's panel, "Cost $230 of $200 ⚠",
 *   and tags the leaders once in the thread the first time it goes over;
 * - with `dance_schedule_posts` on (off by default), the next morning posts
 *   rehearsals that moved, were added or were cancelled in the dance
 *   channel, tagging the dancers. A change undone
 *   before then is never posted, because only the morning's state is compared.
 *
 * The sheet is typed by hand, so dates come without a year ("Friday, 6/5",
 * "Tuesday, September 9") and times often without AM/PM ("7:30"). The
 * readers below are forgiving, and a row they can't read is skipped.
 */
import { readDate } from "../cycles/cycle";
import type { MessagePayload } from "../discord/types";
import type { DanceRecord } from "./dance";
import { leaderIds } from "./lineup";
import { dollars } from "./lock";

/** One tab of the booking sheet as Apps Script reads it: display text, header row first. */
export interface BookingTab {
  tab: string;
  rows: string[][];
}

/** One readable row. Dates are YYYY-MM-DD, times HH:MM (24-hour). */
export interface BookingRow {
  tab: string;
  /** The sheet's own row number (1 is the header). */
  row: number;
  dance: string;
  leader: string;
  date: string;
  start: string;
  end: string;
  studio: string;
  /**
   * Where a free space is (Alina, Dec 29): the "Where" column next to Studio &
   * Room, which says "Free space". Filled in, the calendar shows it instead.
   * Older tabs have no such column.
   */
  place?: string;
  /** The Type column says Filming (Alina, Dec 29). Blank, or no such column, is a rehearsal. */
  filming?: true;
  cost: number;
}

/** A rehearsal as a dance's snapshot keeps it. */
export interface Rehearsal {
  date: string;
  start: string;
  end: string;
  studio: string;
  cost: number;
  /** A filming, not a rehearsal. Left out otherwise, so snapshots saved before it read the same. */
  filming?: true;
}

/** What the bot last read from the booking sheet for one dance. */
export interface BookingSnapshot {
  danceId: string;
  rehearsals: Rehearsal[];
  cost: number;
  readAt: string;
  /** Rows with this dance's name whose date or time couldn't be read, e.g. "Winter 2027 row 7 (date)". */
  unreadable?: string[];
}

/** Rows older than this many days are left off the calendar, and their events are never touched. */
export const PAST_DAYS = 90;

/** Google Calendar's event colours are "1" to "11". */
export const CALENDAR_COLOURS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"];

/* -------------------------------------------------------------------------- */
/* Reading the sheet                                                           */
/* -------------------------------------------------------------------------- */

/** Lower-case letters and digits only: "Diamonds: Wings" and "diamonds wings" match. */
export function danceKey(name: string): string {
  // Not the shared looseKey on purpose: this key is saved on every RISK
  // Calendar event and with each dance's colour, so changing how it treats
  // accents or Korean would recreate those events and recolour them.
  return name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

interface Columns {
  dance: number;
  leader: number;
  date: number;
  start: number;
  end: number;
  studio: number;
  place: number;
  type: number;
  cost: number;
}

/** Finds the columns by their headers, so moving a column doesn't break the bot. */
export function findColumns(headers: string[]): Columns | null {
  const h = headers.map((x) => x.trim().toLowerCase());
  const find = (test: (x: string) => boolean) => h.findIndex(test);
  const cols = {
    dance: find((x) => x === "dance" || x === "dance name"),
    leader: find((x) => x.startsWith("leader")),
    date: find((x) => x === "date"),
    start: find((x) => x.startsWith("start")),
    end: find((x) => x.startsWith("end")),
    studio: find((x) => x.startsWith("studio")),
    place: find((x) => x.startsWith("where")),
    type: find((x) => x.startsWith("type")),
    cost: find((x) => x === "cost" || x.startsWith("cost ")),
  };
  if (cols.dance < 0 || cols.date < 0 || cols.start < 0 || cols.end < 0) return null;
  return cols;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function shiftYear(iso: string, by: number): string | null {
  const y = Number(iso.slice(0, 4)) + by;
  const out = `${y}${iso.slice(4)}`;
  const d = new Date(`${out}T12:00:00Z`);
  return d.toISOString().slice(0, 10) === out ? out : null;
}

const dayNumber = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 86_400_000;

/**
 * A booking-sheet date. With no year: a tab named for years ("Winter 2027")
 * allows those years, the last three months of the year before and the first
 * two of the year after; a weekday
 * written in front must be right for that year ("Tuesday, September 9" in
 * Winter 2027 is no date at all, since it was a Tuesday only in 2025). Then
 * the date nearest today. Null means unreadable: the row is skipped and
 * pointed out, rather than guessed onto the calendar.
 */
export function readBookingDate(text: string, today: Date, tabYears: number[] = []): string | null {
  const t = text.trim();
  if (!t) return null;
  const named = t.match(/^([a-z]+)\.?,?\s+/i);
  const word = named?.[1]?.toLowerCase() ?? "";
  const weekday = named ? WEEKDAYS.findIndex((w) => w === word || w.slice(0, 3) === word || (w.startsWith(word) && word.length >= 3)) : -1;
  const rest = weekday >= 0 ? t.slice(named![0].length) : t;
  const base = readDate(rest, today);
  if (!base) return null;
  let allowed: string[];
  if (/\d{4}/.test(rest) || /\d{1,2}\/\d{1,2}\/\d{2}\b/.test(rest)) {
    allowed = [base];
  } else if (tabYears.length) {
    // Built from the tab's own years, so an old season's tab reads as that season.
    const lo = Math.min(...tabYears);
    const hi = Math.max(...tabYears);
    const month = Number(base.slice(5, 7));
    allowed = [];
    for (let y = lo - 1; y <= hi + 1; y++) {
      const c = shiftYear(base, y - Number(base.slice(0, 4)));
      if (!c) continue;
      if ((y >= lo && y <= hi) || (y === lo - 1 && month >= 10) || (y === hi + 1 && month <= 2)) allowed.push(c);
    }
  } else {
    allowed = [-1, 0, 1].map((by) => shiftYear(base, by)).filter((x): x is string => !!x);
  }
  if (weekday >= 0) allowed = allowed.filter((c) => new Date(`${c}T12:00:00Z`).getUTCDay() === weekday);
  const now = dayNumber(today.toISOString().slice(0, 10));
  // An old season's tab: its own years first. A current one: the date nearest today
  // ("12/28" in Winter 2027, read in December 2026, is this December).
  const old = tabYears.length > 0 && Math.max(...tabYears) < today.getUTCFullYear();
  const outside = (c: string) => (old && !tabYears.includes(Number(c.slice(0, 4))) ? 1 : 0);
  return [...allowed].sort((a, b) => outside(a) - outside(b) || Math.abs(dayNumber(a) - now) - Math.abs(dayNumber(b) - now))[0] ?? null;
}

interface Clock {
  minutes: number[];
}

/** "8:00 PM", "4:45:00 PM", "7:30" or "10:15am": the minutes after midnight it could mean. */
function readClock(text: string): Clock | null {
  const m = text.trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap])?\.?\s*m?\.?$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2] ?? "0");
  if (h > 23 || min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    const base = h % 12;
    return { minutes: [(m[3] === "p" ? base + 12 : base) * 60 + min] };
  }
  if (h >= 13 || h === 0) return { minutes: [h * 60 + min] };
  // No AM/PM: rehearsals are mostly in the evening, so PM first.
  const pm = (h === 12 ? 12 : h + 12) * 60 + min;
  const am = (h === 12 ? 0 : h) * 60 + min;
  return { minutes: [pm, am] };
}

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/**
 * A start and end time. Unmarked times are read as PM unless that makes the
 * rehearsal end before it starts (or run past 8 hours).
 */
export function readTimes(start: string, end: string): { start: string; end: string } | null {
  const a = readClock(start);
  const b = readClock(end);
  if (!a || !b) return null;
  for (const s of a.minutes) {
    for (const e of b.minutes) {
      if (e > s && e - s <= 8 * 60) return { start: hhmm(s), end: hhmm(e) };
    }
  }
  return null;
}

export function readCost(text: string): number {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
}

/** A row with a dance name that couldn't be read, to point out on that dance's panel. */
export interface BookingProblem {
  tab: string;
  row: number;
  dance: string;
  what: "date" | "time";
}

/** Every readable row in every tab that has a Dance and a Date column, and the rows with a dance that couldn't be read. */
export function readBookingRows(
  tabs: BookingTab[],
  today: Date,
): { rows: BookingRow[]; problems: BookingProblem[]; badTabs: string[] } {
  const rows: BookingRow[] = [];
  const problems: BookingProblem[] = [];
  const badTabs: string[] = [];
  for (const tab of tabs) {
    const cols = findColumns(tab.rows[0] ?? []);
    if (!cols) {
      // A tab with a Dance and a Date column that can't be read is a renamed
      // header, not a tab with no bookings: reading on without it would look
      // like every rehearsal in it was cancelled.
      const h = (tab.rows[0] ?? []).map((x) => x.trim().toLowerCase());
      if ((h.includes("dance") || h.includes("dance name")) && h.includes("date")) badTabs.push(tab.tab);
      continue;
    }
    const tabYears = (tab.tab.match(/\b20\d\d\b/g) ?? []).map(Number);
    tab.rows.slice(1).forEach((cells, i) => {
      const cell = (n: number) => (n >= 0 ? String(cells[n] ?? "").trim() : "");
      const dance = cell(cols.dance);
      if (!dance) return;
      const date = readBookingDate(cell(cols.date), today, tabYears);
      const times = readTimes(cell(cols.start), cell(cols.end));
      if (!date || !times) {
        problems.push({ tab: tab.tab, row: i + 2, dance, what: !date ? "date" : "time" });
        return;
      }
      rows.push({
        tab: tab.tab,
        row: i + 2,
        dance,
        leader: cell(cols.leader),
        date,
        start: times.start,
        end: times.end,
        studio: cell(cols.studio),
        ...(cell(cols.place) ? { place: cell(cols.place) } : {}),
        ...(/^film/i.test(cell(cols.type)) ? { filming: true as const } : {}),
        cost: readCost(cell(cols.cost)),
      });
    });
  }
  return { rows, problems, badTabs };
}

/**
 * Today in the crew's time zone, as noon UTC of that date: every "today" in
 * this file reads the UTC date, so a 9pm check in New York isn't tomorrow.
 */
export function localToday(now: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return new Date(`${parts}T12:00:00Z`);
}

/** The first day still shown on the calendar. */
export function windowStart(today: Date): string {
  const d = new Date(`${today.toISOString().slice(0, 10)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - PAST_DAYS);
  return d.toISOString().slice(0, 10);
}

/* -------------------------------------------------------------------------- */
/* Places and times as people read them                                        */
/* -------------------------------------------------------------------------- */

const VENUES: Record<string, string> = { dl: "Dance Loft", dx: "Dance Exchange" };

/** "DL - Studio 4" → Dance Loft, Studio 4. Anything else is shown as typed. */
export function venue(studio: string): { venue: string; room: string } {
  const m = studio.trim().match(/^([a-z]{2,3})(?:\s*[-–:]\s*|\s+)(.+)$/i);
  const name = m ? VENUES[m[1]!.toLowerCase()] : undefined;
  if (m && name) return { venue: name, room: m[2]!.trim() };
  return { venue: studio.trim(), room: "" };
}

export function placeLabel(studio: string): string {
  const v = venue(studio);
  return v.room ? `${v.venue} ${v.room}` : v.venue || "no studio given";
}

function clock12(t: string): { text: string; pm: boolean } {
  const [h, m] = t.split(":").map(Number) as [number, number];
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return { text: m ? `${h12}:${String(m).padStart(2, "0")}` : String(h12), pm: h >= 12 };
}

/** "Sat Jan 17 2-4:30pm Dance Loft Studio 4", or "Sat Jan 24 2-4pm filming Dance Loft Studio 4" */
export function rehearsalLabel(r: Pick<Rehearsal, "date" | "start" | "end" | "studio"> & { filming?: true }): string {
  const d = new Date(`${r.date}T12:00:00Z`);
  const day = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).replace(",", "");
  const a = clock12(r.start);
  const b = clock12(r.end);
  const time = a.pm === b.pm ? `${a.text}-${b.text}${b.pm ? "pm" : "am"}` : `${a.text}${a.pm ? "pm" : "am"}-${b.text}${b.pm ? "pm" : "am"}`;
  return `${day} ${time}${r.filming ? " filming" : ""} ${placeLabel(r.studio)}`;
}

/* -------------------------------------------------------------------------- */
/* The calendar                                                                */
/* -------------------------------------------------------------------------- */

/** One event as the calendar should have it. Times are local wall-clock; the flow turns them into instants. */
export interface WantedEvent {
  key: string;
  /** The dance as the sheet names it: a hand-made event with this in its title, at an overlapping time, stands for it. */
  dance: string;
  title: string;
  date: string;
  start: string;
  end: string;
  location: string;
  description: string;
  colorId: string;
}

/** Bot dances by name, so rows can be told apart as test dances. */
export type KnownDance = Pick<DanceRecord, "name" | "test">;

/**
 * Each ongoing dance keeps its colour; a dance that's newly ongoing gets the
 * first colour no other ongoing dance has. A dance is ongoing while it has a
 * row today or later. A dance that's over keeps its colour while its events
 * are still on the calendar (`keep`), so they aren't recoloured; it may share
 * that colour with a newer dance. With more than 11 ongoing at once, colours
 * repeat.
 */
export function assignColours(previous: Record<string, string>, ongoing: string[], keep: string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  const valid = (c: string | undefined): c is string => !!c && CALENDAR_COLOURS.includes(c);
  for (const key of keep) if (!ongoing.includes(key) && valid(previous[key])) out[key] = previous[key];
  // Ongoing dances: keep their colour unless another ongoing dance already has it.
  const taken = new Set<string>();
  for (const key of ongoing) {
    const c = previous[key];
    if (valid(c) && !taken.has(c)) {
      out[key] = c;
      taken.add(c);
    }
  }
  let spill = 0;
  for (const key of ongoing) {
    if (out[key]) continue;
    const free = CALENDAR_COLOURS.find((c) => !taken.has(c));
    const c = free ?? CALENDAR_COLOURS[spill++ % CALENDAR_COLOURS.length]!;
    out[key] = c;
    taken.add(c);
  }
  return out;
}

/** Every dance with a row still on the calendar (from 3 months back). */
export function danceKeysInWindow(rows: BookingRow[], today: Date): string[] {
  const from = windowStart(today);
  return [...new Set(rows.filter((r) => r.date >= from).map((r) => danceKey(r.dance)))];
}

/** Ongoing dances, in the order their first upcoming rehearsal comes. */
export function ongoingDances(rows: BookingRow[], today: Date): string[] {
  const now = today.toISOString().slice(0, 10);
  const first = new Map<string, string>();
  for (const r of rows) {
    if (r.date < now) continue;
    const k = danceKey(r.dance);
    if (!first.has(k) || r.date < first.get(k)!) first.set(k, r.date);
  }
  return [...first.entries()].sort((a, b) => (a[1] === b[1] ? a[0].localeCompare(b[0]) : a[1].localeCompare(b[1]))).map(([k]) => k);
}

/** Whether a row's dance is a test dance: a bot dance marked test, or any name starting "test-". */
function isTestName(name: string, known: KnownDance[]): boolean {
  const k = danceKey(name);
  const bot = known.find((d) => danceKey(d.name) === k);
  return bot ? bot.test : /^test[-\s]/i.test(name.trim());
}

/**
 * The calendar as it should be: one event per row from the last 3 months on.
 * The key is what the row says, so an edited row replaces its event, and two
 * identical rows get two events.
 */
export function wantedEvents(
  rows: BookingRow[],
  colours: Record<string, string>,
  known: KnownDance[],
  today: Date,
  /** YYYY-MM-DD: rows on or after it are left off (the calendar is only kept in step up to there). */
  until?: string,
): WantedEvent[] {
  const from = windowStart(today);
  const seen = new Map<string, number>();
  const out: WantedEvent[] = [];
  for (const r of rows) {
    if (r.date < from || (until && r.date >= until)) continue;
    // The place isn't in the key: filling in Where renames the event rather than re-making it.
    const place = r.place?.trim() ?? "";
    const base = [danceKey(r.dance), r.date, r.start, r.end, r.studio.trim().toLowerCase()].join("|");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const v = place ? { venue: place, room: "" } : venue(r.studio);
    const test = isTestName(r.dance, known);
    out.push({
      key: n === 1 ? base : `${base}#${n}`,
      dance: r.dance.trim(),
      title: `${r.dance} ${r.filming ? "filming" : "rehearsal"}${v.venue ? ` · ${v.venue}` : ""}${test ? " (test)" : ""}`,
      date: r.date,
      start: r.start,
      end: r.end,
      location: v.room ? `${v.venue}, ${v.room}` : v.venue,
      description: [r.leader ? `Leader: ${r.leader}` : "", "From the RISK studio booking sheet. Change the sheet, not this event."].filter(Boolean).join("\n"),
      colorId: colours[danceKey(r.dance)] ?? CALENDAR_COLOURS[0]!,
    });
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* One dance's rehearsals                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The rows that belong to a bot dance: its name in the Dance column, from a
 * month before its dates start (older rows with the same name are another
 * dance from another season).
 */
/** This dance's rows that couldn't be read, for its panel. */
export function problemsFor(dance: Pick<DanceRecord, "name" | "startsOn">, problems: BookingProblem[]): string[] {
  const k = danceKey(dance.name);
  // A tab named only for years before this dance is another season's, with the same name.
  const year = Number(dance.startsOn.slice(0, 4));
  const current = (p: BookingProblem) => {
    const years = (p.tab.match(/\b20\d\d\b/g) ?? []).map(Number);
    return years.length === 0 || Math.max(...years) >= year - 1;
  };
  return problems.filter((p) => danceKey(p.dance) === k && current(p)).map((p) => `${p.tab} row ${p.row} (${p.what})`);
}

export function rehearsalsFor(dance: Pick<DanceRecord, "name" | "startsOn">, rows: BookingRow[]): Rehearsal[] {
  const k = danceKey(dance.name);
  const from = new Date(`${dance.startsOn}T12:00:00Z`);
  from.setUTCDate(from.getUTCDate() - 30);
  const since = from.toISOString().slice(0, 10);
  return rows
    .filter((r) => danceKey(r.dance) === k && r.date >= since)
    .map((r) => ({ date: r.date, start: r.start, end: r.end, studio: r.studio, cost: r.cost, ...(r.filming ? { filming: true as const } : {}) }))
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
}

export function totalCost(rehearsals: Rehearsal[]): number {
  return Math.round(rehearsals.reduce((s, r) => s + r.cost, 0) * 100) / 100;
}

export function sameRehearsals(a: Rehearsal[], b: Rehearsal[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The first rehearsal's date: when rehearsals have started (the move to Active
 * Dances, the lock nudges). A filming doesn't count, unless a dance has only
 * filmings in the sheet.
 */
export function firstRehearsal(snapshot: BookingSnapshot | null | undefined): string | undefined {
  const all = snapshot?.rehearsals ?? [];
  const practices = all.filter((r) => !r.filming);
  return (practices.length ? practices : all).reduce<string | undefined>((min, r) => (!min || r.date < min ? r.date : min), undefined);
}

/**
 * What the deposits cover: the deposit times everyone dancing who pays
 * (someone set to $0 doesn't). Before the lineup exists, the cast size the
 * leader gave.
 */
export function depositsCover(dance: Pick<DanceRecord, "deposit" | "castSize">, payers: number | null): number {
  return dance.deposit * (payers ?? dance.castSize ?? 0);
}

/**
 * The panel's money line, said plainly: what the studios logged in the
 * booking sheet add up to, and what the deposits cover.
 * "💸 Studios booked so far: $48 · Deposits cover: $35 ($35 × 1 paying dancer) · ⚠ $13 over"
 */
export function costLine(cost: number, cover: number, deposit: number): string {
  const booked = `💸 Studios booked so far (from the booking sheet): **${dollars(cost)}**`;
  if (!deposit) return `${booked} · no deposits for this dance`;
  const payers = Math.round(cover / deposit);
  return `${booked} · Deposits cover: **${dollars(cover)}** (${dollars(deposit)} × ${payers} paying dancer${payers === 1 ? "" : "s"})${cost > cover ? ` · ⚠ ${dollars(cost - cover)} over` : ""}`;
}

export function isOverBudget(cost: number, cover: number, deposit: number): boolean {
  return deposit > 0 && cost > cover;
}

export function overBudgetPayload(
  dance: Pick<DanceRecord, "name" | "test" | "leaderId" | "coLeaderIds" | "supportingLeaderId">,
  cost: number,
  cover: number,
): MessagePayload {
  const leaders = leaderIds(dance);
  return {
    content: [
      `⚠ ${leaders.map((id) => `<@${id}>`).join(" ")}: the studios booked for **${dance.name}** now cost **${dollars(cost)}**, more than the **${dollars(cover)}** the deposits cover.`,
      "Nothing is blocked. The difference is split between the dancers when the money is settled. If that's a surprise, check the booking sheet.",
    ].join("\n"),
    allowed_mentions: dance.test ? { parse: [] } : { parse: [], users: leaders },
  };
}

/* -------------------------------------------------------------------------- */
/* Rehearsal changes, posted the next morning                                  */
/* -------------------------------------------------------------------------- */

export interface RehearsalChanges {
  moved: [Rehearsal, Rehearsal][];
  added: Rehearsal[];
  cancelled: Rehearsal[];
}

/** Studios are compared as people read them, so "DL - Studio 4" and "DL-Studio 4" are the same place. */
const slot = (r: Rehearsal) => [r.date, r.start, r.end, placeLabel(r.studio).toLowerCase().replace(/\s+/g, " ")].join("|");

/**
 * What changed since the dancers were last told, for rehearsals from today
 * on (rehearsals that are over, or fell out of the 3-month window, aren't
 * news). A price change alone isn't a change for dancers. A rehearsal gone
 * and one new are read as a move, in date order.
 */
export function rehearsalChanges(before: Rehearsal[], after: Rehearsal[], today: Date): RehearsalChanges {
  const now = today.toISOString().slice(0, 10);
  const b = before.filter((r) => r.date >= now);
  const a = after.filter((r) => r.date >= now);
  const count = (list: Rehearsal[]) => {
    const m = new Map<string, number>();
    for (const r of list) m.set(slot(r), (m.get(slot(r)) ?? 0) + 1);
    return m;
  };
  const left = count(a);
  const gone: Rehearsal[] = [];
  for (const r of b) {
    const n = left.get(slot(r)) ?? 0;
    if (n > 0) left.set(slot(r), n - 1);
    else gone.push(r);
  }
  const right = count(b);
  const fresh: Rehearsal[] = [];
  for (const r of a) {
    const n = right.get(slot(r)) ?? 0;
    if (n > 0) right.set(slot(r), n - 1);
    else fresh.push(r);
  }
  const pairs = Math.min(gone.length, fresh.length);
  return {
    moved: gone.slice(0, pairs).map((g, i) => [g, fresh[i]!] as [Rehearsal, Rehearsal]),
    added: fresh.slice(pairs),
    cancelled: gone.slice(pairs),
  };
}

/** Lines in one changes post, so it stays inside Discord's 2000 characters. */
export const CHANGE_LINES_MAX = 12;

export function hasChanges(c: RehearsalChanges): boolean {
  return c.moved.length + c.added.length + c.cancelled.length > 0;
}

/**
 * The post in the dance channel. Tags the dance role once the lineup is
 * locked, or the final dancers before that; nobody on a test dance.
 */
export function changesPayload(
  dance: Pick<DanceRecord, "name" | "test">,
  changes: RehearsalChanges,
  who: { roleId?: string; userIds: string[] },
): MessagePayload {
  const tag = who.roleId ? `<@&${who.roleId}>` : who.userIds.map((id) => `<@${id}>`).join(" ");
  const all = [
    ...changes.moved.map(([from, to]) => `• ${from.filming && to.filming ? "Filming" : "Rehearsal"} moved: ${rehearsalLabel(from)} → **${rehearsalLabel(to)}**`),
    ...changes.added.map((r) => `• New ${r.filming ? "filming" : "rehearsal"}: **${rehearsalLabel(r)}**`),
    ...changes.cancelled.map((r) => `• ${r.filming ? "Filming" : "Rehearsal"} cancelled: ~~${rehearsalLabel(r)}~~`),
  ];
  const lines = all.length > CHANGE_LINES_MAX ? [...all.slice(0, CHANGE_LINES_MAX - 1), `• …and ${all.length - CHANGE_LINES_MAX + 1} more changes. The calendar has them all.`] : all;
  return {
    content: [`📅 ${tag ? `${tag} ` : ""}**${dance.name}** schedule update:`, ...lines, "-# From the booking sheet. It's on the RISK Calendar too."].join("\n"),
    allowed_mentions: dance.test
      ? { parse: [] }
      : who.roleId
        ? { parse: [], roles: [who.roleId] }
        : { parse: [], users: [...new Set(who.userIds)].slice(0, 100) },
  };
}

/* -------------------------------------------------------------------------- */
/* The panel                                                                   */
/* -------------------------------------------------------------------------- */

/** How many dancers pay: everyone in Final dancers but those set to $0. */
export function payersOf(cast: { final: string[]; pays: Record<string, number> }): number {
  return cast.final.filter((id) => cast.pays[id] !== 0).length;
}

export interface PanelCost {
  /** The money line under the panel's heading (see costLine). */
  line: string;
  /** Rows the bot couldn't read, as a line of its own. */
  warning?: string;
}

/** The cost for the panel's first line, or nothing before the sheet has been read. */
export function panelCost(
  dance: Pick<DanceRecord, "deposit" | "castSize">,
  cast: { final: string[]; pays: Record<string, number> } | null,
  snapshot: BookingSnapshot | null | undefined,
): PanelCost | undefined {
  if (!snapshot) return undefined;
  const line = costLine(snapshot.cost, depositsCover(dance, cast ? payersOf(cast) : null), dance.deposit);
  const bad = snapshot.unreadable ?? [];
  if (bad.length === 0) return { line };
  return { line, warning: `⚠ The bot couldn't read the date or time in booking sheet ${bad.slice(0, 3).join(", ")}${bad.length > 3 ? ` and ${bad.length - 3} more` : ""}. Write the date like "Sat 1/16" (the weekday must match) and times like "7:30 PM".` };
}
