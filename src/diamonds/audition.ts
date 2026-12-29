/**
 * Diamonds comp auditions. Pure.
 *
 * Diamonds is the competition unit. `src/config/subunits.ts` deliberately
 * leaves it out of placement — "you can't audition into it directly ... you go
 * through a separate comp audition after" — and this is that audition. It is
 * not a rank in design doc v11; see DIAMONDS.md and DIAMONDS-RUBRIC.md for the
 * process and the bar.
 *
 * Three rounds, one submission each, and **three different kinds of judgment**:
 *
 *   0  a 1-min piece of your own choosing (new auditionees), or registration
 *      and a feedback document (returning Diamonds). Pass or fail — a call the
 *      two directors make, with the reasons written down.
 *   1  a piece assigned to you, chosen to stretch one named weakness. Judged on
 *      movement on that one thing, from a number fixed when the piece went up.
 *   2  one piece everyone learns. Judged on the four dimensions, against the
 *      absolute bar.
 *
 * Nothing carries from one round's judgment to the next. Round 0's verdict is
 * not a score and Round 1's before-number is not Round 0's — see `Ballot` and
 * `fixTarget` for why that separation is the point rather than an oversight.
 *
 * **This mirrors rank 12's clock deliberately rather than importing it.** Rank
 * 12 (`src/trainees/audition.ts`) is the trainee audition loop and its
 * request -> window -> deadline -> remind -> lapse shape is this shape. It is
 * also uncommitted work in flight, so duplicating the shape now and extracting
 * the common clock later is cheaper than refactoring underneath it. Keep the
 * names aligned so that extraction stays mechanical.
 *
 * Two things are NOT shared, and shouldn't be:
 *   - The record. Rank 12 carries `song`/`songLink`/`proposalStatus` because
 *     the *trainee proposes*. Here the piece is assigned, so the direction
 *     reverses and half those fields would be permanently undefined.
 *   - The target set. `isAuditionTarget("Diamonds")` is false and stays false.
 */

/**
 * The four dimensions, in the order the scoring deck presents them.
 *
 * Order is load-bearing wherever the four are read as a list — the card, the
 * ballot, `weightedScore` — so a readout never depends on object key order.
 */
import type { SetHold } from "./setHold";
import { askOpen, type TimeAsk } from "../auditions/extensions";

export const DIMENSIONS = [
  "technicality",
  "execution",
  "performance",
  "musicality",
] as const;

export type Dimension = (typeof DIMENSIONS)[number];

export const DIMENSION_LABEL: Record<Dimension, string> = {
  technicality: "Technicality",
  execution: "Execution",
  performance: "Performance",
  musicality: "Musicality & Timing",
};

/** A score per dimension on the 0–10 ladder. */
export type Scores = Record<Dimension, number>;

/** How much each dimension counts toward the final score. */
export type Weights = Record<Dimension, number>;

/**
 * The default weighting.
 *
 * Not equal, and the ordering is a judgement about what a competition unit
 * needs most: technique is the thing that can't be faked or coached quickly,
 * and musicality counts least because it's the most improvable with time in
 * the room.
 *
 * A policy number, so it's a default here and a parameter everywhere — same
 * treatment as the bar. `weightedScore` normalises by the sum, so these can be
 * written as 0.4/0.3/0.2/0.1 or as 4/3/2/1 and mean the same thing.
 */
export const DEFAULT_WEIGHTS: Weights = {
  technicality: 0.4,
  execution: 0.3,
  performance: 0.2,
  musicality: 0.1,
};

/**
 * The ladder's own step size.
 *
 * The scoring deck's anchors sit 1.25 apart (0, 1.25, 2.5 ... 8.75, 10), so one
 * anchor is the natural unit of improvement. A constant rather than a setting
 * because it's a property of the scale, not a policy choice — the policy is how
 * many steps Round 1 requires, which is passed in.
 */
export const ANCHOR_STEP = 1.25;

export type Round = 0 | 1 | 2;
export const ROUNDS: Round[] = [0, 1, 2];

/** Which cohort someone is in. Changes Round 0 and nothing after it. */
export type Cohort = "new" | "returning";

/**
 * A granted extension. Same shape as rank 12's, including that `days` may be
 * fewer than a full window — an extension is sized to whatever went wrong, not
 * handed out as a second attempt.
 */
export interface Extension {
  days: number;
  reason: string;
  by: string;
  at: string;
}

/** The most a dancer may ask for. Beyond this is a conversation, not a form. */
export const MAX_ASK_DAYS = 21;

/**
 * A dancer's open ask for more time, and a director's answer to it.
 *
 * Separate from `Extension`, which is the grant. This is the *question*, and it
 * has to exist as its own record because the gap between asking and being
 * answered is where the dancer is waiting — the panel has to be able to say
 * "you asked, nobody's answered yet" rather than silently showing the old
 * deadline.
 *
 * **Always a round's window.** A dancer can't ask for days on the 60 — that
 * number is generous enough that running out of it is not a timing problem, and
 * an ask against it would be asking to be slower at the whole thing rather than
 * for help with the three days in front of them. The only thing that moves a
 * run is `/director diamonds add`, which restarts the clock for somebody a director has
 * decided to let back in; there is no way to request that and no command to
 * extend one.
 */
/**
 * A Diamonds request for more days. The shared rules for asking, answering
 * and closing one are in `auditions/extensions.ts`; these are the fields only
 * Diamonds needs beside them.
 */
export interface ExtensionAsk extends TimeAsk {
  /** The round whose window this is about. */
  round: Round;
  /** The message in the review channel that carries the two buttons. */
  messageId?: string;
  channelId?: string;
}

export interface RoundRecord {
  /** When the directors were told this round's window closed with nothing in. */
  lapseNotedAt?: string;
  /**
   * The piece they're to learn. Assigned by a director ahead of the round so
   * that retrieval needs nobody present — Round 1 is per-person, Round 2 is the
   * same link for everyone.
   */
  assignedPiece?: string;
  /**
   * Which part of the piece to learn — a timestamp range like "0:45–1:30", or
   * words. Shown with the piece once they start.
   */
  section?: string;
  /**
   * When it was put up. Round 1's `startableAt` counts the working gap from
   * here, so it is the piece's timestamp rather than a nicety for the card.
   */
  assignedAt?: string;
  /**
   * When the clock started — and, in a reveal-on-start round, the moment they
   * first saw the piece. One action, because two invited someone to walk away
   * holding the piece and never open a window at all.
   */
  windowOpenedAt?: string;
  extension?: Extension;
  submittedAt?: string;
  submissionUrl?: string;
  /**
   * The review card for this round's video, in #audition-review.
   *
   * Kept per round rather than per person because each submission is its own
   * thing to watch and judge — three rounds are three videos, and a card that
   * got rewritten each time would lose the two you'd want to compare.
   *
   * Stored so the card can be brought up to date as ballots land and the
   * result goes out. A card that still says "needs two ballots" a week after
   * the result was sent is worse than no card, because it is the thing people
   * are reading instead of the record.
   */
  reviewMessageId?: string;
  reviewChannelId?: string;
  /** Set once the deadline DM has gone out, so it goes out once. */
  remindedAt?: string;
  /**
   * Set once the early "your piece is waiting" heads-up has gone out.
   *
   * Separate marker from `startNudgedAt` rather than a counter, because the two
   * messages aren't the same message twice — one is an invitation and one is a
   * warning, and a field per message is the cheapest way to be sure nobody gets
   * the warning without the invitation.
   */
  startHeadsUpAt?: string;
  /** Set once the "last day to start is coming" nudge has gone out, likewise. */
  startNudgedAt?: string;
  /**
   * Set when the result has actually been sent to the dancer.
   *
   * The freeze point. Round 2's outcome is *derived* from the scores and the
   * current bar, so moving the bar re-derives everybody at once and nobody ends
   * up judged against a different number than their cohort. Once a result has
   * gone out that stops being true — you can't unsend it — so a sent result is
   * recorded rather than recomputed.
   */
  resultSentAt?: string;
  /**
   * One per director, keyed by their id. **Sealed:** nobody sees anybody
   * else's until every required ballot is in.
   *
   * The seal matters more with two directors than it would with three. With
   * three, a visible tally nudges the third; with two, the first vote
   * effectively decides the second — there is nowhere to hide and no majority
   * to join. DIAMONDS.md argues this at length and `src/trainees/review.ts`
   * already does it for trainee auditions.
   */
  ballots?: Record<string, Ballot>;
  /**
   * Round 1 only: the directors moving someone on to Round 2 although they
   * missed the standard. Tied to the score it was decided on — if anyone
   * rescores, it no longer applies and the round reads as missed again, so it
   * can't quietly carry over to numbers nobody looked at.
   */
  passAnyway?: { by: string; at: string; after: number };
  /**
   * Round 0 only: each director's own feedback, keyed by director. Sealed from
   * the other until both calls are in; sent to the dancer combined, in one
   * message. Older records hold a single shared `document` instead, which
   * `roundZeroDocs` reads as written by whoever wrote it.
   */
  docs?: Record<string, { content: string; strengths: string[]; growthAreas: string[]; at: string }>;
  /**
   * Round 0 only: the call recorded on a split, after the two of them talked it
   * through in the card's thread. Any new Round 0 ballot clears it.
   */
  finalCall?: { verdict: Verdict; by: string; at: string };
  /**
   * The result exactly as it went, after any edit in Review & send — so
   * `/director diamonds resend` sends what they actually got.
   */
  sentText?: string;
  /**
   * Round 2 only: exactly what this pass changed about their membership, so an
   * undo reverses that and nothing else. Kept on the round, so it's archived
   * with it. Absent on passes sent before undo existed — those can't be undone.
   */
  membershipChange?: {
    /** Did this pass set a membership date at all (directors get none)? */
    setDate: boolean;
    /** Did this send put the Diamonds role on? "unknown" if their roles couldn't be read. */
    roleAdded: boolean | "unknown";
    /** What the record said before, to put back. */
    before: { memberSince?: string; enforcedAt?: string; renewalNoticedAt?: unknown; lapsedAt?: string; setHold?: SetHold };
  };
  /**
   * One director's note on this round, keyed by their id. Rounds 1 and 2.
   *
   * Written **before or after** their ballot, whenever suits — rank 12 works
   * this way and the reason carries: the useful moment to write something down
   * is while you're watching, which is not necessarily the moment you've made
   * up your mind.
   *
   * The text stays sealed until the round settles. Same purpose as sealing the
   * ballots — nobody anchored by what was written before them — but tied to
   * settlement rather than to everyone having written, because a director
   * sitting this one out is never going to write, and holding the others' words
   * hostage to that would mean the dancer hears none of it.
   */
  feedback?: Record<string, { text: string; at: string }>;
  scoredAgainst?: { bar: number; floor: number; weights: Weights };
  /** Recorded when the round is settled for this person. */
  outcome?: RoundOutcome;
  outcomeAt?: string;
}

/**
 * How a round ended for one person.
 *
 * `practice` is its own outcome rather than a flavour of failure: the
 * announcement explicitly invites people to keep going after not advancing, so
 * "didn't advance but is still in" has to be representable.
 */
