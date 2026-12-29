/**
 * What a Diamonds auditionee sees. Pure.
 *
 * One panel for all three rounds rather than one per round, because it answers
 * one question — what can I do right now — and three panels would be three
 * places for the answer to drift.
 *
 * Everything here is ephemeral in use. An audition is not a group conversation,
 * and in a reveal-on-start round the piece itself must not be rendered anywhere
 * a second person can read it.
 */
import { ButtonStyle, ComponentType, type MessagePayload } from "../discord/types";
import {
  DIMENSIONS,
  DIMENSION_LABEL,
  ROUND_REVEAL,
  activeRound,
  auditionNumber,
  canStartWindow,
  retryBlocked,
  feedbackWritten,
  roundToScore,
  anyPractice,
  askableRound,
  requestPending,
  isPractice,
  feedbackOnlyRoundZero,
  roundOf,
  runDaysLeft,
  runEndsAt,
  targetToBeat,
  waitEndsAt,
  startWarning,
  visiblePiece,
  windowClosesAt,
  windowState,
  type DiamondsRecord,
  type DiamondsTimeline,
  overallBand,
  tally,
  weightedScore,
  type Round,
  type RoundRecord,
  type Scores,
  type ExtensionAsk,
  type Settled,
  type Split,
  type Tally,
  type Weights,
  type WindowState,
  carriedPast,
  documentReady,
  feedbackOwed,
  roundZeroDocs,
  roundZeroVerdict,
} from "./audition";

export type DiamondsAction =
  | "start"
  /** Confirming a withdrawal, which now costs six months. */
  | "quit"
  /** Round 0's ballot, which is two buttons rather than a form. */
  | "verdict"
  /** Opens the ballot form for Rounds 1 and 2, and takes it back. */
  | "score"
  | "score-save"
  /** Opens the Round 0 document, and the per-round note. */
  | "doc"
  | "note"
  | "doc-save"
  | "note-save"
  /** The Review & send: the editable form the result goes out from. */
  | "preview"
  | "send"
  /** Review & send's form, submitted: what's in the box is what goes. */
  | "send-form"
  /** Round 1 missed the standard: move them on regardless, or take that back. */
  | "anyway"
  /** A director's change to an audition, from its confirm form. */
  | "status-save"
  /** Undoing a sent result, from its confirm form. */
  | "undo-save"
  /** Resetting a round, from its confirm form. */
  | "reset-save"
  /** Round 0: everyone's feedback, once both calls are in; the call on a split. */
  | "docs"
  | "final"
  /** Round 1 didn't move: carry them into Round 2 as practice instead. */
  /** The dancer's own four, so `register` is the only thing anyone types. */
  | "submit"
  | "submit-save"
  | "leave"
  /** A dancer taking the practice offer after a Round 0 fail. */
  | "practice"
  /** Asking for more days, and the two answers to it. */
  | "ask"
  | "ask-save"
  | "ask-grant"
  | "ask-deny"
  | "ask-deny-save"
  /** Round 0 passed: putting their Round 1 piece up from the card. */
  | "piece"
  | "piece-save";

const ACTIONS: DiamondsAction[] = [
  "start",
  "quit",
  "verdict",
  "score",
  "score-save",
  "doc",
  "note",
  "doc-save",
  "note-save",
  "preview",
  "send",
  "send-form",
  "anyway",
  "status-save",
  "undo-save",
  "reset-save",
  "docs",
  "final",
  "submit",
  "submit-save",
  "leave",
  "practice",
  "ask",
  "ask-save",
  "ask-grant",
  "ask-deny",
  "ask-deny-save",
  "piece",
  "piece-save",
];
const PREFIX = "dia";
const ARG = /^[0-9a-zA-Z:_-]{1,64}$/;

/**
 * `dia|<action>|<arg>`, where arg is a round for the start button, a dancer id
 * for everything a director presses, and `<dancer>:<verdict>` for Round 0's
 * two.
 *
 * The start button is notably *not* keyed by the person. The clicker's own id
 * comes off the interaction, so it can only ever start the window of whoever
 * pressed it — which is what makes it safe to put the same panel in a DM, an
 * ephemeral reply and a nudge.
 *
 * The director's buttons are the other way round: they name the dancer, because
 * they hang on a card in a channel rather than in anybody's DMs, and the
 * clicker is whichever of the two sat down to review. Which is also why every
 * one of them re-checks that the clicker is a director — a button in a channel
 * is pressable by anyone who can see the channel.
 *
 * **No round in the arg.** The round is derived from the record at click time,
 * because a button lives as long as the message does: a card from last week
 * with `:1` baked into it would take a Round 1 ballot on a Round 2 video.
 */
export function diamondsCustomId(action: DiamondsAction, arg: string): string {
  return `${PREFIX}|${action}|${arg}`;
}

export function parseDiamondsCustomId(
  value: string,
): { action: DiamondsAction; arg: string } | null {
  const [prefix, action, arg] = value.split("|");
  if (prefix !== PREFIX || !action || !arg) return null;
  if (!ACTIONS.includes(action as DiamondsAction)) return null;
  if (!ARG.test(arg)) return null;
  return { action: action as DiamondsAction, arg };
}

/** Rounds arrive as strings from a custom id; only three of them are rounds. */
export function parseRound(value: string): Round | null {
  return value === "0" || value === "1" || value === "2"
    ? (Number(value) as Round)
    : null;
}

/** Discord renders these in each reader's own timezone. */
function when(iso: string): string {
  const unix = Math.floor(new Date(iso).getTime() / 1000);
  return Number.isFinite(unix) ? `<t:${unix}:D> (<t:${unix}:R>)` : iso;
}

function day(iso: string): string {
  const unix = Math.floor(new Date(iso).getTime() / 1000);
  return Number.isFinite(unix) ? `<t:${unix}:D>` : iso;
}

/**
 * Named after the year it opened, now that nothing closes.
 *
 * Still a name rather than nothing: "Diamonds 2026" is what people will call
 * it, and a panel headed by a round number alone reads like a form.
 */
export function cycleName(timeline: DiamondsTimeline): string {
  return `Diamonds ${new Date(timeline.opensAt).getUTCFullYear()}`;
}

/** Everything the panels need to know beyond the record itself. */
export interface PanelContext {
  timeline: DiamondsTimeline;
  windowDays: number;
  reviewMinDays: number;
  reviewMaxDays: number;
  /** Only the roster uses this, and only to say what's stuck on one ballot. */
  minScores: number;
  retryMonths: number;
  /** Days for the whole run, counted from registration. */
  runDays: number;
}

/**
 * A pass: the news, the document, and the one button that matters.
 *
 * Everything a dancer is owed arrives at once — the verdict and the reasons,
 * because both are theirs the moment they're written.
 *
 * **One button, and it's the real one.** Two earlier versions each put a step
 * in front of the piece: one held the document behind a click, the other held
 * the *round* behind a click that revealed nothing. The second needed a
 * paragraph explaining that it was safe to press, which is the tell — a button
 * whose only job is to prove it does nothing is a button that shouldn't exist.
 *
 * So this is the start button, on the message that tells them they passed. It
 * reveals the piece and starts the clock together, exactly as it does from the
 * panel, and `startWarning` says so above it. Nothing is lost by collapsing the
 * two: the dancer still presses when they're ready, and "when they're ready"
 * was always the only thing the extra step was protecting.
 *
 * Only sent once the Round 1 piece is up, which is what makes the button
 * pressable at all.
 *
 * Keyed to the round rather than to the person: the clicker's own id comes off
 * the interaction, so the same message is safe anywhere.
 */
export function feedbackArrived(document: string, windowDays: number, returning = false): MessagePayload {
  return {
    content:
      // Returning Diamonds sent nothing, and their Round 0 is feedback only:
      // no pass or fail, so no "you're through".
      (returning
        ? `**Round 0 — your feedback**\n\nThanks for this season. Here's our ` +
          `feedback on where you are now.\n\n`
        : `**Round 0 — your result**\n\nThanks for sending this in. ` +
          `**You're through to Round 1** — nicely done.\n\n`) +
      `${document}\n\n` +
      `**Round 1 is Director's Choice** — a piece we've picked for you, based ` +
      `on your feedback. It's an opportunity to push yourself.\n` +
      `${startWarning(ROUND_REVEAL[1], windowDays)}\n\n` +
      `Have a proper read of the above first, and press it when you've got ` +
      `${windowDays} days to give it. If anything here needs explaining, ask ` +
      `either of us — we'd rather talk it through than have you guess.`,
    components: row(BUTTON.start(1)),
  };
}

/**
 * A practice run's Round 0: the feedback, and no verdict, because there isn't
 * one. It used to go out as the fail message — "we've decided not to take it
 * through", with an offer to practise that they had already taken.
 */
export function feedbackPractice(document: string, windowDays: number): MessagePayload {
  return {
    content:
      `**Round 0 — your feedback**\n\n` +
      `Thanks for sending this in. This run is practice, so there's no pass or ` +
      `fail — here's what we saw.\n\n` +
      `${document}\n\n` +
      `**Round 1 is Director's Choice** — a piece we've picked for you, based ` +
      `on your feedback.\n` +
      `${startWarning(ROUND_REVEAL[1], windowDays)}\n\n` +
      `Press it when you've got ${windowDays} days to give it. Any questions, ` +
      `just ask.`,
    components: row(BUTTON.start(1)),
  };
}

