/**
 * Change deposit (flag `dance_deposit_edit`): reads what the rules need, and
 * saves a change. The rules and messages are in depositEdit.ts.
 */
import type { Env } from "../env";
import type { DanceRecord } from "./dance";
import { editContext, saveEdit } from "./danceEditFlow";
import { depositChangedReply, depositEditRefusal, paidRefusal } from "./depositEdit";

/** Why this person can't change this dance's deposit now, or null if they can; with how many signed up. */
export async function depositEditCheck(env: Env, dance: DanceRecord, userId: string, now = new Date()): Promise<{ refusal: string | null; signedUp: number }> {
  const { role, state } = await editContext(env, dance, userId, now);
  return { refusal: depositEditRefusal(dance, role, state), signedUp: state.views.length };
}

/**
 * Saves the new deposit, checked again first (someone may have paid while the
 * dropdown was open). Then the leader thread and #member-deposits are told, and
 * the panel and card redrawn. Returns what to show whoever picked it.
 */
export async function changeDeposit(env: Env, dance: DanceRecord, deposit: number, by: string, now = new Date()): Promise<string> {
  const { role, state } = await editContext(env, dance, by, now);
  const refusal = depositEditRefusal(dance, role, state) ?? (deposit === 0 ? paidRefusal(state, "deposit") : null);
  if (refusal) return refusal;
  const from = dance.deposit;
  if (from === deposit) return depositChangedReply(dance, from, deposit);
  const { problems } = await saveEdit(env, dance, { ...dance, deposit }, by, now);
  return [depositChangedReply(dance, from, deposit), ...problems.map((p) => `⚠️ ${p}`)].join("\n");
}
