/**
 * Dance tools build step 6: the part that reads and writes. See venmo.ts for
 * the rules and the words.
 *
 * Storage:
 *   venmo-seen:<payment id>   a payment already handled, so each is handled once (kept 14 days; emails are read for 3).
 *   venmo-pay:<payment id>    a payment waiting for a director in #member-deposits (kept 60 days).
 *   venmo-name:<name>         which member a Venmo name belongs to, learned from each tick or pick.
 * Receipts are the same dance-receipt:<dance>:<user> records directors write with Received.
 */
import { getDirectorIds, isDirector } from "../config/directors";
import { isEnabled } from "../config/flags";
import { readVenmo } from "../appsScript";
import { ephemeral, json } from "../discord/respond";
import { postToChannelByName } from "../discord/rest";
import { InteractionResponseType, type Interaction } from "../discord/types";
import type { Env } from "../env";
import type { DanceRecord } from "./dance";
import { getCast, getDance, listDances, listSignups, refreshDance, saveVenmoReceipt, signUp } from "./danceFlow";
import {
  askPayload,
  decide,
  matchDance,
  nameKey,
  parseVenmoCustomId,
  parseVenmoEmail,
  pickedPayload,
  skippedPayload,
  tickedPayload,
  VENMO_DAYS,
  type VenmoOutcome,
  type VenmoPayment,
} from "./venmo";

const seenKey = (id: string) => `venmo-seen:${id}`;
const payKey = (id: string) => `venmo-pay:${id}`;
const nameMapKey = (payer: string) => `venmo-name:${nameKey(payer)}`;

interface WaitingPayment {
  payment: VenmoPayment;
  reason: string;
  danceId?: string;
}

/** Whether Venmo payments are ticked from Gmail (and Paid by Venmo is gone). */
export async function checksVenmo(env: Env): Promise<boolean> {
  return (await isEnabled(env, "dances")) && (await isEnabled(env, "dance_venmo"));
}

/** Dances taking deposits now: posted and not cancelled. */
async function openDances(env: Env): Promise<DanceRecord[]> {
  const posted = (await listDances(env)).filter((d) => d.stage === "signups");
  const casts = await Promise.all(posted.map((d) => getCast(env, d.id)));
  return posted.filter((_, i) => !casts[i]?.cancelled);
}

async function rememberName(env: Env, payer: string, userId: string): Promise<void> {
  if (!nameKey(payer)) return;
  try {
    if ((await env.KV.get(nameMapKey(payer))) !== userId) await env.KV.put(nameMapKey(payer), userId);
  } catch (err) {
    console.error("venmo rememberName failed", err);
  }
}

/**
 * Handles one payment: ticks it, or asks the directors. `testOnly` (Simulate
 * Venmo payment) keeps a made-up payment away from real dances.
 */
export async function processPayment(
  env: Env,
  payment: VenmoPayment,
  open: DanceRecord[],
  opts: { testOnly?: boolean; now?: Date } = {},
): Promise<VenmoOutcome> {
  const now = opts.now ?? new Date();
  const pool = opts.testOnly ? open.filter((d) => d.test) : open;
  const dance = matchDance(payment.note, pool);
  const views = dance ? await listSignups(env, dance.id) : [];
  const remembered = nameKey(payment.payer) ? await env.KV.get(nameMapKey(payment.payer)) : null;
  const outcome = decide(payment, dance, views, remembered);
  if (outcome.kind === "ticked" && dance) {
    const receipt = await saveVenmoReceipt(env, dance.id, outcome.userId, "venmo", { paymentId: payment.id, cents: payment.cents, payer: payment.payer }, now);
    await rememberName(env, payment.payer, outcome.userId);
    await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS, tickedPayload(payment, dance, outcome.userId, outcome.extraCents));
    await refreshDance(env, dance, { receipt }, now);
    return outcome;
  }
  if (outcome.kind === "ask") {
    const waiting: WaitingPayment = { payment, reason: outcome.reason, ...(dance ? { danceId: dance.id } : {}) };
    await env.KV.put(payKey(payment.id), JSON.stringify(waiting), { expirationTtl: 60 * 24 * 3600 });
    await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS, askPayload(payment, outcome.reason, dance, pool));
  }
  return outcome;
}