/**
 * A fail: everything at once, and a way to carry on anyway.
 *
 * Nothing is held back here, and that's the asymmetry. A pass holds the
 * document because opening it *does* something — it starts Round 1, which is
 * the dancer's to time. A fail opens nothing, so a button in front of the
 * reasons would be a hoop for its own sake, and the reasons are the only part
 * of a fail worth having.
 *
 * The practice offer is on this message rather than on a director's card
 * because it is the dancer's call, and this is the moment they have the
 * information to make it.
 */
export function feedbackRefused(
  document: string,
  windowDays: number,
  opts: { returning?: boolean; again?: string } = {},
): MessagePayload {
  return {
    content:
      `**Round 0 — your result**\n\n` +
      `${opts.returning ? "Thanks for this season." : "Thanks for putting this together."} ` +
      `We've decided not to take it through to Round 1. Our feedback is below.\n\n` +
      `${document}\n\n` +
      (opts.again
        ? `You're welcome to audition again from ${opts.again}, and we'd be glad to see you back.\n\n`
        : "") +
      `**If you'd like to dance Rounds 1 and 2 as practice, you're very ` +
      `welcome to.** The button below sets it up: the same pieces, the same ` +
      `${windowDays}-day windows, the same written feedback from both of us, and ` +
      `no verdict at the end. It costs you nothing and it doesn't change this ` +
      `result.\n\n` +
      `Any questions about the feedback, just ask — either of us is glad to go ` +
      `through it with you.`,
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.BUTTON,
            style: ButtonStyle.SECONDARY,
            label: "Dance the rest as practice",
            custom_id: diamondsCustomId("practice", "me"),
          },
        ],
      },
    ],
  };
}

/**
 * Says so, on every panel, whenever this round isn't being judged.
 *
 * On the head rather than buried in the body because it changes what every
 * other line on the panel means — a window, a score and a piece all read
 * differently when nothing is riding on them, and someone who forgot they asked
 * for practice should not have to infer it from the absence of a verdict.
 */
function practiceTag(record: DiamondsRecord, round: Round): string {
  return isPractice(record, round) ? " · practice" : "";
}

/**
 * The dancer's own buttons, by what they can actually do right now.
 *
 * Keyed to nobody — the clicker's id comes off the interaction, so the same
 * panel is safe in a DM, in an ephemeral reply and on a nudge. The commands all
 * still work; these exist because `/diamonds submit link:<url>` is a lot to
 * type on a phone in a studio, and because a panel that tells you to run a
 * command is a panel that could have just done the thing.
 *
 * Never the irreversible one. Withdrawing costs six months, so its button only
 * opens the warning — the confirm lives there, where the words are.
 */
/** A row with one round's Start button, for a DM that hands a round back. */
export function startRow(round: Round): unknown[] {
  return row(BUTTON.start(round));
}

/** Submit my video, and Ask for more time unless an ask is already open: for the window-closing reminder. */
export function submitRow(canAsk: boolean): unknown[] {
  return canAsk ? row(BUTTON.submit(true), BUTTON.ask) : row(BUTTON.submit(true));
}

/** Submit my cover: for the Round 0 nudge. */
export function coverRow(): unknown[] {
  return row(BUTTON.cover(true));
}

const BUTTON = {
  start: (round: Round) => ({
    type: ComponentType.BUTTON,
    style: ButtonStyle.PRIMARY,
    label: "Start time now",
    custom_id: diamondsCustomId("start", String(round)),
  }),
  submit: (first: boolean) => ({
    type: ComponentType.BUTTON,
    style: first ? ButtonStyle.PRIMARY : ButtonStyle.SECONDARY,
    label: first ? "Submit my video" : "Replace it",
    custom_id: diamondsCustomId("submit", "me"),
  }),
  cover: (first: boolean) => ({
    type: ComponentType.BUTTON,
    style: first ? ButtonStyle.PRIMARY : ButtonStyle.SECONDARY,
    label: first ? "Submit my cover" : "Replace it",
    custom_id: diamondsCustomId("submit", "me"),
  }),
  leave: {
    type: ComponentType.BUTTON,
    style: ButtonStyle.SECONDARY,
    label: "Withdraw",
    custom_id: diamondsCustomId("leave", "me"),
  },
  ask: {
    type: ComponentType.BUTTON,
    style: ButtonStyle.SECONDARY,
    label: "Ask for more time",
    custom_id: diamondsCustomId("ask", "me"),
  },
} as const;

const row = (...buttons: unknown[]) => [
  { type: ComponentType.ACTION_ROW, components: buttons },
];

/* -------------------------------------------------------------------------- */
/* -------------------------------------------------------------------------- */
/* Round 0                                                                     */
/* -------------------------------------------------------------------------- */

function roundZeroPanel(
  record: DiamondsRecord,
  ctx: PanelContext,
  now: Date,
): MessagePayload {
  const entry = roundOf(record, 0);
  const head = `**Round 0 · ${cycleName(ctx.timeline)}${practiceTag(record, 0)}**`;

  if (record.cohort === "returning") {
    // Nothing is assessed, so there is nothing for them to do but be on the
    // list. Said plainly, because "you're registered and that's all" reads like
    // a missing instruction otherwise.
    const doc = record.document?.deliveredAt
      ? `Your feedback went out ${day(record.document.deliveredAt)}, so Round 1 ` +
        `is open — the start button is on that message.`
      : `The directors are writing up your feedback on this season. It arrives ` +
        `as one message, with your Round 1 piece behind the button on it.`;
    // A renewal and a first-time returning Diamond are in the same state but
    // not in the same conversation: one of them is being told how this works
    // and the other already knows.
    const opening = record.history?.length
      ? `${head}\n✅ **Your renewal is in.** Round 0 is the application and our ` +
        `feedback on where you are now — no video, nothing to submit.`
      : `${head}\n✅ **You're registered.** Round 0 asks nothing of returning ` +
        `Diamonds — no video, nothing to submit.`;
    return { content: `${opening}\n${doc}` };
  }

  if (entry.submittedAt) {
    return {
      content:
        `${head}\n✅ **Submitted** ${when(entry.submittedAt)}.\n${entry.submissionUrl ?? ""}\n\n` +
        `We'll come back to you within **${ctx.reviewMinDays}–${ctx.reviewMaxDays} days** with ` +
        (isPractice(record, 0)
          ? `written feedback.`
          : `written feedback and whether you're through to Round 1 — one message, ` +
            `both things. You can replace it until one of us has called it; after ` +
            `that it's locked.`),
      // Offered only while it can still be replaced.
      components: Object.keys(entry.ballots ?? {}).length > 0 ? [] : row(BUTTON.cover(false)),
    };
  }

  return {
    content:
      // Only reachable for somebody a director added — registering is sending
      // the cover, so a dancer can't arrive here under their own steam. Said
      // plainly, because the likeliest reader is wondering why they're on a
      // list they never joined.
      `${head}\n📼 **You're on the list, and we need a cover from you.** A ` +
      `director put you on rather than you registering, so this may be news.\n\n` +
      `Your own choice of piece, and an existing one from the last six months is ` +
      `fine — you don't have to film anything new. It's judged as a yes or a no, ` +
      `not scored: does this belong in the process. Either way you get written ` +
      `feedback.\n` +
      `Press **Submit my cover** below.\n\n` +
      runLine(record, ctx, now),
    // No plan button. Planning when you'll start a round is a real question for
    // Rounds 1 and 2, which have windows; Round 0 is one action with nothing to
    // schedule, and offering to diary it would imply there's more to it.
    components: row(BUTTON.cover(true)),
  };
}

/* -------------------------------------------------------------------------- */
/* Rounds 1 and 2                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Their own estimate, or an invitation to make one.
 *
 * Shown on every panel where the next move is theirs, because the estimate is
 * the only thing in a rolling process that puts a date on anything of theirs —
 * and the whole reason it's worth collecting is that a day someone picked
 * themselves is easier to hit than no day at all.
 *
 * Always says it can be moved. A plan that feels like a promise is a plan
 * people avoid making.
 */
/**
 * Their own deadline, which is the only one left.
 *
 * Said on every panel where the next move is theirs, because it is the one
 * thing in a rolling process that can run out without anybody doing anything —
 * and a clock nobody mentions is a clock people find out about afterwards.
 */
function runLine(record: DiamondsRecord, ctx: PanelContext, now: Date): string {
  const ends = runEndsAt(record, ctx.runDays, now);
  if (!ends) return "";
  const left = runDaysLeft(record, ctx.runDays, now) ?? 0;
  const needed = ctx.reviewMaxDays * 2 + ctx.windowDays * 2;

  if (left <= 0) {
    return (
      `\n\n⌛ **Your ${ctx.runDays} days ran out ${day(ends)}**, so this audition ` +
      `is closed.`
    );
  }
  return (
    `\n\n⏳ **All three rounds by ${day(ends)}** — ${ctx.runDays} days from when ` +
    `you registered, and **${left}** left. The whole thing takes about ` +
    `${needed} days of actual process, so there's plenty of room.`
  );
}

