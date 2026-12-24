/**
 * Dance leader tools, build step 8: settling the money. Does things (KV,
 * Discord). Rules and words are in money.ts.
 *
 * Off while `dance_money` is off: then Lock and Cancel list deposits owed as
 * before, and Finish settles nothing. Dances finished before it was switched
 * on are left to be settled by hand.
 *
 * KV keys, one writer each where it matters:
 * - `dance-settle:<dance>:<kind>`: the table (written at Finish/Lock/Cancel, by Send to dancers, by the morning job)
 * - `dance-choice:<dance>:<kind>:<user>`: one dancer's choice (that dancer, then a director's Sent)
 * - `dance-credit:<user>:<entry>`: their credit, one key per entry, so two writers never overwrite each other and writing one twice changes nothing
 * - `dance-creditused:<dance>:<user>`: credit put toward this dance's deposit
 */
import { getDirectorIds, isDirector } from "../config/directors";
import { isEnabled } from "../config/flags";
import { getTimeZone } from "../config/settings";
import { editMessage, followUp, postMessage, resolveChannelId, sendDirectMessage } from "../discord/rest";
import { InteractionResponseType, MessageFlags, type Interaction, type MessagePayload } from "../discord/types";
import type { Env } from "../env";
import { localToday } from "./bookings";
import type { DanceRecord, ReceiptRecord, SignupView } from "./dance";
import { holdsMoney } from "./dance";
import { getBookings, getCast, getDance, getReceipt, listDances, listSignups, refreshDance } from "./danceFlow";
import type { CastRecord } from "./lock";
import {
  CHOICE_DAYS,
  choiceDonePayload,
  digest,
  leftoverDm,
  parseMoneyCustomId,
  refundOnItsWayDm,
  refundToSendPayload,
  settleFinal,
  settleWhole,
  tablePayload,
  weeklySummaryPayload,
  type Choice,
  type CreditEntry,
  type SettleKind,
  type Settlement,
} from "./money";

export async function moneyOn(env: Env): Promise<boolean> {
  return (await isEnabled(env, "dances")) && (await isEnabled(env, "dance_money"));
}

const settleKey = (danceId: string, kind: SettleKind) => `dance-settle:${danceId}:${kind}`;
const choiceKey = (danceId: string, kind: SettleKind, userId: string) => `dance-choice:${danceId}:${kind}:${userId}`;
const creditPrefix = (userId: string) => `dance-credit:${userId}:`;
const creditKey = (userId: string, entryId: string) => `${creditPrefix(userId)}${entryId}`;
const usedKey = (danceId: string, userId: string) => `dance-creditused:${danceId}:${userId}`;
/** The last time someone used credit: one key read directly, which keeps up with writes far better than a list of keys. */
const lastUseKey = (userId: string) => `dance-credit-lastuse:${userId}`;
/** Cloudflare's list of keys can lag a write by up to a minute: a second use waits this long. */
export const CREDIT_SETTLE_MS = 90_000;
const WEEKLY_KEY = "dance-money:weekly";

/** A KV write, tried again after a pause if refused (about one write a second per key). */
async function put(env: Env, key: string, value: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await env.KV.put(key, value);
      return;
    } catch (err) {
      if (attempt >= 2) throw err;
      await new Promise((r) => setTimeout(r, 1100));
    }
  }
}

async function listKeys(env: Env, prefix: string): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix, ...(cursor ? { cursor } : {}) });
    names.push(...page.keys.map((k) => k.name));
    cursor = page.list_complete ? undefined : (page as { cursor?: string }).cursor;
  } while (cursor);
  return names;
}

export async function getSettlement(env: Env, danceId: string, kind: SettleKind): Promise<Settlement | null> {
  return (await env.KV.get(settleKey(danceId, kind), "json")) as Settlement | null;
}

export async function getChoice(env: Env, danceId: string, kind: SettleKind, userId: string): Promise<Choice | null> {
  return (await env.KV.get(choiceKey(danceId, kind, userId), "json")) as Choice | null;
}

/* -------------------------------------------------------------------------- */
/* Credit                                                                      */
/* -------------------------------------------------------------------------- */

