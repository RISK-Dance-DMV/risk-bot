/**
 * The Diamonds audition loop (DIAMONDS.md).
 *
 *   dancer    /diamonds register                  joins the list
 *   dancer    /diamonds submit  (Round 0)         their own cover, new cohort only
 *   director  /director diamonds assign                    one piece per auditionee
 *   dancer    [Start time now]                    reveals the piece, starts the clock
 *   dancer    /diamonds submit  (Rounds 1, 2)     inside their own window
 *
 * The point of the shape is that the middle column needs nobody present. A
 * dancer at 2am can see where they stand, start their window and submit; the
 * only thing that waits on a director is the piece being there at all, and that
 * happens once for everybody before the round opens.
 *
 * Records live in KV, keyed by person rather than by attempt — a Diamonds
 * audition is one process with three rounds, not three attempts. Nothing here
 * emails, and every word a *dancer* receives is a DM or an ephemeral reply,
 * because a score is nobody else's business. The one thing posted to a channel
 * is the review card, which goes to #audition-review for the directors — the
 * video and what is still owed on it, never a ballot.
 *
 * Scoring, outcomes and results are **not** here. Round 1 results aren't due
 * until DEC 14 and Round 2's not until JAN 16, and the pure core already holds
 * the decisions (`advancesRound1`, `round2Outcome`) for when they are.
 */
import { markSubunitDue } from "../activity/subunitsFlow";
import { oneSendAtATime, readBackDigest, readBackStale } from "../auditions/send";
import { postCard } from "../discord/cards";
import {
  answered as answeredAsk,
  answerRefusal,
  askRefusal,
  extendDeadline,
  voided,
} from "../auditions/extensions";
import { getDiamondsJudgeIds, getDirectorIds, mentionDirectors } from "../config/directors";
import { isEnabled } from "../config/flags";
import {
  addRole,
  alertDirectors,
  editMessage,
  createThreadOnMessage,
  DiscordError,
  postMessage,
  postToChannelByName,
  memberRoles,
  removeRole,
  sendDirectMessage,
  authorsSince,
} from "../discord/rest";
import type { MessagePayload } from "../discord/types";
import type { Env } from "../env";
import { splitPayload } from "../discord/split";
import { dmCopy, logThreadStarter, type CopyKind } from "./dmLog";
import { getTimeZone } from "../config/settings";
import { getCast, listDances } from "../dances/danceFlow";
import type { DanceRecord } from "../dances/dance";
import type { CastRecord } from "../dances/lock";
import { holdLongMessage, holdRunningLong, holdStartMessages, setsHolding } from "./setHold";
import {
  MAX_ASK_DAYS,
  ROUND_REVEAL,
  askableRound,
  requestPending,
  type ExtensionAsk,
  canStartWindow,
  canSubmit,
  ballotComplete,
  ballotSplits,
  auditionFinished,
  auditionNumber,
  auditionResulted,
  retryBlocked,
  retryBlockedUntil,
  runDaysLeft,
  runEndsAt,
  runExpired,
  membershipLapsed,
  withLapse,
  renewalEnding,
  type RenewalEnding,
  composeFeedback,
  enforcementFor,
  noticeDue,
  reAudition,
  documentReady,
  composeRoundZero,
  roundZeroDocs,
  waitEndsAt,
  isPractice,
  feedbackOnlyRoundZero,
  feedbackRevealed,
  feedbackReady,
  feedbackSentOut,
  needsRound0Nudge,
  needsStartHeadsUp,
  windowState,
  needsReminder,
  roundOf,
  roundToScore,
  fixTarget,
  settleRound,
  tally,
  validateDocument,
  windowClosesAt,
  type Cohort,
  type DiamondsTimeline,
  type DiamondsRecord,
  type DocumentInput,
  type Ballot,
  type Round,
  type RoundOutcome,
  type RoundRecord,
  type Scores,
  type Settled,
  type Split,
  type Tally,
  type Verdict,
} from "./audition";
import {
  cycleName,
  askCard,
  feedbackArrived,
  feedbackPractice,
  feedbackRefused,
  resultComponents,
  resultMessage,
  reviewCard,
  roundPanel,
  type PanelContext,
  type ReviewOptions,
  startRow,
  submitRow,
  coverRow,
} from "./card";
import {
  getDiamondDirectorRoleId,
  getDiamondsRoleId,
  getDiamondsTimeline,
  getDiamondsPolicy,
  type DiamondsPolicy,
  getGroupPiece,
  setGroupPiece,
  type GroupPiece,
} from "./config";

const RECORD_PREFIX = "dia:rec:";
/**
 * Long enough to outlive a membership term, with room to spare.
 *
 * Was 400 days, which was right when a record was one two-month cycle. It is
 * wrong now: an enforcement date can be fifteen months out (`enforcementFor`),
 * so a 400-day record would expire *before* the date written on it — taking the
 * membership, the renewal notices and the audition history with it, silently,
 * about six weeks early. 600 covers the longest term plus the notice ladder.
 */
const RECORD_TTL = 600 * 24 * 60 * 60;

const recordKey = (discordId: string) => `${RECORD_PREFIX}${discordId}`;

export type FlowResult =
  | { ok: true; record: DiamondsRecord; warning?: string }
  | { ok: false; reason: string };

export async function getRecord(
  env: Env,
  discordId: string,
): Promise<DiamondsRecord | null> {
  return env.KV.get<DiamondsRecord>(recordKey(discordId), "json");
}

export async function putRecord(env: Env, record: DiamondsRecord): Promise<void> {
  await env.KV.put(recordKey(record.discordId), JSON.stringify(record), {
    expirationTtl: RECORD_TTL,
  });
}

/**
 * Everyone on the list.
 *
 * A listing rather than a maintained index: the index is the thing that goes
 * stale, and a Diamonds cohort is tens of people, not thousands.
 */
/**
 * The group piece that's up now. The bot only started remembering it at
 * `assign-all`; for a piece put up before that, it's the newest Round 2 piece
 * any dancer was given — found once, then remembered, so nobody has to run
 * `assign-all` again (which would DM everyone waiting a second time).
 */
export async function currentGroupPiece(env: Env): Promise<GroupPiece | null> {
  const stored = await getGroupPiece(env);
  if (stored) return stored;
  let newest: GroupPiece | null = null;
  for (const record of await allRecords(env)) {
    const two = roundOf(record, 2);
    if (two.assignedPiece && two.assignedAt && (!newest || two.assignedAt > newest.at)) {
      newest = { link: two.assignedPiece, at: two.assignedAt, ...(two.section ? { section: two.section } : {}) };
    }
  }
  if (newest) await setGroupPiece(env, newest);
  return newest;
}

export async function allRecords(env: Env): Promise<DiamondsRecord[]> {
  const records: DiamondsRecord[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: RECORD_PREFIX, cursor });
    // All at once rather than one after another: this can run inside a
    // button's 3 seconds (Review & send looks for the group piece).
    const read = await Promise.all(page.keys.map((key) => env.KV.get<DiamondsRecord>(key.name, "json")));
    for (const record of read) if (record) records.push(record);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return records.sort((a, b) =>
    (a.displayName ?? a.discordId).localeCompare(b.displayName ?? b.discordId),
  );
}

/** Writes one round's fields without disturbing the others. */
function withRound(
  record: DiamondsRecord,
  round: Round,
  patch: Partial<RoundRecord>,
): DiamondsRecord {
  return {
    ...record,
    rounds: { ...record.rounds, [round]: { ...roundOf(record, round), ...patch } },
  };
}

/* -------------------------------------------------------------------------- */
/* Joining                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Registering is idempotent, and refuses only once Round 0 has closed.
 *
 * Someone running it twice is asking "am I on the list?", and the honest answer
 * is yes — an error would read as having been thrown off it. The second run
 * refreshes the display name and leaves every round alone.
 *
 * Nothing is asked about eligibility. Whether a Major cover or a Diamonds
 * project has been done decides whether a *pass* can place someone, which is a
 * question at the end rather than the start — and asking it here would collect
 * a self-reported answer that no decision is ever going to be made on.
 *
 * What it does ask is roughly when they plan to go, which lands on Round 0 —
 * later rounds get their own estimate when the piece is in front of them. Not
 * binding on anybody. Re-registering updates it, and leaving it off keeps
 * whatever was there.
 *
 * The closed-window refusal is the one case worth refusing: joining in December
 * would mean skipping the round everyone else did, and the person who can make
 * that call is a director, not the command.
 */
export async function register(
  env: Env,
  discordId: string,
  displayName: string,
  cohort: Cohort,
  /**
   * Their Round 0 cover, because registering **is** submitting it.
   *
   * The two used to be separate steps with an estimated date in between, and
   * the gap was the single biggest source of people going quiet: you could put
   * your name down, mean it, and never send anything — and the bot's whole
   * answer to that was a nudge. Asking for the cover at the door removes the
   * state entirely. There is no longer such a thing as registered-but-not-
   * started.
   *
   * Newcomers only. A returning Diamond owes no cover, so this is undefined for
   * them and the round is decided on their season.
   */
  cover: string | undefined,
  timeline: DiamondsTimeline,
  policy: DiamondsPolicy,
  now: Date,
  /**
   * Practice from the start, if that's what they asked for.
   *
   * Asked at registration rather than offered later, because it changes what
   * every round of theirs is for: a practice Round 0 has no verdict to wait on,
   * and the whole run carries no consequence. Choosing it at the door is also
   * the only point at which it's clearly a choice rather than a reaction to a
   * score they didn't like.
   */
  practice = false,
): Promise<FlowResult> {
  const existing = await getRecord(env, discordId);

  // The wait after an audition that didn't pass. Checked before the archive,
  // because the archive is what would hide the audition it's counted from.
  const blocked = existing && retryBlocked(existing, policy.retryMonths, now);
  if (blocked) {
    const unix = Math.floor(new Date(blocked).getTime() / 1000);
    return {
      ok: false,
      reason:
        `There's a **${policy.retryMonths}-month wait** after an audition that ` +
        `didn't go through, so you can register again from <t:${unix}:D> ` +
        `(<t:${unix}:R>).\n` +
        `It isn't a punishment — it's that the things we'd have told you to work ` +
        `on take a stretch of real training to move, and coming back in a month ` +
        `would show us the same audition. If something about your case is ` +
        `different, ask a director: they can put you on the list anyway.`,
    };
  }

  // Registering again is how you start again. One door rather than a second
  // command, because "put my name down for this audition" is the same sentence
  // the second time — and because a dancer who has finished and wants another
  // go will look for the thing they used the first time.
  //
  // Only when the last audition is *finished*. Someone who withdrew mid-process
  // and came back is picking up where they left off, which is what this did
  // before and still does: the rounds survive and only `withdrawnAt` is cleared.
  const resumed = existing && auditionFinished(existing)
    ? reAudition(existing, now.toISOString())
    : undefined;
  if (resumed && !resumed.ok) return { ok: false, reason: resumed.reason };

  const base: DiamondsRecord = resumed
    ? { ...resumed.record, displayName }
    : existing
      ? {
          ...existing,
          displayName,
          withdrawnAt: undefined,
          // A member put on the books with `/director diamonds grant` has a record but
          // has never registered, so this *is* their registration. Without the
          // date, nothing knew a renewal was underway: the 60 days never ran,
          // renewal notices kept coming mid-audition, and the role could come
          // off on their date while they were still being judged.
          registeredAt: existing.registeredAt ?? now.toISOString(),
        }
      : { discordId, displayName, cohort, registeredAt: now.toISOString(), rounds: {} };

  // Only ever set here, and only on: a registration that doesn't ask for
  // practice leaves an existing choice alone rather than silently undoing it,
  // because `/diamonds register` is also the "am I still on the list?" command
  // and running it twice shouldn't change what someone signed up for.
  // Practice is chosen at the door — before anything has been judged. Switched
  // on part-way through, it turned the rest of a real audition into practice:
  // a pass would no longer count, and withdrawing or running out of time would
  // no longer carry the wait.
  // A director switched them off practice: that's theirs to undo, not a box
  // ticked again on the register command.
  if (practice && base.changes?.some((one) => one.action === "practice → real audition")) {
    return {
      ok: false,
      reason:
        "A director moved you onto a full audition, so this can't be switched back " +
        "to practice from here — ask a director. Nothing has changed: you're still " +
        "on the list as you were.",
    };
  }
  if (practice && base.practiceFrom !== 0) {
    const judged = ([0, 1, 2] as Round[]).some(
      (round) =>
        Object.keys(roundOf(base, round).ballots ?? {}).length > 0 ||
        !!roundOf(base, round).resultSentAt,
    );
    if (judged) {
      return {
        ok: false,
        reason:
          "You're part-way through a judged audition, so it can't become practice " +
          "now — practice is chosen when you register, before anything's been " +
          "judged. Nothing has changed: you're still on the list as you were.",
      };
    }
  }
  if (practice) base.practiceFrom = 0;

  // The cover, which is the registration. Only a newcomer owes one, and only if
  // they haven't already got one in — running the command again to check you're
  // on the list shouldn't need the link a second time.
  const owes = base.cohort === "new" && !roundOf(base, 0).submittedAt;
  const link = cover?.trim();
  if (owes && !link) {
    return {
      ok: false,
      reason:
        "Registering **is** sending your Round 0 cover, so it needs a link. " +
        "Press **Register** on the pinned post in #diamonds-bot and paste it in.\n" +
        "Your own choice of piece, and an existing one from the last six months " +
        "is fine — you don't have to film anything new. It's judged as a yes or " +
        "a no rather than scored, and you get written feedback either way.",
    };
  }
  if (link && !/^https?:\/\/\S+$/i.test(link)) {
    return { ok: false, reason: "That doesn't look like a link. Paste the full URL." };
  }

  const record =
    link && base.cohort === "new"
      ? withRound(base, 0, { submissionUrl: link, submittedAt: now.toISOString() })
      : base;
  await putRecord(env, record);

  // **The review card goes up on registration**, because registration is now a
  // submission. Merging the two commands left this behind: a cover that arrived
  // with a registration recorded a Round 0 submission and posted no card, so the
  // only way a director saw it was `/director diamonds roster` — the one place nobody is
  // looking when they aren't expecting anybody.
  //
  // For a returning Diamond too, who sends nothing. Their Round 0 is decided on
  // the season already watched, so it is reviewable the instant they register
  // and the card is what says so.
  //
  // Written first, posted second, written again with the message id — the same
  // two-write order `submit` uses, for the same reason: a registration that
  // survives a Discord outage and loses its card is a bad morning, and one that
  // is lost because the card couldn't be posted is a lost audition.
  const carded = await postReviewCard(env, record, 0, policy);
  if (carded !== record) await putRecord(env, carded);
  return { ok: true, record: carded };
}

/**
 * A director putting someone on the list, deadline or wait or neither.
 *
 * The companion to registration refusing late, and to it refusing inside the
 * retry wait. Refusing was right — the command shouldn't decide whether someone
 * may skip the round everyone else did, or whether their case is the exception
 * — but a refusal that points at a director and then gives the director no way
 * to act is just a dead end with better manners.
 *
 * So this checks neither. Both refusals exist to route a judgement to the two
 * people entitled to make it, and this is where they make it.
 *
 * DMs them the panel, because being added without being told is the same as not
 * being added.
 */