/**
 * Their open ask, said on the panel so it doesn't vanish into a DM.
 *
 * The gap between asking and being answered is the only stretch in this process
 * where a dancer is waiting on a human with a deadline still running, and a
 * panel that showed the old deadline with no mention of the question would read
 * as though nobody had got it.
 */
function askLine(record: DiamondsRecord): string {
  const ask = record.request;
  if (!ask) return "";
  if (ask.granted === undefined) {
    return (
      `\n\n⏳ **You asked for ${ask.days} more day${ask.days === 1 ? "" : "s"}** ` +
      `${when(ask.at)} — the directors have it and nobody has answered yet. The ` +
      `deadline above is still the one that counts until they do.`
    );
  }
  if (ask.granted) return "";
  return (
    `\n\n🚫 **Your request for more days was declined**, so the deadline above ` +
    `stands.` + (ask.note ? `\n> ${ask.note.split("\n").join("\n> ")}` : "")
  );
}


/**
 * What Round 1's panel says about the piece, which is deliberately little.
 *
 * Two versions of this have gone. The first quoted the starting read and the
 * number to beat, on the argument that a delta you can't see the start of is a
 * verdict rather than a measurement — true, and about the directors' problem
 * rather than the dancer's. The second named the one thing the round was
 * watching, which turned out to be the same mistake in words: it tells somebody
 * exactly what to polish and nothing about the rest of the piece.
 *
 * So the panel says Round 1 is Director's Choice and chosen from their
 * feedback, and leaves it there. The named thing still exists — it's what the
 * ballot scores — and the dancer meets it in the written feedback afterwards,
 * where it comes with a sentence rather than a target.
 */
function targetLine(record: DiamondsRecord, round: Round): string {
  if (round !== 1) return "";
  return (
    `\n**This is Director's Choice** — picked for you from your Round 0 ` +
    `feedback, and a chance to push yourself.`
  );
}

/**
 * What a Round 0 row is actually waiting on, which is two things rather than
 * one — the call, and the written feedback that carries it out.
 */
function zeroNote(record: DiamondsRecord): string {
  // Returning: feedback only, then their Round 1 piece. No call to make.
  if (feedbackOnlyRoundZero(record)) {
    if (Object.keys(roundZeroDocs(record)).length === 0) return "needs feedback written";
    return roundOf(record, 1).assignedPiece ? "**ready — Review & send**" : "needs their Round 1 piece";
  }
  return record.document ? "needs a pass/fail" : "needs a pass/fail + feedback written";
}

export function roundPanel(
  record: DiamondsRecord,
  round: Round,
  ctx: PanelContext,
  now: Date,
): MessagePayload {
  if (round === 0) return roundZeroPanel(record, ctx, now);

  const entry = roundOf(record, round);
  const head = `**Round ${round} · ${cycleName(ctx.timeline)}${practiceTag(record, round)}**`;
  const state = windowState(entry, ctx.windowDays, now);

  if (state === "submitted") {
    return {
      content:
        `${head}\n✅ **Submitted** ${when(entry.submittedAt!)}.\n` +
        `${entry.submissionUrl ?? ""}\n\n` +
        (round === 1
          ? `We'll come back within **${ctx.reviewMinDays}–${ctx.reviewMaxDays} days** with feedback and, if ` +
            `you're through, your final piece.`
          : `That's everything. We'll come back within **${ctx.reviewMinDays}–${ctx.reviewMaxDays} days**.`) +
        `\nEveryone who submits gets feedback, whether or not they advance.\n` +
        `-# Sent the wrong link? Ask a director — they can see what's been submitted.`,
      // No "Replace it" here. It was offered while the window stayed open, but
      // submitting a timed round can't be replaced — and its button opened the
      // form for whichever round came next, so a link meant to replace Round 1
      // could land in Round 2. Asking a director is the honest route, and the
      // rare one: by then they may already be watching it.
      components: [],
    };
  }

  if (state === "open") {
    const piece = visiblePiece(entry, ROUND_REVEAL[round]);
    const closes = windowClosesAt(entry, ctx.windowDays)!;
    return {
      content:
        `${head}\n⏱️ **Your window is open** — it closes ${when(closes)}.` +
        `${entry.extension ? ` (Includes the ${entry.extension.days}-day extension.)` : ""}\n\n` +
        `**Your piece:**\n${piece}\n` +
        (entry.section ? `**Learn:** ${entry.section}\n` : "") +
        (round === 2 ? `\n${ROUND2_RUBRIC}\n` : "") +
        `\n` +
        `Press **Submit my video** below before your window closes.` +
        targetLine(record, round) +
        askLine(record),
      // Asking sits next to submitting rather than somewhere else, because the
      // moment someone realises they need more time is the moment they are
      // looking at this panel wondering whether they can finish.
      components: requestPending(record)
        ? row(BUTTON.submit(true))
        : row(BUTTON.submit(true), BUTTON.ask),
    };
  }

  // Through Round 1 and waiting for the group piece, which goes up twice a
  // year — not "being reviewed", which they'd read for months.
  if (state === "unavailable" && round === 2 && roundOf(record, 1).resultSentAt) {
    return {
      content:
        `${head}\n⏳ **Waiting on the Round 2 piece.** It's one group piece for ` +
        `everyone, put up each January and July, and it'll arrive here when it's ` +
        `up. Nothing for you to do until then.`,
    };
  }

  if (state === "unavailable") {
    // Rolling rounds mean the wait between rounds is invisible unless someone
    // says how long it is, and an invisible wait is the thing people will
    // actually complain about.
    return {
      content:
        `${head}\n⏳ **Waiting on us.** Your ${round === 1 ? "Round 0" : "Round 1"} ` +
        `submission is being reviewed — usually ` +
        `**${ctx.reviewMinDays}–${ctx.reviewMaxDays} days**, and your feedback and ` +
        `your piece arrive together. Nothing for you to do, and nothing's gone ` +
        `wrong.`,
    };
  }

  const allowed = canStartWindow(record, round, ctx.windowDays, now);
  if (!allowed.ok) return { content: `${head}\n⚠️ ${allowed.reason}` };

  return {
    content:
      // Short on purpose. For Round 1 this is the second time they've seen a
      // start button — the first was on their Round 0 result, which explained
      // the whole mechanic — so repeating the explanation reads as though we'd
      // forgotten. For Round 2 it's the first, and the warning carries it.
      `${head}\n**Your piece is ready.** Start it when you're ready — nobody ` +
      `needs to be around for it. Your ${ctx.runDays} days are running, though, ` +
      `so don't leave it too long.\n\n` +
      `${startWarning(ROUND_REVEAL[round], ctx.windowDays)}` +
      (round === 2 ? `\n\n${ROUND2_RUBRIC}` : "") +
      targetLine(record, round) +
      runLine(record, ctx, now),
    components: row(BUTTON.start(round)),
  };
}

/* -------------------------------------------------------------------------- */
/* Status                                                                      */
/* -------------------------------------------------------------------------- */

const STATE_LINE: Record<WindowState, string> = {
  unavailable: "waiting on us",
  "not-started": "ready to start",
  open: "window open",
  lapsed: "window closed",
  submitted: "submitted",
};

/**
 * The whole audition at a glance, under whatever they can do right now.
 *
 * No per-round timeline, because there aren't any any more — one timeline, and you
 * move when you move. What replaces them is the one date that does bind
 * (everything shuts) and the one that's worth knowing (past this, three rounds
 * won't fit).
 */