/**
 * How a round ended.
 *
 * **"practice" means nothing was decided**, which is a change: it used to mean
 * "didn't advance at Round 1, and that's the end of it, gently". That was a
 * dead end dressed as kindness — the audition was over either way, and the
 * softer word only made it harder to tell. Not advancing is now an explicit
 * `failed`, with a director's option to carry on as practice instead, and
 * "practice" is reserved for a round that was never being judged.
 */
export type RoundOutcome = "advanced" | "practice" | "passed" | "failed";

/** Round 0's ballot: a judgment, not a measurement. */
export type Verdict = "pass" | "fail";

/**
 * One director's reading of one round.
 *
 * Three rounds, three different questions, so three different fields rather
 * than one shape that two of them have to lie about:
 *
 *   0  `verdict`      — is this person worth taking into the process at all?
 *   1  `targetScore`  — where is the one named weakness now?
 *   2  `scores`       — the four dimensions, against the bar.
 *
 * **Round 0 carries no number, and nothing it produces is read later.** It used
 * to set the four-dimension baseline *and* the before-number for Round 1's
 * delta, which meant a verdict on a cover someone picked themselves became the
 * yardstick for a piece they were handed. Those two reads are not comparable,
 * and the gap between them was doing real damage: a flattering Round 0 could
 * cut someone who had genuinely improved. Round 1's before-number is now set
 * deliberately, at assignment — see `fixTarget`.
 */
export interface Ballot {
  verdict?: Verdict;
  scores?: Scores;
  targetScore?: number;
  at: string;
}

/**
 * The written feedback on someone's Round 0, and the thing that opens Round 1.
 *
 * It carries the verdict out with it. Round 0 ends in a pass or a fail, and
 * sending those as two messages would mean someone reads "you're through"
 * before the paragraph explaining what they're through on — or worse, reads the
 * paragraph and has to guess. One message, decision and reasons together, which
 * is also how rank 12 sends a trainee review.
 *
 * One shape for both cohorts. A newcomer's is written against the cover they
 * submitted; a returning Diamond's against their season, since they submit
 * nothing. Either way **delivering it is what opens Round 1**, which is why
 * `activeRound` keys off `deliveredAt` rather than off the submission.
 *
 * Written in one open box now. The strengths and growth lists are only on
 * feedback written before that, and nothing requires them.
 *
 * Delivered as each one is written, which under rolling rounds is the only
 * option: there's no shared date to batch them against, and the person waiting
 * is blocked until theirs arrives.
 */
export interface FeedbackDocument {
  /** The document itself — a link, or the text. */
  content: string;
  /** Only on feedback written before the one open box. */
  strengths: string[];
  /** Only on feedback written before the one open box. */
  growthAreas: string[];
  writtenBy: string;
  submittedAt: string;
  /**
   * Set when it actually reached the dancer, and what opens Round 1.
   *
   * There was briefly a `readAt` as well, on the theory that a document nobody
   * has opened has named nothing — so the round should turn on the read rather
   * than the send. True as far as it goes, and it cost a button whose only job
   * was to record intent. What replaced it is better: the message carries the
   * document *and* the start button, so the thing they press when they're ready
   * is the thing that was always going to matter.
   */
  deliveredAt?: string;
}

export interface DiamondsRecord {
  discordId: string;
  /**
   * When they joined the list. Round 1's gap counts from here.
   *
   * Optional only because a record written before this existed won't have one —
   * `startableAt` falls back to the assignment rather than doing arithmetic on
   * undefined.
   */
  registeredAt?: string;
  /** Captured on first contact — an embed title can't render a mention. */
  displayName?: string;
  cohort: Cohort;
  rounds: Partial<Record<Round, RoundRecord>>;
  /**
   * What Round 1 targets, in words — "elbows collapsing on extensions", "timing
   * drifts late in the second eight".
   *
   * Free text rather than one of the four dimensions, because the four are how
   * you *score* and this is what someone has to go and fix. "Execution" is not
   * a thing anyone can practise; "weak arms" is. The delta is measured on this
   * note, scored on the same 0–10 ladder, which is why it has to be specific
   * enough that two people watching the same video would score it the same way.
   */
  target?: string;
  /** The "before" in Round 1's delta, on the same 0–10 ladder as the after. */
  targetBefore?: number;
  /**
   * When the pair above were fixed, which is **the moment Round 1's piece went
   * up** — they are set by the same act, see `fixTarget`.
   *
   * Fixed rather than editable, and fixed at that moment specifically, because
   * the whole weight of Round 1 rests on the before-number. Set it while the
   * after-video does not yet exist and it can only be an honest read of where
   * someone is; leave it editable afterwards and it drifts toward whatever
   * justifies the outcome, which is not a thing anyone does on purpose.
   */
  targetFixedAt?: string;
  /**
   * Round 0's feedback, which is also Round 0's result — the verdict travels
   * inside it. Both cohorts get one; only newcomers submit something to earn
   * it.
   */
  document?: FeedbackDocument;
  /** When they last passed Round 2, which is when membership started. */
  memberSince?: string;

  /**
   * The Jan 1 or Jul 1 they must have re-auditioned by — see `enforcementFor`.
   *
   * Stored rather than derived, which is the one place this module breaks its
   * own rule, and deliberately: it is derived from `memberSince` *at the moment
   * of the pass*, and a date recomputed later from a `memberSince` that has
   * since moved would quietly reschedule somebody's membership. The record of
   * what they were told is the thing that has to survive, not the formula.
   */
  enforcedAt?: string;
  /**
   * Which rungs of the renewal ladder have gone out, keyed by the rung's own
   * day count — `{ "60": "2028-11-02T…" }`.
   *
   * Keyed by days rather than by position so that KV is readable when somebody
   * asks why Maya got two warnings. The trade-off: move the ladder from 60 to
   * 55 mid-term and the new rung fires for someone who already had the old one.
   * That's the right way round — a changed ladder is a deliberate act, and the
   * alternative is a rung that silently never fires.
   */
  renewalNoticedAt?: Record<string, string>;
  /**
   * Auditions already finished, oldest first. Written by `reAudition` and read
   * by nothing that decides anything.
   *
   * The live audition stays exactly where it was — `rounds`, `target`,
   * `document` — so none of the forty-odd functions in this module can tell a
   * fourth audition from a first. That is the whole point of archiving rather
   * than keeping a list of auditions: the alternative re-points every one of
   * them at `current.rounds` and buys nothing.
   */
  history?: FinishedAudition[];
  /**
   * The thread this audition's review cards live in, started on the first one.
   * Every later round's card is posted into it, so a dancer's whole audition
   * reads top to bottom in one place instead of as unrelated cards in the
   * channel. Per audition: a new one starts a new thread.
   */
  reviewThreadId?: string;
  /**
   * When membership was revoked for not re-auditioning in time.
   *
   * Set only once the role has actually come off, never before — see
   * `runDiamondsSweep`. The membership fields are cleared with it, so the record
   * says what is true now and the notice ladder has nothing left to count down
   * to; this field is what remains as the fact that it happened.
   */
  lapsedAt?: string;
  /**
   * The membership has run out but the role is kept while they're cast in a
   * running Diamonds set (`setHold.ts`, flag `diamonds_set_hold`). Cleared when
   * it comes off, on a pass, and on a grant.
   */
  setHold?: SetHold;
  /**
   * The first round that isn't judged — see `isPractice`.
   *
   * `0` is the dancer's own choice at registration; `2` is a director carrying
   * them on after a Round 1 fail. Undefined is the normal case.
   */
  practiceFrom?: Round;
  /** Directors' changes to the audition by hand, newest last: who, when, what, why. */
  changes?: { by: string; at: string; action: string; reason: string }[];
  /**
   * Days a director has added to the two-month run, one entry per grant.
   *
   * A list rather than a running total, for the same reason a round keeps its
   * own `extension`: the question asked afterwards is "who gave them another
   * fortnight, and why", and a number can't answer it. The total is derived in
   * `runEndsAt`.
   */
  runExtensions?: Extension[];
  /**
   * Their open ask for more time, or the last one answered.
   *
   * One at a time: a second ask while the first is unanswered is refused, which
   * is what stops a pending question becoming a queue of them.
   */
  request?: ExtensionAsk;
  /** Set when the run ran out with the audition unfinished. */
  expiredAt?: string;
  /** So the "your two months are nearly up" warning goes once. */
  runWarnedAt?: string;
  withdrawnAt?: string;
}

/**
 * One audition that has ended, lifted off the record whole.
 *
 * Holds the five live fields together because they belong together: Round 1's
 * target is only meaningful beside the ballots that scored it, and the Round 0
 * document is only meaningful beside the cover it was written about.
 */
/**
 * The first round that isn't being judged, or nothing.
 *
 * Two ways in, and they're the same fact from different directions. A dancer
 * can say at registration that the whole thing is practice (`0`), and a
 * director can offer it at Round 1 after a fail, which carries into Round 2
 * (`2`). Stored as the round it starts from rather than a boolean so a card can
 * say *where* it started — "practice from Round 2" and "practice throughout"
 * are different conversations.
 */
export function isPractice(record: DiamondsRecord, round: Round): boolean {
  return record.practiceFrom !== undefined && round >= record.practiceFrom;
}

/**
 * A returning Diamond's judged Round 0: feedback only, no pass or fail. They
 * always go through, once one of you has written their feedback. Votes cast
 * before this rule are ignored. Practice keeps its own rule.
 */
export function feedbackOnlyRoundZero(record: DiamondsRecord): boolean {
  return record.cohort === "returning" && !isPractice(record, 0);
}

/** Whether any part of this audition is practice. */
export function anyPractice(record: DiamondsRecord): boolean {
  return record.practiceFrom !== undefined;
}

/**
 * The instant their whole run is due by, or nothing if they have no clock.
 *
 * Counted from registration rather than from the first submission, because the
 * clock has to cover the part people actually lose time to — the stretch
 * between putting your name down and getting round to Round 0. Registering
 * again resets it, since that is a new audition.
 *
 * Nothing for a record with no `registeredAt`, which is any record written
 * before this existed: inventing a deadline for somebody who was never told
 * about one is worse than having no deadline.
 */
export function runEndsAt(
  record: DiamondsRecord,
  runDays: number,
  now: Date = new Date(),
): string | undefined {
  if (!record.registeredAt || runDays <= 0) return undefined;
  const added = (record.runExtensions ?? []).reduce((sum, one) => sum + one.days, 0);
  void now;
  return addDays(record.registeredAt, runDays + added);
}

/**
 * Whether the clock has run out on an audition that hasn't finished.
 *
 * Finished ones are excluded rather than ignored: a pass on day 59 is a pass,
 * and a record that has already ended has nothing left for a deadline to do.
 *
 * **And it stops at their last submission.** Round 2 submitted means the dancer
 * owes nothing: what's left is two directors watching a video, and a deadline
 * that can close an audition while the only outstanding work is ours would be
 * charging them six months for our turnaround. The clock measures their half of
 * the process, which is the only half they can do anything about.
 */