export async function addEntry(
  env: Env,
  discordId: string,
  cohort: Cohort,
  round: Round,
  timeline: DiamondsTimeline,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult> {
  const existing = await getRecord(env, discordId);
  // Same reset as `register` for an audition that ran its course, so adding a
  // finished member by hand doesn't drop them into last cycle's completed
  // rounds. Not for a withdrawal: the likeliest reason to override one is that
  // it was a mistake, so this restores the audition rather than replacing it.
  // The cohort the director picked wins over the one the reset derived.
  const restarted = existing && auditionResulted(existing)
    ? reAudition(existing, now.toISOString())
    : undefined;
  const carried = restarted?.ok ? restarted.record : existing;

  // `expiredAt` clears with `withdrawnAt`, and this is now the only door that
  // clears it: a run that ran out of days is reopened by a director putting the
  // person back on, mid-round, exactly as a dropped one is. It also resets the
  // clock, because `registeredAt` is what the 60 days count from and somebody
  // being let back in needs days to use rather than a date that has gone.
  // A fresh 60 days for anyone coming back from being off the list — run out,
  // or withdrawn — and a first registration date for a member who never had
  // one. Only an expired run used to get one: a withdrawn dancer let back on
  // kept their old date and was expired by the next morning's sweep, and a
  // granted member added by hand had no clock and no renewal deferral at all.
  // Found in review.
  const comingBack = !!carried && (!!carried.expiredAt || !!carried.withdrawnAt || !carried.registeredAt);
  const record: DiamondsRecord = carried
    ? {
        ...carried,
        cohort,
        withdrawnAt: undefined,
        ...(comingBack
          ? { expiredAt: undefined, registeredAt: now.toISOString(), runWarnedAt: undefined }
          : {}),
      }
    : { discordId, cohort, registeredAt: now.toISOString(), rounds: {} };
  await putRecord(env, record);

  // The Round 0 card, as `register` posts one, so a returning dancer added by
  // hand has somewhere for the directors to call it. A newcomer's goes up when
  // their cover arrives, as it always has. Only if there isn't one already.
  let latest = record;
  if (
    record.cohort === "returning" &&
    !roundOf(record, 0).reviewMessageId &&
    !roundOf(record, 0).resultSentAt
  ) {
    const carded = await postReviewCard(env, record, 0, policy);
    if (carded !== record) await putRecord(env, carded);
    latest = carded;
  }

  // The carded record, so the DM's copy goes into the thread just started.
  const reached = await tell(env, latest, round, timeline, policy, now);
  return {
    ok: true,
    record,
    warning: reached ? undefined : `Added, but couldn't DM <@${discordId}>.`,
  };
}

export async function withdraw(
  env: Env,
  discordId: string,
  now = new Date(),
): Promise<FlowResult> {
  const record = await getRecord(env, discordId);
  if (!record) return { ok: false, reason: "You're not registered for this audition." };
  // Only a running audition can be withdrawn from. On a finished one this used
  // to stamp a fresh withdrawal — restarting the six-month wait from today, and
  // turning a Diamond who had passed into "You've withdrawn".
  if (auditionFinished(record)) {
    return {
      ok: false,
      reason: record.withdrawnAt
        ? "You've already withdrawn — there's nothing more to do."
        : "This audition has already finished, so there's nothing to withdraw " +
          "from. Press **Where am I in the process?** on the pinned post in #diamonds-bot to see how it ended.",
    };
  }
  const updated = { ...record, withdrawnAt: now.toISOString() };
  await putRecord(env, updated);
  await refreshCurrentCard(env, updated, await getDiamondsPolicy(env));
  return { ok: true, record: updated };
}

/* -------------------------------------------------------------------------- */
/* The window                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Starts the clock and hands over the piece, in one write.
 *
 * One action rather than two on purpose: a separate "fetch" would let someone
 * walk away holding the choreography with no window open, which is the one way
 * to get more than three days with it.
 */
export async function startWindow(
  env: Env,
  discordId: string,
  round: Round,
  timeline: DiamondsTimeline,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult> {
  const record = await getRecord(env, discordId);
  if (!record) return { ok: false, reason: "You're not registered for this audition." };

  const closed = closedFor(record, policy, now);
  if (closed) return closed;

  // Only the round they're in: Round 2 doesn't open before Round 1 is decided,
  // whatever an early piece or an old button says.
  if (round === 2 && !roundOf(record, 1).resultSentAt) {
    return {
      ok: false,
      reason: "Round 2 opens once your Round 1 result has gone out — hold on to this for now.",
    };
  }

  const allowed = canStartWindow(record, round, policy.windowDays, now);
  if (!allowed.ok) return { ok: false, reason: allowed.reason };

  const updated = withRound(record, round, { windowOpenedAt: now.toISOString() });
  await putRecord(env, updated);
  await refreshCurrentCard(env, updated, policy);
  return { ok: true, record: updated };
}

/**
 * A submission. Round 0 and the timed rounds are different enough to check
 * differently — see `canSubmitRound0`.
 */
export async function submit(
  env: Env,
  discordId: string,
  round: Round,
  url: string,
  timeline: DiamondsTimeline,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult> {
  const link = url.trim();
  if (!/^https?:\/\/\S+$/i.test(link)) {
    return { ok: false, reason: "That doesn't look like a link. Paste the full URL." };
  }

  const record = await getRecord(env, discordId);
  if (!record) return { ok: false, reason: "You're not registered for this audition." };

  if (round === 0 && record.cohort === "returning") {
    return {
      ok: false,
      reason:
        "Round 0 asks nothing of returning Diamonds — there's nothing to submit. " +
        "Your feedback document is on its way.",
    };
  }

  const closed = closedFor(record, policy, now);
  if (closed) return closed;

  // A cover is locked once the directors have started deciding on it, so their
  // calls are about the video they actually watched. A director can still
  // change it for them.
  if (round === 0 && Object.keys(roundOf(record, 0).ballots ?? {}).length > 0) {
    return {
      ok: false,
      reason:
        "Your cover is locked — the directors have started deciding on it, so " +
        "it can't be replaced now.",
    };
  }

  const entry = roundOf(record, round);
  // Round 0 has no window of its own — a cover is a thing you send when you
  // have one — so the only clock on it is the two months for the whole run.
  const allowed = round === 0 ? { ok: true as const } : canSubmit(entry, policy.windowDays, now);
  if (!allowed.ok) return { ok: false, reason: allowed.reason };

  const submitted = withRound(record, round, {
    submissionUrl: link,
    submittedAt: now.toISOString(),
  });
  // The video is in, so a request for more time on this round has nothing left
  // to ask for. Closed rather than left pending, where it hid the Ask button and
  // blocked asking in the next round.
  const updated: DiamondsRecord =
    requestPending(record) && record.request!.round === round
      ? { ...submitted, request: voided(submitted.request!, now) }
      : submitted;

  // Written before the card is posted, and written again if the post gives us
  // ids to keep. Two writes rather than one because the order matters: a
  // submission that survives a Discord outage and loses its card is a bad
  // morning, and a card whose submission was never stored is a lost audition.
  await putRecord(env, updated);
  const carded = await postReviewCard(env, updated, round, policy);
  if (carded !== updated) await putRecord(env, carded);
  return { ok: true, record: carded };
}

/**
 * Records a membership nobody auditioned for.
 *
 * The grandfathering tool, and the only way a membership exists without a pass
 * behind it. Needed because the roster predates the bot: there are Diamonds on
 * the team whose audition happened in a room, and until someone writes their
 * date down, nothing renews and nothing enforces — they are simply invisible to
 * all of this.
 *
 * A date can be given, or derived from today the same way a pass derives one.
 * Given, because grandfathering is exactly the case where the derived answer is
 * wrong: "these two don't have to audition this cycle" is a decision about a
 * specific date, not about today.
 *
 * It refuses to overwrite a date somebody earned, because the two mistakes it
 * could make are not symmetrical: declining to shorten a membership costs a
 * conversation, and silently shortening one costs somebody their place.
 */
export async function grantMembership(
  env: Env,
  discordId: string,
  displayName: string | undefined,
  until: string | undefined,
  now: Date,
): Promise<FlowResult> {
  const at = now.toISOString();
  const enforcedAt = until ?? enforcementFor(at);
  if (Number.isNaN(new Date(enforcedAt).getTime())) {
    return { ok: false, reason: "That date didn't parse. Give it as YYYY-MM-DD." };
  }
  if (new Date(enforcedAt).getTime() <= now.getTime()) {
    return {
      ok: false,
      reason:
        "That date has already passed, so it would be a membership the sweep " +
        "revokes tomorrow morning. Pick one in the future.",
    };
  }

  const existing = await getRecord(env, discordId);
  if (existing?.memberSince && !until) {
    return {
      ok: false,
      reason:
        `<@${discordId}> is already a member until ` +
        `${existing.enforcedAt?.slice(0, 10) ?? "an unrecorded date"}. Pass ` +
        `\`until\` if you mean to change it — I won't move a date somebody ` +
        `earned by guessing at it.`,
    };
  }

  const record: DiamondsRecord = {
    ...(existing ?? { discordId, cohort: "returning" as const, rounds: {} }),
    displayName: displayName ?? existing?.displayName,
    memberSince: existing?.memberSince ?? at,
    enforcedAt,
    // A new date is a new ladder, exactly as on a pass.
    renewalNoticedAt: undefined,
    lapsedAt: undefined,
    setHold: undefined,
  };
  await putRecord(env, record);

  const unix = Math.floor(new Date(enforcedAt).getTime() / 1000);
  const reached = await dmDancer(env, record, discordId, {
    content:
      `💎 **Your Diamonds membership is on the books until <t:${unix}:D>.**\n\n` +
      `Diamonds is re-auditioned rather than permanent — re-audition before then ` +
      `and it renews, and going early in the half is worth a longer next term. ` +
      `You'll get reminders well ahead of the date; there's nothing to do now.`,
  });

  return {
    ok: true,
    record,
    warning: reached ? undefined : `Recorded, but couldn't DM <@${discordId}>.`,
  };
}

/* -------------------------------------------------------------------------- */
/* The review card                                                             */
/* -------------------------------------------------------------------------- */

function reviewOptions(env: Env, policy: DiamondsPolicy): ReviewOptions {
  return {
    minScores: policy.minScores,
    weights: policy.weights,
    bar: policy.bar,
    floor: policy.floor,
    commandChannel: env.CH_DIAMONDS_BOT,
  };
}

function renderReview(
  env: Env,
  record: DiamondsRecord,
  round: Round,
  policy: DiamondsPolicy,
): MessagePayload {
  return reviewCard(
    record,
    round,
    tally(roundOf(record, round), policy.minScores),
    settleRound(record, round, policy),
    { ...reviewOptions(env, policy), windowDays: policy.windowDays, now: new Date() },
  );
}

/**
 * Puts a submitted video in front of the directors, in the channel they already
 * review in.
 *
 * In the **community** guild, alongside the applicant and trainee videos, which
 * is where `src/trainees/auditionFlow.ts` sends its own. One stack of videos to
 * work through beats three channels to remember.
 *
 * A failure here is not allowed to cost the submission. The record is already
 * written by the time this runs, so the worst case degrades to how the process
 * worked before the card existed — the submission counts, and the directors
 * hear about it through `alertDirectors` instead.
 */
async function postReviewCard(
  env: Env,
  record: DiamondsRecord,
  round: Round,
  policy: DiamondsPolicy,
): Promise<DiamondsRecord> {
  const entry = roundOf(record, round);
  // Resubmission inside an open window replaces the video, not the card.
  if (entry.reviewMessageId) {
    await refreshReviewCard(env, record, round, policy);
    return record;
  }

  // **One card per dancer.** A later round redraws the card they already have,
  // the way trainee and application cards move through their stages, so their
  // whole audition is one card. Editing a message notifies nobody, so the
  // directors are mentioned in the card's thread instead.
  const earlier = ([1, 0] as Round[]).find(
    (one) => one < round && roundOf(record, one).reviewMessageId && roundOf(record, one).reviewChannelId,
  );
  if (earlier !== undefined) {
    const prev = roundOf(record, earlier);
    let moved: DiamondsRecord = withRound(record, round, {
      reviewMessageId: prev.reviewMessageId,
      reviewChannelId: prev.reviewChannelId,
    });
    try {
      // The text above the card was the first round's ping ("new Round 0
      // submission…"); emptied, so it doesn't sit over a later round.
      await editMessage(env, prev.reviewChannelId!, prev.reviewMessageId!, {
        ...renderReview(env, moved, round, policy),
        content: "",
      });
      // Their thread: the one on record, else one started on the card. If the
      // card already has a thread we never recorded, Discord refuses a second —
      // and a thread started on a message has that message's id, so that's it.
      let thread = await threadOf(env, moved);
      if (thread && !moved.reviewThreadId) moved = { ...moved, reviewThreadId: thread };
      if (!thread) {
        try {
          thread = await createThreadOnMessage(
            env,
            prev.reviewChannelId!,
            prev.reviewMessageId!,
            `${record.displayName ?? record.discordId} · Diamonds`,
          );
        } catch (err) {
          console.error("diamonds card thread; using the card's own", err);
          thread = prev.reviewMessageId!;
        }
        moved = { ...moved, reviewThreadId: thread };
      }
      try {
        await postMessage(
          env,
          thread!,
          await mentionDiamondDirectors(
            env,
            `new Round ${round} submission from <@${record.discordId}> — the card above is now Round ${round}.`,
          ),
        );
      } catch (err) {
        console.error("diamonds card ping", err);
      }
      return moved;
    } catch (err) {
      // Only a card that's gone (deleted, or its channel is) gets a fresh one.
      // Anything else — a rate limit, a Discord hiccup — would leave the dancer
      // with two cards, so the record stays pointed at the one they have and
      // the next refresh redraws it.
      if (!(err instanceof DiscordError && err.status === 404)) {
        console.error("diamonds card update failed; will redraw later", err);
        return withRound(record, round, {
          reviewMessageId: prev.reviewMessageId,
          reviewChannelId: prev.reviewChannelId,
        });
      }
      console.error("diamonds card gone; posting a new one", err);
    }
  }

  // Mentions the directors on the new card — every submission is something for
  // them to watch. Edits to the card later leave the line as it was.
  const card = {
    ...renderReview(env, record, round, policy),
    ...(await mentionDiamondDirectors(
      env,
      round === 0 && record.cohort === "returning"
        ? `<@${record.discordId}> is renewing — Round 0 feedback to write.`
        : `new Round ${round} submission from <@${record.discordId}>.`,
    )),
  };

  // Into their thread if this audition has one, otherwise a fresh card in the
  // channel with their thread started on it.
  try {
    const posted = await postCard(
      env,
      {
        guildId: env.GUILD_COMMUNITY_ID,
        channel: env.CH_AUDITION_REVIEW,
        thread: await threadOf(env, record),
        threadName: `${record.displayName ?? record.discordId} · Diamonds`,
      },
      card,
    );
    const withCard = {
      ...withRound(record, round, {
        reviewMessageId: posted.id,
        reviewChannelId: posted.channelId,
      }),
      ...(posted.threadId ? { reviewThreadId: posted.threadId } : {}),
    };
    // The card before this one carried the "Now" line until a moment ago;
    // redrawn, it drops it, so only the newest card says where they are.
    const before = ([1, 0] as Round[]).find((one) => one < round && roundOf(withCard, one).reviewMessageId);
    if (before !== undefined) await refreshReviewCard(env, withCard, before, policy);
    return withCard;
  } catch (err) {
    console.error("diamonds review card", err);
    await alertDirectors(
      env,
      `⚠️ <@${record.discordId}> submitted Round ${round}, and the review card ` +
        `couldn't be posted to #${env.CH_AUDITION_REVIEW}. **The submission is ` +
        `recorded** — score it with \`/director diamonds score\`.\n` +
        (entry.submissionUrl ?? ""),
    );
    return record;
  }
}

/**
 * Brings an existing card up to date, or quietly does nothing.
 *
 * Swallows its own failure on purpose: this runs after a ballot or a sent
 * result has already been written, and throwing here would report a scoring
 * command as failed when the only thing that went wrong was the decoration.
 * The record is the truth and `/director diamonds roster` reads it directly.
 */
/**
 * Brings the dancer's newest card up to date — the one a director is looking
 * at. Each card shows where the dancer is now, so actions that never touched
 * a card (starting a window, withdrawing, taking practice, an extension) left
 * it describing the past: "not started" on someone halfway through their
 * window.
 */
async function refreshCurrentCard(
  env: Env,
  record: DiamondsRecord,
  policy: DiamondsPolicy,
): Promise<void> {
  const round = ([2, 1, 0] as Round[]).find((one) => roundOf(record, one).reviewMessageId);
  if (round !== undefined) await refreshReviewCard(env, record, round, policy);
}

async function refreshReviewCard(
  env: Env,
  record: DiamondsRecord,
  round: Round,
  policy: DiamondsPolicy,
): Promise<void> {
  const entry = roundOf(record, round);
  if (!entry.reviewMessageId || !entry.reviewChannelId) return;
  // One card can carry several rounds now; it always shows the latest of them.
  const shown = ([2, 1, 0] as Round[]).find((one) => roundOf(record, one).reviewMessageId === entry.reviewMessageId) ?? round;
  try {
    await editMessage(
      env,
      entry.reviewChannelId,
      entry.reviewMessageId,
      renderReview(env, record, shown, policy),
    );
  } catch (err) {
    console.error("diamonds review card refresh", err);
  }
}

/* -------------------------------------------------------------------------- */
/* The director's side                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Puts a piece up for one person, and tells them it's there.
 *
 * The DM is the whole reason assignment is a command rather than a spreadsheet
 * edit: self-serve only works if the dancer knows the moment there's something
 * to serve themselves.
 */
export async function assignPiece(
  env: Env,
  discordId: string,
  round: Round,
  piece: string,
  target: { note: string | undefined; before: number | undefined },
  timeline: DiamondsTimeline,
  policy: DiamondsPolicy,
  now: Date,
  /** Which part of it to learn. */
  section?: string,
): Promise<FlowResult> {
  const link = piece.trim();
  if (!link) return { ok: false, reason: "Give me the piece — a link, or the song." };

  const record = await getRecord(env, discordId);
  if (!record) {
    return { ok: false, reason: `<@${discordId}> isn't registered for this audition.` };
  }

  // **The piece goes up before the feedback goes out, and goes out inside it.**
  //
  // The ordering used to be the other way round, and it put the dancer in a
  // state nobody wanted: reading the document opened Round 1, so a read that
  // arrived before a director had chosen a piece landed them on a panel saying
  // "waiting on us". Now the document is written whenever, held, and released
  // by this call — one message to them, with the piece already behind it.
  //
  // So nothing is refused here. `documentReady` is where the waiting lives, and
  // the only requirement left on a director is to write the feedback at some
  // point; the order they do the two in no longer matters.
  const held = round === 1 && !!record.document && !record.document.deliveredAt;

  // Over is over: a piece for somebody who has withdrawn, run out of time or
  // already been given their result would DM them about a round they're not in.
  if (auditionFinished(record)) {
    return {
      ok: false,
      reason:
        `<@${discordId}>'s audition has finished (withdrawn, out of time, or ` +
        `resulted), so there's no round to put a piece up for. \`/director diamonds add\` ` +
        `puts them back on if that's what you mean.`,
    };
  }

  const entry = roundOf(record, round);
  if (entry.windowOpenedAt) {
    return {
      ok: false,
      reason:
        `<@${discordId}> has already started Round ${round} and seen their piece. ` +
        `Changing it now would reset work they've already done — grant an ` +
        `extension instead, or ask them first.`,
    };
  }

  // Round 1's piece and its before-number are one act. Picking a piece *is*
  // deciding what you're testing, so this is the sitting in which you say what
  // that thing is and where it sits today — and the only sitting in which
  // saying it is safe, because the video that will be compared to it doesn't
  // exist yet. See `fixTarget`.
  let withTarget = record;
  if (round === 1) {
    const note = target.note?.trim();
    if (!note || target.before === undefined) {
      return {
        ok: false,
        reason:
          `Round 1's piece goes up with the thing it's testing and the number ` +
          `that thing starts at. Give both: \`target\` — one specific thing, ` +
          `"elbows collapse on extensions", not "execution" — and ` +
          `\`starting-score\`, 0–10, where you'd put it today. That number is ` +
          `the whole round, and it can't be set later.`,
      };
    }
    const fixed = fixTarget(record, note, target.before, now.toISOString());
    if (!fixed.ok) return { ok: false, reason: fixed.reason };
    withTarget = fixed.record;
  }

  // Patched, not overwritten: the button sits on a card both directors are
  // using, so a vote or feedback saved a moment ago must survive this write.
  const updated = await putPatched(
    env,
    record,
    withRound(withTarget, round, {
      assignedPiece: link,
      assignedAt: now.toISOString(),
      section: section?.trim() || undefined,
    }),
  );
  // The card's "Now" line moves from waiting on a piece to the piece being up.
  if (!held) await refreshCurrentCard(env, updated, policy);

  // The held document, if this call is what it was waiting for. It doesn't go
  // from here: Round 0 is read back and sent from its card like every other
  // round, and the piece goes out inside that one message.
  if (held) {
    await refreshCurrentCard(env, updated, policy);
    const ready = documentReady(updated, policy.minScores);
    if (ready.ok) {
      return {
        ok: true,
        record: updated,
        warning:
          (settleRound(updated, 0, policy)?.outcome === "failed"
            ? `Piece saved, but their Round 0 is a fail, so the piece doesn't go ` +
              `out with it. `
            : `Piece saved. <@${discordId}> hasn't been told yet — it goes out ` +
              `inside their Round 0 result. `) +
          `Round 0 is ready: *Review & send* on their card.`,
      };
    }
  }

  // **Round 1 is not announced before Round 0 is decided.** Putting the piece up
  // early is fine — it's how a director gets ahead — but telling the dancer
  // about "Round 1" before both verdicts and the feedback are in told them they
  // had passed before anybody had decided it. The piece waits, and goes out
  // with their Round 0 result: one message, in the right order.
  // Round 2's piece likewise waits for Round 1's result. Telling someone still
  // in Round 1 about "Round 2" told them they were through before it was
  // decided — and opened a window that could lapse while they waited. It goes
  // out with their Round 1 result instead. Found in review.
  if (round === 2 && !roundOf(updated, 1).resultSentAt) {
    return {
      ok: true,
      record: updated,
      warning:
        `Piece saved, and <@${discordId}> hasn't been told — their Round 1 result ` +
        `hasn't gone out yet. It goes out with that result if they're through.`,
    };
  }

  // Either mark counts as delivered: older records carry only the document's.
  if (round === 1 && !roundOf(updated, 0).resultSentAt && !updated.document?.deliveredAt) {
    return {
      ok: true,
      record: updated,
      warning:
        `Piece saved, and <@${discordId}> hasn't been told — Round 0 isn't ready ` +
        `to send yet` +
        (round === 1 && Object.keys(roundZeroDocs(updated)).length === 0
          ? ` (no feedback written yet — *Your feedback* on their card)`
          : ``) +
        `. The piece goes out inside their Round 0 result, when one of you ` +
        `presses *Review & send* on their card.`,
    };
  }

  const reached = await tell(env, updated, round, timeline, policy, now);
  return {
    ok: true,
    record: updated,
    warning: reached ? undefined : `Couldn't DM <@${discordId}> — their DMs are closed.`,
  };
}

/** Everything the panels need, assembled once from the two config reads. */
export function panelContext(
  timeline: DiamondsTimeline,
  policy: DiamondsPolicy,
): PanelContext {
  return {
    timeline,
    windowDays: policy.windowDays,
    reviewMinDays: policy.reviewMinDays,
    reviewMaxDays: policy.reviewMaxDays,
    minScores: policy.minScores,
    retryMonths: policy.retryMonths,
    // No `bar` and no `requiredSteps`. The panels are what a dancer reads, and
    // nothing they read contains a score — so the context they're built from
    // can't reach one either.
    runDays: policy.runDays,
  };
}

/**
 * DMs a Diamonds dancer, and puts a copy in their thread for the directors.
 *
 * **The one place a Diamonds dancer is DM'd.** Everything they hear in the
 * audition goes through here, so the directors' copy can't be forgotten by the
 * next message somebody adds. `known` is the record the caller already has,
 * used for its thread so a fresh write isn't missed by a stale read.
 *
 * The copy never costs the DM: it runs after, and any failure in it is logged
 * and swallowed. Returns whether the DM arrived, exactly as before.
 */
async function dmDancer(
  env: Env,
  known: DiamondsRecord | null | undefined,
  discordId: string,
  payload: MessagePayload,
): Promise<boolean> {
  const reached = await sendDirectMessage(env, discordId, payload);
  await logToThread(env, discordId, payload, reached ? "dm" : "undelivered", known);
  return reached;
}

/**
 * The thread the copies started for someone with no thread on their record.
 *
 * Kept under its own key rather than written onto their record, because KV has
 * no compare-and-set: a whole-record write from here, moments after the
 * caller's own, could put back a stale copy of everything else — and a caller
 * writing its own copy afterwards would drop the thread and start a second.
 * Tagged with the audition it belongs to, so a new audition gets a new thread
 * the way `reAudition` clearing `reviewThreadId` gives one.
 */
const logThreadKey = (discordId: string) => `diamonds:logthread:${discordId}`;

interface LogThread {
  thread: string;
  audition: number;
}

/** This audition's copies thread, if one was started for it. */
async function logThreadOf(env: Env, record: DiamondsRecord): Promise<string | undefined> {
  const saved = await env.KV.get<LogThread>(logThreadKey(record.discordId), "json");
  return saved && saved.audition === auditionNumber(record) ? saved.thread : undefined;
}

/**
 * Their thread: the one on record, else one the copies started for this
 * audition. What `postReviewCard` posts a new card into, so the card joins the
 * copies rather than starting a second thread.
 */
async function threadOf(env: Env, record: DiamondsRecord): Promise<string | undefined> {
  return record.reviewThreadId ?? (await logThreadOf(env, record));
}

/**
 * Posts a copy of what a dancer was sent or shown into their thread, behind
 * `diamonds_dm_log`. Never throws.
 *
 * Their thread is the one under their review card. A card from before threads
 * were recorded gets its thread started on it, as `postReviewCard` does. A
 * dancer with no card at all — a member being sent renewal notices, someone a
 * director added before their cover — gets one started in #audition-review,
 * and their card goes into it later. If no thread can be started, the starter
 * message itself is used, as a card's own id is. A copy lost to a Discord
 * hiccup is only logged.
 */
export async function logToThread(
  env: Env,
  discordId: string,
  payload: MessagePayload,
  kind: CopyKind,
  known?: DiamondsRecord | null,
): Promise<void> {
  try {
    if (!(await isEnabled(env, "diamonds_dm_log"))) return;
    const parts = dmCopy(discordId, payload, kind);
    const record = known?.reviewThreadId ? known : ((await getRecord(env, discordId)) ?? known);
    if (!record) return;
    let thread = await threadOf(env, record);

    if (!thread) {
      const name = `${record.displayName ?? discordId} · Diamonds`;
      // Their newest card, if they have one with no thread recorded on it.
      const card = ([2, 1, 0] as Round[])
        .map((round) => roundOf(record, round))
        .find((entry) => entry.reviewMessageId && entry.reviewChannelId);
      const anchor = card
        ? { id: card.reviewMessageId!, channelId: card.reviewChannelId! }
        : await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_AUDITION_REVIEW, logThreadStarter(discordId));
      try {
        thread = await createThreadOnMessage(env, anchor.channelId, anchor.id, name);
      } catch (err) {
        // A message that already has a thread: that thread has its id.
        console.error("diamonds dm log: couldn't start a thread; using the message's own", err);
        thread = anchor.id;
      }
      await env.KV.put(
        logThreadKey(discordId),
        JSON.stringify({ thread, audition: auditionNumber(record) } satisfies LogThread),
        { expirationTtl: RECORD_TTL },
      );
    }

    try {
      for (const part of parts) await postMessage(env, thread, part);
    } catch (err) {
      // Deleted or locked: loose in the channel beats lost.
      console.error("diamonds dm log: thread refused it; posting in the channel", thread, err);
      for (const part of parts) {
        await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_AUDITION_REVIEW, part);
      }
    }
  } catch (err) {
    console.error("diamonds dm log", discordId, err);
  }
}

/** The panel, as a DM, so "your piece is up" arrives with the button on it. */
async function tell(
  env: Env,
  record: DiamondsRecord,
  round: Round,
  timeline: DiamondsTimeline,
  policy: DiamondsPolicy,
  now: Date,
): Promise<boolean> {
  const panel = roundPanel(record, round, panelContext(timeline, policy), now);
  return dmDancer(env, record, record.discordId, panel);
}

/**
 * Round 2's single piece, to everyone who hasn't started.
 *
 * Skips anyone mid-window or already submitted rather than refusing the whole
 * call: this is also the reassignment path if the piece ever gets out, and in
 * that case the people to leave alone are exactly the ones who did nothing
 * wrong.
 */
export async function assignToAll(
  env: Env,
  round: Round,
  piece: string,
  timeline: DiamondsTimeline,
  policy: DiamondsPolicy,
  now: Date,
  /** Which part of it to learn. */
  section?: string,
): Promise<{
  assigned: string[];
  skipped: string[];
  unreachable: string[];
  refused?: string;
  /** The group piece this replaced, if there was one. */
  previous?: GroupPiece | null;
}> {
  const link = piece.trim();
  const assigned: string[] = [];
  const skipped: string[] = [];
  const unreachable: string[] = [];

  // Round 2 only, and not by accident. One piece to everyone is exactly what
  // Round 2 is; Round 1 hands each person a piece chosen for *their* named
  // weakness, and its before-number is per person too — there is nothing here
  // to fill either in with. Round 0 has no assigned piece at all.
  if (round !== 2) {
    return {
      assigned,
      skipped,
      unreachable,
      refused:
        round === 1
          ? "Round 1 is one piece per person, picked for the one thing it's " +
            "testing, and it goes up with that person's starting number. Use " +
            "`/director diamonds assign` — there's no all-at-once version of a choice " +
            "that's different for everybody."
          : "Round 0 is their own piece. There's nothing to assign.",
    };
  }

  // Remembered, so anyone who passes Round 1 later gets it with their result.
  const part = section?.trim() || undefined;
  const previous = await currentGroupPiece(env);
  await setGroupPiece(env, { link, at: now.toISOString(), ...(part ? { section: part } : {}) });

  for (const record of await allRecords(env)) {
    if (record.withdrawnAt) continue;
    // Over is over: out of time, or already resulted.
    if (auditionFinished(record)) {
      skipped.push(record.discordId);
      continue;
    }
    const entry = roundOf(record, round);
    if (entry.windowOpenedAt || entry.submittedAt) {
      skipped.push(record.discordId);
      continue;
    }
    // Everyone whose Round 1 has gone out and who carries on to Round 2:
    // through on merit, or practising — from the start, or after a Round 1 fail
    // they chose to dance on from. Only "advanced" used to count, so practice
    // dancers sat on "waiting on us" until their 60 days ran out.
    const one = roundOf(record, 1);
    const carriesOn =
      one.outcome === "advanced" ||
      one.outcome === "practice" ||
      (one.outcome === "failed" && record.practiceFrom === 2);
    // An outcome is only recorded when that result goes out.
    if (!carriesOn) {
      skipped.push(record.discordId);
      continue;
    }
    const updated = withRound(record, round, {
      assignedPiece: link,
      assignedAt: now.toISOString(),
      section: part,
    });
    await putRecord(env, updated);
    assigned.push(record.discordId);
    if (!(await tell(env, updated, round, timeline, policy, now))) {
      unreachable.push(record.discordId);
    }
  }
  return { assigned, skipped, unreachable, previous };
}

export async function grantExtension(
  env: Env,
  discordId: string,
  round: Round,
  days: number,
  reason: string,
  by: string,
  policy: DiamondsPolicy,
  now = new Date(),
): Promise<FlowResult> {
  const record = await getRecord(env, discordId);
  if (!record) {
    return { ok: false, reason: `<@${discordId}> isn't registered for this audition.` };
  }

  const entry = roundOf(record, round);
  if (!entry.windowOpenedAt) {
    return {
      ok: false,
      reason:
        `<@${discordId}> hasn't started Round ${round}, so there's no window to ` +
        `extend. They can start it whenever they like within their ${policy.runDays} days.`,
    };
  }
  if (entry.submittedAt) {
    return { ok: false, reason: `<@${discordId}> has already submitted Round ${round}.` };
  }

  // Added to, never replaced, and refused if even the extended close has gone
  // — the shared rule, in `auditions/extensions.ts`. The record keeps the total
  // days beside the open time, which is how the window's close is computed.
  const moved = extendDeadline(windowClosesAt(entry, policy.windowDays)!, days, now);
  if (!moved.ok) {
    return { ok: false, reason: `<@${discordId}>'s Round ${round} window: ${moved.reason}` };
  }
  const total = (entry.extension?.days ?? 0) + days;

  const updated = withRound(record, round, {
    extension: { days: total, reason, by, at: now.toISOString() },
    // A reopened window that closes empty again is worth telling them about.
    lapseNotedAt: undefined,
    // The deadline reminder has to be able to fire again against the new close
    // time — otherwise an extension silently costs them their reminder.
    remindedAt: undefined,
  });
  await putRecord(env, updated);
  await refreshCurrentCard(env, updated, policy);

  const closes = windowClosesAt(roundOf(updated, round), policy.windowDays)!;
  const unix = Math.floor(new Date(closes).getTime() / 1000);
  const reached = await dmDancer(env, updated, discordId, {
    content:
      `⏳ **That's granted** — Round ${round} now closes <t:${unix}:D> ` +
      `(<t:${unix}:R>). ${days} extra day${days === 1 ? "" : "s"}` +
      (total > days ? `, ${total} in all.` : "."),
  });
  return {
    ok: true,
    record: updated,
    warning: reached ? undefined : `Couldn't DM <@${discordId}>.`,
  };
}

/**
 * Sends a dancer the written feedback from a result they've already had.
 *
 * For when the message they had it in is gone — deleted, or (before that was
 * fixed) replaced by the Round 1 panel when they pressed Start under it. Text
 * only: the result itself stands, so nothing here changes the record or
 * offers a button. Only feedback that has actually been sent can be sent again.
 */
export async function resendFeedback(
  env: Env,
  discordId: string,
  round: Round,
  directorIds: readonly string[],
): Promise<FlowResult> {
  const record = await getRecord(env, discordId);
  if (!record) return { ok: false, reason: `<@${discordId}> isn't registered for this audition.` };

  // What they actually got, edits included, where it was kept.
  const sentText = roundOf(record, round).resultSentAt ? roundOf(record, round).sentText : undefined;
  if (sentText) {
    const reached = await dmDancer(env, record, discordId, {
      content:
        `**Round ${round} — your result, sent again**\n` +
        `-# Any buttons are on the original message.\n\n${sentText}`,
    });
    return reached
      ? { ok: true, record }
      : { ok: false, reason: `Couldn't DM <@${discordId}> — their DMs are closed.` };
  }

  let body: string | undefined;
  if (round === 0) {
    const doc = record.document;
    if (doc?.deliveredAt || roundOf(record, 0).resultSentAt) {
      body = doc ? feedbackMessage(doc.content, doc.strengths, doc.growthAreas) : undefined;
    }
  } else if (roundOf(record, round).resultSentAt) {
    // Everyone who wrote a note, including a director who has since left the
    // roster — the dancer was sent their words, so they're sent again.
    const entry = roundOf(record, round);
    const authors = [...new Set([...directorIds, ...Object.keys(entry.feedback ?? {})])];
    body = composeFeedback(entry, authors).trim() || undefined;
  }
  if (!body) {
    return {
      ok: false,
      reason: `<@${discordId}> hasn't been sent Round ${round} feedback yet, so there's nothing to send again.`,
    };
  }

  const reached = await dmDancer(env, record, discordId, {
    content: `**Round ${round} — your feedback, sent again**\n\n${body}`,
  });
  if (!reached) {
    return { ok: false, reason: `Couldn't DM <@${discordId}> — their DMs are closed.` };
  }
  return { ok: true, record };
}

/**
 * A director giving a dancer more of their 60 days.
 *
 * The run doesn't close while a round waits on the directors, so a result can
 * reach someone after their 60 days are up — and carrying on from there is
 * the directors' explicit choice, made here. Days are added to the run's end
 * as it stands, or counted from today if that end has already passed. An
 * audition already closed for running out is reopened with `/director diamonds add`.
 */
export async function extendRun(
  env: Env,
  discordId: string,
  days: number,
  reason: string,
  by: string,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult & { ends?: string }> {
  const record = await getRecord(env, discordId);
  if (!record) return { ok: false, reason: `<@${discordId}> isn't registered for this audition.` };
  if (record.expiredAt) {
    return {
      ok: false,
      reason:
        `<@${discordId}>'s audition already closed for running out of time. ` +
        `\`/director diamonds add\` puts them back on with a fresh ${policy.runDays} days.`,
    };
  }
  if (auditionFinished(record)) {
    return { ok: false, reason: `<@${discordId}>'s audition has finished, so there's no run to extend.` };
  }
  if (!Number.isInteger(days) || days < 1) return { ok: false, reason: "Give a whole number of days." };
  if (!reason.trim()) return { ok: false, reason: "Give a reason — it's kept on the record." };
  if (!record.registeredAt) {
    return { ok: false, reason: `<@${discordId}> has no ${policy.runDays}-day clock to extend.` };
  }

  // Counted from today when the run has already ended, so "7 days" always
  // means seven days they can use — never an end date that's already gone.
  const ended = runEndsAt(record, policy.runDays, now)!;
  const behind = Math.max(0, Math.ceil((now.getTime() - new Date(ended).getTime()) / (24 * 60 * 60 * 1000)));
  const updated: DiamondsRecord = {
    ...record,
    runExtensions: [
      ...(record.runExtensions ?? []),
      { days: days + behind, reason: reason.trim(), by, at: now.toISOString() },
    ],
    // A new end means the ten-days-left warning can matter again.
    runWarnedAt: undefined,
  };
  await putRecord(env, updated);

  const ends = runEndsAt(updated, policy.runDays, now)!;
  const unix = Math.floor(new Date(ends).getTime() / 1000);
  const reached = await dmDancer(env, updated, discordId, {
    content:
      `⏳ **A director has given you more time** — your audition now runs to ` +
      `<t:${unix}:D> (<t:${unix}:R>).`,
  });
  return {
    ok: true,
    record: updated,
    ends,
    warning: reached ? undefined : `Couldn't DM <@${discordId}>.`,
  };
}

/**
 * Said to the director when a "you're through" result reaches someone whose
 * 60 days are already up: they can't start the next round until someone
 * extends them.
 */
function pastTheirRun(record: DiamondsRecord, next: Round, policy: DiamondsPolicy, now: Date): string | undefined {
  const ends = runEndsAt(record, policy.runDays, now);
  if (!ends || new Date(ends).getTime() > now.getTime()) return undefined;
  return lateWarning(record, next, ends, policy);
}

/**
 * When the daily sweep is next scheduled: 13:40 UTC, Cloudflare's timer
 * (DAILY_BATCHES in src/index.ts; test/dailyCrons.test.ts keeps the two in
 * step). It's the earliest the sweep can close anything, which is what a
 * warning should name.
 */
export function nextSweepUnix(now: Date): number {
  const next = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 13, 40),
  );
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return Math.floor(next.getTime() / 1000);
}