export function statusPanel(
  record: DiamondsRecord,
  round: Round,
  ctx: PanelContext,
  now: Date,
  /**
   * Said in place of the round's panel when there's no round to show — the
   * audition has finished, or they've withdrawn. Status still answers then:
   * it's where the membership date and the next-audition date are, and
   * several messages send people here for exactly those.
   */
  headline?: string,
): MessagePayload {
  const panel: MessagePayload = headline
    ? { content: headline, components: [] }
    : roundPanel(record, round, ctx, now);
  const zero = roundOf(record, 0);

  // Round 0 ends in a pass or a fail now, so the outcome is what to say when
  // there is one. Before that, what's missing differs by cohort: a newcomer
  // owes a cover, a returning Diamond owes nothing and is only waiting.
  const zeroLine =
    feedbackOnlyRoundZero(record) && zero.outcome !== "failed"
      ? sentAt(record, 0)
        ? "feedback sent"
        : "waiting on your feedback"
      : zero.outcome === "passed"
      ? "passed"
      : zero.outcome === "failed"
        ? "not through"
        : zero.outcome === "practice"
          ? "practice — feedback sent"
          : isPractice(record, 0)
            ? record.cohort === "returning"
              ? "practice — waiting on your feedback"
              : zero.submittedAt
                ? "practice — submitted, waiting on your feedback"
                : "practice — not submitted"
        : record.cohort === "returning"
          ? "waiting on your feedback and the call"
          : zero.submittedAt
            ? "submitted — waiting on your feedback and the call"
            : "not submitted";

  // Only the rounds they've actually reached.
  //
  // It used to print all three always, which meant somebody who registered an
  // hour ago read "Round 2 · waiting on us" — true, and meaningless — and
  // somebody whose Round 0 didn't go through got a tidy list of two rounds they
  // will never dance. A round nobody has got to yet has nothing to report.
  const reached = activeRound(record, now);
  const upTo = reached.ok
    ? reached.round
    : ([2, 1, 0] as Round[]).find((one) => roundOf(record, one).outcome) ?? 0;

  const lines = [`Round 0 · ${zeroLine}`];
  for (const one of [1, 2] as Round[]) {
    if (one > upTo) continue;
    lines.push(`Round ${one} · ${STATE_LINE[windowState(roundOf(record, one), ctx.windowDays, now)]}`);
  }
  if (record.enforcedAt) {
    lines.push(`Membership · renews by ${day(record.enforcedAt)}`);
  }
  // Only once there is one, so a first-timer is never told they are on their
  // first — which reads as a count of something they are expected to repeat.
  const number = auditionNumber(record);
  if (number > 1) lines.push(`This is audition ${number} · the earlier ones are on file`);

  // Said here rather than only at the door, so nobody has to try registering to
  // find out when they can.
  const waiting = retryBlocked(record, ctx.retryMonths, now);
  if (waiting) lines.push(`Next audition · you can register again from ${day(waiting)}`);

  // Never here. An ask only ever moves an open window, and the panel for the
  // round whose window it is already carries the button — offering it a second
  // time from the status page would be offering it from a screen that can't say
  // which window it means.
  const offersAsk = false;

  return {
    content:
      `${panel.content}\n\n**Where everything stands**\n${lines
        .map((one) => `· ${one}`)
        .join("\n")}\n\n` +
      `Each window is ${ctx.windowDays} days and we review within ` +
      `${ctx.reviewMinDays}–${ctx.reviewMaxDays}, so all three rounds take about ` +
      `${ctx.reviewMaxDays * 2 + ctx.windowDays * 2} days end to end at worst — ` +
      `all within your ${ctx.runDays} days.`,
    // Withdrawing lives here rather than on a round panel, because this is the
    // panel about *them* rather than about a round — and because the one button
    // that costs six months should not sit next to the one that submits a video.
    //
    // Asking for time sits beside it, and the pairing is deliberate: these are
    // the two things to do when a deadline is a problem, and one of them is far
    // better than the other.
    components: [
      ...((panel.components as unknown[]) ?? []),
      ...(activeRound(record, now).ok
        ? row(...(offersAsk ? [BUTTON.ask] : []), BUTTON.leave)
        : []),
    ],
  };
}

/**
 * Where a round's scoring has got to.
 *
 * Spelled out rather than left as "needs review", because the failure
 * DIAMONDS.md warns about is a round sitting on one ballot against a threshold
 * of two, settling never, and nothing surfacing it. This is what surfaces it.
 */
function ballotNote(entry: RoundRecord, minScores: number): string {
  const counted = tally(entry, minScores);
  if (counted.complete) return "**settled — result not sent**";
  return counted.count === 0
    ? "no ballots yet"
    : `⚠️ **${counted.count} of ${minScores} ballots** — waiting on another director`;
}

/**
 * Who's where, in one message.
 *
 * Grouped by **whose move it is**, not by round, because under rolling rounds
 * nobody shares a round — each person is wherever their own record has got to,
 * and the only question a director actually has is what they owe anyone today.
 *
 * The grouping is also why this can't lean on `windowState` alone: Round 0 has
 * no assigned piece by design, so it reads as "unavailable" forever, which for
 * a newcomer who hasn't filmed anything means the opposite of waiting on us.
 */
export function rosterReadout(
  records: readonly DiamondsRecord[],
  ctx: PanelContext,
  now: Date,
): MessagePayload {
  const live = records.filter((one) => !one.withdrawnAt);
  if (live.length === 0) {
    return { content: `**${cycleName(ctx.timeline)}** — nobody registered yet.` };
  }

  type Side = "ours" | "theirs" | "done";
  type Row = { record: DiamondsRecord; round: Round | null; note: string; side: Side };

  const rows: Row[] = live.map((record) => {
    // A director's question is "what do I owe this person", and that is
    // `roundToScore` — *not* the round they're in. Someone who submitted
    // Round 1 is waiting on a Round 2 piece as far as `activeRound` cares,
    // while the thing on the desk is their Round 1 video.
    const scoring = roundToScore(record, ctx.minScores);
    if (scoring !== undefined) {
      const entry = roundOf(record, scoring);
      const since = entry.submittedAt ? ` · in ${day(entry.submittedAt)}` : "";
      return {
        record,
        round: scoring,
        note:
          `${scoring === 0 ? zeroNote(record) : "needs review"}${since}` +
          (scoring === 0 && feedbackOnlyRoundZero(record) ? "" : ` · ${ballotNote(entry, ctx.minScores)}`),
        side: "ours",
      };
    }

    const active = activeRound(record, now);
    if (!active.ok) return { record, round: null, note: "finished", side: "done" };

    const round = active.round;
    const entry = roundOf(record, round);

    // The only way to be in Round 0 and not be waiting on us: a newcomer who
    // hasn't sent a cover. Everyone else `roundToScore` has already claimed,
    // since Round 0 stays on our desk until its result has actually gone.
    if (round === 0) {
      return { record, round, note: "no Round 0 cover yet", side: "theirs" };
    }

    const state = windowState(entry, ctx.windowDays, now);
    if (state === "unavailable") {
      return { record, round, note: "needs a piece putting up", side: "ours" };
    }
    if (state === "open") {
      const closes = windowClosesAt(entry, ctx.windowDays);
      return {
        record,
        round,
        note: `dancing${closes ? `, closes ${day(closes)}` : ""}`,
        side: "theirs",
      };
    }
    if (state === "lapsed") {
      return { record, round, note: "window closed with nothing in", side: "theirs" };
    }
    return { record, round, note: "piece up, hasn't started", side: "theirs" };
  });

  // The estimate used to be on this line. It's gone with `/diamonds plan`: the
  // deadline is what the roster is actually for, and a date somebody guessed at
  // was never the thing that told you when to expect them.
  const line = ({ record, round, note }: Row) =>
    `· <@${record.discordId}> — ${round === null ? "" : `**R${round}** `}${note}` +
    `${record.cohort === "returning" ? " · returning" : ""}` +
    `${runDaysLeft(record, ctx.runDays, now) !== undefined ? ` · ${runDaysLeft(record, ctx.runDays, now)}d left` : ""}` +
    `${round === 1 && record.target ? ` · targeting ${record.target}` : ""}`;

  const ours = rows.filter((one) => one.side === "ours");
  const theirs = rows.filter((one) => one.side === "theirs");
  const done = rows.filter((one) => one.side === "done");

  const parts = [
    `**${cycleName(ctx.timeline)}** — ${live.length} registered`,
    "",
    ours.length > 0
      ? `⏳ **${ours.length} waiting on you** — review within ${ctx.reviewMaxDays} days\n${ours.map(line).join("\n")}`
      : "✅ **Nobody waiting on you.**",
  ];

  if (theirs.length > 0) {
    parts.push("", `🎧 **${theirs.length} with them**\n${theirs.map(line).join("\n")}`);
  }
  if (done.length > 0) {
    parts.push("", `🏁 **${done.length} finished**\n${done.map(line).join("\n")}`);
  }

  return { content: parts.join("\n") };
}

/* -------------------------------------------------------------------------- */
/* Setup                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * The preflight. Every number the audition will run on, and whether it was set
 * or is still the built-in default.
 *
 * Reads as a checklist on purpose, with the flag last: it is the last step of
 * setup rather than the only one, and the failure this exists to prevent is
 * flipping it while the timeline still says what the code shipped with.
 */