/** Simulate Venmo payment: the same handling, against open test dances only. */
export async function simulatePayment(env: Env, payment: VenmoPayment): Promise<VenmoOutcome> {
  return processPayment(env, payment, await openDances(env), { testOnly: true });
}

/** The 15-minute check: reads the last few days of Venmo emails and handles each new one. */
export async function runVenmoTick(env: Env, now = new Date()): Promise<Record<string, number | string>> {
  if (!(await checksVenmo(env))) return { skipped: "switched off" };
  const { emails } = await readVenmo(env, { days: VENMO_DAYS });
  const out = { read: emails.length, ticked: 0, asked: 0, unreadable: 0 };
  let open: DanceRecord[] | null = null;
  const failed: string[] = [];
  for (const email of emails) {
    const payment = parseVenmoEmail(email);
    if (!payment) {
      out.unreadable++;
      continue;
    }
    if (await env.KV.get(seenKey(payment.id))) continue;
    try {
      open ??= await openDances(env);
      const outcome = await processPayment(env, payment, open, { now });
      if (outcome.kind === "ticked") out.ticked++;
      else out.asked++;
      await env.KV.put(seenKey(payment.id), outcome.kind, { expirationTtl: 14 * 24 * 3600 });
    } catch (err) {
      failed.push(`${payment.payer} ${payment.id}: ${err instanceof Error ? err.message : String(err)}`);
      console.error("venmo payment failed", payment.id, err);
    }
  }
  if (failed.length) throw new Error(`${JSON.stringify(out)}; failed for ${failed.join("; ")}`);
  return out;
}

/* -------------------------------------------------------------------------- */
/* #member-deposits: a director picks the dance and who paid                   */
/* -------------------------------------------------------------------------- */

export function routeVenmoInteraction(env: Env, interaction: Interaction, ctx: ExecutionContext): Promise<Response> | null {
  const parsed = parseVenmoCustomId(interaction.data?.custom_id ?? "");
  if (!parsed) return null;
  return handleVenmo(env, interaction, ctx, parsed);
}

async function handleVenmo(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  { action, paymentId, danceId }: NonNullable<ReturnType<typeof parseVenmoCustomId>>,
): Promise<Response> {
  if (!(await isEnabled(env, "dances"))) return json(ephemeral("The dance tools are switched off."));
  const who = interaction.member?.user ?? interaction.user;
  if (!who) return json(ephemeral("Couldn't tell who pressed that."));
  if (!isDirector(await getDirectorIds(env), who.id)) return json(ephemeral("Only directors can sort out Venmo payments."));
  const waiting = (await env.KV.get(payKey(paymentId), "json")) as WaitingPayment | null;
  if (!waiting) return json(ephemeral("This payment is too old to sort out here. Tick it with Received on the dancer's own message, or by hand."));
  const p = waiting.payment;

  if (action === "skip") {
    return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: skippedPayload(p, who.id) });
  }
  if (action === "dance") {
    const picked = await getDance(env, interaction.data?.values?.[0] ?? "");
    if (!picked) return json(ephemeral("Couldn't find that dance."));
    const open = await openDances(env);
    const pool = p.simulated ? open.filter((d) => d.test) : open;
    return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: askPayload(p, waiting.reason, picked, pool) });
  }
  // "who": the director picked the member who paid.
  const dance = danceId ? await getDance(env, danceId) : null;
  if (!dance) return json(ephemeral("Couldn't find that dance."));
  const userId = interaction.data?.values?.[0];
  const user = userId ? interaction.data?.resolved?.users?.[userId] : undefined;
  if (!userId || !user || user.bot) return json(ephemeral("Pick the member who paid."));
  const member = interaction.data?.resolved?.members?.[userId];
  const name = member?.nick || user.global_name || user.username || userId;
  // Someone who paid without pressing Sign up is signed up now: they've paid.
  const { view } = await signUp(env, dance, { id: userId, name });
  const receipt = await saveVenmoReceipt(env, dance.id, userId, who.id, { paymentId: p.id, cents: p.cents, payer: p.payer });
  await rememberName(env, p.payer, userId);
  ctx.waitUntil(refreshDance(env, dance, { signup: view.signup, receipt }).catch((err) => console.error("venmo refresh failed", err)));
  return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: pickedPayload(p, dance, userId, who.id) });
}