/** The words for that warning, shared with the read-back before sending. */
export function lateWarning(
  record: DiamondsRecord,
  next: Round,
  ends: string,
  policy: DiamondsPolicy,
): string {
  return (
    `<@${record.discordId}>'s ${policy.runDays} days ended ` +
    `<t:${Math.floor(new Date(ends).getTime() / 1000)}:D>, so they can't start ` +
    `Round ${next} yet. **Give them more time before the next daily sweep ` +
    `(<t:${nextSweepUnix(new Date())}:R> at the earliest), or their audition closes:** ` +
    `\`/director diamonds extend dancer:@them days:7 ` +
    `what:Their 60 days\` (days count from today). If it closes first, ` +
    `\`/director diamonds add\` puts them back with a fresh ${policy.runDays} days.`
  );
}

/**
 * A director giving a dancer more days on their window, open or just closed.
 *
 * Dancers ask while the window is open; this is the directors' own door, for
 * the case that rule doesn't cover — someone who meant to ask and missed it by
 * a minute. Days are added to the close as it stood, so a window that closed
 * an hour ago and gets 2 more days closes 2 days after it originally would
 * have. The shared extension rule still applies: if even then it would already
 * be over, there's nothing to reopen.
 *
 * Only a running audition, and only a round with a window started and nothing
 * submitted — there's nothing to extend otherwise.
 */