export function configReadout(readout: {
  timeline: DiamondsTimeline;
  dateSources: Record<string, "set" | "default">;
  policy: {
    windowDays: number;
    reviewMinDays: number;
    reviewMaxDays: number;
    bar: number;
    floor: number;
    nudgeDays: number;
    headsUpDays: number;
  };
  policySources: Record<string, "set" | "default">;
  timeZone: string;
  roleConfigured: boolean;
  roleId?: string;
  /** Said once, after `diamond_role:` changed it. */
  roleChangedFrom?: string;
  enabled: boolean;
  /** Optional, so a readout built by older callers still renders. */
  copiesMessages?: boolean;
  intensiveReminder?: boolean;
}): MessagePayload {
  const mark = (source: "set" | "default") => (source === "set" ? "✅" : "·");
  const { policy } = readout;

  const policyRows = [
    ["diamonds_window_days", "window", `${policy.windowDays} days to learn, record and submit`],
    [
      "diamonds_review_min_days",
      "review turnaround",
      `${policy.reviewMinDays}–${policy.reviewMaxDays} days, promised to them`,
    ],
    ["diamonds_bar", "bar", `${policy.bar}: Round 2 weighted score, and what Round 1 counts up to`],
    ["diamonds_floor", "floor", `${policy.floor} in any one dimension`],
    [
      "diamonds_start_heads_up_days",
      "heads-up",
      `${policy.headsUpDays} days sitting on a piece, or registered with no cover`,
    ],
  ] as const;

  const lines = [
    `**${cycleName(readout.timeline)} — setup**`,
    "",
    `**Timeline** (${readout.timeZone})`,
    `${mark(readout.dateSources.opensAt ?? "default")} opens — ${day(readout.timeline.opensAt)}`,
    `· nothing closes — membership is enforced per person, Jan 1 / Jul 1`,
    "",
    "**Numbers**",
    ...policyRows.map(
      ([key, label, value]) =>
        `${mark(readout.policySources[key] ?? "default")} ${label} — ${value}`,
    ),
    "",
    "**Everything else**",
    `${readout.roleConfigured ? "✅" : "⚠️"} Diamond role — ${
      readout.roleConfigured
        ? `${readout.roleId ? `<@&${readout.roleId}>, ` : "set, "}so returning Diamonds are recognised${
            readout.roleChangedFrom ? ` (changed from <@&${readout.roleChangedFrom}>)` : ""
          }`
        : "not set, so **everyone counts as new** and Round 0 will ask them all for a cover. Set it here with `diamond_role:`"
    }`,
    `${readout.enabled ? "✅" : "⬜"} \`config:features.diamonds\` — ${
      readout.enabled ? "**on**" : "off, so everything except config and schedule refuses"
    }`,
    `${readout.copiesMessages ? "✅" : "⬜"} Copies of what dancers are sent — ${
      readout.copiesMessages
        ? "**on**: each one goes into their thread in #audition-review"
        : "off. Turn on with `/director diamonds config copy_messages_switched_on:True`"
    }`,
    `${readout.intensiveReminder ? "✅" : "⬜"} Intensive reminder — ${
      readout.intensiveReminder
        ? "**on**: on the 15th of every odd month, a post in #directors-bot-confirmation to book the intensive about 6 weeks out. It pings the Diamonds Director role's holders only while `/director roles switched_on:True`"
        : "off. Turn on with `/director diamonds config intensive_reminder_switched_on:True`"
    }`,
  ];

  // A dot rather than a cross against a default: shipping-default is a
  // perfectly good answer when it matches the announcement, and the only way
  // to know whether it does is to read the timeline — which is what this is for.
  lines.push(
    "",
    "`·` means still on the built-in default. That's fine where it matches what " +
      "you announced — check the open date above against the announcement, then " +
      "turn the flag on.",
  );

  return { content: lines.join("\n") };
}

/* -------------------------------------------------------------------------- */
/* Scoring                                                                     */
/* -------------------------------------------------------------------------- */

function scoreLine(scores: Scores, weights: Weights): string {
  const parts = DIMENSIONS.map(
    (one) => `${DIMENSION_LABEL[one]} **${scores[one].toFixed(2)}**`,
  );
  return `${parts.join(" · ")}\nWeighted **${weightedScore(scores, weights).toFixed(2)}**`;
}

function splitWarning(splits: readonly Split[]): string {
  if (splits.length === 0) return "";
  const lines = splits.map(
    ({ what, low, high }) =>
      `· ${what === "target" ? "the target" : DIMENSION_LABEL[what]} — ${low} vs ${high}`,
  );
  return (
    `\n\n⚠️ **More than one anchor step apart on:**\n${lines.join("\n")}\n` +
    `The mean of 4 and 9 looks exactly like the mean of 6 and 7 and means ` +
    `something completely different, so this is worth a conversation before the ` +
    `result goes out. Rescore with \`/director diamonds score\` if either of you wants to move.`
  );
}

/**
 * What a director sees after scoring.
 *
 * Shows nothing but a count while the tally is incomplete — that's the seal. A
 * director part-way through a cohort can see how many ballots are in and no
 * more, because with two directors the first number would otherwise decide the
 * second.
 */
export function ballotReceipt(
  record: DiamondsRecord,
  round: Round,
  counted: Tally,
  splits: readonly Split[],
  settled: Settled | undefined,
  policy: { minScores: number; weights: Weights; bar: number; floor: number },
): MessagePayload {
  const head = `**<@${record.discordId}> · Round ${round}**`;

  const written = feedbackWritten(roundOf(record, round));
  const notesLine =
    round === 0
      ? ""
      : `\nFeedback: ${written.length} written` +
        (written.length > 0 ? ` (${written.map((id) => `<@${id}>`).join(", ")})` : "") +
        `. \`/director diamonds feedback\` any time, before or after your ballot.`;

  if (!counted.complete) {
    const outstanding = Math.max(0, policy.minScores - counted.count);
    return {
      content:
        `${head}\n✅ **Your ballot is in.** ${counted.count} of ` +
        `${policy.minScores}, so ${outstanding} still to come — and you won't see ` +
        `anyone else's until they are, which is deliberate.\n` +
        `Nothing has been sent to them and nothing is decided yet.${notesLine}` +
        (round === 0 ? "" : " Text stays hidden until the round settles."),
    };
  }

  const lines = [`${head}\n✅ **All ${counted.count} ballots in.**`];

  if (round === 0) {
    lines.push(
      "",
      counted.verdict === "split"
        ? `🗣️ **One pass, one fail — discussing.** Talk it through in the card's ` +
          `thread, then either of you records the final call on the card ` +
          `(*Final: Pass* / *Final: Fail*). Nothing has reached them.`
        : counted.verdict === "pass"
          ? settled
            ? `🎉 **Through to Round 1.**`
            : `🎉 **Both of you say pass.**`
          : settled
            ? `🚫 **Not through.**`
            : `🚫 **Both of you say fail.**`,
    );
    if (counted.verdict !== "split") {
      // What's next is exactly what's still holding the send.
      const ready = documentReady(record, policy.minScores);
      lines.push(
        record.document?.deliveredAt
          ? `Already sent.`
          : ready.ok
            ? `✅ **Ready** — *Review & send* on the card. Nothing has reached them yet.`
            : `${ready.reason} Nothing has reached them yet.`,
      );
    }
    return { content: lines.join("\n") + splitWarning(splits) };
  }

  if (round === 1 && settled?.advancement) {
    const { before, after, steps, because, needed } = settled.advancement;
    lines.push(
      "",
      `**${record.target ?? "the target"}:** ${before.toFixed(2)} → ${after.toFixed(2)} ` +
        `(${steps.toFixed(1)} anchor steps)`,
      settled.passedAnyway
        ? `🟡 **Passing anyway** — missed the standard; they'll be told it's still to meet.`
        : settled.outcome === "advanced"
        ? because === "already-there"
          ? `🎉 **Advances** — already at the bar on this and didn't regress.`
          : `🎉 **Advances** — reached ${after.toFixed(2)}, needed ${needed.toFixed(2)}.`
        : `🚫 **Doesn't advance** — reached ${after.toFixed(2)}, needed ${needed.toFixed(2)}.`,
    );
  }

  if (round === 2 && counted.scores) {
    lines.push("", scoreLine(counted.scores, policy.weights), "", overallBand(counted.scores, policy.bar));
    lines.push(
      settled?.outcome === "passed"
        ? `🎉 **Passes** — clears ${policy.bar} with nothing below ${policy.floor}.`
        : `🚫 **Doesn't pass** against ${policy.bar} / floor ${policy.floor}.`,
    );
  }

  lines.push(
    "",
    settled
      ? `Nothing has reached them yet. \`/director diamonds result\` to read it back and send it.${notesLine}`
      : `Not settled yet — something's missing from the ballots.`,
  );
  return { content: lines.join("\n") + splitWarning(splits) };
}

/* -------------------------------------------------------------------------- */
/* The review card                                                             */
/* -------------------------------------------------------------------------- */

export interface ReviewOptions {
  minScores: number;
  weights: Weights;
  bar: number;
  floor: number;
  /** Where the scoring commands work, since they don't work where this is posted. */
  commandChannel: string;
  /** For the "Now" line: where the dancer is since this card's round. */
  windowDays?: number;
  now?: Date;
}

/**
 * Where the dancer is now, said on their newest card once its round has gone
 * out — the card a director looks at. Without it, the card stopped at the last
 * submission: a dancer halfway through their next window looked exactly like
 * one who hadn't started.
 */
/** When a round's result went out. Older records mark Round 0 on the document only. */
function sentAt(record: DiamondsRecord, round: Round): string | undefined {
  return roundOf(record, round).resultSentAt ?? (round === 0 ? record.document?.deliveredAt : undefined);
}

function nowLine(record: DiamondsRecord, round: Round, opts: ReviewOptions): string | undefined {
  const newest = ([2, 1, 0] as Round[]).find((one) => roundOf(record, one).reviewMessageId);
  if (newest !== undefined && newest !== round) return undefined;
  if (record.withdrawnAt) return "**Now:** withdrawn.";
  if (record.expiredAt) return "**Now:** their audition closed — their time ran out.";
  if (!sentAt(record, round)) return undefined;
  if (round === 2) return undefined;
  const outcome = roundOf(record, round).outcome;
  if (outcome === "failed" && !carriedPast(record, round)) return "**Now:** audition finished.";

  const next = (round + 1) as Round;
  const entry = roundOf(record, next);
  const now = opts.now ?? new Date();
  const state = windowState(entry, opts.windowDays ?? 3, now);
  if (state === "unavailable") return `**Now:** waiting on their **Round ${next}** piece to go up.`;
  if (state === "not-started") {
    const since = entry.assignedAt ? ` (up ${day(entry.assignedAt)})` : "";
    return `**Now:** **Round ${next}** piece is up${since}, not started yet.`;
  }
  if (state === "open") {
    const closes = windowClosesAt(entry, opts.windowDays ?? 3)!;
    return (
      `**Now:** **Round ${next}** window open — closes ${when(closes)}` +
      `${entry.extension ? ` (includes ${entry.extension.days} extra days)` : ""}.`
    );
  }
  if (state === "lapsed") {
    return `**Now:** **Round ${next}** window closed with nothing in. \`/director diamonds extend\` can reopen it — the days count from when it closed.`;
  }
  return undefined;
}

