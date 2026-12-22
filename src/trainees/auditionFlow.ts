/**
 * The audition loop (design doc rank 12).
 *
 *   trainee  /clubs propose      -> proposal card to #coaches-bot-confirmation
 *   coach    [Approve] / [Ask for another song] / [Decline this cycle]  -> DM
 *   trainee  /clubs submit       -> audition card to #audition-review
 *   coach    [Pass] / [Did not pass] -> DM, then a subunit pick on a pass
 *
 * Records live in KV, the same place application cards live. The doc's system
 * of record is the Auditions tab of the RISK Training Program sheet, which is
 * rank 7 and doesn't exist; when it does, this moves and KV goes back to being
 * idempotency markers.
 *
 * Nothing here emails. Every word a trainee receives is a DM, because rank 12
 * runs in #trainee-bot with every reply ephemeral and there is nowhere else to
 * say it.
 */
import { clubsButtons } from "./clubsButtons";
import { markSubunitDue } from "../activity/subunitsFlow";
import {
  getCoachRoleId,
  getDirectorIds,
  getSubunitRoleId,
  mentionDirectors,
} from "../config/directors";
import { emptyDecision, type Decision } from "../applications/decision";
import {
  composeFeedback,
  isReviewSettled,
  resultMessage,
  reviewPlacement,
  reviewStatus,
} from "./review";
import { isEnabled } from "../config/flags";
import { getNumber, getTimeZone } from "../config/settings";
import { postCard } from "../discord/cards";
import { splitPayload } from "../discord/split";
import { oneSendAtATime, readBackDigest, readBackStale } from "../auditions/send";
import {
  answered,
  answerRefusal,
  askRefusal,
  extendDeadline,
  voided,
} from "../auditions/extensions";
import {
  addRole,
  archiveThread,
  memberRoles,
  editMessage,
  postMessage,
  postToChannelByName,
  removeRole,
  sendDirectMessage,
} from "../discord/rest";
import type { Env } from "../env";
import {
  auditionState,
  isAuditionTarget,
  isProposalClosed,
  MAX_EXTENSION_DAYS,
  deadline,
  dueDateFrom,
  extensionPending,
  hasLapsed,
  isUnresolved,
  needsReminder,
  type AuditionRecord,
  type AuditionResult,
} from "./audition";
import { renderProposalCard, renderReviewCard } from "./auditionCard";
import { auditionWindow, runningCycle } from "../cycles/cycle";
import { listOpenCycles } from "../cycles/cycleFlow";

const RECORD_PREFIX = "aud:rec:";
const CURRENT_PREFIX = "aud:current:";
/** `aud:cycle:<cycleId>:<auditionId>`: which auditions a cycle has, without reading them all. */
const CYCLE_INDEX_PREFIX = "aud:cycle:";
/** A cycle is two months; an attempt outliving that is history, not state. */
const AUDITION_TTL = 400 * 24 * 60 * 60;

const recordKey = (id: string) => `${RECORD_PREFIX}${id}`;
const currentKey = (discordId: string) => `${CURRENT_PREFIX}${discordId}`;

function newAuditionId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function getAudition(env: Env, id: string): Promise<AuditionRecord | null> {
  return env.KV.get<AuditionRecord>(recordKey(id), "json");
}

export async function putAudition(env: Env, audition: AuditionRecord): Promise<void> {
  await env.KV.put(recordKey(audition.auditionId), JSON.stringify(audition), {
    expirationTtl: AUDITION_TTL,
  });
}

/** The trainee's most recent attempt, whatever state it's in. */
export async function currentAudition(
  env: Env,
  discordId: string,
): Promise<AuditionRecord | null> {
  const id = await env.KV.get(currentKey(discordId));
  return id ? getAudition(env, id) : null;
}

/**
 * Which cycle a proposal belongs to: the one running when it's made (see
 * runningCycle — not one only scheduled, which can be "current" early). The
 * audition window (from that cycle's end) is a guide: outside it, or with no
 * cycle running, the proposal still stands and the coaches' card says so.
 * Nothing is filed while cycles are switched off.
 */
async function cycleForProposal(
  env: Env,
  now: Date,
): Promise<Pick<AuditionRecord, "cycleId" | "cycleName" | "outsideWindow">> {
  if (!(await isEnabled(env, "trainee_program"))) return {};
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: await getTimeZone(env) }).format(now);
  const cycle = runningCycle(await listOpenCycles(env), today);
  if (!cycle) return { outsideWindow: true };
  const [openDays, closeDays] = await Promise.all([
    getNumber(env, "audition_open_days"),
    getNumber(env, "audition_close_days"),
  ]);
  const window = auditionWindow(cycle, openDays, closeDays);
  const inside = !!window && today >= window.opensOn && today <= window.closesOn;
  return { cycleId: cycle.cycleId, cycleName: cycle.name, ...(inside ? {} : { outsideWindow: true }) };
}

