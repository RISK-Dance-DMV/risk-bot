/**
 * The activity clock, part 9c: removal. Pure.
 *
 * Alina's answers (Dec 22):
 *   - "Removed" is a kick from the dance server only (they stay in the
 *     community server), and the Member Directory status says so.
 *   - Nobody gets a message when it happens: the 8-month last reminder
 *     already gave the date.
 *   - Clubs: every unexcused missed cycle ever counts (no reset). Two is fine;
 *     at three they get the Inactive role and a ping with their removal date,
 *     and go on the directors' list like everyone else.
 *
 * Two ways onto the list:
 *   months   the deadline from 9b: the 1st of the month they reach removal_months
 *   cycles   3+ unexcused misses: the 1st of next month, or the one after if
 *            that's less than two weeks away (so the ping gives fair notice)
 *
 * Three days before the date, directors get the list with Stop and Pause.
 * Stop keeps someone until next month's list (months), or until they miss
 * another cycle (cycles: the count never resets, so otherwise they'd be
 * listed every month). On the date, everyone listed and not stopped is
 * removed, but never sooner than three days after the list went up.
 */
import type { ClockLine, Month } from "./clock";
import { addMonths, deadlineFor } from "./steps";

/** Unexcused misses that start removal (Alina: two is fine, three isn't). */
export const MISSES_TO_REMOVE = 3;
/** The list goes up this many days before the date, and removal waits at least this long after it. */
export const LIST_DAYS_BEFORE = 3;
/** A cycles removal date is at least this many days after the ping. */
const MIN_NOTICE_DAYS = 14;

export type Day = string; // YYYY-MM-DD, New York

export interface Stop {
  /** Months: the round (last-active month) and the date they were stopped for. */
  last?: Month;
  on?: Month;
  /** Cycles: the unexcused count when stopped; holds until it goes up. */
  misses?: number;
  by: string;
  at: string;
}

/** A Club flagged for 3+ misses: role and ping first, then the list. */
export interface CycleFlag {
  misses: number;
  /** The 1st of this month is their removal date: set when the ping goes out, so the notice is real. */
  on?: Month;
  flaggedAt: string;
  pingedAt?: string;
  /** The bot gave them the Inactive role (so it may take it off again). */
  roleGiven?: boolean;
}

export interface Candidate {
  userId: string;
  name: string;
  why: "months" | "cycles";
  /** The 1st of this month is when they're removed. */
  on: Month;
  months: number | null;
  misses?: number;
}

export const dayOf = (m: Month): Day => `${m}-01`;

export function addDays(day: Day, n: number): Day {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** When a Club flagged today is removed: the next 1st, or the one after if the next is under two weeks away. */
export function cyclesRemovalMonth(today: Day): Month {
  const next = addMonths(today.slice(0, 7), 1);
  return addDays(today, MIN_NOTICE_DAYS) > dayOf(next) ? addMonths(next, 1) : next;
}

/** Whether a stop still holds someone back. */
export function stopHolds(stop: Stop | undefined, c: { why: Candidate["why"]; last?: Month; on: Month; misses?: number }): boolean {
  if (!stop) return false;
  if (c.why === "cycles") return stop.misses !== undefined && (c.misses ?? 0) <= stop.misses;
  // Months: a stop for this round keeps them until the month after the date they were stopped for.
  return stop.last !== undefined && stop.last === c.last && stop.on !== undefined && c.on <= stop.on;
}

/**
 * Who's heading for removal, and when. `misses` is each Club's unexcused count;
 * `flags` the Clubs already flagged (only flagged and pinged ones are listed).
 */
export function removalCandidates(
  lines: ClockLine[],
  month: Month,
  removalAt: number,
  stops: Record<string, Stop>,
  flags: Record<string, CycleFlag>,
): Candidate[] {
  const out: Candidate[] = [];
  for (const l of lines) {
    if (l.holding) continue;
    const found: Candidate[] = [];
    if (l.months !== null && l.months >= removalAt - 1) {
      const last = addMonths(month, -l.months);
      let on = deadlineFor(last, removalAt);
      const stop = stops[l.userId];
      // Stopped: next month's list, and the one after, until active again or not stopped.
      while (stopHolds(stop, { why: "months", last, on })) on = addMonths(on, 1);
      found.push({ userId: l.userId, name: l.name, why: "months", on, months: l.months });
    }
    const flag = flags[l.userId];
    if (flag?.pingedAt && flag.on && !stopHolds(stops[l.userId], { why: "cycles", on: flag.on, misses: flag.misses })) {
      found.push({ userId: l.userId, name: l.name, why: "cycles", on: flag.on, months: l.months, misses: flag.misses });
    }
    // The earlier date wins when both apply.
    const first = found.sort((a, b) => a.on.localeCompare(b.on))[0];
    if (first) out.push(first);
  }
  return out.sort((a, b) => a.on.localeCompare(b.on) || a.name.localeCompare(b.name));
}

/** The removal day: the 1st of `on`, but never sooner than three days after the list went up. */
export function removalDay(on: Month, listedOn: Day | null): Day {
  const first = dayOf(on);
  if (!listedOn) return first;
  const earliest = addDays(listedOn, LIST_DAYS_BEFORE);
  return earliest > first ? earliest : first;
}

const label = (day: Day) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
export { label as dayLabelLong };

/** The directors' list, three days before. */
export function removalListText(cs: Candidate[], listedOn: Day): string {
  const lines = cs.map((c) => {
    const why = c.why === "cycles" ? `${c.misses} unexcused missed cycles` : `${c.months} months since their last activity`;
    return `<@${c.userId}>: ${why}. Removed on **${label(removalDay(c.on, listedOn))}**.`;
  });
  return [
    "**Removal from the dance server: last chance to stop it.**",
    ...lines,
    "",
    "Removal is a kick from the dance server only (they stay in the community server), and the Member Directory status becomes \"Inactive (removed from dance server)\". Nobody is messaged.",
    "**Stop** keeps someone for now: until next month's list, or for Clubs until they miss another cycle. **Pause** sets them to Paused in the Directory and keeps them. Someone on the list for months drops off by themselves if they become active; a Club on it for missed cycles stays on it until stopped.",
  ].join("\n");
}

/** The note to directors when Clubs reach three misses: they'll see it before the ping goes out. */
export function cyclesFlagText(flagged: { userId: string; misses: number }[], pingOn: Day): string {
  return [
    `**Clubs with ${MISSES_TO_REMOVE} or more unexcused missed cycles.** On **${label(pingOn)}** they get the Inactive role and a ping with their removal date: **${label(dayOf(cyclesRemovalMonth(pingOn)))}** (at least two weeks' notice). Press **Stop** if a miss should have been excused (fix it with \`/coach edit\`), or to keep them for now.`,
    ...flagged.map((f) => `<@${f.userId}>: ${f.misses} unexcused misses.`),
  ].join("\n");
}

/** The ping in #inactive-members for Clubs at three misses. */
export function cyclesPingText(on: Month, pings: string, misses = MISSES_TO_REMOVE): string {
  return `Hi ${pings}! You've missed ${misses} trainee cycles without an excuse, so you'll be removed from the RISK dance server on **${label(dayOf(on))}**. If something isn't right, or you'd like to talk it over, reach out to a director before then.`;
}