export function runExpired(
  record: DiamondsRecord,
  runDays: number,
  now: Date,
  /** Pass the window length so an open window can finish past the run's end. */
  windowDays?: number,
): boolean {
  if (auditionFinished(record)) return false;
  if (roundOf(record, 2).submittedAt) return false;

  // Waiting on us. While a round is in and undecided, the only outstanding work
  // is the directors' — so the run doesn't close under them. Review time still
  // counts toward the 60 days (it isn't added back). Carrying on past the end
  // after a late result is the directors' call: `/director diamonds extend` with
  // their 60 days.
  if (roundToScore(record, 1) !== undefined) return false;

  // An open window finishes, granted days included. A dancer told "granted —
  // closes on the 64th" was expired on day 60 and couldn't submit.
  if (windowDays !== undefined) {
    for (const round of [1, 2] as Round[]) {
      const entry = roundOf(record, round);
      if (!entry.windowOpenedAt || entry.submittedAt) continue;
      const closes = windowClosesAt(entry, windowDays);
      if (closes && new Date(closes).getTime() > now.getTime()) return false;
    }
  }

  const ends = runEndsAt(record, runDays, now);
  if (!ends) return false;
  return now.getTime() > new Date(ends).getTime();
}

/** Days left on the run, rounded up, or nothing if they have no clock. */
export function runDaysLeft(
  record: DiamondsRecord,
  runDays: number,
  now: Date,
): number | undefined {
  const ends = runEndsAt(record, runDays, now);
  return ends === undefined ? undefined : daysUntil(ends, now);
}

/** An ask nobody has answered yet. */
export function requestPending(record: DiamondsRecord): boolean {
  const ask = record.request;
  // Still waiting on a video for the round it's about. Read off the round as
  // well as the marker, so asks left stuck before submitting started closing
  // them are closed too.
  return askOpen(ask, !!ask && !roundOf(record, ask.round).submittedAt);
}

/**
 * The round whose window an ask would extend, if there is one.
 *
 * Derived rather than asked, because the dancer shouldn't have to name which
 * clock they mean — and because there is only one they can mean. An open window
 * is the only thing a request can move.
 *
 * Nothing when no window is open, which is the common case and a refusal rather
 * than a fallback: somebody who hasn't started has all the time they need, and
 * the honest answer to "can I have longer" before you've begun is "start when
 * you're ready".
 */
export function askableRound(
  record: DiamondsRecord,
  windowDays: number,
  now: Date,
): Round | undefined {
  const live = activeRound(record, now);
  if (!live.ok) return undefined;
  return windowState(roundOf(record, live.round), windowDays, now) === "open"
    ? live.round
    : undefined;
}

/**
 * Whether a fail at this round was one they were carried out of.
 *
 * Round 1 can fail and the audition still go on: the directors send the fail
 * *and* carry them into Round 2 as practice. Both things are true, and the
 * record keeps both — the round says `failed`, and practice starting at 2 says
 * it wasn't the end. Overwriting the fail with "practice" would have been
 * tidier and would have lost the only honest reading of what happened.
 */
export function carriedPast(record: DiamondsRecord, round: Round): boolean {
  return record.practiceFrom !== undefined && record.practiceFrom > round;
}

export interface FinishedAudition {
  rounds: Partial<Record<Round, RoundRecord>>;
  target?: string;
  targetBefore?: number;
  targetFixedAt?: string;
  document?: FeedbackDocument;
  /** When the last result went out. */
  finishedAt?: string;
  /** How it ended: the outcome of the last round to get one. */
  outcome?: RoundOutcome;
  /** Set if it ended by being dropped rather than by a result. */
  withdrawnAt?: string;
  /** Set when the audition ended by running out of time. */
  expiredAt?: string;
}

export function roundOf(record: DiamondsRecord, round: Round): RoundRecord {
  return record.rounds[round] ?? {};
}