/** Every audition filed under a cycle, read through its own small index. */
export async function auditionsForCycle(env: Env, cycleId: string): Promise<AuditionRecord[]> {
  const out: AuditionRecord[] = [];
  const prefix = `${CYCLE_INDEX_PREFIX}${cycleId}:`;
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix, cursor });
    const batch = await Promise.all(page.keys.map((k) => getAudition(env, k.name.slice(prefix.length))));
    for (const a of batch) if (a?.cycleId === cycleId) out.push(a);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

export type FlowResult =
  | { ok: true; audition: AuditionRecord; warning?: string }
  | { ok: false; reason: string };

// ------------------------------------------------------------ card plumbing

/** Redraws whichever cards exist. Missing ones are skipped, not created. */
async function reviewOptions(
  env: Env,
): Promise<{ directorIds: string[]; minVotes: number; simulate: boolean }> {
  const [directorIds, minVotes, simulate] = await Promise.all([
    getDirectorIds(env),
    getNumber(env, "trainee_min_votes"),
    isEnabled(env, "simulate_votes"),
  ]);
  return { directorIds, minVotes, simulate };
}

async function refreshCards(env: Env, audition: AuditionRecord): Promise<void> {
  if (audition.proposalChannelId && audition.proposalMessageId) {
    await editMessage(
      env,
      audition.proposalChannelId,
      audition.proposalMessageId,
      renderProposalCard(audition),
    );
  }
  if (audition.reviewChannelId && audition.reviewMessageId) {
    await editMessage(
      env,
      audition.reviewChannelId,
      audition.reviewMessageId,
      renderReviewCard(audition, await reviewOptions(env)),
    );
  }
}

/**
 * Writes the record, redraws the cards, and logs what happened in the
 * proposal's thread.
 *
 * The thread is the timeline: the card only ever shows the current state, so
 * without this there's no way to see that a song was approved on Tuesday, an
 * extension was asked for on Thursday and denied on Friday.
 *
 * Order matters twice. The card is redrawn before the note, so someone reading
 * the notification sees a card that already agrees with it. And the note is
 * posted before the archive, because posting to an archived thread reopens it —
 * archive first and the thread bounces straight back open.
 */
async function commit(
  env: Env,
  audition: AuditionRecord,
  note?: string,
  pingCoach = false,
): Promise<AuditionRecord> {
  const closing =
    !!audition.proposalThreadId &&
    !audition.proposalThreadArchived &&
    isProposalClosed(audition);
  const next = closing ? { ...audition, proposalThreadArchived: true } : audition;

  await putAudition(env, next);
  // A card that can't be redrawn (a coach deleted it, say) is decoration, not
  // the record. It used to throw here — after the record was saved but before
  // the trainee was told — so they never heard, and one bad card stopped the
  // daily sweep for everyone after it. Found in review.
  try {
    await refreshCards(env, next);
  } catch (err) {
    console.error("couldn't redraw the audition cards", next.auditionId, err);
  }

  if (note && next.proposalThreadId) {
    // Trainee-initiated events get the coach role. A proposal doesn't need one
    // — it arrives as a new message in the channel with buttons on it — but an
    // extension or a submission lands inside a thread nobody is watching.
    const roleId = pingCoach && !(await isEnabled(env, "quiet_pings"))
      ? await getCoachRoleId(env)
      : null;
    try {
      await postMessage(env, next.proposalThreadId, {
        content: roleId ? `<@&${roleId}> ${note}` : note,
        allowed_mentions: roleId ? { parse: [], roles: [roleId] } : { parse: [] },
        flags: 4,
      });
    } catch (err) {
      // The card is still right. A missing line in the log isn't worth failing
      // the thing the line was describing.
      console.error("couldn't post to the proposal thread", next.proposalThreadId, err);
    }
  }

  if (closing && next.proposalThreadId) {
    try {
      await archiveThread(env, next.proposalThreadId);
    } catch (err) {
      console.error("couldn't archive the proposal thread", next.proposalThreadId, err);
    }
  }
  return next;
}

/** A quoted block, for putting somebody's own words in the timeline. */
function quoted(text: string): string {
  return text.trim() ? `\n> ${text.trim().split("\n").join("\n> ")}` : "";
}

function whenUnix(iso: string): number {
  return Math.floor(new Date(iso).getTime() / 1000);
}

