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

/** Why this person can't change this dance's deposit now, or null if they can; with how many signed up. */
export async function depositEditCheck(env: Env, dance: DanceRecord, userId: string): Promise<{ refusal: string | null; signedUp: number }> {
  const [directorIds, lineup, cast, views] = await Promise.all([getDirectorIds(env), getLineup(env, dance.id), getCast(env, dance.id), listSignups(env, dance.id)]);
  const used: Record<string, number> = {};
  for (const v of views) {
    const c = await creditUsed(env, dance.id, v.signup.userId);
    if (c) used[v.signup.userId] = c;
  }
  const refusal = depositEditRefusal(
    dance,
    { leader: leaderIds(dance).includes(userId), director: isDirector(directorIds, userId) },
    { channel: !!lineup?.channel, locked: !!cast?.locked, cancelled: !!cast?.cancelled, views, creditUsed: used },
  );
  return { refusal, signedUp: views.length };
}

/**
 * Saves the new deposit, checked again first (someone may have paid while the
 * dropdown was open). Then the leader thread and #member-deposits are told, and
 * the panel and card redrawn. Returns what to show whoever picked it.
 */
export async function changeDeposit(env: Env, dance: DanceRecord, deposit: number, by: string, now = new Date()): Promise<string> {
  const { refusal } = await depositEditCheck(env, dance, by);
  if (refusal) return refusal;
  const from = dance.deposit;
  if (from === deposit) return depositChangedReply(dance, from, deposit);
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