function addDays(iso: string, days: number): string {
  return new Date(new Date(iso).getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}

/* -------------------------------------------------------------------------- */
/* The timeline                                                                */
/* -------------------------------------------------------------------------- */

/**
 * One date, not five.
 *
 * An earlier design ran the rounds as cohort-wide phases: everybody's Round 1
 * opened on one day and closed on another. That was five configured dates, and
 * it bought nothing — the audition is **pass/fail against a fixed bar**, so
 * nobody is being compared to anybody, and the only thing the phases actually
 * did was make people wait for each other.
 *
 * Then the close date went too. It was the last thing in here that applied to
 * everyone at once, and under rolling membership it had nothing left to mean:
 * people arrive and renew on their own enforcement dates, so a shared "last day
 * any window may shut" was refusing registrations and submissions on behalf of
 * a cycle that no longer exists. What's left is when the thing opened.
 *
 * Which round you're in is a fact about your record, not about today's date —
 * see `activeRound`.
 */
export interface DiamondsTimeline {
  /** When registration and Round 0 open. */
  opensAt: string;
}

export type ActiveRound = { ok: true; round: Round } | Refusal;

/**
 * Which round this person is in right now.
 *
 * Read off their own record rather than the calendar, which is what rolling
 * rounds means: you are in the round after the last one you finished, whenever
 * that happened. Derived rather than stored for the reason rank 12 derives
 * `auditionState` — a stored round number and a set of timestamps that disagree
 * is a bug you find by reading a card that says the wrong thing.
 *
 * Round 0 counts as done when **their feedback has reached them**, for both
 * cohorts. A newcomer has to submit a cover to earn that feedback and a
 * returning Diamond doesn't, but the gate is the same event either way — which
 * is what makes "Round 1 can't start until you've got your feedback" a rule
 * rather than a hope.
 */
export function activeRound(record: DiamondsRecord, now: Date): ActiveRound {
  if (record.withdrawnAt) {
    return { ok: false, reason: "You've withdrawn from this audition." };
  }

  const first = roundOf(record, 1);
  const second = roundOf(record, 2);

  // Round 2's *result* is the end of the process, and it is read before
  // everything else because it is the latest thing that happened.
  //
  // Checked on `resultSentAt` rather than on `submittedAt`, which is the bug
  // this replaces: a member who passed a year ago was still being told "waiting
  // on your result — nothing to do", because having submitted Round 2 was the
  // only thing being asked. Passing is not waiting, and it is not nothing: it
  // is the one state from which someone is free to start again.
  if (second.resultSentAt) {
    return {
      ok: false,
      reason:
        second.outcome === "passed"
          ? "You're a Diamond — this audition is finished, and you can go again " +
            "whenever you like."
          : "Your audition finished at Round 2 — your result has been sent.",
    };
  }

  // A fail ends the audition, whichever round it was. A practice round doesn't:
  // nothing was decided, so there is nothing to have ended on.
  for (const round of [1, 0] as Round[]) {
    const outcome = roundOf(record, round).outcome;
    if (outcome === "failed" && !carriedPast(record, round)) {
      return {
        ok: false,
        reason: `Your audition finished at Round ${round} — your feedback has been sent.`,
      };
    }
  }

  if (second.submittedAt) {
    return {
      ok: false,
      reason: "You're through everything. Waiting on your result — nothing to do.",
    };
  }
  if (first.submittedAt) return { ok: true, round: 2 };

  return record.document?.deliveredAt
    ? { ok: true, round: 1 }
    : { ok: true, round: 0 };
}

/**
 * Whether Round 1's one prerequisite has been met.
 *
 * **Round 1 cannot start until their feedback has reached them.** That's the
 * rule, rather than a day count. An earlier version held the window back a
 * fixed week from registration, and a countdown turns out to be arbitrary in
 * both directions: it can expire before anyone has told the dancer anything,
 * which is the one state it existed to prevent, and it also holds back someone
 * who got their feedback on day two and is ready to work.
 *
 * Keyed to the feedback because that is the thing Round 1 is a response to. The
 * round asks what someone did about a named weakness; until the weakness has
 * been named *to them*, there is nothing for the round to measure. Whatever
 * working time they then take is the stretch between the feedback arriving and
 * their pressing the button, and that is theirs to spend.
 *
 * Rounds 0 and 2 have no prerequisite beyond a piece being up. Round 0 has
 * nothing to prepare for, and Round 2 is the rubric rather than a delta —
 * there's no named thing to go away and fix.
 */
export function feedbackReady(record: DiamondsRecord, round: Round): Check {
  if (round !== 1) return { ok: true };
  if (record.document?.deliveredAt) return { ok: true };
  return {
    ok: false,
    reason:
      "Your Round 0 feedback hasn't gone out yet, and Round 1 is a response to " +
      "it — so it'll arrive together with your piece. Nothing to do yet.",
  };
}

/**
 * The same rule from a director's side, kept separate because the message is.
 *
 * Identical condition — the document having gone out — but it says "their" and
 * is read when a director is the one being refused. One function with a
 * parameter for whose fault it is would be worse than two.
 */
export function feedbackSentOut(record: DiamondsRecord, round: Round): Check {
  if (round !== 1) return { ok: true };
  if (record.document?.deliveredAt) return { ok: true };
  return {
    ok: false,
    reason: "Their feedback hasn't gone out yet, and Round 1 is a response to it.",
  };
}


/* -------------------------------------------------------------------------- */

/**
 * When a window closes, extension included.
 *
 * Undefined rather than a guess when it hasn't been opened — a deadline for a
 * window nobody started is the kind of number that ends up on a card.
 */
export function windowClosesAt(
  entry: RoundRecord,
  windowDays: number,
): string | undefined {
  if (!entry.windowOpenedAt) return undefined;
  const base = addDays(entry.windowOpenedAt, windowDays);
  return entry.extension ? addDays(base, entry.extension.days) : base;
}

/**
 * Whether a round's piece is revealed by starting the window, or published to
 * everyone on the day.
 */
export type Reveal = "on-start" | "published";

/**
 * How each round hands its piece over.
 *
 * **Round 2 is on-start even though everyone dances the same piece.** The
 * obvious objection is that it leaks — the first person to start can simply
 * tell the rest. The announcement asks them not to and stops there. The
 * response, if it ever comes to one, is `notYetStarted` plus a reassignment,
 * and that stays unpublished on purpose: spelling out who it would hit is also
 * spelling out who would be safe.
 *
 * Revealing privately earns its keep whether or not anyone leaks. Nobody gets a
 * head start on the choreography by waiting, so the window measures the same
 * task for everyone — three days with the piece, whether they start the first
 * day it's up or the last.
 *
 * Round 0 is "published" because there's nothing to reveal — they pick their
 * own piece.
 */
export const ROUND_REVEAL: Record<Round, Reveal> = {
  0: "published",
  1: "on-start",
  2: "on-start",
};

export type WindowState =
  /** No piece assigned yet — nothing anyone can do but wait on a director. */
  | "unavailable"
  /** Ready to go; they haven't started. */
  | "not-started"
  | "open"
  /** Window ran out with nothing submitted. */
  | "lapsed"
  | "submitted";

export function windowState(
  entry: RoundRecord,
  windowDays: number,
  now: Date,
): WindowState {
  if (entry.submittedAt) return "submitted";
  if (!entry.assignedPiece) return "unavailable";
  if (!entry.windowOpenedAt) return "not-started";

  const closes = windowClosesAt(entry, windowDays);
  if (closes && new Date(closes).getTime() <= now.getTime()) return "lapsed";
  return "open";
}

export type Refusal = { ok: false; reason: string };
export type Allowed = { ok: true };
export type Check = Allowed | Refusal;

/**
 * Whether a piece is assigned at all.
 *
 * Self-serve is the point, so the only refusal is "it isn't up yet", and it says
 * so plainly rather than looking like an error — the fix belongs to a director,
 * and there is nothing the auditionee can do about it.
 */
export function pieceReady(entry: RoundRecord): Check {
  if (!entry.assignedPiece) {
    return {
      ok: false,
      reason:
        "Your piece isn't up yet — it'll arrive here as soon as it is, and " +
        "there's nothing you need to do in the meantime.",
    };
  }
  return { ok: true };
}

/**
 * The piece, if this person is allowed to see it yet.
 *
 * Undefined rather than empty string so a caller can't accidentally render a
 * blank link as though a piece existed.
 */
export function visiblePiece(
  entry: RoundRecord,
  reveal: Reveal,
): string | undefined {
  if (!entry.assignedPiece) return undefined;
  if (reveal === "published") return entry.assignedPiece;
  return entry.windowOpenedAt ? entry.assignedPiece : undefined;
}

/**
 * The warning that has to appear before the button is pressed.
 *
 * Here rather than in the handler because it's the same sentence in the
 * announcement, on the button's confirmation, and in `/diamonds status` — and
 * because a reveal-on-start round where someone didn't understand the button is
 * the one failure that can't be undone.
 */
export function startWarning(reveal: Reveal, windowDays: number): string {
  return reveal === "on-start"
    ? `**Pressing this shows you the piece and starts your clock.** You then ` +
        `have ${windowDays} days to learn it, record it and submit. It can't be ` +
        `undone.`
    : `**Pressing this starts your clock.** You then have ${windowDays} days to ` +
        `record and submit. It can't be undone.`;
}

/**
 * Whether they can start their window right now.
 *
 * Every refusal names the thing they'd need to change, because this command is
 * meant to work at 2am with nobody to ask.
 */
export function canStartWindow(
  record: DiamondsRecord,
  round: Round,
  windowDays: number,
  now: Date,
): Check {
  const entry = roundOf(record, round);
  const state = windowState(entry, windowDays, now);

  if (state === "submitted") {
    return { ok: false, reason: "You've already submitted for this round." };
  }
  if (state === "unavailable") return pieceReady(entry);
  if (state === "open") {
    const closes = windowClosesAt(entry, windowDays);
    return {
      ok: false,
      // A Discord timestamp, shown in their own time zone — not the raw value.
      reason: `Your window is already open — it closes <t:${Math.floor(new Date(closes!).getTime() / 1000)}:F>. Submit before then.`,
    };
  }
  if (state === "lapsed") {
    return {
      ok: false,
      reason:
        // Said plainly, because it's final: extra time has to be asked for
        // while the window is open. This used to point at an extension that
        // couldn't be asked for once the window had shut.
        "Your window for this round has closed, so it can't be started again. " +
        "Extra time has to be asked for while a window is still open.",
    };
  }

  const feedback = feedbackReady(record, round);
  if (!feedback.ok) return feedback;

  // Nothing about the calendar. There used to be a refusal here for a window
  // that wouldn't shut before the audition closed, and with the close date gone
  // so is the only reason this could ever have been "too late": each person's
  // deadline is their own enforcement date now, which re-auditioning moves
  // forward rather than runs into.
  return { ok: true };
}

export function canSubmit(
  entry: RoundRecord,
  windowDays: number,
  now: Date,
): Check {
  const state = windowState(entry, windowDays, now);
  if (state === "open") return { ok: true };
  if (state === "submitted") {
    return { ok: false, reason: "You've already submitted for this round." };
  }
  if (state === "not-started") {
    return { ok: false, reason: "Start your window first, then submit inside it." };
  }
  if (state === "lapsed") {
    return {
      ok: false,
      reason:
        "Your window for this round has closed, so it can't be submitted to. " +
        "Extra time has to be asked for while a window is still open.",
    };
  }
  return pieceReady(entry);
}



/** The reminder goes out a day before their own window shuts, once. */
export function needsReminder(
  entry: RoundRecord,
  windowDays: number,
  now: Date,
): boolean {
  if (entry.remindedAt || entry.submittedAt || !entry.windowOpenedAt) return false;
  const closes = windowClosesAt(entry, windowDays);
  if (!closes) return false;
  const left = new Date(closes).getTime() - now.getTime();
  return left > 0 && left <= 24 * 60 * 60 * 1000;
}


/**
 * Your piece has been sitting there for a while.
 *
 * "It's been ten days" is a fact about them rather than about the calendar,
 * which is the only kind of fact worth a DM in a rolling process — and with the
 * shared close date gone it is the only nudge left that can reach someone who
 * is simply not starting.
 */
export function needsStartHeadsUp(
  record: DiamondsRecord,
  round: Round,
  headsUpDays: number,
  now: Date,
): boolean {
  const entry = roundOf(record, round);
  if (entry.windowOpenedAt || entry.submittedAt || entry.startHeadsUpAt) return false;
  if (!entry.assignedPiece) return false;

  // Counted from the assignment, which is also when the feedback went out —
  // the two are the same sitting, and Round 1's gate is the feedback.
  if (!feedbackReady(record, round).ok || !entry.assignedAt) return false;
  if (auditionFinished(record)) return false;
  // Counted from when they actually had it: a piece put up early only reaches
  // them with the previous round's result, so the later of the two — and not at
  // all before that result, or the reminder tells them they're through.
  const previous = roundOf(record, (round - 1) as Round);
  if (!previous.resultSentAt && !(round === 1 && record.document?.deliveredAt)) return false;
  const reached = [
    entry.assignedAt,
    previous.resultSentAt,
    round === 1 ? record.document?.deliveredAt : undefined,
  ]
    .filter((one): one is string => !!one)
    .sort()
    .at(-1)!;
  const waiting = now.getTime() - new Date(reached).getTime();
  return waiting >= headsUpDays * 24 * 60 * 60 * 1000;
}


/**
 * And the one for someone who registered and then never submitted Round 0.
 *
 * Counted from their registration, because there is no closing door to count
 * back from any more. It used to fire a few days before the point past which
 * three rounds no longer fit, which was the right nudge while the audition was
 * a cycle; rolling, the only honest version is "you put your name down ten days
 * ago and we've not seen anything".
 *
 * Still only newcomers. A returning Diamond owes no cover, so there is nothing
 * for them to have not sent.
 */
export function needsRound0Nudge(
  record: DiamondsRecord,
  afterDays: number,
  now: Date,
): boolean {
  if (record.withdrawnAt) return false;
  if (record.cohort === "returning") return false;
  const zero = roundOf(record, 0);
  if (zero.submittedAt || zero.startNudgedAt) return false;
  if (!record.registeredAt) return false;

  const waited = now.getTime() - new Date(record.registeredAt).getTime();
  return waited >= afterDays * 24 * 60 * 60 * 1000;
}

/* -------------------------------------------------------------------------- */
/* Scoring                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The flat average. Descriptive only — `weightedScore` is what decides.
 *
 * Kept because "what did they average" is a question people ask, and answering
 * it with a weighted number under the same name would mislead.
 */
/**
 * A score off a form, or nothing.
 *
 * Discord has no number input, so a modal ballot arrives as text and this is
 * the one place in the process where a score is a string. Everything that isn't
 * a number on the ladder comes back `undefined` rather than guessing: `"7,5"`
 * is a comma decimal, `"eight"` is a word, `"11"` is off the scale, and `""` is
 * an empty box — which matters most of all, because `Number("")` is 0 and 0 is
 * a real score. A ballot that silently became a zero is the worst failure this
 * code could have.
 */
export function parseScore(raw: string): number | undefined {
  const text = raw.trim();
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(text)) return undefined;
  const value = Number(text);
  return value >= 0 && value <= 10 ? value : undefined;
}

export function meanScore(scores: Scores): number {
  return DIMENSIONS.reduce((sum, d) => sum + scores[d], 0) / DIMENSIONS.length;
}

/**
 * The score that decides, weighted per dimension.
 *
 * Normalised by the sum of the weights rather than assuming they total 1, so a
 * weight set that doesn't add up skews nothing — it just expresses the same
 * ratios. A set summing to 0 is meaningless, so it falls back to the flat mean
 * rather than dividing by zero.
 */
export function weightedScore(scores: Scores, weights: Weights): number {
  const total = DIMENSIONS.reduce((sum, d) => sum + weights[d], 0);
  if (total <= 0) return meanScore(scores);
  return DIMENSIONS.reduce((sum, d) => sum + scores[d] * weights[d], 0) / total;
}


/** How many dimensions read as "notable" — the deck's hinge. */
export function notableCount(scores: Scores, bar: number): number {
  return DIMENSIONS.filter((d) => scores[d] >= bar).length;
}

/**
 * The deck's holistic anchor, derived from the four scores rather than judged
 * separately.
 *
 * Its top anchors literally count areas — 8.75 is "notable in multiple areas",
 * 7.5 is "a couple" — so per-dimension scoring produces the overall reading
 * instead of competing with it.
 */
export function overallBand(scores: Scores, bar: number): string {
  const notable = notableCount(scores, bar);
  if (notable >= 3) return "notable ability in multiple areas";
  if (notable === 2) return "notable ability in a couple of areas";
  if (meanScore(scores) >= bar - ANCHOR_STEP) return "evidence of ability on a positive trajectory";
  return "evidence of ability, not notable";
}

/**
 * Round 2's absolute bar: the weighted score clears `bar`, and nothing is below
 * `floor`.
 *
 * **The floor matters more under weighting, not less.** Unweighted, a single
 * weak dimension drags the average toward itself. Weighted, a dimension at 10%
 * barely moves the number — 10/10/10/0 weights to 9.0 and would sail past any
 * bar with a *zero* in musicality. The floor is the only thing standing between
 * that score and a pass, which is the whole reason it exists: in a competition
 * unit a dimension at 5 is visible on stage next to three people who have it.
 */
export function passesFinal(
  scores: Scores,
  bar: number,
  floor: number,
  weights: Weights = DEFAULT_WEIGHTS,
): boolean {
  if (DIMENSIONS.some((d) => scores[d] < floor)) return false;
  return weightedScore(scores, weights) >= bar;
}

/**
 * Round 2's outcome, derived rather than stored.
 *
 * Same reasoning rank 12 gives for deriving `auditionState`: "a stored status
 * and a set of timestamps that disagree is a bug you find by reading a card
 * that says the wrong thing; derived, they can't disagree."
 *
 * It also makes the bar genuinely movable. Change it and every unsent result
 * re-derives together, so a cohort is never split between two standards — which
 * is the thing that actually goes wrong when a number gets adjusted mid-round.
 * Once a result has been sent the stored outcome wins, because it has already
 * been said out loud.
 */
export function round2Outcome(
  scores: Scores | undefined,
  bar: number,
  floor: number,
  weights: Weights = DEFAULT_WEIGHTS,
): RoundOutcome | undefined {
  if (!scores) return undefined;
  return passesFinal(scores, bar, floor, weights) ? "passed" : "failed";
}

