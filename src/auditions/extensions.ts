/**
 * Asking for more time, shared by trainee auditions and Diamonds.
 *
 * The two flows grew their own copies of this, and the copies drifted: trainee
 * grants added to the deadline while Diamonds' replaced it (so a second grant
 * could move a window's close *earlier*), and both left a request open after
 * the video was in, where granting it moved a deadline nobody was working to.
 * The rules live here once now. What each flow says, and where it posts, stays
 * with that flow — this is only the part they must agree on.
 *
 *   valid ask     a whole number of days in range, and a reason
 *   still open    unanswered, not closed, and the audition still waiting on a
 *                 video — otherwise there's nothing left to extend
 *   a grant       adds to the deadline as it stands, and is refused if even
 *                 then it would already have passed: closed means closed
 *   an answer     a denial carries a reason, because "no" with none just
 *                 invites asking again
 */

/** What both flows store about a request. Each adds its own fields beside these. */
export interface TimeAsk {
  days: number;
  reason: string;
  at: string;
  /** Absent while nobody has answered. */
  granted?: boolean;
  by?: string;
  answeredAt?: string;
  /** Why it was refused. Required on a denial. */
  note?: string;
  /** Closed without an answer, because there was nothing left to extend. */
  voidedAt?: string;
}

const DAY = 24 * 60 * 60 * 1000;

/** Why an ask can't be made, or nothing if it can. */
export function askRefusal(days: number, reason: string, maxDays: number): string | undefined {
  if (!Number.isInteger(days) || days < 1 || days > maxDays) {
    return `Ask for between 1 and ${maxDays} days.`;
  }
  if (!reason.trim()) return "Say what's happened, so whoever answers knows what they're answering.";
  return undefined;
}

/**
 * An ask still waiting on an answer.
 *
 * `waiting` is the flow's own answer to "is this audition still waiting on a
 * video?" — the part each flow knows and this doesn't. Once it isn't, the ask
 * is closed whether or not anyone answered it.
 */
export function askOpen(ask: TimeAsk | undefined, waiting: boolean): boolean {
  return !!ask && ask.granted === undefined && !ask.voidedAt && waiting;
}

/**
 * The deadline after granting `days` more, from the deadline as it stands.
 *
 * Added, never replaced: a second grant extends the first. Refused when even
 * the extended deadline has already gone, because a grant that lands after the
 * window shut would hand back a window that's already over.
 */
export function extendDeadline(
  current: string,
  days: number,
  now: Date,
): { ok: true; deadline: string } | { ok: false; reason: string } {
  if (!Number.isFinite(days) || days <= 0) return { ok: false, reason: "Days has to be a positive number." };
  const deadline = new Date(new Date(current).getTime() + days * DAY).toISOString();
  if (new Date(deadline).getTime() <= now.getTime()) {
    return {
      ok: false,
      reason: `Even with ${days} more day${days === 1 ? "" : "s"} the deadline would already have passed, so there's nothing left to extend.`,
    };
  }
  return { ok: true, deadline };
}

/** Why an answer can't be recorded, or nothing if it can. */
export function answerRefusal(granted: boolean, note: string): string | undefined {
  return !granted && !note.trim() ? "A denial needs a reason — they're told what you write." : undefined;
}

/** The ask as it reads once answered. */
export function answered<T extends TimeAsk>(
  ask: T,
  granted: boolean,
  by: string,
  now: Date,
  note = "",
): T {
  return {
    ...ask,
    granted,
    by,
    answeredAt: now.toISOString(),
    ...(note.trim() ? { note: note.trim() } : {}),
  };
}

/** The ask as it reads once closed without an answer. */
export function voided<T extends TimeAsk>(ask: T, now: Date): T {
  return { ...ask, voidedAt: now.toISOString() };
}