export async function getCredit(env: Env, userId: string): Promise<CreditEntry[]> {
  const keys = await listKeys(env, creditPrefix(userId));
  const entries = await Promise.all(keys.map((k) => env.KV.get(k, "json") as Promise<CreditEntry | null>));
  return entries.filter((e): e is CreditEntry => !!e);
}

/** What they can spend: test credit only on test dances, real credit only on real ones. */
export function balance(entries: CreditEntry[], test = false): number {
  return entries.filter((e) => !!e.test === test).reduce((s, e) => s + e.cents, 0);
}

/** Adds an entry under its own key; the same id twice is the same key. */
async function addCredit(env: Env, userId: string, entry: CreditEntry): Promise<void> {
  if (await env.KV.get(creditKey(userId, entry.id))) return;
  await put(env, creditKey(userId, entry.id), JSON.stringify(entry));
}

async function hasCredit(env: Env, userId: string, entryId: string): Promise<boolean> {
  return !!(await env.KV.get(creditKey(userId, entryId)));
}

/** Credit put toward a dance's deposit, in cents (0 if none). */
export async function creditUsed(env: Env, danceId: string, userId: string): Promise<number> {
  return ((await env.KV.get(usedKey(danceId, userId), "json")) as { cents: number } | null)?.cents ?? 0;
}

/**
 * Use my credit: as much as the deposit needs. If that covers it, the deposit
 * counts as received (by "credit"); if not, they pay the rest, and the Venmo
 * check expects only the rest.
 */
export async function useCredit(
  env: Env,
  dance: DanceRecord,
  userId: string,
  now = new Date(),
): Promise<{ ok: true; usedCents: number; covered: boolean; receipt?: ReceiptRecord } | { ok: false; reason: string }> {
  if (!dance.deposit) return { ok: false, reason: "This dance has no deposit." };
  const cast = await getCast(env, dance.id);
  if (cast?.locked || cast?.cancelled) return { ok: false, reason: "This dance's lineup is already set, so credit can't go toward it. Talk to the leader." };
  if (await getReceipt(env, dance.id, userId)) return { ok: false, reason: "Your deposit is already received." };
  const already = await creditUsed(env, dance.id, userId);
  if (already) return { ok: false, reason: "You've already used credit for this dance." };
  // The balance below comes from a list of keys that can be a minute behind, so
  // a use on another dance a moment ago might not be in it yet: spending the
  // same credit twice. Wait until it shows.
  const last = (await env.KV.get(lastUseKey(userId), "json")) as { at: string; danceId: string } | null;
  if (last && last.danceId !== dance.id && now.getTime() - Date.parse(last.at) < CREDIT_SETTLE_MS) {
    return { ok: false, reason: "You just used credit on another dance. Wait a minute, then press **Use my credit** again to use whatever is left." };
  }
  const entries = await getCredit(env, userId);
  const have = balance(entries, !!dance.test);
  if (have <= 0) return { ok: false, reason: "You don't have any credit." };
  const due = dance.deposit * 100;
  const use = Math.min(have, due);
  await env.KV.put(lastUseKey(userId), JSON.stringify({ at: now.toISOString(), danceId: dance.id }), { expirationTtl: 300 });
  await addCredit(env, userId, { id: `use:${dance.id}`, danceId: dance.id, danceName: dance.name, cents: -use, at: now.toISOString(), ...(dance.test ? { test: true } : {}) });
  await put(env, usedKey(dance.id, userId), JSON.stringify({ cents: use, at: now.toISOString() }));
  if (use < due) return { ok: true, usedCents: use, covered: false };
  const receipt: ReceiptRecord = { danceId: dance.id, userId, by: "credit", at: now.toISOString() };
  await put(env, `dance-receipt:${dance.id}:${userId}`, JSON.stringify(receipt));
  return { ok: true, usedCents: use, covered: true, receipt };
}

/* -------------------------------------------------------------------------- */
/* The table                                                                   */
/* -------------------------------------------------------------------------- */

async function depositsChannel(env: Env): Promise<string> {
  return resolveChannelId(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS);
}