export interface Advancement {
  advanced: boolean;
  before: number;
  after: number;
  /** Change on the targeted weakness, in anchor steps. */
  steps: number;
  /** What they had to reach, so the card and the feedback can say it. */
  needed: number;
  /** Which branch of the rule carried it, for the card and the feedback. */
  because: "improved" | "already-there" | "no-movement";
}

/**
 * The number Round 1 has to reach, given where the thing started.
 *
 * **The worse it is, the more it has to move.** A flat one-step ask was the
 * same demand at 3 as at 7, which is the wrong way round twice over: a step at
 * the bottom is the easiest kind of progress to make and the least evidence of
 * being ready, and a step at the top is the hardest and the most. So the ask is
 * **half the distance to the bar**, floored at `requiredSteps` anchor steps so
 * it never becomes a rounding error, and capped at the bar itself.
 *
 * The cap is what removes a cliff the flat rule had. Under it, somebody at 7
 * needed 8.25 — *above* the bar — while somebody at 7.5 only had to hold still,
 * so the hardest place in the whole scale to start was just underneath the bar.
 * Nothing here ever asks anyone to beat the bar in a round that isn't about the
 * bar.
 *
 * At or above the bar the ask is to still have it: there is no "improve on 9"
 * that means anything at this resolution.
 */
export function targetToBeat(
  before: number,
  bar: number,
  requiredSteps: number,
): number {
  if (before >= bar) return before;
  const half = (bar - before) / 2;
  return Math.min(bar, before + Math.max(requiredSteps * ANCHOR_STEP, half));
}

/* -------------------------------------------------------------------------- */
/* Starting again                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Whether the audition on the record has ended, one way or another.
 *
 * **Must agree with `activeRound`'s terminal branches**, and is written out
 * rather than derived from it because they answer different questions: having
 * submitted Round 2 without a result back is not finished, but it *is* a state
 * where `activeRound` has nothing for you to do. A record that one of these
 * called finished and the other called live would let someone start a second
 * audition on top of a half-finished first — so there is a test that walks the
 * terminal cases through both.
 */
export function auditionFinished(record: DiamondsRecord): boolean {
  // Dropping it ends it. Before this, a withdrawn audition stayed open for ever
  // and coming back resumed it mid-round, holding last cycle's piece.
  //
  // So does running out of time, for the same reason withdrawing does: an
  // audition that stays open indefinitely is one where a Round 1 read taken in
  // November gets compared to a Round 2 danced in April.
  return !!record.withdrawnAt || !!record.expiredAt || auditionResulted(record);
}

/**
 * Finished *by a result* — the same question with the withdrawal left out.
 *
 * The two doors want different answers. A dancer registering again starts a new
 * audition, so a dropped one is over and gets archived. A director using
 * `/director diamonds add` is overriding, and the likeliest reason to override a
 * withdrawal is that it was a mistake — so that door restores the audition
 * instead of replacing it, and only archives one that actually ran its course.
 */
export function auditionResulted(record: DiamondsRecord): boolean {
  if (roundOf(record, 2).resultSentAt) return true;
  // Only a fail ends it early now. A practice round decided nothing, so there
  // is nothing for it to have ended — that is the whole point of asking for it.
  return ([0, 1] as Round[]).some(
    (round) => roundOf(record, round).outcome === "failed" && !carriedPast(record, round),
  );
}

/** The outcome of the last round to have one, which is how the audition ended. */
function endedAs(record: DiamondsRecord): { outcome?: RoundOutcome; finishedAt?: string } {
  for (const round of [2, 1, 0] as Round[]) {
    const entry = roundOf(record, round);
    if (entry.outcome) return { outcome: entry.outcome, finishedAt: entry.resultSentAt };
  }
  return {};
}

/**
 * When someone who didn't pass may register again, or nothing if they may now.
 *
 * Counted from the day the result went out, not from when they registered: the
 * wait is for the work in between, and the clock on it should start the moment
 * they know what to work on.
 *
 * Applies at whichever round it ended — a Round 0 fail, a Round 1 that didn't
 * advance, a Round 2 under the bar. All three mean the same thing about whether
 * they're in, so all three wait the same.
 *
 * **Withdrawing counts.** It is tempting to say that dropping out isn't failing
 * — nothing was judged — but that reading is an exit from any audition that is
 * going badly: withdraw before the result, keep the record clean, register again
 * next week. The wait is what makes a submission mean something, so it has to
 * attach to leaving as well as to losing, and it runs from the day they left.
 *
 * The honest cost is that someone with a real reason to drop out pays the same
 * six months as someone dodging a result. That is what `/director diamonds add` is for,
 * and why withdrawing asks for confirmation first.
 *
 * Month arithmetic, so a result on the 31st can land a day or two over six
 * months when the target month is shorter. Over rather than under on purpose:
 * the wait should never come out shorter than the number says.
 */
/**
 * `months` after an instant, in whole calendar months.
 *
 * Shared by the wait itself and by the message that quotes it, so a dancer
 * reading "you can audition again from the 20th" and the command that refuses
 * them on the 19th are working from the same arithmetic rather than two copies
 * of it.
 */
export function waitEndsAt(from: string, months: number): string {
  const at = new Date(from);
  return new Date(
    Date.UTC(
      at.getUTCFullYear(),
      at.getUTCMonth() + months,
      at.getUTCDate(),
      at.getUTCHours(),
      at.getUTCMinutes(),
    ),
  ).toISOString();
}

export function retryBlockedUntil(
  record: DiamondsRecord,
  months: number,
): string | undefined {
  if (months <= 0) return undefined;
  if (!auditionFinished(record)) return undefined;

  // A run that was never being judged can't have failed, however it ended, so
  // there is nothing to serve. Practice costs nothing — including when someone
  // asks for practice and then drops it or lets the clock run.
  if (record.practiceFrom === 0) return undefined;

  // **A fail's wait stands, whatever practice follows it.** Taking practice
  // after a Round 0 or Round 1 fail used to rewrite the wait: finishing the
  // practice made "practice" the last outcome, so the wait vanished; dropping it
  // moved the wait to the day they dropped, weeks later. Practice is the offer
  // the fail message makes — "it doesn't change this result" — so the wait runs
  // from the fail, as that message says.
  if (record.practiceFrom === 1 || record.practiceFrom === 2) {
    const failed = ([0, 1] as Round[])
      .map((round) => roundOf(record, round))
      .find((entry) => entry.outcome === "failed" && entry.resultSentAt);
    if (failed) return waitEndsAt(failed.resultSentAt!, months);
  }

  const ended = endedAs(record);
  // Whichever came last. A result that arrived after they dropped out still
  // counts, and a drop-out with no result at all counts on its own.
  // Whichever of the three came last. Running out counts like dropping out —
  // otherwise letting the clock run would be the quiet way around the wait, and
  // the wait exists precisely to stop there being one.
  const stopped = [record.withdrawnAt, record.expiredAt, ended.finishedAt]
    .filter((one): one is string => !!one)
    .sort();
  const from = new Date(stopped[stopped.length - 1] ?? "");
  if (Number.isNaN(from.getTime())) return undefined;
  if (!record.withdrawnAt && !record.expiredAt && (!ended.outcome || ended.outcome === "passed")) {
    return undefined;
  }
  // Practice costs nothing, which is the deal. Someone who asked not to be
  // judged hasn't failed anything, so there is no wait to serve — and a wait
  // after practice would make asking for it the riskier choice.
  if (!record.withdrawnAt && !record.expiredAt && ended.outcome === "practice") return undefined;
  return waitEndsAt(from.toISOString(), months);
}

/** Whether that wait is still running. */
export function retryBlocked(
  record: DiamondsRecord,
  months: number,
  now: Date,
): string | undefined {
  const until = retryBlockedUntil(record, months);
  if (!until) return undefined;
  return new Date(until).getTime() > now.getTime() ? until : undefined;
}

export type Restart = { ok: true; record: DiamondsRecord } | Refusal;

/**
 * Clears the finished audition onto `history` and hands back a record at the
 * start of a new one.
 *
 * This is the whole of starting again. The membership fields are deliberately
 * untouched — `memberSince`, `enforcedAt` and `renewalNoticedAt` belong to the
 * term, not to the audition, and the notice markers are cleared where the date
 * moves (on the pass) rather than here. Clearing them here instead would silence
 * the ladder for anyone who started a re-audition and then stopped.
 *
 * Three fields have to go that are easy to miss, because they hang off the
 * record rather than off `rounds`:
 *
 * - `targetFixedAt`, or `fixTarget` would refuse to set a new Round 1 target,
 *   correctly, for last year's reason.
 * - `target` and `targetBefore` with it, or the new Round 1 would be scored
 *   against last year's number.
 * - `document`, or a new Round 0 document would overwrite the old one — and
 *   that document *is* the old Round 0's result.
 *
 * The cohort turns on how the last audition ended, not on having been here
 * before. A member renewing is `returning` and owes no cover, which is the
 * asymmetry the flag exists for: the directors have watched them all season.
 * Someone who didn't pass is `new` again and owes one, because nobody has
 * watched them do anything since.
 */
export function reAudition(record: DiamondsRecord, at: string): Restart {
  if (Object.keys(record.rounds).length === 0) {
    return {
      ok: false,
      reason: "There's nothing to archive — this record is already at the start.",
    };
  }
  if (!auditionFinished(record)) {
    return {
      ok: false,
      reason:
        "Your current audition hasn't finished yet, so there's nothing to start " +
        "again. Press **Where am I in the process?** on the pinned post in #diamonds-bot to see where it stands.",
    };
  }

  const ended = endedAs(record);
  const finished: FinishedAudition = {
    rounds: record.rounds,
    target: record.target,
    targetBefore: record.targetBefore,
    targetFixedAt: record.targetFixedAt,
    document: record.document,
    finishedAt: ended.finishedAt,
    outcome: ended.outcome,
    withdrawnAt: record.withdrawnAt,
    expiredAt: record.expiredAt,
  };

  return {
    ok: true,
    record: {
      ...record,
      history: [...(record.history ?? []), finished],
      rounds: {},
      target: undefined,
      targetBefore: undefined,
      targetFixedAt: undefined,
      document: undefined,
      // Practice is a choice about *this* audition. Carrying it over would mean
      // one request for a practice run quietly made every future attempt a
      // practice run, which nobody would notice until a pass didn't count.
      practiceFrom: undefined,
      // A member who simply didn't re-audition comes back as `returning` — they
      // were a Diamond and nobody has seen them fail anything. Someone who
      // failed, or who dropped out, comes back as `new` and owes a cover.
      // Running out of time is dropping out too: a newcomer who passed Round 0
      // and then expired hasn't passed anything that makes them returning.
      cohort:
        !record.withdrawnAt && !record.expiredAt && ended.outcome === "passed"
          ? "returning"
          : "new",
      // Round 1's working gap counts from here, so it is this audition's
      // registration rather than the first one ever.
      registeredAt: at,
      withdrawnAt: undefined,
      // Everything about the last run's clock belongs to the last run. Kept,
      // `expiredAt` made the new audition finished from its first day — no 60
      // days, no renewal deferral, and running `register` again to check you
      // were on the list archived and wiped it, ballots and all. The rest would
      // silence the new run's warning, carry a stale ask, or lend it last
      // run's extra days.
      expiredAt: undefined,
      runWarnedAt: undefined,
      request: undefined,
      runExtensions: undefined,
      reviewThreadId: undefined,
    },
  };
}