/**
 * Tells the trainee, and says so on the coaches' card when it couldn't.
 *
 * A trainee with DMs closed is common and is not a reason to leave them
 * uninformed — it's a reason for a human to go and tell them.
 */
async function tell(env: Env, audition: AuditionRecord, body: string, components?: unknown[]): Promise<void> {
  const delivered = await sendDirectMessage(env, audition.discordId, {
    content: body,
    ...(components ? { components } : {}),
    allowed_mentions: { parse: [] },
  });
  if (delivered) return;

  // The buttons don't travel with the notice, so whoever passes it on gets the commands that do the same.
  const noButtons = components
    ? `\n(The buttons in that message only work in a DM. In #${env.CH_TRAINEE_BOT} they can use \`/clubs propose\`, \`/clubs submit\` or \`/clubs extend\`.)`
    : "";
  const notice = {
    content: `⚠️ Couldn't DM <@${audition.discordId}> — their DMs are closed. Someone will need to tell them:\n> ${body.split("\n").join("\n> ")}${noButtons}`,
    allowed_mentions: { parse: [] },
  };

  // Into the proposal's own thread where there is one, so the notice sits with
  // the decision that couldn't be delivered. Split to fit: a result with full
  // feedback runs past Discord's 2000 characters, and an unsplit notice was
  // refused — after the result had been recorded as sent, so nobody was told.
  // Never throws: by now the record says it's done, and a failure here would
  // report the action as failed when only the notice was. Found in review.
  const parts = splitPayload(notice);
  // Counted, so a thread that takes the first part and refuses the second
  // hands only the rest to the channel rather than repeating what's posted.
  let posted = 0;
  try {
    if (audition.proposalThreadId) {
      for (const part of parts) {
        await postMessage(env, audition.proposalThreadId, part);
        posted++;
      }
      return;
    }
  } catch (err) {
    console.error("couldn't post the DM-failure notice to the thread", err);
  }
  try {
    for (const part of parts.slice(posted)) {
      await postToChannelByName(env, env.GUILD_DANCE_ID, env.CH_COACHES_CONFIRMATION, part);
    }
  } catch (err) {
    console.error("couldn't post the DM-failure notice anywhere", audition.discordId, err);
  }
}

// ------------------------------------------------------------------- propose

export interface ProposalInput {
  targetSubunit: string;
  song: string;
  songLink: string;
  timestamp: string;
  /** Titles the trainee's thread on their first proposal. */
  displayName?: string;
}

/**
 * Posts a proposal and opens its own thread.
 *
 * One thread per proposal, not per trainee: a proposal is the unit coaches
 * discuss, and a single long-running trainee thread mixes a live question in
 * with every answered one. The thread is archived when the proposal closes,
 * so the channel's active list is exactly the proposals still owed an answer.
 */
async function postProposal(
  env: Env,
  audition: AuditionRecord,
  displayName: string,
): Promise<{ id: string; channelId: string; threadId?: string }> {
  return postCard(
    env,
    {
      guildId: env.GUILD_DANCE_ID,
      channel: env.CH_COACHES_CONFIRMATION,
      threadName: `${displayName || audition.discordId} · ${audition.song}`,
    },
    renderProposalCard(audition),
  );
}

export async function proposeAudition(
  env: Env,
  discordId: string,
  input: ProposalInput,
): Promise<FlowResult> {
  const existing = await currentAudition(env, discordId);
  if (existing && isUnresolved(existing)) {
    const state = auditionState(existing);
    return {
      ok: false,
      reason:
        state === "proposed"
          ? "You already have a proposal waiting on a coach. They'll get back to you."
          : state === "approved"
            ? "Your audition is approved and still open. Submit your video when you're ready."
            : "Your audition is submitted and waiting on a result.",
    };
  }

  if (!isAuditionTarget(input.targetSubunit)) {
    return { ok: false, reason: "Audition for Hearts or Spades — one, not both." };
  }
  if (!input.song.trim()) return { ok: false, reason: "That proposal needs a song." };
  if (!/^https?:\/\/\S+$/.test(input.songLink.trim())) {
    return { ok: false, reason: "That song link doesn't look like a URL." };
  }

  const now = new Date();
  const filed = await cycleForProposal(env, now);
  const audition: AuditionRecord = {
    auditionId: newAuditionId(),
    discordId,
    proposedOn: now.toISOString(),
    ...filed,
    targetSubunit: input.targetSubunit,
    song: input.song.trim(),
    songLink: input.songLink.trim(),
    timestamp: input.timestamp.trim(),
    proposalStatus: "proposed",
    ...(input.displayName ? { displayName: input.displayName } : {}),
  };

  const posted = await postProposal(env, audition, input.displayName ?? "");

  const stored: AuditionRecord = {
    ...audition,
    proposalMessageId: posted.id,
    proposalChannelId: posted.channelId,
    ...(posted.threadId ? { proposalThreadId: posted.threadId } : {}),
  };
  await putAudition(env, stored);
  await env.KV.put(currentKey(discordId), stored.auditionId, { expirationTtl: AUDITION_TTL });
  if (stored.cycleId) {
    await env.KV.put(`${CYCLE_INDEX_PREFIX}${stored.cycleId}:${stored.auditionId}`, "1", {
      expirationTtl: AUDITION_TTL,
    });
  }
  return { ok: true, audition: stored };
}