/**
 * One submitted video, in #audition-review, for the two of you to watch.
 *
 * The channel is where applicant and trainee videos already land, so a director
 * sitting down to review has one place to be rather than three. It is also a
 * channel in the community guild, while `/diamonds` is registered to the dance
 * one — so the card carries buttons rather than naming commands, because a
 * component interaction arrives from wherever the message is and a slash
 * command does not.
 *
 * **Nothing sealed appears here.** A count of ballots, never a ballot: the card
 * hangs in a channel both directors read, so anything it showed before the
 * round settled would anchor the second of them exactly as a visible tally in
 * the reply would. The scores and the verdict go on only once the round is
 * settled, at which point the seal has done its work.
 */
/**
 * A dancer's ask for more days, as a thing to answer in #audition-review.
 *
 * Its own message rather than a row on the review card, because the review card
 * is posted when a round is *submitted* — and somebody who needs more time
 * hasn't submitted, so for most asks there is no card to hang this on. The
 * trainee version can live on the card because that card exists for the whole
 * audition; this one has to bring its own.
 *
 * Two buttons and no scoring, which is the rule the trainee card states: an
 * extension request is the only thing on a directors' screen with somebody
 * waiting on an answer, and leaving anything else pressable next to it invites
 * answering a question nobody asked.
 *
 * Once answered it keeps the words and drops the buttons. The outcome is the
 * audit trail — "who gave them another week, and why" has to survive the
 * decision.
 */
export function askCard(
  record: DiamondsRecord,
  ask: ExtensionAsk,
  windowDays: number,
): MessagePayload {
  const who = record.displayName ?? `<@${record.discordId}>`;
  const what = `their Round ${ask.round} window (${windowDays} days)`;
  const quoted = ask.reason
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

  if (ask.granted === undefined) {
    return {
      content:
        `⏳ **${who} is asking for ${ask.days} more day${ask.days === 1 ? "" : "s"}** ` +
        `on ${what}.\n${quoted}\n\n` +
        `Their deadline is still running while this sits here, so it's worth ` +
        `answering today either way. A denial needs a reason — they'll be told ` +
        `what you write.`,
      components: [
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.BUTTON,
              style: ButtonStyle.SUCCESS,
              label: `Grant ${ask.days} day${ask.days === 1 ? "" : "s"}`,
              custom_id: diamondsCustomId("ask-grant", record.discordId),
            },
            {
              type: ComponentType.BUTTON,
              style: ButtonStyle.SECONDARY,
              label: "Deny",
              custom_id: diamondsCustomId("ask-deny", record.discordId),
            },
          ],
        },
      ],
    };
  }

  return {
    content:
      `${ask.granted ? "✅" : "🚫"} **${who} asked for ${ask.days} more ` +
      `day${ask.days === 1 ? "" : "s"}** on ${what}.\n${quoted}\n\n` +
      `${ask.granted ? "Granted" : "Denied"} by <@${ask.by ?? "?"}>` +
      `${ask.answeredAt ? ` ${when(ask.answeredAt)}` : ""}.` +
      (ask.note ? `\n> ${ask.note.split("\n").join("\n> ")}` : ""),
    components: [],
  };
}

export function reviewCard(
  record: DiamondsRecord,
  round: Round,
  counted: Tally,
  settled: Settled | undefined,
  opts: ReviewOptions,
): MessagePayload {
  const entry = roundOf(record, round);
  // Older records mark a sent Round 0 on the document only.
  const sent = !!sentAt(record, round);

  // A returning Diamond's Round 0 is judged on their season, so there is no
  // video to show — "nothing submitted" read as if something were missing.
  const nothingToSubmit = round === 0 && record.cohort === "returning";
  const fields: { name: string; value: string; inline?: boolean }[] = [
    ...(nothingToSubmit
      ? [{ name: "Video", value: "None needed — judged on their season", inline: false }]
      : [
          // Rounds 1 and 2: the piece the bot sent them to learn, right above
          // what came back, so the two can be watched side by side without
          // digging the link out of a DM. Round 0 is their own choice, so it
          // has none; an older record without one just leaves the line off.
          ...(round !== 0 && entry.assignedPiece
            ? [{ name: "Piece we sent them", value: entry.assignedPiece.slice(0, 1024), inline: false }]
            : []),
          // The part of it they were told to learn, with the piece, so nobody
          // watches the whole link when one section was the point.
          ...(round !== 0 && entry.section
            ? [{ name: "Section to learn", value: entry.section.slice(0, 1024), inline: false }]
            : []),
          { name: "Their video", value: entry.submissionUrl ?? "— not in yet", inline: false },
          { name: "Submitted", value: entry.submittedAt ? day(entry.submittedAt) : "—", inline: true },
        ]),
    {
      name: "Cohort",
      value: record.cohort === "returning" ? "Returning Diamond" : "Newcomer",
      inline: true,
    },
  ];

  // One card carries the whole audition now, so what came before stays on it.
  const history = ([0, 1] as Round[])
    // `sentAt`: older records mark a sent Round 0 on the document only.
    .filter((one) => one < round && sentAt(record, one))
    .map((one) => {
      const done = roundOf(record, one);
      const label =
        done.outcome === "practice"
          ? "practice"
          : done.outcome === "failed"
            ? "not through"
            : one === 1 && done.passAnyway
              ? "through (passed anyway)"
              : "through";
      return `Round ${one} · ${label} · sent ${day(sentAt(record, one)!)}`;
    });
  if (history.length) fields.unshift({ name: "Earlier rounds", value: history.join("\n"), inline: false });

  // Round 1's two fixed facts, on the card because the round is unreadable
  // without them: a video of someone dancing means nothing until you know which
  // one thing you are watching and what it looked like before.
  if (round === 1) {
    fields.push(
      { name: "What it tests", value: record.target ?? "— not set", inline: false },
      {
        name: "Where we had it",
        value:
          record.targetBefore === undefined
            ? "— not set"
            : `**${record.targetBefore.toFixed(2)}/10**, fixed ` +
              `${record.targetFixedAt ? day(record.targetFixedAt) : "at assignment"}`,
        inline: true,
      },
    );
  }

  const ask = reviewAsk(record, round, counted, opts);
  const blocks: string[] = ask ? [ask] : [];
  if (settled) blocks.push(reviewOutcome(record, round, counted, settled, opts));
  if (sent) blocks.push(`📨 Result sent ${day(sentAt(record, round)!)}.`);
  const now = nowLine(record, round, opts);
  if (now) blocks.push(now);

  return {
    embeds: [
      {
        // The round first, so it's the first thing read on a busy channel.
        title: `💎 Round ${round} · ${record.displayName || `Dancer ${record.discordId}`}`,
        description: blocks.join("\n\n").slice(0, 4000),
        fields,
        footer: {
          text:
            round === 0 && feedbackOnlyRoundZero(record)
              ? `Round 0 · feedback only · ${sent ? "sent" : settled ? "written, not sent" : "open"}`
              : `Round ${round} · ${counted.count} of ${opts.minScores} ballots · ${
                  sent ? "result sent" : settled ? "settled, not sent" : "open"
                }`,
        },
      },
    ],
    allowed_mentions: { parse: [] },
    // Explicitly 0 for the reason the trainee card gives: on a card that IS an
    // embed, SUPPRESS_EMBEDS hides the card, and an edit only clears a flag if
    // the edit says so.
    flags: 0,
    components: reviewRows(record, round, settled, sent, opts.minScores),
  };
}

/**
 * What the two of them can do about this video without leaving the channel.
 *
 * The whole point of putting them here: `/diamonds` is registered to the dance
 * guild and this card hangs in the community one, so a command named on the
 * card is a command you have to go somewhere else to run. A button isn't —
 * component interactions arrive from wherever the message is.
 *
 * **A sent card has no buttons at all.** Everything below is either a ballot on
 * a round that's already closed or a second send of something that cannot be
 * unsent, so the row comes off rather than sitting there refusing.
 */