/** Which audition this is, counting from one. */
export function auditionNumber(record: DiamondsRecord): number {
  return (record.history?.length ?? 0) + 1;
}

/* -------------------------------------------------------------------------- */
/* Membership                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Membership is checked twice a year, and at midnight Eastern on the day —
 * which is 05:00Z in January and 04:00Z in July.
 *
 * The hour is not about precision. Nothing in the process turns on an hour, and
 * the removal job should be generous anyway. It is about what the *date* renders
 * as: build these at 00:00Z and Discord shows a New York reader December 31,
 * which is a different sentence from the one the rule makes.
 */
const ENFORCEMENT = {
  january: { month: 0, hour: 5 },
  july: { month: 6, hour: 4 },
} as const;

const enforcementAt = (year: number, gate: { month: number; hour: number }): string =>
  new Date(Date.UTC(year, gate.month, 1, gate.hour)).toISOString();

/**
 * The date someone who passed at `passedAt` must have re-auditioned by.
 *
 * Two halves of the year, and the enforcement date is the **second** one after
 * your half closes — so everybody gets between 9 and 15 months, and nobody
 * passes in December only to be checked four weeks later. Nine rather than ten
 * at the floor: a pass on March 31 or September 30 sits at the very end of its
 * window and lands nine months and a day later.
 *
 *   Jan, Feb, Mar  →  Jan 1, year + 1
 *   Apr … Sep      →  Jul 1, year + 1
 *   Oct, Nov, Dec  →  Jan 1, year + 2
 *
 * The first and third rows are the *same* window — October to March, crossing
 * the year boundary — which is why they land on the same January and why a
 * February pass gets ten months where the October one got fifteen. That spread
 * is the incentive, not a rounding error: auditioning early in your window is
 * worth up to six months of membership, and it pulls re-auditions toward the
 * front of the window instead of stacking them against the deadline.
 *
 * Month arithmetic rather than "the first date more than N days out", because a
 * day count makes the boundary between March 31 and April 1 depend on where the
 * hours fall, and a member should be able to work out their own date.
 */
export function enforcementFor(passedAt: string): string {
  const at = new Date(passedAt);
  const month = at.getUTCMonth();
  const year = at.getUTCFullYear();

  if (month <= 2) return enforcementAt(year + 1, ENFORCEMENT.january);
  if (month <= 8) return enforcementAt(year + 1, ENFORCEMENT.july);
  return enforcementAt(year + 2, ENFORCEMENT.january);
}

/** Whole days from `now` to `at`, rounded up — 0.4 of a day left is still today. */
export function daysUntil(at: string, now: Date): number {
  const ms = new Date(at).getTime() - now.getTime();
  return Math.ceil(ms / (24 * 60 * 60 * 1000));
}

/**
 * Whether membership has run out.
 *
 * Nothing here is about *why* — dropping a re-audition part-way, never starting
 * one, or forgetting all three notices arrive at the same place, which is the
 * point. Abandoning a re-audition deliberately does not bring the date forward:
 * a shorter fuse for someone who started than for someone who never did would
 * be an argument for never starting.
 */
export function membershipLapsed(record: DiamondsRecord, now: Date): boolean {
  if (!record.enforcedAt || record.lapsedAt) return false;
  // Deferred, not cancelled. The date passing while they're mid-audition means
  // nothing is reassessed until that audition ends — and then this reads true
  // again on the same date it always did.
  if (renewalUnderway(record)) return false;
  return new Date(record.enforcedAt).getTime() <= now.getTime();
}

/** The record as it reads once the role is off: membership gone, fact kept. */
export function withLapse(record: DiamondsRecord, at: string): DiamondsRecord {
  return {
    ...record,
    lapsedAt: at,
    memberSince: undefined,
    enforcedAt: undefined,
    renewalNoticedAt: undefined,
    setHold: undefined,
  };
}

export interface RenewalNotice {
  /** The rung this message is, in days — what the ladder called it. */
  rung: number;
  /** Every rung now in the past, all of which this one message answers for. */
  covers: number[];
  /** Days actually left, which is what the message says. */
  daysLeft: number;
}

/**
 * Which rung of the renewal ladder is due, if any.
 *
 * Returns the **most urgent rung reached**, never a staler one, and names every
 * rung it supersedes so they can all be marked at once. That is what stops a
 * sweep which was down for a fortnight from sending three warnings in a row,
 * and what stops a member who has already had the 20-day notice from then
 * receiving the 60-day one.
 *
 * Says nothing once the date has passed. Somebody still on the roster the day
 * after their enforcement date is the removal job's problem, and a fourth
 * warning is not the answer to it.
 */
export function noticeDue(
  record: DiamondsRecord,
  ladder: readonly number[],
  now: Date,
): RenewalNotice | undefined {
  // Not gated on `withdrawnAt`. Withdrawing is leaving the *audition*, and the
  // notice is about the *membership* — so someone who dropped a re-audition
  // still gets told their date is coming, which is the whole point: they are the
  // likeliest person in the system to reach it. Having no membership is already
  // covered by `enforcedAt`, which is the honest guard for "nothing to renew".
  if (!record.enforcedAt) return undefined;
  if (renewalUnderway(record)) return undefined;

  // Compared as instants rather than as a day count: `daysUntil` rounds up, so
  // the afternoon of the enforcement date itself comes back as 0 rather than as
  // anything negative, and a `< 0` guard would let that afternoon send a notice
  // saying no days remained.
  if (new Date(record.enforcedAt).getTime() <= now.getTime()) return undefined;
  const daysLeft = daysUntil(record.enforcedAt, now);

  const covers = ladder.filter((rung) => daysLeft <= rung).sort((a, b) => a - b);
  const rung = covers[0];
  if (rung === undefined) return undefined;

  return record.renewalNoticedAt?.[String(rung)]
    ? undefined
    : { rung, covers, daysLeft };
}

/**
 * Whether a re-audition is underway, which **defers enforcement entirely**.
 *
 * An enforcement date that lands in the middle of somebody's re-audition does
 * not take their role: they are doing the exact thing the date exists to ask
 * for, and removing them mid-process would be the bot failing to notice its own
 * request being answered. Nothing is reassessed until the audition ends — the
 * verdict, or the run closing.
 *
 * Measured from the registration rather than from a submission, because the
 * process starts when they put their name down and the gap before Round 0 is
 * part of it. That would be open to abuse — register, keep the role, never
 * submit — except that registering also starts the two-month clock, so the
 * deferral has an end whether or not they do anything. The clock is what makes
 * this rule safe; without it this would be a way to stay a Diamond for ever.
 *
 * Finished means finished in every sense: a verdict, a withdrawal, or an
 * expiry. Someone who drops a re-audition stops being protected by it, which is
 * the decision that keeps "drop it and keep the role" from working.
 */
export function renewalUnderway(record: DiamondsRecord): boolean {
  if (!record.memberSince || !record.registeredAt) return false;
  if (auditionFinished(record)) return false;
  // Only a renewal that can still renew. A practice run can't pass, and a
  // failed round has already decided this one — so neither holds the role past
  // the member's date. Before this, taking practice after a failed renewal
  // (or registering for one) kept the role on until the practice ended.
  if (record.practiceFrom !== undefined) return false;
  if (([0, 1, 2] as Round[]).some((round) => roundOf(record, round).outcome === "failed")) {
    return false;
  }
  // Any open audition by somebody holding a membership is a renewal. This used
  // to also ask that they registered *after* the membership began, to tell a
  // re-audition from the audition they joined on — but that one is finished by
  // its own Round 2 result, which `auditionFinished` already answers. All the
  // date comparison still caught was a member put on the books with
  // `/director diamonds grant` after they had registered, whose role then came
  // off on their date in the middle of the audition.
  return true;
}

/**
 * How a member's re-audition ended without renewing them, or nothing if they
 * never re-auditioned this term. Read when the membership runs out, so the
 * goodbye says what actually happened rather than "you didn't re-audition" to
 * someone who did.
 *
 * The audition they joined on is not a re-audition: its Round 2 pass is what
 * gave them the membership, so a record still holding it ended in no renewal.
 */
export type RenewalEnding = "failed" | "withdrew" | "expired" | "practice";

export function renewalEnding(record: DiamondsRecord): RenewalEnding | undefined {
  if (!record.memberSince || !record.registeredAt) return undefined;
  if (roundOf(record, 2).outcome === "passed") return undefined;
  const fails = ([0, 1, 2] as Round[]).map((round) => roundOf(record, round)).filter((entry) => entry.outcome === "failed");
  // An audition that ended before the membership began isn't a re-audition:
  // `grant` on top of a finished failed run keeps those rounds on the record.
  const endedAt = [record.withdrawnAt, record.expiredAt, ...fails.map((entry) => entry.resultSentAt)]
    .filter((at): at is string => !!at)
    .sort()
    .at(-1);
  if (record.registeredAt <= record.memberSince && (!endedAt || endedAt < record.memberSince)) return undefined;
  if (record.practiceFrom === 0) return "practice";
  if (fails.length > 0) return "failed";
  if (record.withdrawnAt) return "withdrew";
  if (record.expiredAt) return "expired";
  if (record.practiceFrom !== undefined) return "practice";
  return undefined;
}

/* -------------------------------------------------------------------------- */
/* Tallying                                                                    */
/* -------------------------------------------------------------------------- */

export interface Tally {
  count: number;
  /** Whether enough directors have scored for anything to be decided. */
  complete: boolean;
  /** The mean of the four, once every ballot in hand carries them. */
  scores?: Scores;
  /** And the mean on the named weakness, likewise. */
  targetScore?: number;
  /**
   * Round 0's verdict, once every ballot in hand carries one — or `"split"`.
   *
   * Not a majority, because with two directors there is no majority to have:
   * one each is a tie, and the mean trick that works on scores doesn't apply to
   * a decision with two values. So a disagreement reports itself as a
   * disagreement and nothing settles, which is correct — the two of them have a
   * conversation and one of them changes their ballot.
   */
  verdict?: Verdict | "split";
}

const mean = (values: readonly number[]): number =>
  values.reduce((total, one) => total + one, 0) / values.length;

/**
 * What the ballots add up to.
 *
 * The mean rather than a vote, because these are measurements on a shared
 * ladder rather than opinions to be counted — two directors who say 6 and 7
 * are not disagreeing about an outcome, they are bracketing a number. Where
 * they *are* far apart, `ballotSplits` surfaces it rather than this quietly
 * splitting the difference.
 *
 * Incomplete tallies report nothing but a count. That's the seal: a director
 * part-way through scoring a cohort can see how many ballots are in and no
 * more, which is the whole point of nobody's number nudging anybody else's.
 */
