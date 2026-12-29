/**
 * Keeping the Diamonds role until the end of a set (flag `diamonds_set_hold`).
 *
 * When a membership runs out — the date passes, or a re-audition ends without a
 * pass — somebody cast in a Diamonds set that is still running keeps the role
 * until the last such set is finished, cancelled, or they're taken out of it.
 * Then the role comes off the next morning with the usual messages, unless
 * they've passed by then.
 *
 * Pure rules; the sweep in `flow.ts` does the reading and writing.
 *
 *   counts from      Create dance role (the cast is final), not sign-up
 *   several sets     held until the last one ends
 *   test sets        never hold anything
 *   while held       no new Diamonds-only sign-ups (a director can add them)
 *   90 days held     directors are told once; nothing comes off by itself
 */
import type { DanceRecord } from "../dances/dance";
import type { CastRecord } from "../dances/lock";

/** Days held before the directors are told the set is still open. */
export const SET_HOLD_FLAG_DAYS = 90;

export interface HeldSet {
  id: string;
  name: string;
}

/** What the record keeps while the role is held for a set. */
export interface SetHold {
  /** When the hold started: the morning the membership would have come off. */
  at: string;
  /** The sets it was held for when it started, by name, for the messages. */
  sets: string[];
  /** When directors were told it had been held for `SET_HOLD_FLAG_DAYS`. */
  flaggedAt?: string;
}

/** The running Diamonds sets this dancer is in the final cast of. */
export function setsHolding(
  sets: readonly { dance: DanceRecord; cast: CastRecord | null }[],
  discordId: string,
): HeldSet[] {
  return sets
    .filter(
      ({ dance, cast }) =>
        !!dance.diamonds &&
        !dance.test &&
        !!cast?.locked &&
        !cast.finished &&
        !cast.cancelled &&
        cast.final.includes(discordId),
    )
    .map(({ dance }) => ({ id: dance.id, name: dance.name }));
}

/** Whether today is the day to tell directors a hold has run long. */
export function holdRunningLong(hold: SetHold, now: Date): boolean {
  if (hold.flaggedAt) return false;
  const days = (now.getTime() - new Date(hold.at).getTime()) / (24 * 60 * 60 * 1000);
  return days >= SET_HOLD_FLAG_DAYS;
}

const listNames = (names: readonly string[]): string => {
  const bold = names.map((name) => `**${name}**`);
  if (bold.length <= 1) return bold[0] ?? "a Diamonds set";
  return `${bold.slice(0, -1).join(", ")} and ${bold.at(-1)}`;
};

/** The day the hold starts: one DM, one line for directors. */
export function holdStartMessages(
  discordId: string,
  ranTo: number,
  names: readonly string[],
): { dancer: string; directors: string } {
  const sets = listNames(names);
  const one = names.length <= 1;
  return {
    dancer:
      `**Your Diamonds membership ran to <t:${ranTo}:D>.**\n\n` +
      `You're cast in ${sets}, so you keep the Diamonds role until ${one ? "it's" : "they're"} ` +
      `finished. After that it comes off, unless you've passed a re-audition by then.\n\n` +
      `Until then you can't sign up for new Diamonds-only sets. Any questions, just ask a director.`,
    directors:
      `💎 **<@${discordId}>'s membership ran out <t:${ranTo}:D>**, but they're cast in ${sets}, ` +
      `so they keep the Diamonds role until ${one ? "it's" : "they're"} finished.`,
  };
}

/** Once, after `SET_HOLD_FLAG_DAYS`: the set may simply never have been finished. */
export function holdLongMessage(discordId: string, names: readonly string[]): string {
  return (
    `💎 **<@${discordId}> has kept the Diamonds role for ${SET_HOLD_FLAG_DAYS} days** past ` +
    `their membership, because ${listNames(names)} isn't finished yet. Nothing changes by ` +
    `itself. If the set is over, finish it (the final check, then **Finish dance**) or ` +
    `**Cancel** it; to end it for them only, take them out of its **Final dancers**. ` +
    `Either way the role comes off the next morning.`
  );
}

/**
 * Whether the record is held for a set *now*: a hold, on a membership that has
 * actually run out. A pass moves the date on and a lapse marks it, so a hold
 * left behind by a race with either reads as not held.
 */
export function heldForSetOnly(
  record: { setHold?: SetHold; enforcedAt?: string; lapsedAt?: string } | null | undefined,
  now: Date,
): boolean {
  if (!record?.setHold || !record.enforcedAt || record.lapsedAt) return false;
  return new Date(record.enforcedAt).getTime() <= now.getTime();
}

/** Said to a held dancer who presses Sign up on a Diamonds-only set. */
export const HELD_SIGNUP_REFUSAL =
  "Your Diamonds membership has run out, and you're keeping the role only until your " +
  "current set is finished, so you can't sign up for new Diamonds-only sets. If you think " +
  "you should be in this one, ask a director to add you.";
