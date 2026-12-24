/**
 * Change deposit (flag `dance_deposit_edit`): reads what the rules need, and
 * saves a change. The rules and messages are in depositEdit.ts.
 */
import { getDirectorIds, isDirector } from "../config/directors";
import { postMessage, postToChannelByName } from "../discord/rest";
import type { Env } from "../env";
import type { DanceRecord } from "./dance";
import { getCast, getLineup, listSignups, refreshDance, saveDeposit } from "./danceFlow";
import { depositChangedDirectorsPayload, depositChangedReply, depositChangedThreadPayload, depositEditRefusal } from "./depositEdit";
import { leaderIds } from "./lineup";
import { creditUsed } from "./moneyFlow";
import { waitingPaymentsFor } from "./venmoFlow";

/** When a dance's deposit was last changed, so a second change waits for reads to catch up. */
const changedKey = (danceId: string) => `dance-depositchanged:${danceId}`;

/** Why this person can't change this dance's deposit now, or null if they can; with how many signed up. */
export async function depositEditCheck(env: Env, dance: DanceRecord, userId: string, now = new Date()): Promise<{ refusal: string | null; signedUp: number }> {
  const [directorIds, lineup, cast, views, waiting, changed] = await Promise.all([
    getDirectorIds(env),
    getLineup(env, dance.id),
    getCast(env, dance.id),
    listSignups(env, dance.id),
    waitingPaymentsFor(env, dance.id),
    env.KV.get(changedKey(dance.id), "json") as Promise<{ at: string } | null>,
  ]);
  const used: Record<string, number> = {};
  for (const v of views) {
    const c = await creditUsed(env, dance.id, v.signup.userId);
    if (c) used[v.signup.userId] = c;
  }
  const refusal = depositEditRefusal(
    dance,
    { leader: leaderIds(dance).includes(userId), director: isDirector(directorIds, userId) },
    {
      channel: !!lineup?.channel,
      locked: !!cast?.locked,
      cancelled: !!cast?.cancelled,
      views,
      creditUsed: used,
      waitingVenmo: waiting.length,
      ...(changed ? { changedAt: changed.at } : {}),
      now,
    },
  );
  return { refusal, signedUp: views.length };
}

/**
 * Saves the new deposit, checked again first (someone may have paid while the
 * dropdown was open). Then the leader thread and #member-deposits are told, and
 * the panel and card redrawn. Returns what to show whoever picked it.
 */
export async function changeDeposit(env: Env, dance: DanceRecord, deposit: number, by: string, now = new Date()): Promise<string> {
  const { refusal } = await depositEditCheck(env, dance, by, now);
  if (refusal) return refusal;
  const from = dance.deposit;
  if (from === deposit) return depositChangedReply(dance, from, deposit);
  // Marked first, so a second press in the next 90 seconds waits even if this one fails halfway.
  await env.KV.put(changedKey(dance.id), JSON.stringify({ at: now.toISOString(), from, to: deposit }), { expirationTtl: 24 * 3600 });
  const next = await saveDeposit(env, dance, deposit);
  const problems: string[] = [];
  if (dance.threadId) {
    await postMessage(env, dance.threadId, depositChangedThreadPayload(dance, from, deposit, by)).catch((err) => problems.push(`Couldn't post in the leader thread (${String(err)}).`));
  }
  await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS, depositChangedDirectorsPayload(dance, from, deposit, by)).catch((err) =>
    problems.push(`Couldn't tell the directors in #member-deposits (${String(err)}). Let them know yourself.`),
  );
  await refreshDance(env, next, {}, now);
  return [depositChangedReply(dance, from, deposit), ...problems.map((p) => `⚠️ ${p}`)].join("\n");
}