export function tally(entry: RoundRecord, minScores: number): Tally {
  const ballots = Object.values(entry.ballots ?? {});
  const complete = ballots.length >= Math.max(1, minScores);
  if (!complete) return { count: ballots.length, complete: false };

  const scored = ballots.filter((one) => one.scores).map((one) => one.scores!);
  const targeted = ballots.filter((one) => one.targetScore !== undefined);
  const verdicts = ballots
    .filter((one) => one.verdict !== undefined)
    .map((one) => one.verdict!);

  return {
    count: ballots.length,
    complete: true,
    // Only when *every* ballot carries them. A mean over a subset would be a
    // different question answered with the same confidence.
    scores:
      scored.length === ballots.length
        ? (Object.fromEntries(
            DIMENSIONS.map((one) => [one, mean(scored.map((set) => set[one]))]),
          ) as Scores)
        : undefined,
    targetScore:
      targeted.length === ballots.length
        ? mean(targeted.map((one) => one.targetScore!))
        : undefined,
    verdict:
      verdicts.length === ballots.length
        ? verdicts.every((one) => one === verdicts[0])
          ? verdicts[0]
          : "split"
        : undefined,
  };
}

export interface Split {
  what: Dimension | "target";
  low: number;
  high: number;
}

/**
 * Where the directors are further apart than one anchor step.
 *
 * Surfaced rather than refused. Two directors have no tiebreak, so a wide split
 * is a conversation to have, not an error state — but it has to be visible,
 * because the mean of 4 and 9 looks exactly like the mean of 6 and 7 and the
 * two mean completely different things.
 *
 * Keyed to `ANCHOR_STEP` rather than a configurable tolerance: one step apart
 * on the scoring ladder is the smallest disagreement the ladder can express, so
 * more than that is the natural line.
 */
export function ballotSplits(entry: RoundRecord, step = ANCHOR_STEP): Split[] {
  const ballots = Object.values(entry.ballots ?? {});
  if (ballots.length < 2) return [];

  const splits: Split[] = [];
  for (const what of DIMENSIONS) {
    const values = ballots.filter((one) => one.scores).map((one) => one.scores![what]);
    if (values.length < 2) continue;
    const low = Math.min(...values);
    const high = Math.max(...values);
    if (high - low > step) splits.push({ what, low, high });
  }

  const targets = ballots
    .filter((one) => one.targetScore !== undefined)
    .map((one) => one.targetScore!);
  if (targets.length >= 2) {
    const low = Math.min(...targets);
    const high = Math.max(...targets);
    if (high - low > step) splits.push({ what: "target", low, high });
  }
  return splits;
}

/**
 * Round 1: improvement on the targeted weakness, not an absolute bar.
 *
 * Advance on either branch — gained at least `requiredSteps` anchors, or was
 * already at the bar and didn't regress. The second branch exists because
 * someone already strong in their weakest dimension has little room to move and
 * shouldn't be cut for it.
 *
 * The reason to measure a delta at all: an absolute bar here would cut whoever
 * started lowest, which is the same people every cycle. A delta cuts whoever
 * didn't move.
 */
export function advancesRound1(
  before: number,
  after: number,
  bar: number,
  requiredSteps: number,
): Advancement {
  const steps = (after - before) / ANCHOR_STEP;
  const needed = targetToBeat(before, bar, requiredSteps);

  // Already at the bar, so the question is whether it's still there. Kept as
  // its own branch because it reads differently in the feedback: nobody at 9 is
  // being told they improved.
  if (before >= bar) {
    return {
      advanced: after >= before,
      before,
      after,
      steps,
      needed,
      because: after >= before ? "already-there" : "no-movement",
    };
  }

  return {
    advanced: after >= needed,
    before,
    after,
    steps,
    needed,
    because: after >= needed ? "improved" : "no-movement",
  };
}


/* -------------------------------------------------------------------------- */
/* The returning-member document                                              */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/* Outcomes                                                                    */
/* -------------------------------------------------------------------------- */

export interface Settled {
  outcome: RoundOutcome;
  /** Round 1 only: the delta that decided it. */
  advancement?: Advancement;
  /** Round 2 only: what the scores were judged against. */
  against?: { bar: number; floor: number; weights: Weights };
  /** Round 1 only: advanced because the directors passed them anyway. */
  passedAnyway?: boolean;
}

/** One shared Round 0 document from before per-director feedback, and nothing newer. */
export function isLegacyDocument(record: DiamondsRecord): boolean {
  const docs = roundOf(record, 0).docs;
  return !!record.document && (!docs || Object.keys(docs).length === 0);
}

/** Each director's Round 0 feedback; an older shared document counts as its writer's. */
export function roundZeroDocs(
  record: DiamondsRecord,
): Record<string, { content: string; strengths: string[]; growthAreas: string[]; at: string }> {
  const docs = roundOf(record, 0).docs;
  if (docs && Object.keys(docs).length > 0) return docs;
  const doc = record.document;
  return doc
    ? { [doc.writtenBy]: { content: doc.content, strengths: doc.strengths, growthAreas: doc.growthAreas, at: doc.submittedAt } }
    : {};
}

/**
 * Every director's Round 0 feedback as the one document the dancer receives:
 * the paragraphs one after another, the strengths and growth areas listed
 * together (an item both wrote word for word appears once). In the order they
 * were last saved; the read-back digest covers any reordering.
 */