// ------------------------------------------------- the coach answers it

export type ProposalDecision = "approve" | "another-song" | "decline";

export async function decideProposal(
  env: Env,
  auditionId: string,
  coachId: string,
  decision: ProposalDecision,
  note = "",
): Promise<FlowResult> {
  const audition = await getAudition(env, auditionId);
  if (!audition) return { ok: false, reason: "That audition is no longer on file." };
  if (auditionState(audition) !== "proposed") {
    return { ok: false, reason: `That proposal was already answered — it's \`${auditionState(audition)}\`.` };
  }

  const now = new Date().toISOString();
  let updated: AuditionRecord;
  let body: string;
  let buttons: unknown[] | undefined;
  const forms = await isEnabled(env, "clubs_forms");

  if (decision === "approve") {
    const days = await getNumber(env, "audition_days");
    const dueOn = dueDateFrom(now, days);
    updated = { ...audition, proposalStatus: "approved", approvedOn: now, dueOn, decidedBy: coachId };
    const unix = Math.floor(new Date(dueOn).getTime() / 1000);
    body = forms
      ? `✅ **Your audition song is approved**: *${audition.song}*.\n` +
        `Submit by <t:${unix}:D> (<t:${unix}:R>) with the **Submit my video** button below.\n` +
        "Need longer? Press **Ask for more time** and say why."
      : `✅ **Your audition song is approved** — *${audition.song}*.\n` +
        `Submit by <t:${unix}:D> (<t:${unix}:R>) with \`/clubs submit\` in #${env.CH_TRAINEE_BOT}.\n` +
        "Need longer? `/clubs extend` and say why.";
    if (forms) buttons = clubsButtons("submit", "extend");
  } else if (decision === "another-song") {
    updated = {
      ...audition,
      proposalStatus: "another-song",
      decidedBy: coachId,
      proposalNote: note.trim() || undefined,
    };
    body =
      `🔁 **A coach would like a different song** — *${audition.song}* isn't the one.\n` +
      (note.trim() ? `\n> ${note.trim().split("\n").join("\n> ")}\n\n` : "") +
      (forms
        ? "Nothing's been auditioned yet, so there's nothing to redo. Propose another whenever you're ready with the button below."
        : "Nothing's been auditioned yet, so there's nothing to redo — just propose another whenever you're ready with `/clubs propose`.");
    if (forms) buttons = clubsButtons("propose");
  } else {
    updated = {
      ...audition,
      proposalStatus: "declined",
      decidedBy: coachId,
      proposalNote: note.trim() || undefined,
    };
    body =
      "🚫 **Your proposal was declined for this cycle.**" +
      (note.trim() ? `\n\n> ${note.trim().split("\n").join("\n> ")}` : "") +
      "\n\nTalk to a coach if you'd like to go through it.";
  }

  const line =
    decision === "approve"
      ? `✅ <@${coachId}> approved the song — due <t:${whenUnix(updated.dueOn ?? now)}:D>.`
      : decision === "another-song"
        ? `🔁 <@${coachId}> asked for another song.${quoted(note)}`
        : `🚫 <@${coachId}> declined this proposal.${quoted(note)}`;

  await commit(env, updated, line);
  await tell(env, updated, body, buttons);
  return { ok: true, audition: updated };
}

// -------------------------------------------------------------------- submit