function reviewRows(
  record: DiamondsRecord,
  round: Round,
  settled: Settled | undefined,
  sent: boolean,
  minScores: number,
): unknown[] {
  if (sent) return [];
  const id = record.discordId;

  // Round 0 is a decision with two values, which is what a pair of buttons is.
  // No modal, no ladder, nothing to type.
  // Practice is the same round with no call to make: feedback only.
  // Returning members' Round 0 is feedback only, like practice: no calls.
  const practising = round === 0 && (isPractice(record, 0) || feedbackOnlyRoundZero(record));
  const buttons: unknown[] =
    round === 0
      ? [
          ...(practising
            ? []
            : [
                {
                  type: ComponentType.BUTTON,
                  style: ButtonStyle.SUCCESS,
                  label: "Pass",
                  custom_id: diamondsCustomId("verdict", `${id}:pass`),
                },
                {
                  type: ComponentType.BUTTON,
                  style: ButtonStyle.DANGER,
                  label: "Fail",
                  custom_id: diamondsCustomId("verdict", `${id}:fail`),
                },
              ]),
          {
            type: ComponentType.BUTTON,
            style: ButtonStyle.SECONDARY,
            // Each director writes their own; the form opens with theirs.
            label: "Your feedback",
            custom_id: diamondsCustomId("doc", id),
          },
        ]
      : [
          {
            type: ComponentType.BUTTON,
            style: ButtonStyle.PRIMARY,
            label: "Score",
            custom_id: diamondsCustomId("score", id),
          },
          {
            type: ComponentType.BUTTON,
            style: ButtonStyle.SECONDARY,
            label: "Note",
            custom_id: diamondsCustomId("note", id),
          },
        ];

  // Deliberately a read-back and not a send. The result is the one thing in the
  // process that can't be undone, so the button that does it belongs on an
  // ephemeral preview of the exact words — never one click away on a card
  // sitting in a channel.
  // Round 0 is ready when its feedback can go — both calls and the document in,
  // and for a pass, their Round 1 piece up so it can go out with it.
  if (round === 0 ? documentReady(record, minScores).ok : !!settled) {
    buttons.push({
      type: ComponentType.BUTTON,
      style: ButtonStyle.SUCCESS,
      label: "Review & send",
      custom_id: diamondsCustomId("preview", id),
    });
  }

  // Round 1 missed the standard: the directors can move them on regardless.
  // Shown only when the numbers fell short, and as an undo once it's set.
  if (round === 1 && settled?.advancement && (!settled.advancement.advanced || roundOf(record, 1).passAnyway)) {
    buttons.push({
      type: ComponentType.BUTTON,
      style: ButtonStyle.SECONDARY,
      label: roundOf(record, 1).passAnyway ? "Undo pass anyway" : "Pass anyway",
      custom_id: diamondsCustomId("anyway", `${id}:${roundOf(record, 1).passAnyway ? "off" : "on"}`),
    });
  }

  // There was a "Carry on as practice" button here, for a director to offer
  // after a Round 1 fail. It's gone: the offer is on every failed result now,
  // as the dancer's own button. Whether to dance the rest of it is their call,
  // and a director choosing for them made it a favour rather than an option.
  // Round 0's second row: reading what you both wrote once both calls are in,
  // and the final call on a split. A row holds five buttons at most.
  const second: unknown[] = [];
  if (round === 0) {
    const counted = tally(roundOf(record, 0), minScores);
    const returning = feedbackOnlyRoundZero(record);
    if (!returning && (counted.complete || isPractice(record, 0)) && Object.keys(roundZeroDocs(record)).length > 0) {
      second.push({
        type: ComponentType.BUTTON,
        style: ButtonStyle.SECONDARY,
        label: "Read feedback",
        custom_id: diamondsCustomId("docs", id),
      });
    }
    // A pass with no Round 1 piece yet: the piece is what the result waits
    // for, so the button for it sits on the card. It only saves the piece —
    // nothing goes to them until someone presses Review & send.
    if (!isPractice(record, 0) && roundZeroVerdict(record, minScores) === "pass" && !roundOf(record, 1).assignedPiece) {
      second.push({
        type: ComponentType.BUTTON,
        style: ButtonStyle.PRIMARY,
        label: "Put Round 1 piece up",
        custom_id: diamondsCustomId("piece", id),
      });
    }
    if (!returning && counted.complete && counted.verdict === "split") {
      second.push(
        {
          type: ComponentType.BUTTON,
          style: ButtonStyle.SUCCESS,
          label: "Final: Pass",
          custom_id: diamondsCustomId("final", `${id}:pass`),
        },
        {
          type: ComponentType.BUTTON,
          style: ButtonStyle.DANGER,
          label: "Final: Fail",
          custom_id: diamondsCustomId("final", `${id}:fail`),
        },
      );
    }
  }
  return [
    { type: ComponentType.ACTION_ROW, components: buttons },
    ...(second.length ? [{ type: ComponentType.ACTION_ROW, components: second }] : []),
  ];
}

/** What the two of them still owe this video. */
function reviewAsk(
  record: DiamondsRecord,
  round: Round,
  counted: Tally,
  opts: ReviewOptions,
): string {
  if (sentAt(record, round)) return "";

  // A returning member's Round 0: feedback, then their Round 1 piece, then send.
  if (round === 0 && feedbackOnlyRoundZero(record)) {
    const writers = Object.keys(roundZeroDocs(record));
    const head = `**Returning Diamond — feedback only, no pass or fail.** They go through to Round 1.`;
    if (writers.length === 0) {
      return `${head}\n**Feedback:** none yet — *Your feedback* below. One of you is enough; both is fine.`;
    }
    const written = `**Feedback:** written by ${writers.map((id) => `<@${id}>`).join(", ")}.`;
    return roundOf(record, 1).assignedPiece
      ? `${head}\n${written}\n✅ **Ready** — *Review & send* below.`
      : `${head}\n${written}\n**Put their Round 1 piece up next** — *Put Round 1 piece up* below. ` +
          `It goes out inside this message, so Review & send waits for it. Putting it up doesn't send anything.`;
  }

  // Practice still wants both reads — they're what the feedback is built from —
  // but it's worth saying out loud that there's no decision at the end of them,
  // because the card otherwise looks exactly like one that needs deciding.
  if (isPractice(record, round)) {
    // Round 0 practice has no calls to make: the feedback is the whole of it,
    // and it goes out on its own as soon as it's saved.
    if (round === 0) {
      const ready = documentReady(record, opts.minScores);
      return ready.ok
        ? `**Practice — nothing to decide.** Feedback written — *Review & send* below.`
        : `**Practice — nothing to decide.** ${ready.reason}`;
    }
    const outstanding = Math.max(0, opts.minScores - counted.count);
    return outstanding === 0
      ? `**Practice — nothing to decide.** Both reads in; write the feedback and send it.`
      : `**Practice — nothing to decide.** ${counted.count} of ${opts.minScores} ` +
          `reads in. Score it anyway: the numbers are what the feedback is built from.`;
  }

  const outstanding = Math.max(0, opts.minScores - counted.count);
  const ballots =
    outstanding === 0
      ? opts.minScores === 2 ? `Both ballots in.` : `All ${counted.count} ballots in.`
      : `${counted.count} of ${opts.minScores} ballots in. Nobody sees anybody ` +
        `else's until they're all in.`;

  if (round === 0) {
    // What's still holding Round 0's result, every time, so nobody has to work
    // out why there's no Send button yet.
    const piece = !!roundOf(record, 1).assignedPiece;
    const final = roundOf(record, 0).finalCall;
    const verdict = roundZeroVerdict(record, opts.minScores);
    // Whose feedback is in. Names only: the words stay sealed until both
    // calls are in, so neither of you writes to match the other.
    const writers = Object.keys(roundZeroDocs(record));
    const owed = feedbackOwed(record);
    const written =
      writers.length === 0
        ? `**Feedback:** none yet — *Your feedback* below. One of you is enough; both is fine.`
        : `**Feedback:** written by ${writers.map((id) => `<@${id}>`).join(", ")}` +
          (owed.length ? `; not yet from ${owed.map((id) => `<@${id}>`).join(", ")} (optional).` : ".");
    let sends: string;
    if (verdict === "split") {
      sends =
        `🗣️ **Discussing — one pass, one fail.** Talk it through in this card's ` +
        `thread (*Read feedback* shows what you both wrote), then either of you ` +
        `records the final call below.`;
    } else if (writers.length === 0) {
      sends = counted.complete ? `Waiting on feedback — one of you writing is enough.` : ``;
    } else if (!counted.complete) {
      sends = `Ready to send once you've both called it.`;
    } else if (verdict === "pass" && !piece) {
      sends =
        `Feedback written. **Put their Round 1 piece up next** — *Put Round 1 ` +
        `piece up* below. It goes out inside this result, so Review & send ` +
        `waits for it. Putting it up doesn't send anything.`;
    } else {
      sends = `✅ **Ready** — *Review & send* below.`;
    }
    const decided = final
      ? `\n🗣️ Final call **${final.verdict}**, recorded by <@${final.by}> after discussion.`
      : "";
    // Once you agree, say what you agreed rather than asking again. The
    // buttons stay, so either of you can still change your vote.
    const agreed = counted.complete && !final && (verdict === "pass" || verdict === "fail");
    const head = agreed
      ? `${opts.minScores === 2 ? "Both" : "All"} voted **${verdict === "pass" ? "Pass" : "Fail"}**.`
      : `**Pass or fail** — the buttons below.\n${ballots}`;
    return `${head}${decided}\n${written}${sends ? `\n${sends}` : ""}`;
  }

  if (round === 1) {
    return `**Score the one named thing**, 0–10 as it is now — *Score* below.\n${ballots}`;
  }

  return `**All four dimensions**, 0–10 — *Score* below.\n${ballots}`;
}

