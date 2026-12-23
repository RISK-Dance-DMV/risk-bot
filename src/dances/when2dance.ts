/**
 * Dance leader tools, build step 5: the automatic when2dance check. Pure.
 *
 * when2dance (RISK Schedules) has one tab per person. Each tab has one column
 * per day, headed "Sun 3/21" on row 2 (no year), and one row per half hour.
 * People colour in the times they're free.
 *
 * Old highlights don't count. When a dance is posted, the bot notes what each
 * tab looks like for the dance's dates (the "baseline"). A dancer's box ticks
 * by itself once something in those dates changes on their tab. Someone whose
 * tab is already right presses "My when2dance is already up to date".
 * With flag dance_w2d_any_highlight on, any highlight in the dance's dates
 * ticks it instead, old or new (colours carried over by a month roll-over
 * too), and that button isn't shown.
 *
 * Each dancer tells the bot which tab is theirs once (the bot guesses from
 * their name, and they confirm or pick another); it's kept for every dance.
 */
import { looseKey } from "../names";
import { ComponentType } from "../discord/types";

/** One tab as Apps Script read it: for each wanted date found on it, its column and the coloured rows. */
export interface TabRead {
  tab: string;
  /** "3/21" → where it is and which rows are coloured ("4,5,6", or "" for none). */
  days: Record<string, { c: number; r: string }>;
}

/** What a tab looked like for one dance's dates, when the bot first saw it. */
export interface Baseline {
  at: string;
  days: Record<string, { c: number; r: string }>;
  /**
   * A tab made after the dance was posted: it has no old highlights, so
   * anything coloured in the dance's dates counts.
   */
  blank?: boolean;
}

/** The longest a dance's date range can be for the check: past this, only the first days are watched. */
export const MAX_DAYS = 120;

/** "2027-03-21" → "3/21", as row 2 of a tab writes it. */
export function dayLabel(iso: string): string {
  const [, m, d] = iso.split("-");
  return `${Number(m)}/${Number(d)}`;
}