export function composeRoundZero(
  record: DiamondsRecord,
): { content: string; strengths: string[]; growthAreas: string[] } | undefined {
  const all = Object.values(roundZeroDocs(record)).sort((a, b) => a.at.localeCompare(b.at));
  if (all.length === 0) return undefined;
  // One director's feedback, old lists included, then the next director's —
  // so lists written the old way stay with the words they belong to.
  const list = (items: string[]) => items.map((one) => one.trim()).filter(Boolean).map((one) => `· ${one}`).join("\n");
  const block = (one: { content: string; strengths: string[]; growthAreas: string[] }) =>
    [
      one.content.trim(),
      list(one.strengths) ? `**What you brought**\n${list(one.strengths)}` : "",
      list(one.growthAreas) ? `**Where to grow**\n${list(one.growthAreas)}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  return { content: all.map(block).join("\n\n"), strengths: [], growthAreas: [] };
}

/**
 * Directors who've called Round 0 but haven't written their feedback yet.
 *
 * A record from before per-director feedback, with one shared document, owes
 * nothing: that document was usually written by both of them, and asking the
 * other to write again would send the dancer the same points twice.
 */
export function feedbackOwed(record: DiamondsRecord): string[] {
  if (isLegacyDocument(record)) return [];
  const docs = roundZeroDocs(record);
  return Object.keys(roundOf(record, 0).ballots ?? {}).filter((id) => !docs[id]);
}

/** Round 0's call: agreed, or the final call recorded on a split. */
export function roundZeroVerdict(record: DiamondsRecord, minScores: number): Verdict | "split" | undefined {
  if (feedbackOnlyRoundZero(record)) return composeRoundZero(record) ? "pass" : undefined;
  const counted = tally(roundOf(record, 0), minScores);
  if (!counted.complete) return undefined;
  if (counted.verdict === "split") return roundOf(record, 0).finalCall?.verdict ?? "split";
  return counted.verdict;
}

/** Whether a "pass anyway" still applies: set, and decided on today's score. */
export function passAnywayHolds(entry: RoundRecord, targetScore: number | undefined): boolean {
  return !!entry.passAnyway && targetScore !== undefined && entry.passAnyway.after === targetScore;
}

/**
 * The round that needs scoring next, which is *not* the round they're in.
 *
 * Someone who has submitted Round 1 is in Round 2 as far as `activeRound` is
 * concerned — they're waiting on a piece — while the thing on a director's desk
 * is their Round 1 video. Two different questions, so two functions.
 *
 * Lowest first, so a backlog is worked in the order it arrived rather than in
 * whatever order someone opens cards.
 */
export function roundToScore(
  record: DiamondsRecord,
  minScores: number,
): Round | undefined {
  // Withdrawn or out of time: the audition is over, so nothing in it is waiting
  // on a decision. Before this an expired run could still be scored and sent
  // "You're through" after it had been told it was closed.
  if (record.withdrawnAt || record.expiredAt) return undefined;

  // A newcomer has to have sent a cover before Round 0 can be decided; a
  // returning Diamond is judged on their season, so there is nothing to wait
  // for. After that it's like any other round — it needs deciding until its
  // result has gone out.
  const zero = roundOf(record, 0);
  const zeroReady = record.cohort === "returning" || !!zero.submittedAt;
  // Either mark means it went out: older records carry only the document's.
  if (zeroReady && !zero.resultSentAt && !record.document?.deliveredAt) return 0;

  for (const round of [1, 2] as Round[]) {
    const entry = roundOf(record, round);
    if (!entry.submittedAt || entry.resultSentAt) continue;
    return round;
  }
  return undefined;
}

/**
 * How a round ended for one person, derived from the ballots and the bar.
 *
 * **Derived, not stored, right up until the result is sent.** The bar is a
 * parameter precisely so it can move between cycles, and while it can still
 * move, moving it has to re-derive everyone at once — otherwise two people in
 * the same cohort get judged against different numbers depending on which
 * evening someone ran a command. Once a result has gone out that stops being
 * true, because you can't unsend it, so a sent result is read back rather than
 * recomputed.
 *
 * Round 0 settles from the two verdicts rather than from a number, and a
 * disagreement doesn't settle at all — there is no tiebreak to apply and no
 * mean to take, so it waits for one of them to move.
 */
export function settleRound(
  record: DiamondsRecord,
  round: Round,
  policy: {
    bar: number;
    floor: number;
    requiredSteps: number;
    minScores: number;
    weights: Weights;
  },
): Settled | undefined {
  const entry = roundOf(record, round);
  if (entry.resultSentAt && entry.outcome) {
    // Round 1 keeps its before → after on the card once sent. Only the numbers
    // are worked out again: whether it advanced is what was sent, never
    // recomputed, because the bar may have moved since.
    const scored = round === 1 ? tally(entry, policy.minScores).targetScore : undefined;
    const advancement =
      round === 1 && record.targetBefore !== undefined && scored !== undefined
        ? advancesRound1(
            record.targetBefore,
            scored,
            entry.scoredAgainst?.bar ?? policy.bar,
            policy.requiredSteps,
          )
        : undefined;
    return {
      outcome: entry.outcome,
      against: entry.scoredAgainst,
      ...(advancement ? { advancement: { ...advancement, advanced: entry.outcome === "advanced" } } : {}),
      ...(round === 1 && entry.outcome === "advanced" && entry.passAnyway ? { passedAnyway: true } : {}),
    };
  }

  // Practice settles as practice: there is nothing to derive, because nothing
  // is being decided. Still waits for both of them — the ballots are what the
  // feedback is built from, and a practice dancer asked for the feedback.
  if (isPractice(record, round)) {
    if (round === 0) return composeRoundZero(record) ? { outcome: "practice" } : undefined;
    return tally(entry, policy.minScores).complete ? { outcome: "practice" } : undefined;
  }

  // Returning: through once there's feedback, whatever votes are on file.
  if (round === 0 && feedbackOnlyRoundZero(record)) {
    return composeRoundZero(record) ? { outcome: "passed" } : undefined;
  }

  const counted = tally(entry, policy.minScores);
  if (!counted.complete) return undefined;

  if (round === 0) {
    const verdict = roundZeroVerdict(record, policy.minScores);
    if (verdict === undefined || verdict === "split") return undefined;
    return { outcome: verdict === "pass" ? "passed" : "failed" };
  }

  if (round === 1) {
    if (record.targetBefore === undefined || counted.targetScore === undefined) {
      return undefined;
    }
    const advancement = advancesRound1(
      record.targetBefore,
      counted.targetScore,
      policy.bar,
      policy.requiredSteps,
    );
    // Not advancing is a **fail**, and the softer outcome is now a choice
    // someone makes rather than a word the bot picks: a director reading this
    // card can send it as a fail, or carry them into Round 2 as practice. Both
    // used to be the same thing called "practice", which meant the audition was
    // over and nobody could tell.
    if (!advancement.advanced && passAnywayHolds(entry, counted.targetScore)) {
      return { outcome: "advanced", advancement, passedAnyway: true };
    }
    return {
      outcome: advancement.advanced ? "advanced" : "failed",
      advancement,
    };
  }

  const outcome = round2Outcome(counted.scores, policy.bar, policy.floor, policy.weights);
  if (!outcome) return undefined;
  return {
    outcome,
    against: { bar: policy.bar, floor: policy.floor, weights: policy.weights },
  };
}

/**
 * Whether written feedback can be shown yet.
 *
 * Tied to the round settling rather than to every director having written, for
 * the reason `src/trainees/review.ts` gives: the one who is sitting out never
 * writes, and waiting for them means nobody ever reads anything.
 */
export function feedbackRevealed(
  record: DiamondsRecord,
  round: Round,
  policy: {
    bar: number;
    floor: number;
    requiredSteps: number;
    minScores: number;
    weights: Weights;
  },
): boolean {
  return settleRound(record, round, policy) !== undefined;
}

/** The notes, in roster order, for the dancer's DM. */
export function composeFeedback(
  entry: RoundRecord,
  directorIds: readonly string[],
): string {
  return directorIds
    .map((id) => entry.feedback?.[id]?.text.trim() ?? "")
    .filter(Boolean)
    .join("\n\n");
}

/** Who has written something, whether or not it can be read yet. */
export function feedbackWritten(entry: RoundRecord): string[] {
  return Object.entries(entry.feedback ?? {})
    .filter(([, one]) => one.text.trim())
    .map(([id]) => id);
}

/**
 * Whether a returning Diamond's Round 0 document is ready to go out.
 *
 * Two things have to be true, and they can happen in either order: the document
 * has to be written, and Round 0 has to have settled — because the document
 * carries the verdict out with it. Whichever lands second is what sends it.
 *
 * Held rather than refused, which is the point. The useful moment to write this
 * is while you're watching, not after you've both made up your minds, and rank
 * 12 makes the same call for the same reason.
 */
export function documentReady(record: DiamondsRecord, minScores: number): Check {
  // Already out — older records mark it on the document only.
  if (record.document?.deliveredAt || roundOf(record, 0).resultSentAt) {
    return { ok: false, reason: "Round 0's result has already been sent." };
  }
  if (record.withdrawnAt || record.expiredAt) {
    return { ok: false, reason: "Their audition has finished, so there's nothing to send." };
  }
  if (!composeRoundZero(record)) {
    return { ok: false, reason: "Nothing written yet — each of you writes your own feedback." };
  }
  // Practice has no verdict to wait for, so the feedback *is* the whole of
  // Round 0 for them. It still waits for Round 1's piece, because the message
  // carries the Start button and a button to nothing is a dead end.
  if (isPractice(record, 0)) {
    // One director's feedback is enough, here as for a judged Round 0.
    return roundOf(record, 1).assignedPiece
      ? { ok: true }
      : {
          ok: false,
          reason:
            "Written — held until their Round 1 piece is up, because the message " +
            "carries their Start button. Put it up with `/director diamonds assign`.",
        };
  }

  const verdict = roundZeroVerdict(record, minScores);
  if (verdict === undefined) {
    return {
      ok: false,
      reason:
        "Waiting on the verdict: the feedback goes out with it, so it can be " +
        "sent once both of you have called it.",
    };
  }
  if (verdict === "split") {
    return {
      ok: false,
      reason:
        "Split — one pass, one fail. Talk it through in the card's thread, then " +
        "either of you records the final call on the card.",
    };
  }
  // One director's feedback is enough to send; a second is welcome, not owed.
  const counted = { verdict };

  // A pass waits for Round 1's piece as well, so the two arrive together.
  //
  // Reading the document is what opens Round 1, and it used to be possible for
  // that read to land them on a panel saying "waiting on us" — the round open,
  // nothing in it, and a director still to choose a piece. Holding the pass
  // until the piece is up makes the read do what it says: one message, and
  // everything on the other side of it is ready.
  //
  // A fail doesn't wait, because there is no piece coming.
  if (counted.verdict === "pass" && !roundOf(record, 1).assignedPiece && feedbackOnlyRoundZero(record)) {
    return {
      ok: false,
      reason:
        "Written — held until their Round 1 piece is up, so the two arrive " +
        "together. Press *Put Round 1 piece up* on their card, then *Review & send*.",
    };
  }
  if (counted.verdict === "pass" && !roundOf(record, 1).assignedPiece) {
    return {
      ok: false,
      reason:
        "Written, and you've both called it a pass — held until their Round 1 " +
        "piece is up, so the two arrive together. Put it up with " +
        "`/director diamonds assign`, then review & send.",
    };
  }
  return { ok: true };
}

/**
 * Whether a ballot has the fields its round needs.
 *
 * Per round rather than one shape for all three, because the rounds genuinely
 * ask different questions: Round 0 decides whether to take someone on, Round 1
 * scores one named weakness, and Round 2 goes back to the four dimensions. A
 * single required shape would make two of the three lie.
 */
export function ballotComplete(round: Round, ballot: Ballot): Check {
  if (round === 0) {
    return ballot.verdict === undefined
      ? {
          ok: false,
          reason:
            "Round 0 is a pass or a fail — does this person belong in the " +
            "process? No numbers here; what you saw goes in the feedback, " +
            "where they can actually use it.",
        }
      : { ok: true };
  }
  if (round === 1) {
    return ballot.targetScore === undefined
      ? {
          ok: false,
          reason:
            "Round 1 needs a score for the one thing you named, on the same 0–10 " +
            "ladder you gave it before. That's the whole round.",
        }
      : { ok: true };
  }
  if (!ballot.scores) {
    return {
      ok: false,
      reason: "Score all four dimensions — technicality, execution, performance, musicality.",
    };
  }
  return { ok: true };
}

export const MIN_STRENGTHS = 3;

export type DocumentInput = {
  content: string;
  strengths: string[];
  growthAreas: string[];
};

export type DocumentResult =
  | { ok: true; strengths: string[]; growthAreas: string[]; content: string }
  | Refusal;

/**
 * Checks a document against the shape the spec promised.
 *
 * The lower bound on growth areas is mine, not the spec's — it caps at three
 * and says nothing about a minimum. A document with none would leave the dancer
 * with praise and no direction, which is the opposite of what Round 0 is for.
 */
export function validateDocument(input: DocumentInput): DocumentResult {
  const strengths = input.strengths.map((one) => one.trim()).filter(Boolean);
  const growthAreas = input.growthAreas.map((one) => one.trim()).filter(Boolean);
  const content = input.content.trim();

  // One open box now: the feedback is whatever the director wrote. Strengths
  // and growth lists still come through from forms opened before the change,
  // and from feedback written the old way, but nothing requires them.
  if (!content) {
    return { ok: false, reason: "Write the feedback first — the box can't be empty." };
  }
  return { ok: true, strengths, growthAreas, content };
}


/**
 * Names Round 1's target and fixes the number it starts from.
 *
 * **Both happen at assignment, by the same hand that picks the piece.** That is
 * the whole design, and it is worth being explicit about why, because an earlier
 * version derived the before-number from Round 0's scores and it was wrong in a
 * way that was hard to see.
 *
 * Round 0 is a cover the dancer chose. Round 1 is a piece they were handed, with
 * three days on it. Scoring "weak arms" at 7 on the first and 5.5 on the second
 * is not a measurement of someone getting worse — it is two different questions
 * with the same units, and the delta between them is noise. Worse, the noise had
 * a direction: pick a flattering cover and you start high, so improving honestly
 * reads as regression and gets you cut. The people best at choosing a cover were
 * the people most at risk from it.
 *
 * So the before-number is now a deliberate read: with the piece in front of you,
 * you say where that one thing sits today. It is still a judgment, but it is a
 * judgment of the same thing Round 1 will score, made by the same people, in the
 * same sitting as the piece they chose to test it with.
 *
 * Fixed at that moment and not editable after. Round 1's whole verdict rests on
 * this number, and the after-video does not exist yet when it is set — which is
 * exactly the property that makes it trustworthy.
 */
export function fixTarget(
  record: DiamondsRecord,
  target: string,
  targetBefore: number,
  at: string,
): { ok: true; record: DiamondsRecord } | Refusal {
  if (record.targetFixedAt) {
    return {
      ok: false,
      reason:
        `Round 1's target was fixed <t:${Math.floor(new Date(record.targetFixedAt).getTime() / 1000)}:D> — **${record.target}**, ` +
        `at ${record.targetBefore?.toFixed(1)}/10 — and can't be changed. The ` +
        `before-number is the whole round; moving it now would be moving the ` +
        `goalposts, whichever way it went.`,
    };
  }
  const note = target.trim();
  if (!note) {
    return {
      ok: false,
      reason:
        "Say what Round 1 targets — one specific thing, not a dimension. " +
        "Whatever they'd have to practise to move the number.",
    };
  }
  if (!Number.isFinite(targetBefore) || targetBefore < 0 || targetBefore > 10) {
    return {
      ok: false,
      reason: `Score "${note}" from 0 to 10 — that's the number Round 1 has to move.`,
    };
  }
  return {
    ok: true,
    record: { ...record, targetFixedAt: at, target: note, targetBefore },
  };
}

/**
 * Everyone who hasn't opened their window for a round yet.
 *
 * The operational answer to a leaked Round 2 piece. The announcement's threat —
 * "we'll change the piece for everyone who hasn't started" — is only executable
 * if the people it applies to can be identified, and `assignedPiece` is stored
 * per person per round even when the value is the same for all of them, so
 * swapping it for this set is an update to these records and nothing else.
 *
 * Deliberately **not** everyone: resetting a window that's already running
 * would punish the people who did nothing wrong hardest, and someone who has
 * already submitted can't be asked to do it again.
 */
export function notYetStarted(
  records: readonly DiamondsRecord[],
  round: Round,
): DiamondsRecord[] {
  return records.filter((r) => {
    const entry = roundOf(r, round);
    return !entry.windowOpenedAt && !r.withdrawnAt;
  });
}

/** Documents written but not yet sent. The sweep delivers these. */
export function awaitingDelivery(
  records: readonly DiamondsRecord[],
): DiamondsRecord[] {
  return records.filter((r) => r.document && !r.document.deliveredAt);
}