export async function submitAudition(
  env: Env,
  discordId: string,
  url: string,
): Promise<FlowResult> {
  const audition = await currentAudition(env, discordId);
  if (!audition) return { ok: false, reason: "You don't have an audition open. Propose one first." };

  const state = auditionState(audition);
  if (state === "proposed") {
    return { ok: false, reason: "Your song hasn't been approved yet — hold off until a coach answers." };
  }
  if (state === "submitted") {
    return { ok: false, reason: "You've already submitted. Ask a coach if you need to replace it." };
  }
  if (state !== "approved") {
    return { ok: false, reason: `There's nothing open to submit to — your last audition is \`${state}\`.` };
  }
  if (!/^https?:\/\/\S+$/.test(url.trim())) {
    return { ok: false, reason: "That submission link doesn't look like a URL." };
  }

  const submitted: AuditionRecord = {
    ...audition,
    submittedOn: new Date().toISOString(),
    submissionUrl: url.trim(),
  };

  // The video is judged in #audition-review, in the community guild, alongside
  // applicant videos.
  // The directors are mentioned on the card itself, which is where they judge it.
  const posted = await postToChannelByName(
    env,
    env.GUILD_COMMUNITY_ID,
    env.CH_AUDITION_REVIEW,
    {
      ...renderReviewCard(submitted, await reviewOptions(env)),
      ...(await mentionDirectors(env, `new trainee audition from <@${discordId}>.`)),
    },
  );

  const stored: AuditionRecord = {
    ...submitted,
    reviewMessageId: posted.id,
    reviewChannelId: posted.channelId,
  };
  await commit(
    env,
    stored,
    `📼 <@${discordId}> submitted their audition — now in #${env.CH_AUDITION_REVIEW}.\n${stored.submissionUrl}`,
    true,
  );
  return { ok: true, audition: stored };
}

// -------------------------------------------------------------------- review

async function loadReviewable(
  env: Env,
  auditionId: string,
): Promise<{ audition: AuditionRecord; decision: Decision } | { reason: string }> {
  const audition = await getAudition(env, auditionId);
  if (!audition) return { reason: "That audition is no longer on file." };
  if (!audition.submittedOn) return { reason: "Nothing has been submitted yet." };
  if (audition.resultSentAt) return { reason: "The result has already gone out." };
  return { audition, decision: audition.decision ?? emptyDecision() };
}

/**
 * One director's ballot: a pass for the subunit they auditioned for, or not.
 *
 * Still stored as the applicant model's subunit list — `[target]` or `[]` —
 * so the tally, split detection and settle logic are shared rather than
 * reimplemented for a two-way question.
 */
export async function castBallot(
  env: Env,
  auditionId: string,
  userId: string,
  pass: boolean,
): Promise<FlowResult> {
  const loaded = await loadReviewable(env, auditionId);
  if ("reason" in loaded) return { ok: false, reason: loaded.reason };

  const decision: Decision = {
    ...loaded.decision,
    ballots: {
      ...loaded.decision.ballots,
      [userId]: pass ? [loaded.audition.targetSubunit] : [],
    },
  };
  const updated = await commit(env, { ...loaded.audition, decision }, `🗳️ <@${userId}> voted.`);
  return { ok: true, audition: updated };
}

/**
 * Test-only: casts every director's ballot at once.
 *
 * Goes through castBallot rather than writing the record directly, so it
 * exercises the real path — the split lock, the settle threshold, the thread
 * notes. A simulation that skipped those would prove nothing.
 *
 * Gated on features.simulate_votes, which is off by default.
 */
export async function simulateBallots(
  env: Env,
  auditionId: string,
  mode: "agree" | "split",
): Promise<FlowResult> {
  const loaded = await loadReviewable(env, auditionId);
  if ("reason" in loaded) return { ok: false, reason: loaded.reason };

  const { directorIds } = await reviewOptions(env);
  if (directorIds.length < 2) {
    return { ok: false, reason: "Needs at least two ids in `config:director_ids` to simulate." };
  }

  // Cleared first, so a re-run isn't merged into whatever was there before.
  await commit(env, {
    ...loaded.audition,
    decision: { ...loaded.decision, ballots: {}, final: undefined },
  });

  let last = loaded.audition;
  for (const [i, id] of directorIds.entries()) {
    // A split needs exactly one dissenter; everyone else passes.
    const pass = mode === "agree" ? true : i !== 1;
    const result = await castBallot(env, auditionId, id, pass);
    if (!result.ok) return result;
    last = result.audition;
  }
  return { ok: true, audition: last };
}

export async function saveReviewFeedback(
  env: Env,
  auditionId: string,
  userId: string,
  text: string,
): Promise<FlowResult> {
  const loaded = await loadReviewable(env, auditionId);
  if ("reason" in loaded) return { ok: false, reason: loaded.reason };

  const feedback = { ...loaded.decision.feedback };
  const trimmed = text.trim();
  // An empty box withdraws feedback rather than storing a blank.
  if (trimmed) feedback[userId] = { text: trimmed, at: new Date().toISOString() };
  else delete feedback[userId];

  // No thread note. The text is sealed until the vote settles, so the line
  // would carry nothing except that someone typed — and the card already shows
  // the count and who wrote. Editing your own wording shouldn't ping anybody.
  const updated = await commit(env, { ...loaded.audition, decision: { ...loaded.decision, feedback } });
  return { ok: true, audition: updated };
}