/** Every date from startsOn to endsOn, as "M/D", at most MAX_DAYS. */
export function rangeLabels(startsOn: string, endsOn: string): string[] {
  const out: string[] = [];
  const d = new Date(`${startsOn}T12:00:00Z`);
  const end = new Date(`${endsOn}T12:00:00Z`);
  if (Number.isNaN(d.getTime()) || Number.isNaN(end.getTime())) return out;
  while (d <= end && out.length < MAX_DAYS) {
    out.push(dayLabel(d.toISOString().slice(0, 10)));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** The baseline for one dance: only its own dates. */
export function baselineFrom(read: TabRead, labels: string[], now: Date): Baseline {
  const days: Baseline["days"] = {};
  for (const l of labels) if (read.days[l]) days[l] = read.days[l]!;
  return { at: now.toISOString(), days };
}

/**
 * What changed on a tab since the baseline, for one dance's dates:
 * - "moved": a date sits in a different column than before. That's the sheet
 *   rolling over to a new month, not the dancer, so the bot starts again from
 *   what's there now instead of ticking.
 * - "changed": the coloured times on one of the dates differ.
 * - "grew": nothing changed, but dates have appeared on the tab that weren't
 *   there before (a new month). They're added to the baseline as they are,
 *   so a template's shading or colours carried over by the roll-over don't
 *   count; colouring them in afterwards does.
 * - "same": nothing to do.
 *
 * Dates not on the tab now (already scrolled off) are skipped. On a blank
 * baseline (a tab made after the dance was posted) every date counts from
 * nothing coloured.
 */
export function compare(base: Baseline, read: TabRead, labels: string[]): "same" | "changed" | "moved" | "grew" {
  let changed = false;
  let grew = false;
  for (const l of labels) {
    const now = read.days[l];
    if (!now) continue;
    const before = base.days[l];
    if (before && before.c !== now.c) return "moved";
    if (before) {
      if (before.r !== now.r) changed = true;
    } else if (base.blank) {
      if (now.r !== "") changed = true;
    } else {
      grew = true;
    }
  }
  return changed ? "changed" : grew ? "grew" : "same";
}

/** Anything highlighted on the tab in the dance's dates, however long it's been there. */
export function anyHighlighted(read: TabRead, labels: string[]): boolean {
  return labels.some((l) => !!read.days[l]?.r);
}

/** The baseline with the dates that have just appeared on the tab added, as they are. */
export function withNewDates(base: Baseline, read: TabRead, labels: string[]): Baseline {
  const days = { ...base.days };
  for (const l of labels) if (!days[l] && read.days[l]) days[l] = read.days[l]!;
  return { ...base, days };
}

/* -------------------------------------------------------------------------- */
/* Which tab is theirs                                                         */
/* -------------------------------------------------------------------------- */

const norm = looseKey;

/**
 * The bot's guess at someone's tab from their server name: the whole name, or
 * its first word, matching a tab. Null when nothing (or more than one) fits.
 */
export function guessTab(name: string, tabs: string[]): string | null {
  const whole = norm(name);
  const first = norm(name.trim().split(/\s+/)[0] ?? "");
  if (!whole) return null;
  const exact = tabs.filter((t) => norm(t) === whole);
  if (exact.length === 1) return exact[0]!;
  const byFirst = tabs.filter((t) => first && norm(t) === first);
  if (byFirst.length === 1) return byFirst[0]!;
  // "Mimi Glass" ↔ tab "Mimi G", "Ashna" ↔ "Ashna P."
  const starts = tabs.filter((t) => {
    const n = norm(t);
    // The tab is their first name plus part of the rest ("Mimi G"), or their first name plus more ("Ashna P.").
    return first.length >= 3 && (n.startsWith(first) || (n.length > first.length && whole.startsWith(n)));
  });
  return starts.length === 1 ? starts[0]! : null;
}

/** Discord allows 25 options a dropdown; four dropdowns fit beside the row of buttons. */
export const TABS_PER_MENU = 25;
export const TAB_MENUS_MAX = 4;

/** The tabs split into dropdowns, A to Z, each with a placeholder naming its range. */
export function tabMenus(tabs: string[], customId: (i: number) => string, current?: string | null): unknown[] {
  const sorted = [...tabs].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  const pages: string[][] = [];
  for (let i = 0; i < sorted.length && pages.length < TAB_MENUS_MAX; i += TABS_PER_MENU) pages.push(sorted.slice(i, i + TABS_PER_MENU));
  return pages.map((page, i) => ({
    type: ComponentType.ACTION_ROW,
    components: [
      {
        type: ComponentType.STRING_SELECT,
        custom_id: customId(i),
        placeholder:
          pages.length > 1 ? `Pick your tab (${page[0]!.slice(0, 20)} to ${page[page.length - 1]!.slice(0, 20)})` : "Pick your when2dance tab",
        min_values: 1,
        max_values: 1,
        options: page.map((t) => ({ label: t.slice(0, 100), value: t.slice(0, 100), ...(t === current ? { default: true } : {}) })),
      },
    ],
  }));
}

/** What the sign-up view needs from step 5. Absent while it's off. */
export interface When2danceView {
  /** Their saved tab, or null if they haven't said. */
  tab: string | null;
  /** Every person's tab, as last read. Empty if the bot hasn't read the sheet yet. */
  tabs: string[];
  /** The bot's guess, when they haven't said. */
  guess: string | null;
  /** True after "Not my tab": show the dropdowns even though a tab is saved. */
  choosing?: boolean;
  /** Their saved tab, when it's no longer on the sheet (renamed or deleted): they pick again. */
  lost?: string;
  /** Any highlight in the dance's dates ticks it (flag dance_w2d_any_highlight): no "already up to date" button. */
  anyHighlight?: boolean;
}