/** Posts (or, if already posted, redraws) the table. Returns null if the dance has no deposit. */
async function postTable(env: Env, s: Settlement): Promise<Settlement> {
  const stored = await getSettlement(env, s.danceId, s.kind);
  if (stored?.sent) return stored; // already sent: never redone
  const payload = tablePayload(s);
  let post = stored?.post;
  if (post) await editMessage(env, post.channelId, post.messageId, payload);
  else {
    const channelId = await depositsChannel(env);
    const msg = await postMessage(env, channelId, payload);
    post = { channelId, messageId: msg.id };
  }
  const saved: Settlement = { ...s, post, createdAt: stored?.createdAt ?? s.createdAt };
  await put(env, settleKey(s.danceId, s.kind), JSON.stringify(saved));
  return saved;
}

/** The final table as the numbers stand now, or a reason it can't be worked out. */
async function workOutFinal(env: Env, dance: DanceRecord, now: Date, justWritten?: CastRecord): Promise<Settlement | string> {
  // The cast just saved by the caller, when there is one: a read straight after a write can be stale.
  const cast = justWritten ?? (await getCast(env, dance.id));
  if (!cast) return "couldn't read the dancers";
  const calendar = await isEnabled(env, "dance_calendar");
  const read = calendar ? await getBookings(env, dance.id) : null;
  // A set cancelled with nothing on the booking sheet: no studios were booked, so $0.
  const bookings = read ?? (calendar && cast.cancelled ? { cost: 0 } : null);
  if (!bookings) return "the bot hasn't read the booking sheet for this dance, so it can't work out the shares. Settle it by hand";
  const views = await listSignups(env, dance.id);
  // Settled at Lock already (not picked): never twice.
  const atLock = (await getSettlement(env, dance.id, "unpicked"))?.rows.map((r) => r.userId) ?? [];
  return settleFinal(dance, cast, views, Math.round(bookings.cost * 100), now, atLock, await usedBy(env, dance.id, views));
}

/** Credit put toward this dance by each signed-up dancer. */
async function usedBy(env: Env, danceId: string, views: SignupView[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const v of views) {
    const c = await creditUsed(env, danceId, v.signup.userId);
    if (c) out[v.signup.userId] = c;
  }
  return out;
}

/**
 * At Finish (step 7), or a Diamonds set cancelled after its role was made:
 * the table in #member-deposits. Returns a problem to report, if any.
 */
export async function settleAtFinish(env: Env, dance: DanceRecord, now = new Date(), cancelledCast?: CastRecord): Promise<string | null> {
  if (!holdsMoney(dance) || !(await moneyOn(env))) return null;
  const cancelled = !!cancelledCast;
  try {
    const s = await workOutFinal(env, dance, now, cancelledCast);
    if (typeof s === "string") {
      await postMessage(env, await depositsChannel(env), { content: `${dance.test ? "🧪 Test dance. " : ""}**${dance.name}** ${cancelled ? "was cancelled" : "is finished"}, but ${s}.`, allowed_mentions: { parse: [] } });
      return s;
    }
    await postTable(env, s);
    return null;
  } catch (err) {
    return `couldn't post the money table in #${env.CH_MEMBER_DEPOSITS} (${err instanceof Error ? err.message : String(err)})`;
  }
}

/** At Lock (not picked) and Cancel (everyone): the table, instead of step 3's list. */
export async function settleWholeDeposits(env: Env, dance: DanceRecord, kind: "unpicked" | "cancelled", dancing: string[], now = new Date()): Promise<string[]> {
  if (!holdsMoney(dance)) return [];
  try {
    const views = await listSignups(env, dance.id);
    const s = settleWhole(dance, kind, views, dancing, now, await usedBy(env, dance.id, views));
    if (s.rows.length === 0 && s.unconfirmed.length === 0) return [];
    await postTable(env, s);
    return [];
  } catch (err) {
    return [`couldn't post the deposits in #${env.CH_MEMBER_DEPOSITS} (${err instanceof Error ? err.message : String(err)})`];
  }
}

/* -------------------------------------------------------------------------- */
/* Buttons                                                                     */
/* -------------------------------------------------------------------------- */