/** Settling a split: what the discussion landed on, or that it didn't. */
export async function recordReviewFinal(
  env: Env,
  auditionId: string,
  userId: string,
  pass: boolean,
): Promise<FlowResult> {
  const loaded = await loadReviewable(env, auditionId);
  if ("reason" in loaded) return { ok: false, reason: loaded.reason };

  const target = loaded.audition.targetSubunit;
  const decision: Decision = {
    ...loaded.decision,
    final: {
      outcome: pass ? "yes" : "no",
      by: userId,
      at: new Date().toISOString(),
      ...(pass ? { subunits: [target] } : {}),
    },
  };
  const updated = await commit(
    env,
    { ...loaded.audition, decision },
    pass
      ? `✅ <@${userId}> recorded a **pass for ${target}** after discussion.`
      : `🚫 <@${userId}> recorded **did not pass** after discussion.`,
  );
  return { ok: true, audition: updated };
}

/**
 * The one click that reaches the trainee: sends the result with everyone's
 * feedback, and on a pass assigns the roles.
 *
 * Deliberately a separate press rather than something the settling vote does
 * on its own — it's the only irreversible step in rank 12.
 */
/**
 * What decides a trainee's result: where they're placed, and the feedback.
 * Read back in the send form and checked again on confirm.
 */
export function resultDigest(placed: readonly string[], feedback: string): string {
  return readBackDigest(placed.join("+"), feedback);
}

export async function sendReviewResult(
  env: Env,
  auditionId: string,
  userId: string,
  body = "",
  /** The digest from the form that was read back. Without one, nothing is checked. */
  readBack?: string,
): Promise<FlowResult> {
  // One send at a time per audition, and only what was read back — the shared
  // guards, in `auditions/send.ts`.
  return oneSendAtATime<FlowResult>(
    env,
    `aud:${auditionId}`,
    { ok: false, reason: "The result is being sent right now — check the card in a minute." },
    () => sendReviewResultUnlocked(env, auditionId, userId, body, readBack),
  );
}

async function sendReviewResultUnlocked(
  env: Env,
  auditionId: string,
  userId: string,
  body: string,
  readBack: string | undefined,
): Promise<FlowResult> {
  const loaded = await loadReviewable(env, auditionId);
  if ("reason" in loaded) return { ok: false, reason: loaded.reason };

  const { directorIds, minVotes } = await reviewOptions(env);
  const status = reviewStatus(loaded.decision, minVotes);
  if (!isReviewSettled(status)) {
    return { ok: false, reason: "The vote hasn't settled yet." };
  }

  const placed = reviewPlacement(loaded.decision, minVotes) ?? [];
  const target = loaded.audition.targetSubunit;
  const feedback = composeFeedback(loaded.decision, directorIds);

  // The message was fixed when the form opened, but the placement — and so the
  // roles — is worked out here. If a vote or a note moved in between, the text
  // and the roles would disagree; refuse instead, and ask for a fresh read.
  if (readBack && readBack !== resultDigest(placed, feedback)) {
    return { ok: false, reason: readBackStale("The result", "Review & send") };
  }
  let clubsLeft = false;

  if (placed.length > 0) {
    const roleIds: string[] = [];
    for (const subunit of placed) {
      const roleId = await getSubunitRoleId(env, subunit);
      if (!roleId) {
        return {
          ok: false,
          reason: `No role configured for ${subunit}. Set \`config:role.${subunit.toLowerCase()}\` — nothing was sent.`,
        };
      }
      roleIds.push(roleId);
    }

    // Roles before the DM: congratulating someone whose role never landed is
    // the worse of the two failures.
    try {
      for (const roleId of roleIds) {
        await addRole(env, env.GUILD_DANCE_ID, loaded.audition.discordId, roleId);
      }
    } catch (err) {
      return {
        ok: false,
        reason:
          `Couldn't assign the role: ${err instanceof Error ? err.message : String(err)}. ` +
          "Usually the bot's own role sits below it in Server Settings → Roles. Nothing was sent.",
      };
    }

    // Clubs comes off only once they hold Hearts *and* Spades. Passing into
    // one of them doesn't graduate anybody out of the trainee unit — so the
    // check is what they hold now, not what this audition just granted.
    const [clubsRoleId, heartsId, spadesId] = await Promise.all([
      getSubunitRoleId(env, "Clubs"),
      getSubunitRoleId(env, "Hearts"),
      getSubunitRoleId(env, "Spades"),
    ]);
    const held = await memberRoles(env, env.GUILD_DANCE_ID, loaded.audition.discordId);

    const inBoth =
      !!heartsId && !!spadesId && !!held && held.includes(heartsId) && held.includes(spadesId);

    if (clubsRoleId && held?.includes(clubsRoleId) && inBoth) {
      try {
        await removeRole(env, env.GUILD_DANCE_ID, loaded.audition.discordId, clubsRoleId);
      } catch (err) {
        console.error("couldn't remove Clubs", loaded.audition.discordId, err);
        clubsLeft = true;
      }
    } else if (clubsRoleId && held === null) {
      // Couldn't read their roles, so couldn't tell whether they're in both.
      // Leaving Clubs on is the recoverable half of that.
      clubsLeft = true;
    }
    // The Member Directory's subunit column follows the roles: written by the next morning's check
    // (behind subunit_sync; one KV write, never fails or slows the send).
    await markSubunitDue(env, loaded.audition.discordId);
  }

  const updated: AuditionRecord = {
    ...loaded.audition,
    result: placed.length > 0 ? "pass" : "fail",
    reviewer: userId,
    resultSentAt: new Date().toISOString(),
    ...(placed.length > 0 ? { subunits: placed } : {}),
  };

  await commit(
    env,
    updated,
    placed.length > 0
      ? `📨 <@${userId}> sent the result — passed into **${placed.join(" + ")}**.`
      : `📨 <@${userId}> sent the result — did not pass.`,
  );

  // What the director actually read and approved, not a fresh render of it.
  await tell(env, updated, body || resultMessage(target, placed, feedback));

  return {
    ok: true,
    audition: updated,
    ...(clubsLeft
      ? { warning: "Couldn't check or change their Clubs role — take a look by hand." }
      : {}),
  };
}

