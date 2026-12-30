/**
 * The booking sheet looking after itself. Pure. The flow is bookingSheetFlow.ts.
 *
 * Agreed with Alina (2026-12-22, "Plan: a booking sheet that looks after
 * itself" in the studio booking doc):
 *
 * - Seasons are January to June and July to December. A week before a season
 *   starts, a tab for it is made by copying the newest season tab with every
 *   typed value cleared (formulas, dropdowns and colours kept) and without the
 *   ALL Members column, which nothing reads. It goes right after the Spaces
 *   tab, which stays first. No post: it's the same sheet.
 * - The Paid column keeps Alina's values (Paid / Requested / N/A), set by
 *   hand. For the bot's own dances it adds three: Covered (the deposits in so
 *   far cover the studios booked so far), Short (they don't) and Settled (the
 *   dance is finished and every refund or credit is done), worked out per
 *   dance. It writes only into an empty cell, or one it filled itself that
 *   nobody changed since (a note on the cell says what it wrote). A row goes
 *   to the newest dance of that name, never to one that finished before it.
 *   Cancelled and test dances, and rows it can't match, are left to Alina.
 * - A season tab is hidden once its season is over and every booking in it
 *   says Paid, Settled or Free (a rehearsal in a free space, set by hand;
 *   added Dec 30). Hidden, never deleted; a tab someone shows again
 *   stays shown.
 * - Dance Loft check-in: three days before a dance's first Dance Loft
 *   rehearsal (Studio & Room starting "DL"), its leaders get the check-in
 *   message to paste to dancers (checkinDue, checkinText).
 *
 * The bot reads every tab with a Dance and a Date column, hidden or not, and
 * the year in a tab's name tells it which year "Sunday, 1/10" means. The new
 * tab's name has its year in it for that reason.
 */
import { danceKey, findColumns, placeLabel, readBookingDate, rehearsalLabel, venue, type BookingTab, type Rehearsal } from "./bookings";

/** A half year: 1 is January to June, 2 is July to December. */
export interface Season {
  year: number;
  half: 1 | 2;
}

/** How many days before a season starts its tab is made. */
export const NEW_TAB_DAYS_AHEAD = 7;

/**
 * The season a tab is named for, or null. One year in the name, and words
 * from one half only: "Studio Bookings - Winter 2027" and "Winter-Spring 2026"
 * are January to June; "Summer 2026" and "Summer-Fall 2025" are July to
 * December. "Studio Bookings - LLC Card" is no season.
 */
export function seasonOfTab(name: string): Season | null {
  const years = [...new Set((name.match(/\b20\d\d\b/g) ?? []).map(Number))];
  if (years.length !== 1) return null;
  const n = name.toLowerCase();
  const first = /winter|spring/.test(n);
  const second = /summer|fall|autumn/.test(n);
  if (first === second) return null;
  return { year: years[0]!, half: first ? 1 : 2 };
}

/** The season a day ("YYYY-MM-DD", or a Date read by its UTC date) falls in. */
export function seasonOn(day: string | Date): Season {
  const iso = typeof day === "string" ? day : day.toISOString().slice(0, 10);
  return { year: Number(iso.slice(0, 4)), half: Number(iso.slice(5, 7)) <= 6 ? 1 : 2 };
}

export function nextSeason(s: Season): Season {
  return s.half === 1 ? { year: s.year, half: 2 } : { year: s.year + 1, half: 1 };
}

export function seasonStart(s: Season): string {
  return `${s.year}-${s.half === 1 ? "01-01" : "07-01"}`;
}

export function seasonEnd(s: Season): string {
  return `${s.year}-${s.half === 1 ? "06-30" : "12-31"}`;
}

const order = (s: Season) => s.year * 2 + s.half;
const same = (a: Season, b: Season) => a.year === b.year && a.half === b.half;