type Outcome = { ok: true; message: string } | { ok: false; reason: string };

/** Send to dancers: refused if the numbers moved since the table the director read. */
export async function sendToDancers(env: Env, danceId: string, kind: SettleKind, readDigest: string, by: string, now = new Date()): Promise<Outcome> {
  const stored = await getSettlement(env, danceId, kind);
  if (!stored) return { ok: false, reason: "Couldn't find that table." };
  if (stored.sent) return { ok: false, reason: `Already sent by <@${stored.sent.by}>.` };
  const dance = await getDance(env, danceId);
  if (!dance) return { ok: false, reason: "Couldn't find that dance." };
  // The final table is worked out again: a booking sheet or payment change since is caught here.
  let current: Settlement = stored;
  if (kind === "final") {
    const fresh = await workOutFinal(env, dance, now);
    if (typeof fresh === "string") return { ok: false, reason: `Not sent: ${fresh}.` };
    current = { ...fresh, post: stored.post, createdAt: stored.createdAt };
  }
  if (digest(current) !== readDigest || digest(stored) !== readDigest) {
    await postTable(env, current);
    return { ok: false, reason: "The numbers changed since this table was posted. It's been redrawn: read it again, then press Send to dancers." };
  }
  // Marked sent first, so a second press can't DM everyone twice.
  const marking: Settlement = { ...current, sent: { by, at: now.toISOString(), dmFailed: [] } };
  await put(env, settleKey(danceId, kind), JSON.stringify(marking));
  const failed: string[] = [];
  for (const r of current.rows.filter((x) => x.leftCents > 0)) {
    if (!(await sendDirectMessage(env, r.userId, leftoverDm(current, r)))) failed.push(r.userId);
  }
  const done: Settlement = { ...marking, sent: { by, at: now.toISOString(), dmFailed: failed } };
  await put(env, settleKey(danceId, kind), JSON.stringify(done));
  if (done.post) await editMessage(env, done.post.channelId, done.post.messageId, tablePayload(done)).catch(() => {});
  const n = current.rows.filter((x) => x.leftCents > 0).length - failed.length;
  return { ok: true, message: `Sent to ${n} dancer${n === 1 ? "" : "s"}.${failed.length ? ` Couldn't DM ${failed.map((id) => `<@${id}>`).join(", ")}.` : ""}` };
}

/** A dancer's Refund me or Keep as credit. The first choice stands. */
export async function choose(
  env: Env,
  danceId: string,
  kind: SettleKind,
  userId: string,
  choice: Choice["choice"],
  now = new Date(),
  by: string = userId,
): Promise<{ ok: true; payload: MessagePayload } | { ok: false; reason: string }> {
  const s = await getSettlement(env, danceId, kind);
  const r = s?.rows.find((x) => x.userId === userId && x.leftCents > 0);
  if (!s?.sent || !r) return { ok: false, reason: "Couldn't find your money for this dance. Ask a director." };
  const existing = await getChoice(env, danceId, kind, userId);
  if (existing) return { ok: true, payload: choiceDonePayload(s, r, existing) };
  const c: Choice = { choice, at: now.toISOString(), by };
  await put(env, choiceKey(danceId, kind, userId), JSON.stringify(c));
  if (choice === "credit") {
    await addCredit(env, userId, { id: `${kind}:${danceId}`, danceId, danceName: s.danceName, cents: r.leftCents, at: now.toISOString(), ...(s.test ? { test: true } : {}) });
  } else {
    const channelId = await depositsChannel(env);
    const msg = await postMessage(env, channelId, refundToSendPayload(s, r, undefined, c.at));
    await put(env, choiceKey(danceId, kind, userId), JSON.stringify({ ...c, refundPost: { channelId, messageId: msg.id } }));
  }
  return { ok: true, payload: choiceDonePayload(s, r, c) };
}

/** A director's Sent on a refund: marks it and tells the dancer. */
export async function refundSent(env: Env, danceId: string, kind: SettleKind, userId: string, by: string, now = new Date()): Promise<Outcome & { payload?: MessagePayload }> {
  const s = await getSettlement(env, danceId, kind);
  const r = s?.rows.find((x) => x.userId === userId);
  const c = await getChoice(env, danceId, kind, userId);
  if (!s || !r || c?.choice !== "refund") return { ok: false, reason: "Couldn't find that refund." };
  if (c.sent) return { ok: true, message: `Already marked sent by <@${c.sent.by}>.`, payload: refundToSendPayload(s, r, c.sent, c.at) };
  // Two quick taps (or a tap as the 7 days ran out) can leave credit too: then it isn't also refunded.
  if (await hasCredit(env, userId, `${kind}:${danceId}`)) {
    return { ok: false, reason: `<@${userId}> already has this as credit, so don't send a refund. If you already did, tell the Fund Manager to take the credit off.` };
  }
  const sent = { by, at: now.toISOString() };
  await put(env, choiceKey(danceId, kind, userId), JSON.stringify({ ...c, sent }));
  const told = await sendDirectMessage(env, userId, refundOnItsWayDm(s, r));
  return { ok: true, message: told ? "Marked sent, and they've been told." : "Marked sent, but couldn't DM them.", payload: refundToSendPayload(s, r, sent, c.at) };
}

/** `money|…` buttons, or null if it isn't one. */
export function routeMoneyInteraction(env: Env, interaction: Interaction, ctx: ExecutionContext): Promise<Response> | null {
  const parsed = parseMoneyCustomId(interaction.data?.custom_id ?? "");
  if (!parsed) return null;
  return handleMoney(env, interaction, ctx, parsed);
}

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const ephemeral = (content: string) => json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: { content, flags: MessageFlags.EPHEMERAL, allowed_mentions: { parse: [] } } });