// ----------------------------------------------------------------- extensions

export async function requestExtension(
  env: Env,
  discordId: string,
  days: number,
  reason: string,
): Promise<FlowResult> {
  const audition = await currentAudition(env, discordId);
  if (!audition || auditionState(audition) !== "approved") {
    return { ok: false, reason: "You don't have an approved audition waiting on a submission." };
  }
  if (extensionPending(audition)) {
    return { ok: false, reason: "You've already asked — a coach hasn't answered yet." };
  }
  const invalid = askRefusal(days, reason, MAX_EXTENSION_DAYS);
  if (invalid) return { ok: false, reason: invalid };

  const updated: AuditionRecord = {
    ...audition,
    extension: { reason: reason.trim(), days, at: new Date().toISOString() },
  };
  await commit(
    env,
    updated,
    `⏳ <@${discordId}> asked for **${days} more day${days === 1 ? "" : "s"}**.${quoted(reason)}`,
    true,
  );
  return { ok: true, audition: updated };
}

export async function answerExtension(
  env: Env,
  auditionId: string,
  coachId: string,
  granted: boolean,
  note = "",
): Promise<FlowResult> {
  const audition = await getAudition(env, auditionId);
  if (!audition) return { ok: false, reason: "That audition is no longer on file." };
  if (!extensionPending(audition)) {
    return { ok: false, reason: "There's no extension request waiting on this one." };
  }

  const unanswerable = answerRefusal(granted, note);
  if (unanswerable) return { ok: false, reason: unanswerable };

  const at = new Date();
  const now = at.toISOString();
  const extension = answered(audition.extension!, granted, coachId, at, note);

  if (!granted) {
    const denied: AuditionRecord = { ...audition, extension };
    await commit(
      env,
      denied,
      `⏳ <@${coachId}> denied the extension — the original deadline stands.${quoted(note)}`,
    );
    await tell(
      env,
      denied,
      "Your extension request was declined — the original deadline stands." +
        (note.trim() ? `\n\n> ${note.trim().split("\n").join("\n> ")}` : ""),
    );
    return { ok: true, audition: denied };
  }

  // What they asked for, not a fixed number. extension_days is only the
  // fallback for a request made before the field existed.
  const days = audition.extension?.days ?? (await getNumber(env, "extension_days"));
  // Extended from the existing deadline, not from today: asking early should
  // not be worth less than asking late. So grants add up, and one that would
  // still leave the deadline behind us is refused — the shared rule, in
  // `auditions/extensions.ts`.
  const moved = extendDeadline(deadline(audition) ?? now, days, at);
  if (!moved.ok) {
    await putAudition(env, { ...audition, extension: voided(audition.extension!, at) });
    return { ok: false, reason: `${moved.reason} Their request is closed.` };
  }
  const extendedTo = moved.deadline;
  const updated: AuditionRecord = { ...audition, extension, extendedTo };
  await commit(
    env,
    updated,
    `⏳ <@${coachId}> granted **${days} day${days === 1 ? "" : "s"}** — now due <t:${whenUnix(extendedTo)}:D>.`,
  );

  const unix = Math.floor(new Date(extendedTo).getTime() / 1000);
  await tell(env, updated, `⏳ **Extension granted** — you now have until <t:${unix}:D> (<t:${unix}:R>).`);
  return { ok: true, audition: updated };
}