export async function extendWindow(
  env: Env,
  discordId: string,
  days: number,
  reason: string,
  by: string,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult & { round?: Round }> {
  const record = await getRecord(env, discordId);
  if (!record) return { ok: false, reason: `<@${discordId}> isn't registered for this audition.` };
  if (auditionFinished(record)) {
    return {
      ok: false,
      reason:
        `<@${discordId}>'s audition has finished (withdrawn, out of time, or resulted), ` +
        `so there's no window to extend. \`/director diamonds add\` puts them back on.`,
    };
  }
  if (!reason.trim()) return { ok: false, reason: "Give a reason — it's kept on the record." };

  const round = ([2, 1] as Round[]).find((one) => {
    const entry = roundOf(record, one);
    return !!entry.windowOpenedAt && !entry.submittedAt;
  });
  if (round === undefined) {
    return {
      ok: false,
      reason:
        `<@${discordId}> has no window to extend — nothing started, or what they ` +
        `started is already submitted.`,
    };
  }

  const granted = await grantExtension(env, discordId, round, days, reason.trim(), by, policy, now);
  return granted.ok ? { ...granted, round } : granted;
}

/* -------------------------------------------------------------------------- */
/* Feedback documents                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Write someone's Round 0 feedback. Saved only: it goes out from the card's Review & send.
 *
 * **Both cohorts.** A newcomer's is written against the cover they submitted, a
 * returning Diamond's against their season — one path, because delivering it is
 * what opens Round 1 and a second path would be a second way for that to not
 * happen.
 *
 * Filing and delivering are one action for the same reason. A queue of
 * filed-but-unsent feedback is a queue of people blocked without knowing it,
 * and under rolling rounds there's no batch day to flush it on.
 */
export async function fileFeedback(
  env: Env,
  discordId: string,
  input: DocumentInput,
  by: string,
  timeline: DiamondsTimeline,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult> {
  const record = await getRecord(env, discordId);
  if (!record) {
    return { ok: false, reason: `<@${discordId}> isn't registered for this audition.` };
  }

  // A newcomer has to have shown us something. A returning Diamond hasn't, and
  // that asymmetry is the whole of what the cohort flag is for.
  if (record.cohort === "new" && !roundOf(record, 0).submittedAt) {
    return {
      ok: false,
      reason:
        `<@${discordId}> hasn't submitted a Round 0 cover yet, so there's nothing ` +
        `to write feedback against. Returning Diamonds skip that step; newcomers ` +
        `don't.`,
    };
  }

  // Once it has gone out it is their result, not a draft. Filing again used to
  // send them a second "Round 0 — your result" with different words.
  if (roundOf(record, 0).resultSentAt || record.document?.deliveredAt) {
    return {
      ok: false,
      reason:
        `<@${discordId}>'s Round 0 feedback has already been sent, so it can't be ` +
        `rewritten. Anything to add can go in Round 1's notes.`,
    };
  }

  const checked = validateDocument(input);
  if (!checked.ok) return { ok: false, reason: checked.reason };

  const at = now.toISOString();
  // Each director writes their own; the record's `document` is kept as the
  // combined version so everything that asks "is there feedback?" still works.
  const docs = {
    ...roundZeroDocs(record),
    [by]: { content: checked.content, strengths: checked.strengths, growthAreas: checked.growthAreas, at },
  };
  const written = withComposite(withRound(record, 0, { docs }), by, at);

  // Saved, never sent from here. Round 0 is read back and sent from its card
  // like Rounds 1 and 2, so a director sees exactly what goes before it goes.
  const ready = documentReady(written, policy.minScores);
  const saved = await putMerged(env, record, written, by);
  await refreshReviewCard(env, saved, 0, policy);
  return {
    ok: true,
    record: saved,
    warning: ready.ok ? `Round 0 is ready to go: press **Review & send** on their card to ` +
          `read it as they will, then send it.` : ready.reason,
  };
}

/**
 * Round 0's result exactly as the dancer gets it — the read-back shows this,
 * and the send sends this, so the two can't drift apart.
 *
 * Both get the whole document. Nothing a dancer is owed sits behind a click,
 * and the feedback is owed either way — what differs is what comes after it:
 * a pass has a button to the next round, a fail has one to practice.
 */
/** The record with `document` rebuilt from every director's feedback. */
function withComposite(record: DiamondsRecord, by: string, at: string): DiamondsRecord {
  const composed = composeRoundZero(record);
  if (!composed) return record;
  return { ...record, document: { ...composed, writtenBy: by, submittedAt: at } };
}

export function roundZeroMessage(record: DiamondsRecord, policy: DiamondsPolicy): MessagePayload {
  const doc = composeRoundZero(record)!;
  const outcome = settleRound(record, 0, policy)?.outcome;
  const written = feedbackMessage(doc.content, doc.strengths, doc.growthAreas);
  return outcome === "passed"
    ? feedbackArrived(written, policy.windowDays, record.cohort === "returning")
    : outcome === "practice"
      ? feedbackPractice(written, policy.windowDays)
      : feedbackRefused(written, policy.windowDays, {
          returning: record.cohort === "returning",
          again: `<t:${Math.floor(new Date(waitEndsAt(new Date().toISOString(), policy.retryMonths)).getTime() / 1000)}:D>`,
        });
}

/** What a Round 0 read-back promised: the call, and every word of the feedback. */
export function roundZeroDigest(record: DiamondsRecord, policy: DiamondsPolicy): string {
  const doc = composeRoundZero(record);
  return readBackDigest(
    0,
    settleRound(record, 0, policy)?.outcome ?? "",
    doc ? [doc.content, ...doc.strengths, "/", ...doc.growthAreas].join("\n") : "",
  );
}

/**
 * Sends the document, and marks it delivered.
 *
 * This is also how Round 0's result is sent, which is why it writes
 * `resultSentAt` and the outcome: the verdict travels inside the document
 * rather than beside it. One message either way — a pass carries Round 1's
 * start button, a fail carries the practice offer.
 *
 * Nothing is recorded unless the DM actually arrived. A verdict nobody received
 * hasn't been delivered, and marking Round 0 done on a failed send would strand
 * someone with a decision they were never told.
 */
async function deliverDocument(
  env: Env,
  record: DiamondsRecord,
  policy: DiamondsPolicy,
  at: string,
  edited?: string,
): Promise<{ record: DiamondsRecord; reached: boolean; late?: string }> {
  // What was sent, kept as the record's document: `/director diamonds resend` reads it.
  const doc = { ...record.document!, ...composeRoundZero(record)! };
  const settled = settleRound(record, 0, policy);
  const generated = roundZeroMessage(record, policy);
  const message = edited?.trim() ? { ...generated, content: edited.trim() } : generated;
  const reached = await dmDancer(env, record, record.discordId, message);
  if (!reached) return { record, reached };
  const carriesOn = settled?.outcome === "passed" || settled?.outcome === "practice";
  return {
    record: withRound(
      {
        ...record,
        document: { ...doc, deliveredAt: at },
      },
      0,
      { resultSentAt: at, outcome: settled?.outcome, outcomeAt: at, sentText: message.content },
    ),
    reached: true,
    late: carriesOn ? pastTheirRun(record, 1, policy, new Date(at)) : undefined,
  };
}

/**
 * A dancer taking the practice offer after a Round 0 fail.
 *
 * Theirs to decide, which is why it's a button on their own message rather than
 * something a director grants: the question is whether they want to dance it,
 * and nobody else can answer that.
 *
 * `practiceFrom: 1` leaves Round 0's fail exactly where it is — the same way a
 * Round 1 carry keeps its fail. The verdict stands; what changes is that there
 * are two more rounds after it.
 */
export async function takePractice(
  env: Env,
  discordId: string,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult> {
  const record = await getRecord(env, discordId);
  if (!record) {
    return { ok: false, reason: "You're not registered for this audition." };
  }
  if (record.practiceFrom !== undefined) {
    return { ok: false, reason: "You're already down as practice — nothing to change." };
  }

  // Practice carries on the audition they're in, so it needs one that's still
  // running. Found by the random-sequence test: an old "Dance the rest as
  // practice" button reopened an audition whose 60 days were already up, or
  // one they had withdrawn from.
  if (record.withdrawnAt) {
    return { ok: false, reason: "You've withdrawn from this audition, so there's nothing to carry on." };
  }
  // Only an audition that has actually been closed for running out of time.
  if (record.expiredAt) {
    return {
      ok: false,
      reason:
        `Your ${policy.runDays} days for this audition ran out, so there's no ` +
        `time left to dance the rest of it — practice or otherwise.`,
    };
  }

  // Whichever round didn't go through — practice starts after it. Round 0's
  // fail puts them in Round 1, Round 1's in Round 2. Round 2 has no round after
  // it, so there's nothing to offer and nothing to take.
  const failed = ([0, 1] as Round[]).find((round) => roundOf(record, round).outcome === "failed");
  if (failed === undefined) {
    return {
      ok: false,
      reason:
        "That offer goes with a round we didn't take through, and you haven't " +
        "got one. Nothing to do here.",
    };
  }

  // Only within their run. Past the end, carrying on is the directors' call:
  // they extend the 60 days first. No run deadline at all (an old record with
  // no registration date, or the run switched off) means no cutoff.
  const ends = runEndsAt(record, policy.runDays, now);
  if (ends && now.getTime() > new Date(ends).getTime()) {
    return {
      ok: false,
      reason:
        `Your ${policy.runDays} days for this audition are up, so there's no time ` +
        `left to dance the rest of it. If you'd like to, ask a director — they can ` +
        `give you more time.`,
    };
  }

  let practising: DiamondsRecord = { ...record, practiceFrom: (failed + 1) as Round };
  // Practising Round 2: the group piece, if it's up, so their panel has it.
  if (failed === 1 && !roundOf(practising, 2).assignedPiece) {
    const group = await currentGroupPiece(env);
    if (group) {
      practising = withRound(practising, 2, {
        assignedPiece: group.link,
        assignedAt: now.toISOString(),
        section: group.section,
      });
    }
  }
  await putRecord(env, practising);
  await refreshCurrentCard(env, practising, policy);
  return { ok: true, record: practising };
}

/**
 * The written feedback, and nothing else.
 *
 * **No verdict in here.** It carried one — a closing paragraph per outcome —
 * and both of them said what the message wrapping this already said, word for
 * word in the case of a fail. The wrapper owns the decision and what happens
 * next; this owns what the directors actually watched. One fact, one place.
 */
export function feedbackMessage(
  content: string,
  strengths: readonly string[],
  growthAreas: readonly string[],
): string {
  // Feedback written in the one open box has no lists, so it goes out as
  // written. Older feedback keeps its two sections.
  const list = (items: readonly string[]) => items.map((one) => `· ${one}`).join("\n");
  return [
    content,
    strengths.length ? `**What you brought**\n${list(strengths)}` : "",
    growthAreas.length ? `**Where to grow**\n${list(growthAreas)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * A dancer asking for more days.
 *
 * The counterpart to a director being able to grant them, and the thing that
 * made "talk to a director" a flow rather than a conversation: the refusals
 * point at a director, and until now there was no way to reach one from inside
 * the process.
 *
 * Posts the question to #audition-review and keeps the message id, so the
 * answer can edit the same message rather than leaving a stale ask above a
 * fresh outcome. A failed post is fatal to the ask on purpose — a request
 * recorded where nobody can see it is worse than one that didn't go through,
 * because the dancer would be waiting on a question nobody has.
 */
export async function askForDays(
  env: Env,
  discordId: string,
  days: number,
  reason: string,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult> {
  const record = await getRecord(env, discordId);
  if (!record) return { ok: false, reason: "You're not registered for this audition." };
  const closed = closedFor(record, policy, now);
  if (closed) return closed;
  if (requestPending(record)) {
    return {
      ok: false,
      reason:
        "You've already asked — the directors have it and nobody has answered " +
        "yet. Asking twice doesn't make it arrive twice.",
    };
  }
  const invalid = askRefusal(days, reason, MAX_ASK_DAYS);
  if (invalid) return { ok: false, reason: invalid };

  // Only an open window. Nothing to extend otherwise, and that's a refusal
  // rather than a fallback to the 60 days: the 60 are generous enough that
  // running out of them isn't a timing problem, and somebody who hasn't started
  // a window has all the time they need already.
  const round = askableRound(record, policy.windowDays, now);
  if (round === undefined) {
    return {
      ok: false,
      reason:
        "You've no window open, so there's nothing to extend — you can ask once " +
        `you've pressed Start. If something bigger is in the way, say so in ` +
        `#diamonds-bot and a director can give you more of your ${policy.runDays} days.`,
    };
  }

  const ask: ExtensionAsk = {
    days,
    reason: reason.trim(),
    at: now.toISOString(),
    round,
  };

  let posted: { id: string; channelId: string };
  try {
    posted = await postToChannelByName(
      env,
      env.GUILD_COMMUNITY_ID,
      env.CH_AUDITION_REVIEW,
      askCard({ ...record, request: ask }, ask, policy.windowDays),
    );
  } catch (err) {
    console.error("diamonds ask", err);
    return {
      ok: false,
      reason:
        "Couldn't get that to the directors, so I haven't recorded it — better " +
        "you know than wait on a question nobody has. Try again, or message a " +
        "director directly.",
    };
  }

  const asked: DiamondsRecord = {
    ...record,
    request: { ...ask, messageId: posted.id, channelId: posted.channelId },
  };
  await putRecord(env, asked);
  return { ok: true, record: asked };
}

/**
 * A director's answer, which is the whole of what the two buttons do.
 *
 * Granting reuses the existing extension paths rather than reimplementing them,
 * so an extension asked for and an extension given unprompted are the same
 * write — including the bits that are easy to forget, like clearing the
 * reminder marker so the new deadline gets its own warning.
 *
 * A denial needs a note. "No" without a reason just invites asking again, and
 * the dancer is told what was written.
 */
export async function answerAsk(
  env: Env,
  discordId: string,
  by: string,
  granted: boolean,
  note: string,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult> {
  const record = await getRecord(env, discordId);
  if (!record) {
    return { ok: false, reason: `<@${discordId}> isn't registered for this audition.` };
  }
  if (!requestPending(record)) {
    return { ok: false, reason: `There's no open request from <@${discordId}>.` };
  }
  const unanswerable = answerRefusal(granted, note);
  if (unanswerable) return { ok: false, reason: unanswerable };

  const ask = record.request!;
  if (granted) {
    const applied = await grantExtension(
      env,
      discordId,
      ask.round,
      ask.days,
      ask.reason,
      by,
      policy,
      now,
    );
    // Refused by the thing that would have done the work — a window that closed
    // while the ask sat there, or a video that arrived first. Said as it came
    // back, and the ask is closed with it: one nobody can grant used to stay
    // pending for good and block asking in the next round.
    if (!applied.ok) {
      await putRecord(env, { ...record, request: voided(ask, now) });
      return { ok: false, reason: `${applied.reason} Their request is closed.` };
    }
  }

  // Re-read, because granting wrote the record. Writing the answer from the
  // copy taken before that would drop the extension it just granted.
  const after = (await getRecord(env, discordId)) ?? record;
  const answered: DiamondsRecord = {
    ...after,
    request: answeredAsk(ask, granted, by, now, note),
  };
  await putRecord(env, answered);

  if (ask.messageId && ask.channelId) {
    try {
      await editMessage(
        env,
        ask.channelId,
        ask.messageId,
        askCard(answered, answered.request!, policy.windowDays),
      );
    } catch (err) {
      console.error("diamonds ask card", err);
    }
  }

  // Granting already DMs them the new deadline, so only a denial has news.
  if (!granted) {
    await dmDancer(env, record, discordId, {
      content:
        `**We can't give you the extra time on this one**, so your deadline ` +
        `stands as it was.\n> ${note.trim().split("\n").join("\n> ")}\n\n` +
        `Sorry to say no. If any of that needs explaining, ask a director.`,
    });
  }

  return { ok: true, record: answered };
}

/**
 * The two-month refusal, shared by starting and submitting.
 *
 * Says the date and points at a director, because by the time anyone reads this
 * the only thing that can help is somebody who can put them back on the list —
 * and they would much rather do that than have this be the end of it.
 */
/**
 * Why a dancer can't act on their audition any more, or nothing if they can.
 *
 * Shared by starting, submitting and asking for time. Each used to check only
 * the clock, and the clock stops counting once the sweep has recorded the
 * expiry — so an expired, withdrawn or finished audition could be started and
 * submitted to again from an old button, revealing the piece.
 */
function closedFor(
  record: DiamondsRecord,
  policy: DiamondsPolicy,
  now: Date,
): { ok: false; reason: string } | undefined {
  if (record.withdrawnAt) {
    return { ok: false, reason: "You've withdrawn from this audition, so there's nothing to do here." };
  }
  if (record.expiredAt) return runOutMessage(record, policy);
  if (auditionResulted(record)) {
    return {
      ok: false,
      reason: "This audition has finished. Press **Where am I in the process?** on the pinned post in #diamonds-bot to see how it ended.",
    };
  }
  return runOut(record, policy, now);
}

function runOut(
  record: DiamondsRecord,
  policy: DiamondsPolicy,
  now: Date,
): { ok: false; reason: string } | undefined {
  if (!runExpired(record, policy.runDays, now, policy.windowDays)) return undefined;
  return runOutMessage(record, policy);
}

function runOutMessage(
  record: DiamondsRecord,
  policy: DiamondsPolicy,
): { ok: false; reason: string } {
  const ends = runEndsAt(record, policy.runDays)!;
  const unix = Math.floor(new Date(ends).getTime() / 1000);
  return {
    ok: false,
    reason:
      `Your ${policy.runDays} days ran out on <t:${unix}:D>, so this audition ` +
      `is closed. You're welcome to audition again once the ` +
      `${policy.retryMonths}-month wait is up. Press **Where am I in the process?** on the pinned post in #diamonds-bot to see the ` +
      `date.`,
  };
}


/**
 * Says so in the directors' channel when a DM bounces, and says what to do.
 *
 * A dancer with DMs off is invisible to this whole process *from their own
 * side*: everything they'd be told arrives by DM, so they see nothing, assume
 * nothing has happened, and wait. Nobody finds out until a director notices a
 * result that won't send. The bot can't reach them to say "open your DMs" —
 * that's the whole problem — so the only place the fact can usefully land is
 * where the two people who *can* reach them are looking.
 *
 * Carries the fix rather than just the failure, because the first question is
 * always "how do they turn that on" and it isn't obvious.
 */
async function dmClosed(env: Env, discordId: string, what: string): Promise<void> {
  await alertDirectors(
    env,
    `⚠️ **Couldn't DM <@${discordId}>** — ${what} hasn't reached them, and ` +
      `nothing has been recorded as sent.\n` +
      `Almost always one setting on their side: **User Settings → Privacy & ` +
      `Safety → Allow direct messages from server members**, which can also be ` +
      `switched off per-server from the RISK Dance server menu. Ask them to turn ` +
      `it on, then run it again.\n` +
      `Until then they can see nothing of their audition, so they won't know ` +
      `anything is waiting.`,
  );
}

/**
 * Whether this person is one of the two who judge Diamonds, and so exempt from
 * the renewal ladder.
 *
 * Read off the Discord role rather than the director list, because they are
 * different sets: the director list runs rank 7's cycles and rank 12's
 * auditions as well, and a director who doesn't judge Diamonds owes their
 * renewal like everybody else.
 *
 * No role configured means nobody is exempt, and an unreadable member means not
 * exempt either — a notice someone can ignore is a smaller failure than a
 * membership that silently stops being enforced.
 */
/**
 * Mentions for a Diamonds card: only the directors who hold the Diamond
 * Director role, because Diamonds is theirs to judge.
 *
 * The role lives in the dance server and the cards in the community one, and a
 * role mention can't reach across servers, so it's the people who hold it,
 * by name. With no role configured, or nobody holding it, every director is
 * mentioned as before rather than nobody. Quiet pings still mean no pings.
 */
async function mentionDiamondDirectors(
  env: Env,
  text: string,
): Promise<{ content: string; allowed_mentions: { parse: string[]; users: string[] } }> {
  const everyone = await mentionDirectors(env, text);
  if (everyone.allowed_mentions.users.length === 0) return everyone; // quiet, or no directors
  // With `director_roles` on, the role's holders are already known: ping them.
  const judgeIds = await getDiamondsJudgeIds(env);
  if (judgeIds) {
    return {
      content: `${judgeIds.map((id) => `<@${id}>`).join(" ")} — ${text}`,
      allowed_mentions: { parse: [], users: judgeIds },
    };
  }
  const roleId = await getDiamondDirectorRoleId(env);
  if (!roleId) return everyone;
  const ids = await getDirectorIds(env);
  const holds = await Promise.all(
    ids.map((id) => judgesDiamonds(env, roleId, id).catch(() => false)),
  );
  const judges = ids.filter((_, i) => holds[i]);
  if (judges.length === 0) return everyone;
  return {
    content: `${judges.map((id) => `<@${id}>`).join(" ")} — ${text}`,
    allowed_mentions: { parse: [], users: judges },
  };
}

async function judgesDiamonds(
  env: Env,
  roleId: string | null,
  discordId: string,
): Promise<boolean> {
  if (!roleId) return false;
  const roles = await memberRoles(env, env.GUILD_DANCE_ID, discordId);
  return !!roles?.includes(roleId);
}

/** Whole calendar days from `since` to `now`, both read as dates in `timeZone`. */
export function calendarDaysBetween(since: string, now: Date, timeZone: string): number {
  const start = new Date(since);
  if (!Number.isFinite(start.getTime())) return 0;
  const date = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(d);
  const a = Date.parse(`${date(start)}T00:00:00Z`);
  const b = Date.parse(`${date(now)}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.round((b - a) / (24 * 60 * 60 * 1000)) : 0;
}

/**
 * The morning's review deadlines, as one message to the Diamond Directors.
 * `days` is whole days since the submission (or registration, for a returning
 * member's Round 0).
 */
export function reviewDeadlineMessage(
  items: readonly { discordId: string; round: Round; days: number }[],
  promiseDays: number,
  runDays: number,
): string {
  const line = (one: { discordId: string; round: Round; days: number }) =>
    `· <@${one.discordId}> — Round ${one.round}, **${one.days} days**`;
  const sorted = [...items].sort((a, b) => b.days - a.days);
  const late = sorted.filter((one) => one.days > promiseDays);
  const today = sorted.filter((one) => one.days === promiseDays);
  const tomorrow = sorted.filter((one) => one.days === promiseDays - 1);
  const parts: string[] = [];
  if (late.length) {
    parts.push(`⏰ **Overdue — past the ${promiseDays} days we promise:**\n${late.map(line).join("\n")}`);
  }
  if (today.length) parts.push(`⏰ **Due today (${promiseDays}-day promise):**\n${today.map(line).join("\n")}`);
  if (tomorrow.length) parts.push(`⏳ **Due tomorrow (${promiseDays}-day promise):**\n${tomorrow.map(line).join("\n")}`);
  return (
    parts.join("\n\n") +
    `\nReview time counts toward their ${runDays} days. \`/director diamonds roster\` has the rest.`
  );
}

async function postReviewDeadlines(
  env: Env,
  items: readonly { discordId: string; round: Round; days: number }[],
  policy: DiamondsPolicy,
): Promise<void> {
  const text = reviewDeadlineMessage(items, policy.reviewMaxDays, policy.runDays);
  // A long list goes out in pieces rather than being refused whole by
  // Discord's 2000-character limit. Only the first piece pings.
  const parts = splitPayload(await mentionDiamondDirectors(env, text));
  for (const [i, part] of parts.entries()) {
    try {
      await postToChannelByName(
        env,
        env.GUILD_COMMUNITY_ID,
        env.CH_DIRECTORS_CONFIRMATION,
        i === 0 ? part : { ...part, allowed_mentions: { parse: [] } },
      );
    } catch (err) {
      // The ping failed; this piece still gets through, unpinged.
      console.error("review deadline ping failed", err);
      await alertDirectors(env, part.content ?? "");
    }
  }
}

/* -------------------------------------------------------------------------- */
/* The daily sweep                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Writes `ours` without undoing what happened since `base` was read.
 *
 * Lays only the fields `ours` changed relative to `base` — top-level, and per
 * round — onto the record as it is now. Used by the daily sweep, which reads a
 * record, DMs somebody, and writes; anything the dancer or a director did in
 * between survives, because the sweep only ever writes its own markers.
 */
async function putPatched(
  env: Env,
  base: DiamondsRecord,
  ours: DiamondsRecord,
): Promise<DiamondsRecord> {
  const fresh = (await getRecord(env, ours.discordId)) ?? ours;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const merged: DiamondsRecord = { ...fresh, rounds: { ...fresh.rounds } };
  for (const key of new Set([...Object.keys(base), ...Object.keys(ours)])) {
    if (key === "rounds") continue;
    const k = key as keyof DiamondsRecord;
    if (!same(base[k], ours[k])) (merged as unknown as Record<string, unknown>)[key] = ours[k];
  }
  for (const round of [0, 1, 2] as Round[]) {
    const was = roundOf(base, round);
    const now = roundOf(ours, round);
    if (same(was, now)) continue;
    const entry: Record<string, unknown> = { ...roundOf(fresh, round) };
    for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
      const k = key as keyof typeof now;
      if (!same(was[k], now[k])) entry[key] = now[k];
    }
    merged.rounds[round] = entry as typeof now;
  }
  await putRecord(env, merged);
  return merged;
}

/**
 * A granted member who has started a renewal but has no registration date.
 *
 * Granted means `memberSince` with no `registeredAt`. Started means the record
 * has any round activity — registering posts the Round 0 card, so even a
 * returning member who owes no cover has a Round 0 entry. Finished auditions are
 * left alone: they aren't a renewal in progress.
 */
export function needsRenewalDate(record: DiamondsRecord): boolean {
  return (
    !!record.memberSince &&
    !record.registeredAt &&
    Object.keys(record.rounds).length > 0 &&
    !auditionFinished(record)
  );
}

/** Every Diamonds set with its cast, for `setsHolding`. Test sets are left to it. */
async function loadDiamondSets(env: Env): Promise<{ dance: DanceRecord; cast: CastRecord | null }[]> {
  const sets = (await listDances(env)).filter((dance) => !!dance.diamonds);
  return Promise.all(sets.map(async (dance) => ({ dance, cast: await getCast(env, dance.id) })));
}

/**
 * The daily pass. Everything in it is keyed to one person's own dates, because
 * after the close date went there are no shared ones left.
 *
 *   window closing   T−1 of their own close time, whoever's window is open
 *   their own date   the day they said they'd start this round
 *   heads-up         ten days sitting on a piece they haven't started
 *   no cover yet     ten days on the list with nothing in — `add` only
 *   run warning      ten days before their 60 are up
 *   run closed       the 60 are up with the rounds unfinished
 *   lapse            their membership date has passed
 *   renewal ladder   60, 30 and 20 days out, most urgent only
 *
 * **One message per person per morning**, and the order above is the order the
 * checks run in — a sweep that can send two things to one person is a sweep
 * nobody trusts the third time. Two exceptions, both deliberate: the run
 * closing and the lapse are not messages but endings, so they sit outside the
 * rule rather than queueing behind an open window's reminder.
 *
 * The heads-up and the no-cover nudge are the ones that matter most. Everything
 * else keys off a window being open or a date approaching, so none of it can
 * reach the person who is simply not starting — and that person is the likeliest
 * to lose a round to nothing at all.
 *
 * It also alerts the directors, once a morning, about ballots they owe past the
 * promised turnaround. That one repeats on purpose: it's the only message here
 * about work still outstanding rather than a moment that has passed.
 */
export async function runDiamondsSweep(
  env: Env,
  timeline: DiamondsTimeline,
  policy: DiamondsPolicy,
  now = new Date(),
): Promise<{
  reminded: number;
  nudged: number;
  /** Kept at 0: the sitting-on-a-piece nudge went with the plan reminder. */
  headsUp: number;
  /** On the list with no cover in — only reachable via `/director diamonds add`. */
  round0: number;
  /** Kept at 0: the planned-start reminder went, the estimate stayed. */
  planned: number;
  /** Delivered feedback nobody has opened, nudged once. */
  unread: number;
  /** Runs with the two-month clock nearly up, warned once. */
  warned: number;
  /** Runs that closed with the rounds unfinished. */
  expired: number;
  renewals: number;
  lapsed: number;
  /** Memberships that have run out but could not be revoked, and why. */
  blocked: number;
  /** Memberships run out but kept on for a running Diamonds set. */
  setHolds: number;
}> {
  let reminded = 0;
  let nudged = 0;
  let headsUp = 0;
  let round0 = 0;
  let planned = 0;
  let unread = 0;
  let warned = 0;
  let expired = 0;
  const timeZone = await getTimeZone(env);
  const overdue: { discordId: string; round: Round; days: number }[] = [];
  let renewals = 0;
  let lapsed = 0;
  let blocked = 0;
  /** Memberships run out but kept on for a running Diamonds set. */
  let setHolds = 0;
  // Read once, and only if somebody's membership has run out today.
  let diamondSets: Promise<{ dance: DanceRecord; cast: CastRecord | null }[]> | undefined;

  // Read once rather than per record, and `null` is a real answer: with no role
  // configured there is nothing to take off anybody, so the lapse pass counts
  // what it would have done and changes nothing.
  const roleId = await getDiamondsRoleId(env);

  // Who judges Diamonds, and so owes no renewal. Read once; the per-member
  // check below only runs for people who actually have a date.
  const judgeRole = await getDiamondDirectorRoleId(env);

  for (const listed of await allRecords(env)) {
    // Read again on arrival rather than trusting the list. The list is read
    // once at the start, and the sweep DMs people as it goes — so by the time
    // it reached a dancer, their copy could be minutes old, and writing it back
    // erased whatever they had done since: a Round 1 video submitted in the
    // final 24 hours, exactly when the closing reminder fires. Found in review.
    const record = (await getRecord(env, listed.discordId)) ?? listed;

    // Withdrawing takes you off the audition, not out of Diamonds: round
    // reminders and renewal reminders both stop, and the membership still ends
    // on its date.
    const quiet = !!record.withdrawnAt;

    // Carried forward rather than re-read: writing the second round from the
    // unpatched record would quietly drop the first round's marker and send its
    // reminder again tomorrow. `saved` is what was last written, so each write
    // lays only the sweep's own changes onto the record as it is now.
    let current = record;
    let saved = record;
    let spoke = false;

    // **One-time repair, harmless to repeat.** Members put on the books with
    // `/director diamonds grant` used to register for their renewal without getting a
    // registration date, so nothing knew a renewal was underway — renewal
    // notices kept coming and the role could lapse mid-audition. `register`
    // sets the date now, but people who registered before that fix won't run
    // it again. Given today's date rather than a guessed earlier one: an
    // earlier date could expire somebody's 60 days on the spot, and the clock
    // they never had should start when it starts working, not before.
    if (needsRenewalDate(current)) {
      current = { ...current, registeredAt: now.toISOString() };
      current = await putPatched(env, saved, current);
        saved = current;
    }

    // Anything that has been sitting on a director's desk longer than the
    // turnaround we promised. Collected here and sent as one message after the
    // loop, because two directors do not want a DM per dancer — and because the
    // useful form of this is a list, which is what makes it obvious when one
    // person has been waiting much longer than the rest.
    if (!quiet) {
      const owed = roundToScore(current, policy.minScores);
      if (owed !== undefined) {
        const since = roundOf(current, owed).submittedAt ?? current.registeredAt;
        // Calendar days on the crew's clock, not 24-hour blocks: the job runs
        // at a different time each day, so counting hours could skip "due
        // tomorrow" or say it twice.
        const waited = since ? calendarDaysBetween(since, now, timeZone) : 0;
        // From the day before the promise runs out: day 4 is "due tomorrow",
        // day 5 "due today", after that overdue.
        if (waited >= policy.reviewMaxDays - 1) {
          overdue.push({ discordId: current.discordId, round: owed, days: waited });
        }
      }
    }

    for (const round of [1, 2] as Round[]) {
      if (spoke || quiet) break;
      const entry = roundOf(current, round);

      if (needsReminder(entry, policy.windowDays, now)) {
        const closes = windowClosesAt(entry, policy.windowDays)!;
        const unix = Math.floor(new Date(closes).getTime() / 1000);
        await dmDancer(env, current, current.discordId, {
          content:
            `⏰ **Round ${round} closes <t:${unix}:R>.** Press **Submit my video** ` +
            `below before then.` +
            (requestPending(current)
              ? ""
              : `\nIf something's gone wrong, press **Ask for more time**.`),
          components: submitRow(!requestPending(current)),
        });
        current = withRound(current, round, { remindedAt: now.toISOString() });
        current = await putPatched(env, saved, current);
        saved = current;
        reminded += 1;
        spoke = true;
        continue;
      }

      // A piece they've had for a while and not started. Once, counted from
      // when the piece actually reached them.
      if (
        needsStartHeadsUp(current, round, policy.headsUpDays, now) &&
        !runExpired(current, policy.runDays, now, policy.windowDays)
      ) {
        const ends = runEndsAt(current, policy.runDays, now);
        const endsUnix = ends ? Math.floor(new Date(ends).getTime() / 1000) : undefined;
        await dmDancer(env, current, current.discordId, {
          content:
            `**Round ${round} — your piece is waiting.** You've had it ` +
            `${policy.headsUpDays} days and haven't started yet. Your ` +
            `${policy.windowDays}-day window opens when you press **Start time now** below.` +
            (endsUnix ? `\nYour audition's ${policy.runDays} days run to <t:${endsUnix}:D>.` : ""),
          components: startRow(round),
        });
        current = withRound(current, round, { startHeadsUpAt: now.toISOString() });
        current = await putPatched(env, saved, current);
        saved = current;
        headsUp += 1;
        spoke = true;
        continue;
      }
    }

    // A window that closed with nothing in. The dancer can't reopen it; the
    // directors can, with \`/director diamonds extend\`, but only if they know. Told once.
    // Only for an audition still running: an expired or finished one can't be
    // reopened, so the note would point at a command that refuses — and on the
    // first sweep it would have fired for every old closed audition at once.
    if (
      !quiet &&
      !auditionFinished(current) &&
      !runExpired(current, policy.runDays, now, policy.windowDays)
    ) {
      for (const round of [1, 2] as Round[]) {
        const entry = roundOf(current, round);
        if (entry.lapseNotedAt || windowState(entry, policy.windowDays, now) !== "lapsed") continue;
        await alertDirectors(
          env,
          `⌛ <@${current.discordId}>'s **Round ${round}** window closed with nothing ` +
            `submitted. \`/director diamonds extend\` reopens it if you want to give them more time.`,
        );
        current = withRound(current, round, { lapseNotedAt: now.toISOString() });
        current = await putPatched(env, saved, current);
        saved = current;
      }
    }

    // On the list with no cover in.
    //
    // Registering is sending the cover now, so a dancer can't put themselves in
    // this state — but `/director diamonds add` still can, and someone a director added
    // is the person least likely to know what they owe. Narrower than it was
    // and worth keeping for exactly that.
    if (!spoke && !quiet && needsRound0Nudge(current, policy.headsUpDays, now)) {
      await dmDancer(env, current, current.discordId, {
        content:
          `**Round 0 — we don't have your cover yet.**\n\n` +
          `A director put you on the Diamonds list rather than you registering ` +
          `yourself, so this may well be the first you've heard of it. Round 0 ` +
          `is a video of your own choosing, and an existing one from the last six ` +
          `months is absolutely fine — nothing to film.\n\n` +
          `Press **Submit my cover** below whenever suits. If ` +
          `you're not sure what this is, ask a director and they'll fill you in.`,
        components: coverRow(),
      });
      current = withRound(current, 0, { startNudgedAt: now.toISOString() });
      current = await putPatched(env, saved, current);
        saved = current;
      round0 += 1;
      spoke = true;
    }

    // There was an "unopened feedback" nudge here, for a dancer who had been
    // sent their pass and not pressed the button that opened Round 1. The
    // button went — the pass now carries the start button itself — and the state
    // went with it: somebody who hasn't started is in the ordinary
    // not-started-yet state, which the heads-up above already covers.

    // The two-month clock. Two passes: a warning while there's still time to do
    // something, then the close itself.
    //
    // The warning sits under `spoke` like the other messages, but the close does
    // not — it isn't a message, it's the audition ending, and someone whose run
    // closed this morning should not be told about their open window instead.
    if (!spoke && !quiet && !current.expiredAt) {
      const left = runDaysLeft(current, policy.runDays, now);
      if (
        left !== undefined &&
        left > 0 &&
        left <= policy.headsUpDays &&
        !current.runWarnedAt &&
        !auditionFinished(current)
      ) {
        const ends = Math.floor(new Date(runEndsAt(current, policy.runDays, now)!).getTime() / 1000);
        await dmDancer(env, current, current.discordId, {
          content:
            `**${left} days left on your audition.**\n\n` +
            `All three rounds need to be finished by <t:${ends}:D> — the ` +
            `${policy.runDays} days run from when you registered. A round takes ` +
            `${policy.windowDays} days and we turn feedback round within ` +
            `${policy.reviewMinDays}–${policy.reviewMaxDays}, so there's still ` +
            `room to do this comfortably.\n\n` +
            `If you're not sure where you are, press **Where am I in the process?** on the pinned post in #diamonds-bot, ` +
            `and a director can help if something's unclear.`,
        });
        current = { ...current, runWarnedAt: now.toISOString() };
        current = await putPatched(env, saved, current);
        saved = current;
        warned += 1;
        spoke = true;
      }
    }

    if (runExpired(current, policy.runDays, now, policy.windowDays)) {
      current = { ...current, expiredAt: now.toISOString() };
      current = await putPatched(env, saved, current);
        saved = current;
      expired += 1;

      const told = await dmDancer(env, current, current.discordId, {
        content:
          `**Your audition has closed.**\n\n` +
          `The ${policy.runDays} days for all three rounds are up, so this one ` +
          `finishes without a result. Thanks for the part of it you did.\n\n` +
          `**You can audition again from <t:${Math.floor(
            new Date(
              retryBlockedUntil({ ...current, expiredAt: now.toISOString() }, policy.retryMonths) ??
                now.toISOString(),
            ).getTime() / 1000,
          )}:D>.** Registering then starts a new audition from Round 0.\n\n` +
          `If something got in the way of this one, do say so to a director — ` +
          `it's useful for us to know.`,
      });
      await alertDirectors(
        env,
        `⌛ **<@${current.discordId}>'s audition has closed** — ${policy.runDays} days ` +
          `up with the rounds unfinished.` +
          (told ? "" : ` ⚠️ Couldn't DM them, so they've not been told.`) +
          `\n\`/director diamonds add\` puts them back on if you want to.`,
      );
      await refreshCurrentCard(env, current, policy);
      continue;
    }

    // Membership running out, which is the one thing in this sweep that changes
    // something outside the bot.
    //
    // Ahead of the notices and outside the `spoke` rule, because it isn't a
    // message — it's a fact, and someone whose membership ran out this morning
    // should not be told about their open window instead.
    // A Diamond Director owes no renewal, so a hold left from before has nothing to hold.
    if (current.setHold && (await judgesDiamonds(env, judgeRole, current.discordId))) {
      current = { ...current, setHold: undefined };
      current = await putPatched(env, saved, current);
      saved = current;
    }
    if (membershipLapsed(current, now) && !(await judgesDiamonds(env, judgeRole, current.discordId))) {
      // Cast in a Diamonds set that's still running: the role stays until it's
      // finished (setHold.ts). Checked every morning, so it comes off the
      // morning after the last set ends or they're taken out of it.
      const held = roleId && (await isEnabled(env, "diamonds_set_hold"))
        ? setsHolding(await (diamondSets ??= loadDiamondSets(env)), current.discordId)
        : [];
      if (held.length > 0) {
        const names = held.map((set) => set.name);
        if (!current.setHold) {
          const ranTo = Math.floor(new Date(current.enforcedAt!).getTime() / 1000);
          current = { ...current, setHold: { at: now.toISOString(), sets: names } };
          current = await putPatched(env, saved, current);
          saved = current;
          const said = holdStartMessages(current.discordId, ranTo, names);
          const told = await dmDancer(env, current, current.discordId, { content: said.dancer });
          await alertDirectors(env, said.directors + (told ? "" : ` ⚠️ Couldn't DM them, so they've not been told.`));
        } else if (holdRunningLong(current.setHold, now)) {
          current = { ...current, setHold: { ...current.setHold, flaggedAt: now.toISOString() } };
          current = await putPatched(env, saved, current);
          saved = current;
          await alertDirectors(env, holdLongMessage(current.discordId, names));
        }
        setHolds += 1;
        continue;
      }

      if (!roleId) {
        // Fail closed. Marking somebody as revoked while the role stayed on is
        // the one failure here nobody would ever notice.
        blocked += 1;
      } else {
        try {
          await removeRole(env, env.GUILD_DANCE_ID, current.discordId, roleId);
        } catch (err) {
          console.error("diamonds lapse", err);
          blocked += 1;
          continue;
        }

        // Read before `withLapse` clears it. The message names the date the
        // membership ran to, which may be weeks back if it passed while they
        // were mid-audition — and `withLapse` is what makes it unreadable.
        const ranTo = Math.floor(new Date(current.enforcedAt!).getTime() / 1000);
        // Also read before: how their re-audition ended, if they had one, and
        // the wait it started — so the goodbye doesn't tell someone who just
        // failed that they can go again whenever they like.
        const goodbye = lapseMessages(
          current.discordId,
          ranTo,
          renewalEnding(current),
          retryBlocked(current, policy.retryMonths, now),
        );

        current = withLapse(current, now.toISOString());
        current = await putPatched(env, saved, current);
        saved = current;
        lapsed += 1;

        // The DM is *after* the role comes off and cannot stop it. A membership
        // that could only end if the person were reachable would make closed
        // DMs a way to stay a Diamond for ever.
        const told = await dmDancer(env, current, current.discordId, { content: goodbye.dancer });

        await alertDirectors(
          env,
          goodbye.directors + (told ? "" : ` ⚠️ Couldn't DM them, so they've not been told.`),
        );
        continue;
      }
    }

    // Membership, which is the one message here that isn't about a round.
    //
    // Last, and behind `spoke`, because everything above means they are already
    // mid-audition: a person who is being reminded to submit does not also need
    // telling that failing to re-audition will remove them.
    //
    // Not after withdrawing, either: someone who dropped their renewal audition
    // knows where they stand, and the role still comes off on their date.
    if (!spoke && !current.withdrawnAt) {
      const due = noticeDue(current, policy.noticeDays, now);
      if (due && !(await judgesDiamonds(env, judgeRole, current.discordId))) {
        await dmDancer(
          env,
          current,
          current.discordId,
          renewalNotice(
            current.enforcedAt!,
            due.daysLeft,
            policy,
            retryBlocked(current, policy.retryMonths, now),
          ),
        );
        current = {
          ...current,
          // Every rung this one answers for, not just the one sent — so the
          // staler, gentler notices can never arrive after the urgent one.
          renewalNoticedAt: {
            ...(current.renewalNoticedAt ?? {}),
            ...Object.fromEntries(due.covers.map((rung) => [String(rung), now.toISOString()])),
          },
        };
        current = await putPatched(env, saved, current);
        saved = current;
        renewals += 1;
      }
    }

    // Cards show where the dancer is now — how long a piece has waited, how
    // much of a window is left — so a running audition's card is redrawn once
    // a day, which also corrects any card an action left behind.
    if (!auditionFinished(current)) await refreshCurrentCard(env, current, policy);
  }

  // One message to the Diamond Directors, every morning there is anything due
  // or late, pinging them: due tomorrow (day 4), due today (day 5), and
  // overdue after that.
  //
  // No marker and no "once": this is about work still outstanding, so it
  // repeats daily while anything is late and stops the day the list empties.
  if (overdue.length > 0) {
    await postReviewDeadlines(env, overdue, policy);
  }

  return {
    reminded,
    nudged,
    headsUp,
    round0,
    planned,
    unread,
    warned,
    expired,
    renewals,
    lapsed,
    blocked,
    setHolds,
  };
}

/**
 * What the dancer and the directors are told when a membership runs out.
 *
 * Says how it ran out. "No re-audition" was the only version, and it was wrong
 * for anyone whose re-audition failed, was withdrawn or ran out of time — and
 * "re-audition whenever you like" was wrong for them too, since those endings
 * start the wait before they can register again.
 */
export function lapseMessages(
  discordId: string,
  ranTo: number,
  ending: RenewalEnding | undefined,
  blockedUntil: string | undefined,
): { dancer: string; directors: string } {
  const date = `<t:${ranTo}:D>`;
  const why: Record<RenewalEnding, { dancer: string; directors: string }> = {
    failed: { dancer: "your re-audition didn't pass", directors: "their re-audition didn't pass" },
    withdrew: { dancer: "you withdrew from your re-audition", directors: "they withdrew from their re-audition" },
    expired: { dancer: "your re-audition ran out of time", directors: "their re-audition ran out of time" },
    practice: { dancer: "a practice run doesn't renew membership", directors: "they were on a practice run, which doesn't renew" },
  };
  const again = blockedUntil
    ? `**You can re-audition from <t:${Math.floor(new Date(blockedUntil).getTime() / 1000)}:D>.** ` +
      `Register then and you go through the rounds again; passing puts you back on ` +
      `with a new date. We'd be glad to see you go again.`
    : `**You can re-audition whenever you like.** Register and you go through the ` +
      `rounds again; passing puts you back on with a new date. We'd be glad to see ` +
      `you go again.`;
  const dancer = ending
    ? `**Your Diamonds membership has ended.**\n\n` +
      `It ran to ${date}, and ${why[ending].dancer}, so the role has come off for now.\n\n` +
      `${again}\n\nAny questions, just ask a director.`
    : `**Your Diamonds membership has ended.**\n\n` +
      `It ran to ${date}, and membership is renewed by re-auditioning — so the ` +
      `role has come off for now.\n\n${again}\n\nAny questions, just ask a director.`;
  const directors =
    `💎 **<@${discordId}> has come off Diamonds** — their membership ran out ${date}` +
    (ending ? ` and ${why[ending].directors}.` : ` with no re-audition.`);
  return { dancer, directors };
}

/**
 * The renewal notice, which narrows as the date gets closer.
 *
 * Never says "you will be removed" at sixty days. The first rung is a diary
 * entry, the second is a request to pick a week, and only the last one — the
 * rung set at roughly the length of the audition itself — says what happens if
 * nothing does. A removal warning repeated three times is a removal warning
 * nobody reads.
 */
function renewalNotice(
  enforcedAt: string,
  daysLeft: number,
  policy: DiamondsPolicy,
  blockedUntil: string | undefined,
): MessagePayload {
  const unix = Math.floor(new Date(enforcedAt).getTime() / 1000);
  const date = `<t:${unix}:D>`;

  // Telling someone to re-audition when they can't is worse than saying nothing.
  // This is the member who dropped a re-audition: the wait is running, their
  // date is coming, and the only thing that can help is a director.
  if (blockedUntil && new Date(blockedUntil).getTime() > new Date(enforcedAt).getTime()) {
    const until = Math.floor(new Date(blockedUntil).getTime() / 1000);
    return {
      content:
        `**Your Diamonds membership runs to ${date}.**\n\n` +
        `You can't re-audition before <t:${until}:D> — that's the ` +
        `${policy.retryMonths}-month wait after an audition that didn't go ` +
        `through, and it runs past your renewal date. So as things stand the ` +
        `role comes off on ${date}.\n\n` +
        `Worth a word with a director if you'd like to talk it through.`,
    };
  }
  const needed = policy.reviewMaxDays + policy.windowDays + policy.reviewMaxDays + policy.windowDays;
  const final = policy.noticeDays[0] ?? 0;

  if (daysLeft > (policy.noticeDays[1] ?? 30)) {
    return {
      content:
        `**Your Diamonds membership runs to ${date}** — about two months away.\n\n` +
        `Membership is renewed by re-auditioning, and passing sets a new date.\n\n` +
        `Nothing to do today — just worth knowing the date. Any questions, ask ` +
        `a director.`,
    };
  }

  if (daysLeft > final) {
    return {
      content:
        `**A month to ${date}**, when your Diamonds membership is up for ` +
        `renewal.\n\n` +
        `A re-audition takes about ${needed} days end to end — three rounds, ` +
        `two windows and our turnaround — so this is a good point to start ` +
        `thinking about which week suits. Press **Where am I in the process?** on the pinned post in #diamonds-bot ` +
        `to see where you stand.\n\n` +
        `Any questions, ask a director.`,
    };
  }

  return {
    content:
      `**${daysLeft} days to ${date}.**\n\n` +
      `That's about as long as a re-audition takes, so renewing this term means ` +
      `starting about now. If you haven't re-auditioned by ${date} the Diamonds ` +
      `role comes off, and you'd be welcome to audition again whenever you ` +
      `like.\n\n` +
      `Any questions, ask a director.`,
  };
}

/**
 * The daily job's entry point.
 *
 * Reads the flag here rather than at the endpoint so that turning Diamonds off
 * stops the DMs too — a reminder about an audition that has been called off is
 * worse than no reminder.
 */
export async function runDiamondsDaily(
  env: Env,
): Promise<
  | {
      reminded: number;
      nudged: number;
      headsUp: number;
      round0: number;
      planned: number;
      unread: number;
      warned: number;
      expired: number;
      renewals: number;
      lapsed: number;
      blocked: number;
      setHolds: number;
    }
  | { skipped: "flag off" }
> {
  if (!(await isEnabled(env, "diamonds"))) return { skipped: "flag off" };
  const [timeline, policy] = await Promise.all([
    getDiamondsTimeline(env),
    getDiamondsPolicy(env),
  ]);
  return runDiamondsSweep(env, timeline, policy, new Date());
}

/* -------------------------------------------------------------------------- */
/* Scoring                                                                     */
/* -------------------------------------------------------------------------- */

export interface ScoreInput {
  /** Round 0: pass or fail, and nothing else. */
  verdict?: Verdict;
  /** Round 1: where the one named thing sits now. */
  targetScore?: number;
  /** Round 2: the four dimensions. */
  scores?: Scores;
}

/** Said to a director without the Diamonds Director role who tries to score. */
export const NOT_A_JUDGE =
  "Only Diamonds Directors score. You can still write feedback, send results and use the other Diamonds tools.";

export type ScoreResult =
  | {
      ok: true;
      record: DiamondsRecord;
      round: Round;
      tally: Tally;
      splits: Split[];
      settled?: Settled;
      warning?: string;
    }
  | { ok: false; reason: string };

/**
 * One director's ballot on whichever round is waiting to be scored.
 *
 * Sealed: the reply says how many ballots are in and nothing else until the
 * last one lands. With two directors the first number would otherwise decide
 * the second, which is the argument in DIAMONDS.md and the reason
 * `src/trainees/review.ts` does the same.
 *
 * Rescoring is allowed — a ballot is overwritten, not accumulated — so the
 * conversation that follows a wide split can actually change something. What
 * can't change is a sealed baseline or a sent result.
 */
export async function scoreRound(
  env: Env,
  discordId: string,
  by: string,
  input: ScoreInput,
  policy: DiamondsPolicy,
  now: Date,
): Promise<ScoreResult> {
  // With `director_roles` on, only Diamonds Directors score. Ballots already
  // cast stay counted, so a round someone else started can still settle.
  const judges = await getDiamondsJudgeIds(env);
  if (judges && !judges.includes(by)) {
    return { ok: false, reason: NOT_A_JUDGE };
  }

  const record = await getRecord(env, discordId);
  if (!record) {
    return { ok: false, reason: `<@${discordId}> isn't registered for this audition.` };
  }

  const round = roundToScore(record, policy.minScores);
  if (round === undefined) {
    return {
      ok: false,
      reason:
        `Nothing of <@${discordId}>'s is waiting to be scored. Either they haven't ` +
        `submitted yet, or every round they have submitted already has its result.`,
    };
  }

  // A returning member's Round 0 has no call either: they always go through.
  if (round === 0 && feedbackOnlyRoundZero(record)) {
    return {
      ok: false,
      reason: "Returning Diamonds' Round 0 is feedback only — no pass or fail, they go through. Use *Your feedback* on the card.",
    };
  }

  // Practice Round 0 has no call: it's feedback only.
  if (round === 0 && isPractice(record, 0)) {
    return {
      ok: false,
      reason: "This Round 0 is practice — no pass or fail, just feedback. Use *Your feedback* on the card.",
    };
  }

  const ballot: Ballot = {
    verdict: input.verdict,
    scores: input.scores,
    targetScore: input.targetScore,
    at: now.toISOString(),
  };
  const shaped = ballotComplete(round, ballot);
  if (!shaped.ok) return { ok: false, reason: shaped.reason };

  if (roundOf(record, round).resultSentAt) {
    return {
      ok: false,
      reason: `Round ${round}'s result has already gone to <@${discordId}>. It can't be unsent.`,
    };
  }

  const withBallot: DiamondsRecord = withRound(record, round, {
    ballots: { ...(roundOf(record, round).ballots ?? {}), [by]: ballot },
    // A new score means a new decision: "pass anyway" was about the old one.
    ...(round === 1 && roundOf(record, 1).passAnyway ? { passAnyway: undefined } : {}),
    // Likewise a changed Round 0 call: the final call was about the old split.
    ...(round === 0 && roundOf(record, 0).finalCall ? { finalCall: undefined } : {}),
  });

  const counted = tally(roundOf(withBallot, round), policy.minScores);
  const splits = ballotSplits(roundOf(withBallot, round));
  // Round 0 no longer sends itself when the second verdict lands: it's read
  // back and sent from the card like the other rounds. This only says what's
  // still holding it, or that it's ready.
  let updated = withBallot;
  let warning: string | undefined;
  // (The ballot receipt says what's next for Round 0, so no warning here.)

  updated = await putMerged(env, record, updated, by);
  await refreshReviewCard(env, updated, round, policy);
  return {
    ok: true,
    record: updated,
    round,
    tally: counted,
    splits,
    settled: settleRound(updated, round, policy),
    warning,
  };
}

/**
 * The call on a split Round 0, recorded by either director once they've talked
 * it through.
 *
 * "Talked it through" is checked rather than trusted: both directors who voted
 * have to have posted in the card's thread since the second ballot. Nothing
 * goes to the dancer from here — the result still goes out through Review &
 * send — and changing a vote clears it.
 */
export async function setFinalCall(
  env: Env,
  discordId: string,
  by: string,
  verdict: Verdict,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult> {
  // Deciding pass or fail is scoring: Diamonds Directors only, with director_roles on.
  const judges = await getDiamondsJudgeIds(env);
  if (judges && !judges.includes(by)) return { ok: false, reason: NOT_A_JUDGE };
  const record = await getRecord(env, discordId);
  if (!record) return { ok: false, reason: `<@${discordId}> isn't registered for this audition.` };
  if (roundToScore(record, policy.minScores) !== 0) {
    return { ok: false, reason: `<@${discordId}> has no Round 0 waiting on a decision.` };
  }
  if (feedbackOnlyRoundZero(record)) {
    return { ok: false, reason: "Returning Diamonds' Round 0 has no call to make — they go through." };
  }
  const entry = roundOf(record, 0);
  const counted = tally(entry, policy.minScores);
  if (!counted.complete || counted.verdict !== "split") {
    return { ok: false, reason: "There's no split to decide — the two of you agree." };
  }

  // The discussion, checked. Since the later of the two ballots: talk before
  // the split doesn't count as talking about it.
  const voters = Object.keys(entry.ballots ?? {});
  const splitAt = new Date(
    Math.max(...Object.values(entry.ballots ?? {}).map((one) => new Date(one.at).getTime())),
  );
  if (!record.reviewThreadId) {
    return {
      ok: false,
      reason:
        "This card has no thread to talk it through in, so I can't check the " +
        "discussion happened. Talk it over, then one of you change your vote so you agree.",
    };
  }
  let spoke: Set<string>;
  try {
    spoke = await authorsSince(env, record.reviewThreadId, splitAt);
  } catch (err) {
    console.error("diamonds final call: thread", err);
    return {
      ok: false,
      reason: "Couldn't read the card's thread to check you've talked it through. Try again in a minute.",
    };
  }
  const silent = voters.filter((id) => !spoke.has(id));
  if (silent.length > 0) {
    return {
      ok: false,
      reason:
        `Talk it through in the card's thread first — I haven't seen ` +
        `${silent.map((id) => `<@${id}>`).join(" or ")} post there since the split.`,
    };
  }

  const updated = withRound(record, 0, { finalCall: { verdict, by, at: now.toISOString() } });
  const saved = await putMerged(env, record, updated, by);
  await refreshReviewCard(env, saved, 0, policy);
  const ready = documentReady(saved, policy.minScores);
  return {
    ok: true,
    record: saved,
    warning: ready.ok ? "Round 0 is ready: *Review & send* on the card." : ready.reason,
  };
}

/** Why a round can't be reset, or nothing if it can. */
export function resetRefusal(
  record: DiamondsRecord | null,
  round: Round,
  policy: { runDays: number; windowDays: number },
  now: Date,
): string | undefined {
  if (!record) return "They aren't registered for this audition.";
  if (record.withdrawnAt) return "They've withdrawn from this audition.";
  if (record.expiredAt) return "Their audition closed when their 60 days ran out.";
  const entry = roundOf(record, round);
  const sent = entry.resultSentAt ?? (round === 0 ? record.document?.deliveredAt : undefined);
  if (sent) {
    return (
      `Their Round ${round} result has been sent. Undo it first ` +
      `(\`/director diamonds undo-result\`), then reset — two separate decisions.`
    );
  }
  const started =
    !!entry.windowOpenedAt ||
    !!entry.submittedAt ||
    Object.keys(entry.ballots ?? {}).length > 0 ||
    Object.keys(entry.feedback ?? {}).length > 0 ||
    Object.keys(entry.docs ?? {}).length > 0;
  if (!started) return `Their Round ${round} hasn't started, so there's nothing to reset.`;
  if (round > 0 && !entry.assignedPiece) {
    return `They have no Round ${round} piece to start again — put one up with \`/director diamonds assign\`.`;
  }
  // A reset takes away what pauses their 60 days (a round with you, a window
  // open), so with too little left the daily check would close the audition
  // before they could do it. Time is given by hand, first.
  const ends = runEndsAt(record, policy.runDays, now);
  if (ends && new Date(ends).getTime() - now.getTime() < policy.windowDays * 24 * 60 * 60 * 1000) {
    return (
      `Less than ${policy.windowDays} days are left of their ${policy.runDays}, so a reset would ` +
      `let their audition close before they could do the round. Give them more time ` +
      `first (\`/director diamonds extend what:Their 60 days\`), then reset.`
    );
  }
  return undefined;
}

/**
 * Puts a round back to not-started so the dancer can do it again: their
 * window, video, votes, scores and feedback for that round, and any request
 * for more time on it, are cleared. Their 60 days are unchanged. Round 1/2 get
 * a fresh Start button in the DM; a newcomer's Round 0 asks for a new cover.
 * Optionally swaps the piece in the same step.
 */
export async function resetRound(
  env: Env,
  discordId: string,
  round: Round,
  by: string,
  reason: string,
  message: string,
  policy: DiamondsPolicy,
  now: Date,
  newPiece?: { link: string; section?: string },
): Promise<FlowResult> {
  const record = await getRecord(env, discordId);
  const refused = resetRefusal(record, round, policy, now);
  if (refused) return { ok: false, reason: refused };
  if (!reason.trim()) return { ok: false, reason: "Give a reason — it's kept on the record." };
  if (!message.trim()) return { ok: false, reason: "The message to them is empty." };

  const entry = roundOf(record!, round);
  // Everything about the attempt goes; the piece (and what it tests) stays,
  // unless a new one is given, and so does the card.
  const kept: RoundRecord = {
    assignedPiece: newPiece?.link.trim() || entry.assignedPiece,
    assignedAt: newPiece ? now.toISOString() : entry.assignedAt,
    section: newPiece ? newPiece.section?.trim() || undefined : entry.section,
    reviewMessageId: entry.reviewMessageId,
    reviewChannelId: entry.reviewChannelId,
    // Handed back today: the "you haven't started yet" reminders count from
    // now, not from when the piece first went up (or when they registered).
    ...(round === 0 ? { startNudgedAt: now.toISOString() } : { startHeadsUpAt: now.toISOString() }),
  };
  let updated: DiamondsRecord = { ...record!, rounds: { ...record!.rounds, [round]: kept } };
  if (round === 0) {
    // Round 0's feedback lives on the record as well as the round.
    updated = { ...updated, document: undefined };
  }
  if (updated.request?.round === round) updated = { ...updated, request: undefined };
  updated = {
    ...updated,
    changes: [
      ...(updated.changes ?? []),
      { by, at: now.toISOString(), action: `reset Round ${round}`, reason: reason.trim() },
    ],
  };

  const saved = await putPatched(env, record!, updated);
  await refreshCurrentCard(env, saved, policy);
  const told = await dmDancer(env, saved, discordId, {
    content: message.trim(),
    // Round 1 and 2 are started by them; Round 0 for a newcomer is a new
    // cover, sent with its own button; a returning Diamond has nothing to do.
    ...(round > 0
      ? { components: startRow(round) }
      : saved.cohort === "new"
        ? { components: coverRow() }
        : {}),
  });
  if (saved.reviewThreadId) {
    try {
      await postMessage(env, saved.reviewThreadId, {
        content: `🔄 <@${by}> reset <@${discordId}>'s Round ${round}.\n> ${reason.trim()}`,
        allowed_mentions: { parse: [] },
      });
    } catch (err) {
      console.error("diamonds reset: thread note", err);
    }
  }
  return {
    ok: true,
    record: saved,
    warning: told ? undefined : `Reset, but couldn't DM <@${discordId}> — tell them yourself.`,
  };
}

/** Why a sent result can't be undone, or nothing if it can. */
export function undoRefusal(
  record: DiamondsRecord | null,
  round: Round,
  runDays: number,
  now: Date,
): string | undefined {
  if (!record) return "They aren't registered for this audition.";
  if (record.withdrawnAt) return "They've withdrawn from this audition.";
  // Undoing would quietly reopen it; reopening is its own, deliberate step.
  if (record.expiredAt) {
    return (
      "Their audition closed when their 60 days ran out. Reopen it first " +
      "(that's coming with *status-change*), then undo."
    );
  }
  // Undoing the result that ended their audition, after their 60 days: that
  // would hand back an audition with no time left. Time is given by hand.
  const ends = runEndsAt(record, runDays, now);
  if (auditionFinished(record) && ends && now.getTime() > new Date(ends).getTime()) {
    return (
      `Their ${runDays} days are up, so undoing this would reopen an audition with ` +
      `no time left. Give them more first (\`/director diamonds extend what:Their 60 days\`), then undo.`
    );
  }
  const entry = roundOf(record, round);
  const sent = entry.resultSentAt ?? (round === 0 ? record.document?.deliveredAt : undefined);
  if (!sent) return `Their Round ${round} result hasn't been sent, so there's nothing to undo.`;
  // A Round 2 pass sent before undo kept track of what it changed: undoing it
  // could take away a membership or role they already had. Refused, not guessed.
  if (round === 2 && entry.outcome === "passed" && !entry.membershipChange) {
    return (
      "This pass was sent before the bot kept track of what a pass changes, so " +
      "undoing it here could take away a membership they already had. Fix this " +
      "one by hand (`/director diamonds grant` sets their date)."
    );
  }
  if (round < 2) {
    const next = roundOf(record, (round + 1) as Round);
    if (next.windowOpenedAt || next.submittedAt) {
      return (
        `They've already started Round ${round + 1}, so this can't be undone from ` +
        `here — that needs *Reset a round*, which isn't built yet.`
      );
    }
  }
  return undefined;
}

/**
 * Undoes a result sent by mistake: the round goes back to decided-but-not-sent,
 * with its votes, scores and feedback kept, so it can be fixed and sent again.
 *
 * What the result set in motion is taken back with it: a Round 2 pass's role
 * and membership date (a renewing member's old date is put back), practice
 * taken after a fail, and the 6-month wait (which comes from the fail itself).
 * They're told in the words the director wrote; the change is kept on the
 * record and posted in their thread.
 */
export async function undoResult(
  env: Env,
  discordId: string,
  round: Round,
  by: string,
  reason: string,
  message: string,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult> {
  const record = await getRecord(env, discordId);
  const refused = undoRefusal(record, round, policy.runDays, now);
  if (refused) return { ok: false, reason: refused };
  if (!reason.trim()) return { ok: false, reason: "Give a reason — it's kept on the record." };
  if (!message.trim()) return { ok: false, reason: "The message to them is empty." };

  const entry = roundOf(record!, round);
  const warnings: string[] = [];
  let updated: DiamondsRecord = withRound(record!, round, {
    resultSentAt: undefined,
    outcome: undefined,
    outcomeAt: undefined,
    scoredAgainst: undefined,
    sentText: undefined,
  });
  if (round === 0 && updated.document?.deliveredAt) {
    updated = { ...updated, document: { ...updated.document, deliveredAt: undefined } };
  }
  // Practice taken on the strength of this fail.
  if (entry.outcome === "failed" && updated.practiceFrom === round + 1) {
    updated = { ...updated, practiceFrom: undefined };
  }
  // A Round 2 pass: exactly what it changed, put back.
  const change = entry.membershipChange;
  if (round === 2 && entry.outcome === "passed" && change) {
    if (change.setDate) {
      updated = {
        ...updated,
        memberSince: change.before.memberSince,
        enforcedAt: change.before.enforcedAt,
        renewalNoticedAt: change.before.renewalNoticedAt as DiamondsRecord["renewalNoticedAt"],
        lapsedAt: change.before.lapsedAt,
        setHold: change.before.setHold,
      };
    }
    if (change.roleAdded === "unknown") {
      warnings.push(
        "When this pass went out, Discord couldn't say whether they already had the " +
        "Diamonds role, so it's been left on. Check it by hand.",
      );
    } else if (change.roleAdded) {
      const roleId = await getDiamondsRoleId(env);
      if (roleId) {
        try {
          await removeRole(env, env.GUILD_DANCE_ID, discordId, roleId);
        } catch (err) {
          console.error("diamonds undo: role", err);
          warnings.push("The Diamonds role didn't come off — remove it by hand.");
        }
      }
    }
    updated = withRound(updated, 2, { membershipChange: undefined });
  }
  updated = {
    ...updated,
    changes: [
      ...(updated.changes ?? []),
      { by, at: now.toISOString(), action: `undid the Round ${round} result`, reason: reason.trim() },
    ],
  };

  const saved = await putPatched(env, record!, updated);
  await refreshCurrentCard(env, saved, policy);
  const told = await dmDancer(env, saved, discordId, { content: message.trim() });
  if (!told) warnings.push(`Couldn't DM <@${discordId}> — tell them yourself.`);
  if (saved.reviewThreadId) {
    try {
      await postMessage(env, saved.reviewThreadId, {
        content: `↩️ <@${by}> undid <@${discordId}>'s Round ${round} result.\n> ${reason.trim()}`,
        allowed_mentions: { parse: [] },
      });
    } catch (err) {
      console.error("diamonds undo: thread note", err);
    }
  }
  return { ok: true, record: saved, warning: warnings.join("\n") || undefined };
}

/**
 * Whether someone practising from the start can be switched to a real
 * audition: only until their Round 0 feedback has gone, because nothing has
 * been judged before that (practice Round 0 has no votes).
 */
export function practiceSwitchRefusal(record: DiamondsRecord | null): string | undefined {
  if (!record) return "They aren't registered for this audition.";
  if (record.practiceFrom !== 0) return "They aren't practising from the start, so there's nothing to switch.";
  if (record.withdrawnAt || record.expiredAt) return "Their audition has finished.";
  if (roundOf(record, 0).resultSentAt || record.document?.deliveredAt) {
    return (
      "Their practice Round 0 feedback has already been sent, so the switch would " +
      "need Round 0 reset first — that isn't built yet. Tell me and I'll prioritise it."
    );
  }
  return undefined;
}

/**
 * Switches a dancer who registered as practice by mistake to a real audition.
 *
 * Their cover and any feedback already written stay; Round 0 becomes a normal
 * one with Pass and Fail. They're told in the words the director wrote, and the
 * change is kept on the record and posted in their thread.
 */
export async function switchToReal(
  env: Env,
  discordId: string,
  by: string,
  reason: string,
  message: string,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult> {
  const record = await getRecord(env, discordId);
  const refused = practiceSwitchRefusal(record);
  if (refused) return { ok: false, reason: refused };
  if (!reason.trim()) return { ok: false, reason: "Give a reason — it's kept on the record." };
  if (!message.trim()) return { ok: false, reason: "The message to them is empty." };

  const updated: DiamondsRecord = {
    ...record!,
    practiceFrom: undefined,
    changes: [
      ...(record!.changes ?? []),
      { by, at: now.toISOString(), action: "practice → real audition", reason: reason.trim() },
    ],
  };
  // Only its own fields, onto whatever is stored now: a director's ballot or
  // feedback saved a moment ago isn't overwritten.
  const saved = await putPatched(env, record!, updated);
  await refreshCurrentCard(env, saved, policy);

  const told = await dmDancer(env, saved, discordId, { content: message.trim() });
  if (updated.reviewThreadId) {
    try {
      await postMessage(env, updated.reviewThreadId, {
        content:
          `🔁 <@${by}> switched <@${discordId}> from practice to a real audition. ` +
          (updated.cohort === "returning"
            ? `Round 0 is now their real feedback, with their Round 1 piece.`
            : `Round 0 is now a normal call.`) +
          `\n> ${reason.trim()}`,
        allowed_mentions: { parse: [] },
      });
    } catch (err) {
      console.error("diamonds switch: thread note", err);
    }
  }
  return {
    ok: true,
    record: saved,
    warning: told ? undefined : `Switched, but couldn't DM <@${discordId}> — tell them yourself.`,
  };
}

/**
 * Moving someone on to Round 2 although Round 1 missed the standard — or
 * taking that back. Either director, any time before the result is sent.
 *
 * Recorded against the score it was decided on, so a rescore undoes it rather
 * than carrying it over to numbers nobody looked at. Nothing goes to the
 * dancer from here: the result still goes out through Review & send, which
 * now reads as a pass that tells them the standard is still to meet.
 */
export async function setPassAnyway(
  env: Env,
  discordId: string,
  by: string,
  on: boolean,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult> {
  // Deciding pass or fail is scoring: Diamonds Directors only, with director_roles on.
  const judges = await getDiamondsJudgeIds(env);
  if (judges && !judges.includes(by)) return { ok: false, reason: NOT_A_JUDGE };
  const record = await getRecord(env, discordId);
  if (!record) return { ok: false, reason: `<@${discordId}> isn't registered for this audition.` };

  if (roundToScore(record, policy.minScores) !== 1) {
    return { ok: false, reason: `<@${discordId}> has no Round 1 waiting on a decision.` };
  }
  const entry = roundOf(record, 1);
  if (isPractice(record, 1)) {
    return { ok: false, reason: "This is a practice round — there's nothing to pass." };
  }
  const counted = tally(entry, policy.minScores);
  if (!on) {
    if (!entry.passAnyway) return { ok: false, reason: "There's no pass anyway to undo." };
    const cleared = withRound(record, 1, { passAnyway: undefined });
    const saved = await putMerged(env, record, cleared, by);
    await refreshReviewCard(env, saved, 1, policy);
    return { ok: true, record: saved };
  }
  const plain = settleRound({ ...record, rounds: { ...record.rounds, 1: { ...entry, passAnyway: undefined } } }, 1, policy);
  if (!plain || counted.targetScore === undefined) {
    return { ok: false, reason: "Both scores have to be in first." };
  }
  if (plain.outcome === "advanced") {
    return { ok: false, reason: `<@${discordId}> met the standard, so they're through already.` };
  }

  const updated = withRound(record, 1, {
    passAnyway: on ? { by, at: now.toISOString(), after: counted.targetScore } : undefined,
  });
  const saved = await putMerged(env, record, updated, by);
  await refreshReviewCard(env, saved, 1, policy);
  return { ok: true, record: saved };
}

/**
 * One director's note on a round, written whenever suits them.
 *
 * Overwrites rather than appends — it's their note, not a thread — and never
 * refuses on timing. The text stays sealed until the round settles, so writing
 * early costs nothing and tells nobody anything.
 */
export async function noteRound(
  env: Env,
  discordId: string,
  by: string,
  text: string,
  policy: DiamondsPolicy,
  now: Date,
): Promise<FlowResult & { round?: Round; sealed?: boolean }> {
  const record = await getRecord(env, discordId);
  if (!record) {
    return { ok: false, reason: `<@${discordId}> isn't registered for this audition.` };
  }

  const round = roundToScore(record, policy.minScores);
  if (round === undefined) {
    return {
      ok: false,
      reason: `Nothing of <@${discordId}>'s is open for feedback right now.`,
    };
  }
  if (round === 0) {
    return {
      ok: false,
      reason:
        "Round 0's feedback is the written document — `/director diamonds feedback` opens " +
        "that form instead.",
    };
  }

  const note = text.trim();
  if (!note) return { ok: false, reason: "Nothing written." };

  const entry = roundOf(record, round);
  const updated = await putMerged(
    env,
    record,
    withRound(record, round, {
      feedback: { ...(entry.feedback ?? {}), [by]: { text: note, at: now.toISOString() } },
    }),
    by,
  );

  return {
    ok: true,
    record: updated,
    round,
    sealed: !feedbackRevealed(updated, round, policy),
  };
}

/**
 * Writes a director's change without erasing the other director's.
 *
 * Every write here is the whole record, read at the start of the action and
 * put at the end — and scoring can DM somebody in between. So two directors
 * acting close together each saved their own copy, and the second put erased
 * the first one's ballot, note or document with nothing said. This re-reads the
 * record just before writing and carries over what *other* directors added in
 * the meantime: their ballots and notes, and the Round 0 document if this
 * action didn't touch it.
 *
 * It narrows the gap to the time between one read and one write, rather than
 * closing it: KV has no compare-and-set. With two people pressing buttons by
 * hand, that's the gap that was being hit.
 */
async function putMerged(
  env: Env,
  before: DiamondsRecord,
  ours: DiamondsRecord,
  by: string,
): Promise<DiamondsRecord> {
  const fresh = await getRecord(env, ours.discordId);
  if (!fresh) {
    await putRecord(env, ours);
    return ours;
  }
  const merged: DiamondsRecord = { ...ours, rounds: { ...ours.rounds } };
  // Fields this save didn't change come from what's stored now, so a director
  // switching someone off practice at the same moment isn't undone.
  if (ours.practiceFrom === before.practiceFrom) merged.practiceFrom = fresh.practiceFrom;
  if (ours.changes === before.changes) merged.changes = fresh.changes;
  for (const round of [0, 1, 2] as Round[]) {
    const mine = roundOf(ours, round);
    const theirs = roundOf(fresh, round);
    // A result sent while we were working is final: never write back over it
    // with a copy that doesn't know it went.
    // A result undone while we were working stays undone: our copy still has
    // it as sent only because we read it before the undo.
    if (
      mine.resultSentAt &&
      theirs.resultSentAt !== mine.resultSentAt &&
      roundOf(before, round).resultSentAt === mine.resultSentAt
    ) {
      merged.rounds[round] = { ...theirs };
      // And what the undo (or the re-send) changed beside it.
      for (const key of ["memberSince", "enforcedAt", "renewalNoticedAt", "lapsedAt", "document", "practiceFrom", "changes"] as const) {
        (merged as unknown as Record<string, unknown>)[key] = fresh[key];
      }
      continue;
    }
    if (theirs.resultSentAt && !mine.resultSentAt) {
      merged.rounds[round] = theirs;
      // And what that send wrote beside the round: membership, the document.
      for (const key of ["memberSince", "enforcedAt", "renewalNoticedAt", "lapsedAt", "document"] as const) {
        (merged as unknown as Record<string, unknown>)[key] = fresh[key];
      }
      continue;
    }
    const ballots = othersInto(mine.ballots, theirs.ballots, by);
    const feedback = othersInto(mine.feedback, theirs.feedback, by);
    const docs = othersInto(mine.docs, theirs.docs, by);
    // A final call set or cleared by someone else, when we didn't touch it; a
    // Round 0 ballot of ours that changed cancels it.
    const wasFinal = roundOf(before, round).finalCall;
    const revoted = round === 0 && mine.ballots?.[by] !== roundOf(before, round).ballots?.[by];
    const finalCall = revoted ? mine.finalCall : mine.finalCall === wasFinal ? theirs.finalCall : mine.finalCall;
    // Pass anyway set or cleared by someone else, when we didn't touch it.
    const was = roundOf(before, round).passAnyway;
    // A ballot of ours that changed cancels it, whoever set it.
    const rescored = round === 1 && mine.ballots?.[by] !== roundOf(before, round).ballots?.[by];
    const passAnyway = rescored
      ? undefined
      : mine.passAnyway === was
        ? theirs.passAnyway
        : mine.passAnyway;
    if (
      ballots !== mine.ballots ||
      feedback !== mine.feedback ||
      docs !== mine.docs ||
      passAnyway !== mine.passAnyway ||
      finalCall !== mine.finalCall
    ) {
      merged.rounds[round] = { ...mine, ballots, feedback, docs, passAnyway, finalCall };
    }
  }
  if (ours.document === before.document && fresh.document !== before.document) {
    merged.document = fresh.document;
  }
  // Both directors writing at once: the combined document is rebuilt from
  // everyone's, so neither save drops the other's words.
  if (roundOf(merged, 0).docs && !merged.document?.deliveredAt) {
    const composed = composeRoundZero(merged);
    if (composed && merged.document) merged.document = { ...merged.document, ...composed };
  }
  await putRecord(env, merged);
  return merged;
}

/** `mine`, plus every entry in `theirs` written by somebody other than `by`. */
function othersInto<T>(
  mine: Record<string, T> | undefined,
  theirs: Record<string, T> | undefined,
  by: string,
): Record<string, T> | undefined {
  const others = Object.entries(theirs ?? {}).filter(([who]) => who !== by);
  if (others.length === 0) return mine;
  return { ...(mine ?? {}), ...Object.fromEntries(others) };
}

/**
 * Sends the result, and freezes it.
 *
 * The one irreversible step in the process, which is why it's a separate action
 * from scoring and why the director reads the message back first. Recording
 * `scoredAgainst` here rather than at scoring time is the same idea from the
 * other direction: up to this moment the outcome re-derives from the current
 * bar, so moving the bar moves everyone together; after it, the number they
 * were told is the number that stands.
 */
export async function sendResult(
  env: Env,
  discordId: string,
  directorIds: readonly string[],
  ctx: PanelContext,
  policy: DiamondsPolicy,
  now: Date,
  expected?: ReadBack,
  /** The message as edited in Review & send; the generated one if absent. */
  edited?: string,
): Promise<FlowResult & { round?: Round; outcome?: RoundOutcome }> {
  // One send at a time per dancer, and only what was read back — the shared
  // guards, in `auditions/send.ts`.
  return oneSendAtATime(
    env,
    `dia:${discordId}`,
    {
      ok: false,
      reason:
        `<@${discordId}>'s result is being sent right now. Check ` +
        `\`/director diamonds roster\` in a minute rather than pressing Send again.`,
    },
    () => sendResultUnlocked(env, discordId, directorIds, ctx, policy, now, expected, edited),
  );
}

/**
 * What a director read back, so Send can refuse to send anything else: the
 * round, and a digest of the outcome and the written feedback.
 */
export interface ReadBack {
  round: Round;
  digest: string;
}

export { readBackDigest };

/** Whether this Round 1 result carries them on to Round 2 (for real or as practice). */
function carriesToRound2(round: Round, settled: Settled): boolean {
  return round === 1 && (settled.outcome === "advanced" || settled.outcome === "practice");
}

/**
 * The record with the current group piece put up for them, if they're going on
 * to Round 2 and don't have a piece yet — so it goes out with their result.
 */
export function withGroupPiece(
  record: DiamondsRecord,
  round: Round,
  settled: Settled,
  group: GroupPiece | null,
  at: string,
): DiamondsRecord {
  if (!group || !carriesToRound2(round, settled) || roundOf(record, 2).assignedPiece) return record;
  return withRound(record, 2, { assignedPiece: group.link, assignedAt: at, section: group.section });
}

/**
 * What a Round 1/2 read-back promised. Includes whether the Round 2 piece goes
 * with it, because that changes the message and adds a button.
 */
export function resultDigest(
  record: DiamondsRecord,
  round: Round,
  settled: Settled,
  notes: string,
  group: GroupPiece | null,
): string {
  const two = roundOf(record, 2);
  const ready = carriesToRound2(round, settled) && !two.windowOpenedAt && (!!two.assignedPiece || !!group);
  return readBackDigest(round, outcomeRead(settled), notes + (ready ? "\n[round 2 piece ready]" : ""));
}

/**
 * The outcome as the read-back saw it. A pass anyway reads differently from an
 * advance on merit — the message carries a paragraph the other doesn't — so it
 * counts as a different outcome here. Other outcomes are unchanged, so read-backs
 * already open still match.
 */
export function outcomeRead(settled: Settled): string {
  return settled.passedAnyway ? "advanced-anyway" : settled.outcome;
}

async function sendResultUnlocked(
  env: Env,
  discordId: string,
  directorIds: readonly string[],
  ctx: PanelContext,
  policy: DiamondsPolicy,
  now: Date,
  expected: ReadBack | undefined,
  edited: string | undefined,
): Promise<FlowResult & { round?: Round; outcome?: RoundOutcome }> {
  const record = await getRecord(env, discordId);
  if (!record) {
    return { ok: false, reason: `<@${discordId}> isn't registered for this audition.` };
  }

  const round = roundToScore(record, policy.minScores);
  if (round === undefined) {
    return { ok: false, reason: `Nothing of <@${discordId}>'s is waiting on a result.` };
  }

  // Round 0: its result is the feedback document, verdict and reasons in one
  // message. Sent from here, after a read-back, like the other two rounds.
  if (round === 0) {
    const ready = documentReady(record, policy.minScores);
    if (!ready.ok) return { ok: false, reason: ready.reason };
    if (expected && (expected.round !== 0 || expected.digest !== roundZeroDigest(record, policy))) {
      return {
        ok: false,
        reason: readBackStale(`<@${discordId}>'s Round 0 result`, "Review & send"),
      };
    }
    const delivered = await deliverDocument(env, record, policy, now.toISOString(), edited);
    if (!delivered.reached) {
      await dmClosed(env, discordId, "their Round 0 result");
      return {
        ok: false,
        reason:
          `Couldn't DM <@${discordId}>, so nothing has been recorded as sent and ` +
          `Round 1 hasn't opened. Details in #${env.CH_DIRECTORS_CONFIRMATION}; ` +
          `press **Review & send** again once their DMs are open.`,
      };
    }
    await putRecord(env, delivered.record);
    await refreshCurrentCard(env, delivered.record, policy);
    return {
      ok: true,
      record: delivered.record,
      round: 0,
      outcome: roundOf(delivered.record, 0).outcome,
      warning: delivered.late,
    };
  }

  const settled = settleRound(record, round, policy);
  const counted = tally(roundOf(record, round), policy.minScores);
  if (!settled) {
    return {
      ok: false,
      reason:
        `Round ${round} isn't settled yet — ${counted.count} of ${policy.minScores} ` +
        `ballots in. Nothing to send.`,
    };
  }

  // **No result goes out without written feedback.** The scores don't reach the
  // dancer at all now, so the note is the entire body of the message — without
  // one this would send a bare verdict, which is the thing the whole shape of
  // these messages exists to avoid. Refused rather than padded: a generated
  // sentence standing in for a director's reading would be worse than waiting.
  // Everyone who wrote a note, as resend does: a note written before the roles
  // took over still goes out, whoever holds which role now.
  const entry = roundOf(record, round);
  const written = composeFeedback(entry, [...new Set([...directorIds, ...Object.keys(entry.feedback ?? {})])]).trim();
  if (!written) {
    return {
      ok: false,
      reason:
        `Nothing written for Round ${round} yet, and the result **is** the ` +
        `feedback — scores don't go to the dancer, so there'd be no message here ` +
        `beyond the verdict. Write it with \`/director diamonds feedback\` or the **Note** ` +
        `button, then send.`,
    };
  }

  // **Only what was read back goes out.** Between a read-back and the press of
  // Send, the other director can rescore (allowed until it's sent), add or
  // change a note, or someone can move the bar — and before this, Send quietly
  // sent the new version, possibly with the opposite outcome, that nobody had
  // read. A preview from an earlier round would send whichever round was
  // current. Both now refuse and ask for a fresh read-back.
  // The group piece that's up now, if they're going on to Round 2 without one.
  const group = round === 1 ? await currentGroupPiece(env) : null;

  if (expected) {
    const digest = resultDigest(record, round, settled, written, group);
    if (expected.round !== round || expected.digest !== digest) {
      return {
        ok: false,
        reason: readBackStale(`<@${discordId}>'s Round ${round} result`, "Review & send"),
      };
    }
  }

  const at = now.toISOString();

  // Membership is written *before* the message goes, so the message can say the
  // date. `memberSince` is when the result was sent rather than when the ballots
  // landed: the pass becomes real to them when they're told, and it is the only
  // one of the two timestamps that is certain to exist.
  //
  // The notice markers are cleared with it, and that line is load-bearing: they
  // are keyed by rung, so a renewed member carrying last term's `{"60":…,"30":…,
  // "20":…}` would have every rung of the new term already marked as sent and
  // would never be warned again. A new date means a new ladder.
  //
  // Not for a director. The two of them are Diamonds and will re-audition, but
  // their renewal is a formality — they are the ones judging it — so the bot
  // holding a date over them would be the bot chasing its own judges for a
  // verdict they'd have to give themselves. They keep their membership and get
  // no date and no notices.
  const passed = round === 2 && settled.outcome === "passed";

  // The role, which is the whole point of passing and was the one effect this
  // never had. Before the DM, so the message can't announce a membership that
  // didn't happen — and tolerated rather than fatal, because a result that has
  // been decided should still reach them if Discord is having a bad minute.
  // A director is told instead; they can add it by hand.
  let roleAdded = true;
  // Whether this send is what put the role on, so a DM that then fails can take
  // it back off. A renewing member already had it, and keeps it.
  let roleToUndo: string | undefined;
  // Whether they held the role before, when that could be read at all.
  let roleBefore: boolean | undefined;
  if (passed) {
    const roleId = await getDiamondsRoleId(env);
    if (!roleId) {
      roleAdded = false;
    } else {
      const heldBefore = (await memberRoles(env, env.GUILD_DANCE_ID, discordId))?.includes(roleId);
      roleBefore = heldBefore;
      try {
        await addRole(env, env.GUILD_DANCE_ID, discordId, roleId);
        if (heldBefore === false) roleToUndo = roleId;
      } catch (err) {
        console.error("diamonds role", err);
        roleAdded = false;
      }
    }
  }

  const exempt = passed && (await judgesDiamonds(env, await getDiamondDirectorRoleId(env), discordId));
  const promotedBase: DiamondsRecord =
    passed && !exempt
      ? {
          ...record,
          memberSince: at,
          enforcedAt: enforcementFor(at),
          renewalNoticedAt: undefined,
          // A pass after a lapse is a new membership. Left set, the old lapse
          // mark told the sweep this one had already ended — so the new date
          // would never be warned about or enforced. Found by the
          // random-sequence test.
          lapsedAt: undefined,
          // Kept on for a set until now; the pass is a membership of its own.
          setHold: undefined,
        }
      : passed
        ? { ...record, setHold: undefined }
        : record;
  // Their Round 2 piece, if the group piece is up: it goes with this result.
  const promoted = withGroupPiece(promotedBase, round, settled, group, at);

  const content = edited?.trim() || resultMessage(promoted, round, settled, written, ctx, now);
  const reached = await dmDancer(env, promoted, discordId, {
    content,
    components: resultComponents(promoted, round, settled),
  });
  if (!reached) {
    // Nothing is recorded as sent, so nothing records the membership either —
    // and a role left on with no date behind it is one the sweep never
    // enforces. Off again, until the result actually reaches them.
    let roleStuck = false;
    if (roleToUndo) {
      try {
        await removeRole(env, env.GUILD_DANCE_ID, discordId, roleToUndo);
      } catch (err) {
        console.error("diamonds role undo", err);
        roleStuck = true;
      }
    }
    await dmClosed(env, discordId, `their Round ${round} result`);
    return {
      ok: false,
      reason:
        `Couldn't DM <@${discordId}>, so nothing has been recorded as sent — a ` +
        `result marked sent that never arrived is the worst of both. I've put ` +
        `the details in #${env.CH_DIRECTORS_CONFIRMATION}; try again once their ` +
        `DMs are open.` +
        (roleStuck
          ? ` ⚠️ The Diamonds role went on and I couldn't take it back off — ` +
            `remove it by hand until the result is sent.`
          : ""),
    };
  }

  const resulted = withRound(promoted, round, {
    outcome: settled.outcome,
    outcomeAt: at,
    resultSentAt: at,
    scoredAgainst: settled.against,
    sentText: content,
    // What a pass changed, so an undo reverses exactly that.
    ...(passed
      ? {
          membershipChange: {
            setDate: !exempt,
            roleAdded: roleToUndo ? true : roleBefore === undefined ? "unknown" : false,
            before: {
              memberSince: record.memberSince,
              enforcedAt: record.enforcedAt,
              renewalNoticedAt: record.renewalNoticedAt,
              lapsedAt: record.lapsedAt,
              setHold: record.setHold,
            },
          },
        }
      : {}),
    // Kept only when it's what decided this result, so the sent card can say so.
    ...(round === 1 && !settled.passedAnyway ? { passAnyway: undefined } : {}),
  });
  const updated: DiamondsRecord = resulted;
  await putRecord(env, updated);
  // The bot put the Diamond role on: the next morning writes the Directory's
  // subunit cell without asking, as it does for a Clubs pass. A role that was
  // already there (a renewal) changed nothing, so nothing to mark.
  if (passed && roleToUndo) await markSubunitDue(env, discordId);
  await refreshReviewCard(env, updated, round, policy);

  // A Round 2 piece (put up early, or the group piece) used to follow in a
  // second message. It's in this one now, with its Start button.

  return {
    ok: true,
    record: updated,
    round,
    outcome: settled.outcome,
    warning:
      [
        passed && !roleAdded
          ? `The result went out, but **the Diamonds role didn't go on** — usually ` +
            `the bot's role sits below it in Server Settings → Roles. Add it by hand.`
          : undefined,
        round === 1 && (settled.outcome === "advanced" || settled.outcome === "practice")
          ? pastTheirRun(updated, 2, policy, now)
          : undefined,
      ]
        .filter(Boolean)
        .join("\n") || undefined,
  };
}