async function handleMoney(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  p: NonNullable<ReturnType<typeof parseMoneyCustomId>>,
): Promise<Response> {
  if (!(await moneyOn(env))) return ephemeral("Settling money is switched off for now.");
  const user = interaction.member?.user ?? interaction.user;
  if (!user) return ephemeral("Couldn't tell who pressed that.");
  const tell = (content: string) =>
    followUp(env, interaction.application_id, interaction.token, { content, flags: MessageFlags.EPHEMERAL, allowed_mentions: { parse: [] } }).catch(() => {});

  if (p.action === "refund" || p.action === "credit") {
    // The dancer, in their DMs: the message changes to show what they chose.
    ctx.waitUntil(
      (async () => {
        try {
          const res = await choose(env, p.danceId, p.kind, user.id, p.action === "refund" ? "refund" : "credit");
          if (!res.ok) return void (await tell(res.reason));
          if (interaction.channel_id && interaction.message?.id) await editMessage(env, interaction.channel_id, interaction.message.id, res.payload);
        } catch (err) {
          console.error("money choice failed", err);
          await tell("Something went wrong. Try again in a minute, or tell a director.");
        }
      })(),
    );
    return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
  }

  const directorIds = await getDirectorIds(env);
  if (!isDirector(directorIds, user.id)) return ephemeral("Only directors can do that.");
  ctx.waitUntil(
    (async () => {
      try {
        if (p.action === "send") {
          const res = await sendToDancers(env, p.danceId, p.kind, p.extra ?? "", user.id);
          await tell(res.ok ? res.message : res.reason);
        } else {
          const res = await refundSent(env, p.danceId, p.kind, p.extra ?? "", user.id);
          if (res.payload && interaction.channel_id && interaction.message?.id) await editMessage(env, interaction.channel_id, interaction.message.id, res.payload);
          if (!res.ok) await tell(res.reason);
        }
      } catch (err) {
        console.error("money button failed", err);
        await tell(`Something went wrong: ${err instanceof Error ? err.message : String(err)}`);
      }
    })(),
  );
  return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
}

/* -------------------------------------------------------------------------- */
/* The morning job                                                             */
/* -------------------------------------------------------------------------- */

/**
 * After 7 days, anyone who didn't choose gets credit (and their DM says so
 * where it can). On Mondays, the weekly summary.
 */