/** What the ballots came to, once there is no seal left to break. */
function reviewOutcome(
  record: DiamondsRecord,
  round: Round,
  counted: Tally,
  settled: Settled,
  opts: ReviewOptions,
): string {
  const sent = !!sentAt(record, round);
  const practice = `📝 **Practice** — feedback only, nothing decided.`;
  if (settled.outcome === "practice" && !(round === 2 && counted.scores)) return practice;

  if (round === 0) {
    // Returning: the Now line already says they go through.
    if (feedbackOnlyRoundZero(record) && settled.outcome === "passed") return "";
    return settled.outcome === "passed" ? `🎉 **Through to Round 1.**` : `🚫 **Not through.**`;
  }

  if (round === 1 && settled.advancement) {
    const { before, after, needed } = settled.advancement;
    return (
      `**${record.target ?? "the target"}:** ${before.toFixed(2)} → ` +
      `${after.toFixed(2)}
` +
      (settled.passedAnyway
        ? sent
          ? `🟡 **Advanced — passed anyway.** Missed the standard; told it's still to meet.`
          : `🟡 **Passing anyway** — missed the standard, going on to Round 2. ` +
            `They'll be told it's still to meet. *Undo pass anyway* below to send it as a fail.`
        : settled.outcome === "advanced"
          ? `🎉 **${sent ? "Advanced" : "Advances"}.**`
          : sent
            ? `🚫 **Didn't advance.**`
            : // Only while unsent: a sent result's "needed" is worked out at
              // today's bar, which may not be the bar it was sent against.
              `🚫 **Doesn't advance** — reached ${after.toFixed(2)}, needed ${needed.toFixed(2)}. ` +
              `*Pass anyway* below moves them on to Round 2 regardless.`)
    );
  }

  if (round === 2 && counted.scores) {
    return (
      `${scoreLine(counted.scores, opts.weights)}
${overallBand(counted.scores, opts.bar)}
` +
      (settled.outcome === "practice"
        ? practice
        : settled.outcome === "passed"
          ? `🎉 **${sent ? "Passed" : "Passes"}** — clears ${opts.bar} with nothing below ${opts.floor}.`
          : `🚫 **${sent ? "Didn't pass" : "Doesn't pass"}** against ${opts.bar} / floor ${opts.floor}.`)
    );
  }

  // Round 1 once sent: the stored outcome, without the numbers if they can't
  // be worked out again.
  if (round === 1) {
    return settled.outcome === "advanced"
      ? `🎉 **Advanced.**`
      : `🚫 **Didn't advance.**`;
  }
  return settled.outcome === "passed" ? `🎉 **Passed.**` : `🚫 **Didn't pass.**`;
}

/**
 * The result, as the dancer will read it, for a director to check before it
 * goes.
 *
 * Previewed rather than sent straight off the scoring command because this is
 * the one irreversible step in the whole process. Everything else can be
 * corrected; a result cannot be unsent.
 */
/**
 * What a dancer is told when a round is decided.
 *
 * **No scores, in any round, in any outcome.** The rubric exists so that two
 * directors reach the same reading of the same video; it is an instrument for
 * them, not a report card. A dancer given 6.5 has been handed a number to argue
 * with or carry around, in place of the sentence that would have told them what
 * to do differently — so the written feedback is the whole of the body here, and
 * this function can no longer reach a score even by accident.
 *
 * It also can't be called without one: `sendResult` refuses a result with no
 * written feedback, which is the rule that makes "the feedback is the message"
 * true rather than aspirational.
 */
export function resultMessage(
  record: DiamondsRecord,
  round: Round,
  settled: Settled,
  feedback: string,
  ctx: PanelContext,
  now: Date,
): string {
  const name = cycleName(ctx.timeline);
  const notes = `\n\n${feedback.trim()}`;
  // Said on every ending, because "when can I come back" is the first question
  // and the honest answer is a date rather than an encouragement.
  const again = `<t:${Math.floor(
    new Date(waitEndsAt(now.toISOString(), ctx.retryMonths)).getTime() / 1000,
  )}:D>`;

  // Practice says what we saw and stops. No verdict, because there wasn't one —
  // which is the whole of what a practice dancer asked for.
  if (settled.outcome === "practice") {
    return (
      `**${name} — Round ${round}, practice**\n\n` +
      `Thanks for dancing it. This round was practice, so there's no pass or ` +
      `fail attached and it doesn't change any result you've had — here's what we saw.` +
      notes +
      (round === 2
        ? `\n\nThat's the end of the run, and we're glad you did it. When you'd ` +
          `like to audition for real, press **Where am I in the process?** on the pinned post in #diamonds-bot to see when you can.\n\n` +
          `Any questions, just ask.`
        : round2Next(record, ctx.windowDays) + `\n\nAny questions, just ask.`)
    );
  }

  if (round === 1) {
    return settled.outcome === "advanced"
      ? `**${name} — Round 1**\n\n` +
          `Thanks for sending this in. **You're through to Round 2** — well done.` +
          (settled.passedAnyway
            ? `\n\n**Something to be clear about:** this round didn't quite meet the ` +
              `standard on ${record.target ? `*${record.target}*` : "what this round tested"}. ` +
              `We've decided to take you through anyway, because we'd rather give you a ` +
              `longer runway to build it than stop you here. It's still the standard, ` +
              `and it's what we'll be looking for next time.`
            : "") +
          notes +
          round2Next(record, ctx.windowDays) +
          `\n\nAny questions, just ask.`
      : `**${name} — Round 1**\n\n` +
          `Thanks for the work you put into this. We've decided not to take it ` +
          `through to Round 2 — the reasons are below.` +
          notes +
          `\n\nYou're welcome to audition again from ${again}, and we'd be glad ` +
          `to see you back.\n\n` +
          `**If you'd like to dance Round 2 as practice, you're very welcome ` +
          `to.** The button below sets it up: the same piece as everyone, the ` +
          `same ${ctx.windowDays} days, the same written feedback, and no verdict ` +
          `at the end of it. It costs you nothing and doesn't change this result.\n\n` +
          `Any questions about the feedback, just ask — either of us is glad to ` +
          `go through it with you.`;
  }


  // The renewal date is said here, once, at the only moment it is unambiguously
  // good news. Saying it for the first time sixty days before it expires makes
  // it an eviction notice; saying it now makes it the shape of the thing they
  // just joined.
  const membership = record.enforcedAt
    ? `\n\n**Your membership runs to ${day(record.enforcedAt)}.** Membership is ` +
      `renewed by re-auditioning, and re-auditioning earlier in the half of the ` +
      `year gives you a longer next term. We'll remind you well ahead of the date.`
    : "";

  return settled.outcome === "passed"
    ? `**${name} — Round 2**\n\n` +
        `**You've passed — welcome to Diamonds.** Congratulations, and thank ` +
        `you for the work you put into all three rounds.` +
        notes +
        `${membership}\n\n` +
        `Anything else about what happens next will come through here. Any ` +
        `questions in the meantime, just ask.`
    : `**${name} — Round 2**\n\n` +
        `Thanks for the work you put into all three rounds. We've decided not ` +
        `to take this one through — the reasons are below.` +
        notes +
        `\n\nYou're welcome to audition again from ${again}, and we'd be glad to ` +
        `see you back.\n\n` +
        `Any questions about the feedback, just ask — either of us is glad to go ` +
        `through it with you.`;
}

/**
 * The practice offer, as a button under a result that didn't go through.
 *
 * Offered on every failure rather than picked per dancer, which is why it lives
 * here and not on a director's card: whether to dance the rest of it is the
 * dancer's call, and a director choosing for them would make it a favour.
 *
 * Nothing under Round 2 — there is no round after it to practise.
 */
/**
 * What a Round 1 result says about Round 2: the piece is ready and here's the
 * button, or when it goes up.
 */
/**
 * What Round 2 is scored on, for the dancer: the four areas by name, without
 * their weightings, so they know what to aim for.
 */
export const ROUND2_RUBRIC =
  `**What Round 2 is scored on**\n` +
  `· Technicality\n` +
  `· Execution\n` +
  `· Performance\n` +
  `· Musicality & Timing`;

function round2Next(record: DiamondsRecord, windowDays: number): string {
  const two = roundOf(record, 2);
  if (two.assignedPiece && !two.windowOpenedAt) {
    return (
      `\n\n**Round 2 is the group piece** — one piece, the same for everyone, ` +
      `and it's ready for you.\n${startWarning(ROUND_REVEAL[2], windowDays)}\n\n` +
      `Press it when you've got ${windowDays} days to give it.\n\n${ROUND2_RUBRIC}`
    );
  }
  return (
    `\n\n**Round 2 is the group piece** — one piece, the same for everyone, put ` +
    `up each January and July. It'll arrive here when it's up, and you'll have ` +
    `${windowDays} days with it from the moment you start.\n\n${ROUND2_RUBRIC}`
  );
}

export function resultComponents(
  record: DiamondsRecord,
  round: Round,
  settled: Settled,
): unknown[] {
  // Through Round 1 with the group piece already up: its Start button comes
  // with the result, as Round 1's comes with Round 0's.
  if (
    round === 1 &&
    (settled.outcome === "advanced" || settled.outcome === "practice") &&
    roundOf(record, 2).assignedPiece &&
    !roundOf(record, 2).windowOpenedAt
  ) {
    return row(BUTTON.start(2));
  }
  const failed = settled.outcome === "failed";
  if (!failed || round === 2 || anyPractice(record)) return [];
  return row({
    type: ComponentType.BUTTON,
    style: ButtonStyle.SECONDARY,
    label: `Dance Round ${round + 1} as practice`,
    custom_id: diamondsCustomId("practice", "me"),
  });
}
