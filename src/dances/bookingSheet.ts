/**
 * The booking sheet looking after itself. Pure. The flow is bookingSheetFlow.ts.
 *
 * Agreed with Alina (2026-12-22, "Plan: a booking sheet that looks after
 * itself" in the studio booking doc):
 *
 * - Seasons are January to June and July to December. A week before a season
 *   starts, a tab for it is made by copying the newest season tab with every
 *   typed value cleared (formulas, dropdowns and colours kept).
 * - The Paid column (Paid / Requested / N/A) stays Alina's, set by hand. The
 *   bot never writes it: dances on the new deposit method are tracked
 *   differently (still being drafted).
 * - A season tab is hidden once its season is over and every booking in it
 *   says Paid (or Settled, the value planned for the bot's own dances). Hidden, never deleted; a tab someone shows again stays shown.
 *
 * The bot reads every tab with a Dance and a Date column, hidden or not, and
 * the year in a tab's name tells it which year "Sunday, 1/10" means. The new
 * tab's name has its year in it for that reason.
 */
import { findColumns, type BookingTab } from "./bookings";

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
  return { year: years[0], half: first ? 1 : 2 };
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
  const newest = [...seasons].sort((a, b) => order(b.season) - order(a.season))[0];
  const now = seasonOn(today);
  const next = nextSeason(now);
  const wanted = [now, ...(today >= addDays(seasonStart(next), -NEW_TAB_DAYS_AHEAD) ? [next] : [])];
  return wanted
    .filter((s) => !seasons.some((t) => same(t.season, s)) && !tabs.includes(seasonTabName(s)))
    .map((s) => ({ name: seasonTabName(s), copyFrom: newest.tab }));
}

/** Paid column values that mean a booking is sorted. */
const SORTED = ["paid", "settled"];

/** The Paid column: "Paid" as its header (any case, spaces around ignored). */
export function paidColumn(headers: string[]): number {
  return headers.findIndex((h) => h.trim().toLowerCase() === "paid");
}

/**
 * Season tabs to hide: the season is over, the tab has a Paid column, and
 * every row with a dance in it says Paid or Settled. `done` are tabs already hidden once,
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

/** The post in #dance-leader-resources when a new season tab is ready. */
export function newTabLine(names: string[], sheetUrl: string): string {
  const tabs = names.map((n) => `**${n}**`).join(" and ");
  return `New booking tab ready in the [booking sheet](${sheetUrl}): ${tabs}. Log this season's studio bookings there.`;
}