/** "Studio Bookings - Summer 2027", like the tabs Alina already makes. */
export function seasonTabName(s: Season): string {
  return `Studio Bookings - ${s.half === 1 ? "Winter" : "Summer"} ${s.year}`;
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface NewTab {
  name: string;
  copyFrom: string;
}

/**
 * The season tabs to make today: this season's if it has none, and the next
 * one's from a week before it starts. Each is a copy of the newest season tab
 * there is. `tabs` are the booking tabs (the ones with a Dance and a Date
 * column); with none to copy, nothing is made.
 */
export function newTabsWanted(tabs: string[], today: string): NewTab[] {
  const seasons = tabs.map((tab) => ({ tab, season: seasonOfTab(tab) })).filter((t): t is { tab: string; season: Season } => !!t.season);
  if (!seasons.length) return [];
  const newest = [...seasons].sort((a, b) => order(b.season) - order(a.season))[0]!;
  const now = seasonOn(today);
  const next = nextSeason(now);
  const wanted = [now, ...(today >= addDays(seasonStart(next), -NEW_TAB_DAYS_AHEAD) ? [next] : [])];
  return wanted
    .filter((s) => !seasons.some((t) => same(t.season, s)) && !tabs.includes(seasonTabName(s)))
    .map((s) => ({ name: seasonTabName(s), copyFrom: newest.tab }));
}

/** Paid column values that mean a booking is sorted. */
const SORTED = ["paid", "settled", "free"];

/** The Paid column: "Paid" as its header (any case, spaces around ignored). */
export function paidColumn(headers: string[]): number {
  return headers.findIndex((h) => h.trim().toLowerCase() === "paid");
}

/**
 * Season tabs to hide: the season is over, the tab has a Paid column, and
 * every row with a dance in it says Paid, Settled or Free. `done` are tabs already hidden once,
 * so one shown again by hand isn't hidden again.
 */
export function tabsToHide(tabs: BookingTab[], today: string, done: string[] = []): string[] {
  const out: string[] = [];
  for (const tab of tabs) {
    if (done.includes(tab.tab)) continue;
    const season = seasonOfTab(tab.tab);
    if (!season || seasonEnd(season) >= today) continue;
    const header = tab.rows[0] ?? [];
    const cols = findColumns(header);
    const paid = paidColumn(header);
    if (!cols || paid < 0) continue;
    const bookings = tab.rows.slice(1).filter((r) => String(r[cols.dance] ?? "").trim());
    if (bookings.every((r) => SORTED.includes(String(r[paid] ?? "").trim().toLowerCase()))) out.push(tab.tab);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* The Paid column for the bot's own dances                                    */
/* -------------------------------------------------------------------------- */

export type PaidStatus = "Covered" | "Short" | "Settled";
/** Words only the bot writes. A cell holding one may be the bot's; Apps Script checks its note before changing it. */
export const BOT_STATUSES: PaidStatus[] = ["Covered", "Short", "Settled"];
/** The note the bot leaves on a Paid cell it filled. A cell whose note doesn't match its value was changed by hand. */
export const STATUS_NOTE = "Set by RISK Bot: ";

export interface MoneyFacts {
  /** What the deposits confirmed so far add up to, in cents (credit used counts). */
  inCents: number;
  /** What the studios booked so far cost, in cents. */
  costCents: number;
  /** The dance is finished, the money table was sent, and every refund or credit is done. */
  settled: boolean;
}

export function paidStatus(m: MoneyFacts): PaidStatus {
  if (m.settled) return "Settled";
  return m.inCents >= m.costCents ? "Covered" : "Short";
}

/**
 * A bot dance, for matching booking rows to it. Every dance counts for the
 * matching, even one that gets no status (test, cancelled, no deposit), so
 * its rows aren't handed to another dance of the same name.
 */
export interface DanceSpan {
  name: string;
  startsOn: string;
  /** Rows after this day aren't its (a few days after it finished). */
  until?: string;
}

export interface DanceStatus extends DanceSpan {
  /** Absent: the dance's rows are left to Alina. */
  status?: PaidStatus;
}

/** One Paid cell to fill. dance/date are the cells' text, which Apps Script checks are still in that row. */
export interface StatusWrite {
  tab: string;
  row: number;
  dance: string;
  date: string;
  status: PaidStatus;
}

/** A finished dance still owns rows logged up to this many days after it finished. */
export const FINISHED_GRACE_DAYS = 7;

function addDaysIso(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Which of the dances with a row's name it belongs to: the one that started
 * most recently (counting from 30 days before it starts, as for the
 * calendar), as long as the row isn't after that dance finished. Two dances
 * starting the same day: nobody's, so nothing is guessed.
 */
export function ownerOf<D extends DanceSpan>(sameName: D[], date: string): D | null {
  const open = sameName.filter((d) => addDaysIso(d.startsOn, -30) <= date);
  if (!open.length) return null;
  const latest = open.reduce((a, b) => (b.startsOn > a.startsOn ? b : a));
  if (open.filter((d) => d.startsOn === latest.startsOn).length > 1) return null;
  if (latest.until && date > latest.until) return null;
  return latest;
}

/** The dances grouped by name as the sheet matches them. */
export function byName<D extends DanceSpan>(dances: D[]): Map<string, D[]> {
  const out = new Map<string, D[]>();
  for (const d of dances) out.set(danceKey(d.name), [...(out.get(danceKey(d.name)) ?? []), d]);
  return out;
}

/** A dance's rows, by the same rule as the Paid column (ownerOf). */
export function rowsOf<R extends { dance: string; date: string }>(dance: DanceSpan, all: DanceSpan[], rows: R[]): R[] {
  const same = byName(all).get(danceKey(dance.name)) ?? [];
  return rows.filter((r) => danceKey(r.dance) === danceKey(dance.name) && ownerOf(same, r.date) === dance);
}

/**
 * The Paid cells to fill: rows of the bot's dances whose Paid cell is empty
 * or holds one of the bot's own words, and says something else. A row no
 * single dance owns is left alone, and so is anything with Paid, Requested,
 * N/A, Free or another hand-set value.
 */
export function statusWrites(tabs: BookingTab[], dances: DanceStatus[], today: Date): StatusWrite[] {
  const groups = byName(dances);
  const bot = BOT_STATUSES.map((s) => s.toLowerCase());
  const out: StatusWrite[] = [];
  for (const tab of tabs) {
    const header = tab.rows[0] ?? [];
    const cols = findColumns(header);
    const paid = paidColumn(header);
    if (!cols || paid < 0) continue;
    const tabYears = (tab.tab.match(/\b20\d\d\b/g) ?? []).map(Number);
    tab.rows.slice(1).forEach((cells, i) => {
      const dance = String(cells[cols.dance] ?? "").trim();
      if (!dance) return;
      const candidates = groups.get(danceKey(dance));
      if (!candidates) return;
      const dateText = String(cells[cols.date] ?? "").trim();
      const date = readBookingDate(dateText, today, tabYears);
      if (!date) return;
      const status = ownerOf(candidates, date)?.status;
      if (!status) return;
      const now = String(cells[paid] ?? "").trim();
      if (now && !bot.includes(now.toLowerCase())) return;
      if (now === status) return;
      out.push({ tab: tab.tab, row: i + 2, dance, date: dateText, status });
    });
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Dance Loft check-in                                                         */
/* -------------------------------------------------------------------------- */

export const CHECKIN_DAYS_AHEAD = 3;
export const DANCE_LOFT_CHECKIN_URL = "https://app.amilia.com/store/en/danceloft14/shop/programs/135968";

/** Dance Loft rows say "DL - Studio 3" in Studio & Room. */
export function isDanceLoft(studio: string): boolean {
  return venue(studio).venue === "Dance Loft";
}

/** "Sat Jan 17 2-4:30pm": the rehearsal's day and time, without the studio. */
export function checkinWhen(r: Pick<Rehearsal, "date" | "start" | "end" | "studio" | "filming">): string {
  const plain = { date: r.date, start: r.start, end: r.end, studio: r.studio };
  return rehearsalLabel(plain).slice(0, -(placeLabel(r.studio).length + 1));
}

/**
 * The dance's first Dance Loft rehearsal, if the DM for it is due today: it's
 * at most 3 days away and not past. Once per dance, so the caller remembers
 * it was sent. A rehearsal booked less than 3 days out still gets it, as long
 * as it hasn't happened.
 */
export function checkinDue<R extends { date: string; studio: string; start: string }>(rehearsals: R[], today: string): R | null {
  const dl = rehearsals.filter((r) => isDanceLoft(r.studio)).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  const first = dl[0];
  if (!first || first.date < today) return null;
  const until = new Date(`${today}T12:00:00Z`);
  until.setUTCDate(until.getUTCDate() + CHECKIN_DAYS_AHEAD);
  return first.date <= until.toISOString().slice(0, 10) ? first : null;
}

/** The DM to the leaders: a line for them, then the message to paste to dancers (from the studio booking doc). */
export function checkinText(danceName: string, when: string, filming = false): string {
  return [
    `Your **${danceName}** ${filming ? "filming" : "practice"} on ${when} is at Dance Loft. Every dancer has to check in there, so here's a message to paste in your dance channel:`,
    "",
    "```",
    `Our ${filming ? "filming" : "practice"} on ${when} is at Dance Loft on 14, 4618 14th Street NW (Loft Level), DC. No parking lot, so please carpool.`,
    "",
    "Before you come, please check in so you're not stuck at the door:",
    "1. Make a free Amilia account (it's the studio's booking site).",
    `2. Open this check-in link and sign the safety waiver: ${DANCE_LOFT_CHECKIN_URL}`,
    "It looks like a purchase, but it's $0.00.",
    "",
    "If you skip it, you can scan the QR code at the studio instead. It just takes longer.",
    "```",
  ].join("\n");
}