export async function moneyMorning(env: Env, now = new Date()): Promise<{ timedOut: number; summary: boolean } | { skipped: string }> {
  if (!(await moneyOn(env))) return { skipped: "switched off" };
  let timedOut = 0;
  for (const key of await listKeys(env, "dance-settle:")) {
    const s = (await env.KV.get(key, "json")) as Settlement | null;
    if (!s?.sent || s.closedAt) continue;
    if (now.getTime() - Date.parse(s.sent.at) < CHOICE_DAYS * 24 * 3600e3) continue;
    for (const r of s.rows.filter((x) => x.leftCents > 0)) {
      if (await getChoice(env, s.danceId, s.kind, r.userId)) continue;
      if (await hasCredit(env, r.userId, `${s.kind}:${s.danceId}`)) continue;
      await choose(env, s.danceId, s.kind, r.userId, "credit", now, "timeout");
      timedOut++;
    }
    await put(env, key, JSON.stringify({ ...s, closedAt: now.toISOString() }));
  }

  // Monday, once, in the crew's time zone.
  const today = localToday(now, await getTimeZone(env));
  const day = today.toISOString().slice(0, 10);
  let summary = false;
  if (today.getUTCDay() === 1 && (await env.KV.get(WEEKLY_KEY)) !== day) {
    await postMessage(env, await depositsChannel(env), weeklySummaryPayload(await weeklyNumbers(env, now)));
    await put(env, WEEKLY_KEY, day);
    summary = true;
  }
  return { timedOut, summary };
}

async function weeklyNumbers(env: Env, now: Date) {
  const since = now.getTime() - 7 * 24 * 3600e3;
  const depositsIn = { count: 0, cents: 0 };
  for (const dance of await listDances(env)) {
    if (dance.stage !== "signups" || !holdsMoney(dance) || dance.test) continue;
    for (const v of await listSignups(env, dance.id)) {
      if (v.receipt && v.receipt.by !== "credit" && Date.parse(v.receipt.at) >= since) {
        depositsIn.count++;
        // What actually came in: a Venmo payment's own amount (less after credit, more if they overpaid).
        depositsIn.cents += (v.receipt.venmo?.cents ?? v.receipt.depositCents ?? dance.deposit * 100) + (v.receipt.topUps ?? []).reduce((s, t) => s + t.cents, 0);
      }
    }
  }
  const refundsToSend: { name: string; userId: string; cents: number; dance: string }[] = [];
  for (const key of await listKeys(env, "dance-choice:")) {
    const c = (await env.KV.get(key, "json")) as Choice | null;
    if (c?.choice !== "refund" || c.sent) continue;
    const [, danceId, kind, userId] = key.split(":");
    const s = await getSettlement(env, danceId!, kind as SettleKind);
    const r = s?.rows.find((x) => x.userId === userId);
    if (s && r && !s.test) refundsToSend.push({ name: r.name, userId: r.userId, cents: r.leftCents, dance: s.danceName });
  }
  const byUser = new Map<string, number>();
  for (const key of await listKeys(env, "dance-credit:")) {
    const e = (await env.KV.get(key, "json")) as CreditEntry | null;
    const userId = key.split(":")[1]!;
    if (e && !e.test) byUser.set(userId, (byUser.get(userId) ?? 0) + e.cents);
  }
  const creditsHeld = { count: 0, cents: 0 };
  for (const b of byUser.values()) {
    if (b > 0) {
      creditsHeld.count++;
      creditsHeld.cents += b;
    }
  }
  return { depositsIn, refundsToSend, creditsHeld };
}

/** For Sign up: their credit balance and what's been used toward this dance. */
export async function creditView(env: Env, dance: DanceRecord, userId: string): Promise<{ balanceCents: number; usedCents: number } | undefined> {
  if (!dance.deposit || !(await moneyOn(env))) return undefined;
  const [entries, usedCents] = await Promise.all([getCredit(env, userId), creditUsed(env, dance.id, userId)]);
  return { balanceCents: balance(entries, !!dance.test), usedCents };
}

/** Redraws a dance after its deposit was paid with credit. */
export async function afterCreditUsed(env: Env, dance: DanceRecord, receipt?: ReceiptRecord): Promise<void> {
  await refreshDance(env, dance, receipt ? { receipt } : {});
}

export type { SignupView };