// ----------------------------------------------------------------- deadlines

export interface DeadlineResult {
  skipped?: "flag_off";
  scanned: number;
  reminded: number;
  lapsed: number;
}

/**
 * Daily: the reminder the day before, and the lapse three days after.
 *
 * Both write a marker before they act, so a re-run of the same day doesn't DM
 * twice — the doc's rule for every cron here.
 */
export async function runAuditionDeadlines(env: Env): Promise<DeadlineResult> {
  const lapseDays = await getNumber(env, "audition_lapse_days");
  const now = new Date();

  let cursor: string | undefined;
  let scanned = 0;
  let reminded = 0;
  let lapsed = 0;

  do {
    const page = await env.KV.list({ prefix: RECORD_PREFIX, cursor });
    for (const key of page.keys) {
      const audition = await env.KV.get<AuditionRecord>(key.name, "json");
      if (!audition || auditionState(audition) !== "approved") continue;
      scanned++;
      // One trainee's trouble stays theirs: the rest still get today's reminder
      // or lapse.
      try {

      if (hasLapsed(audition, lapseDays, now)) {
        const updated: AuditionRecord = { ...audition, lapsedOn: now.toISOString() };
        await commit(
          env,
          updated,
          "⌛ Lapsed — the deadline passed with nothing submitted.",
        );
        await tell(
          env,
          updated,
          "⌛ **Your audition window has closed** — the deadline passed without a " +
            `submission, so your ${audition.targetSubunit} audition for this cycle is closed.`,
        );
        lapsed++;
        continue;
      }

      if (needsReminder(audition, now)) {
        const updated: AuditionRecord = { ...audition, remindedOn: now.toISOString() };
        await commit(env, updated, "⏰ Reminder DM'd — due within the day.");
        const due = deadline(updated);
        const unix = due ? Math.floor(new Date(due).getTime() / 1000) : 0;
        const forms = await isEnabled(env, "clubs_forms");
        await tell(
          env,
          updated,
          forms
            ? `⏰ **Your audition is due <t:${unix}:R>.** Submit with the button below.`
            : `⏰ **Your audition is due <t:${unix}:R>.** Submit with \`/clubs submit\` in #${env.CH_TRAINEE_BOT}.`,
          forms ? clubsButtons("submit", "extend") : undefined,
        );
        reminded++;
      }
      } catch (err) {
        console.error("audition deadline failed", audition.auditionId, err);
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  return { scanned, reminded, lapsed };
}

/** Undoes an auto-lapse. The doc's escape hatch, and the reason a lapse isn't final. */
export async function reopenAudition(env: Env, auditionId: string): Promise<FlowResult> {
  const audition = await getAudition(env, auditionId);
  if (!audition) return { ok: false, reason: "That audition is no longer on file." };
  if (!audition.lapsedOn) return { ok: false, reason: "That audition hasn't lapsed." };

  // Only their latest. The bot follows one audition per trainee — the one they
  // proposed last — so reopening an older one after they had proposed again
  // left it open but unreachable: submissions went to the newer one, and
  // proposing again opened a second audition beside it. Found by the
  // random-sequence test.
  const current = await currentAudition(env, audition.discordId);
  if (current && current.auditionId !== audition.auditionId) {
    return {
      ok: false,
      reason:
        `<@${audition.discordId}> has proposed again since this lapsed, so this ` +
        `one can't be reopened — it would sit beside the newer one. Work from ` +
        `their latest proposal instead.`,
    };
  }

  // A new deadline from today. Reopening used to leave the old one in place —
  // already past — so the next morning's sweep lapsed it again, right after the
  // trainee was told it had been reopened. Found in review.
  const extendedTo = dueDateFrom(new Date().toISOString(), await getNumber(env, "audition_days"));
  const updated: AuditionRecord = {
    ...audition,
    extendedTo,
    lapsedOn: undefined,
    remindedOn: undefined,
    // Cleared so a second lapse archives the thread again — posting the note
    // below reopens it anyway.
    proposalThreadArchived: undefined,
  };
  await commit(env, updated, "↩️ Reopened — the deadline is a coach's call.");
  const unix = Math.floor(new Date(extendedTo).getTime() / 1000);
  await tell(
    env,
    updated,
    `↩️ **Your audition has been reopened** — your new deadline is <t:${unix}:D> (<t:${unix}:R>).`,
  );
  return { ok: true, audition: updated };
}
