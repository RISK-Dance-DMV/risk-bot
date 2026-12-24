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
import { editMessage, editOriginalResponse, followUp, postToChannelByName } from "../discord/rest";
import { InteractionResponseType, MessageFlags, type Interaction } from "../discord/types";
import type { Env } from "../env";
import { creditUsed, moneyOn } from "./moneyFlow";
import { paidCents } from "./money";
import { signupPostPayload, type DanceRecord, type SignupView } from "./dance";
import { getCast, getDanceSettings, getJobMarks, listDances, listSignups, refreshDance, saveVenmoReceipt, signUp } from "./danceFlow";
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
  unreadablePayload,
  VENMO_DAYS,
  type VenmoOutcome,
  type VenmoPayment,
} from "./venmo";

const seenKey = (id: string) => `venmo-seen:${id}`;
const payKey = (id: string) => `venmo-pay:${id}`;
const nameMapKey = (payer: string) => `venmo-name:${nameKey(payer)}`;

async function markSeen(env: Env, id: string, what: string): Promise<void> {
  await env.KV.put(seenKey(id), what, { expirationTtl: 14 * 24 * 3600 });
}

/** The "Who paid?" list: sign-ups whose deposit hasn't come in first. */
function signupChoices(views: SignupView[]): { id: string; name: string }[] {
  return [...views]
    .sort((a, b) => Number(!!a.receipt) - Number(!!b.receipt) || a.signup.name.localeCompare(b.signup.name))
    .map((v) => ({ id: v.signup.userId, name: `${v.signup.name}${v.receipt ? " (already received)" : ""}` }));
}

interface WaitingPayment {
  payment: VenmoPayment;
  reason: string;
  danceId?: string;
  /** Set once a director picked who paid, or said it isn't a deposit. */
  done?: { by: string; at: string };
}

/** Whether Venmo payments are ticked from Gmail (and Paid by Venmo is gone). */
export async function checksVenmo(env: Env): Promise<boolean> {
  return (await isEnabled(env, "dances")) && (await isEnabled(env, "dance_venmo"));
}

/** Dances taking deposits now: posted, not cancelled and not finished. */
async function openDances(env: Env): Promise<DanceRecord[]> {
  const posted = (await listDances(env)).filter((d) => d.stage === "signups");
  const casts = await Promise.all(posted.map((d) => getCast(env, d.id)));
  return posted.filter((_, i) => !casts[i]?.cancelled && !casts[i]?.finished);
}

async function rememberName(env: Env, payment: VenmoPayment, userId: string): Promise<void> {
  const payer = payment.payer;
  // A made-up payment never teaches the bot whose real Venmo a name is.
  if (payment.simulated || !nameKey(payer)) return;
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
  // Step 8: someone who put credit toward the deposit only owes the rest.
  const used: Record<string, number> = {};
  if (dance && (await moneyOn(env))) for (const v of views) used[v.signup.userId] = await creditUsed(env, dance.id, v.signup.userId);
  const outcome = decide(payment, dance, views, remembered, used);
  if (outcome.kind === "ticked" && dance) {
    const receipt = await saveVenmoReceipt(env, dance.id, outcome.userId, "venmo", { paymentId: payment.id, cents: payment.cents, payer: payment.payer }, now);
    // Handled as soon as the receipt is saved: a failed post below mustn't
    // make the next check see it again as a second payment.
    await markSeen(env, payment.id, "ticked");
    await rememberName(env, payment, outcome.userId);
    try {
      await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS, tickedPayload(payment, dance, outcome.userId, outcome.extraCents));
    } catch (err) {
      console.error("venmo ticked post failed", payment.id, err);
    }
    await refreshDance(env, dance, { receipt }, now);
    return outcome;
  }
  if (outcome.kind === "ask") {
    const waiting: WaitingPayment = { payment, reason: outcome.reason, ...(dance ? { danceId: dance.id } : {}) };
    await env.KV.put(payKey(payment.id), JSON.stringify(waiting), { expirationTtl: 60 * 24 * 3600 });
    await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS, askPayload(payment, outcome.reason, dance, pool, signupChoices(views)));
    await markSeen(env, payment.id, "asked");
  }
  return outcome;
}

/** Venmo payments naming this dance still waiting for a director in #member-deposits (Change deposit). */
export async function waitingPaymentsFor(env: Env, danceId: string): Promise<WaitingPayment[]> {
  const out: WaitingPayment[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: "venmo-pay:", ...(cursor ? { cursor } : {}) });
    for (const k of page.keys) {
      const w = (await env.KV.get(k.name, "json")) as (WaitingPayment & { done?: unknown }) | null;
      if (w && w.danceId === danceId && !w.done) out.push(w);
    }
    cursor = page.list_complete ? undefined : (page as { cursor?: string }).cursor;
  } while (cursor);
  return out;
}

/**
 * After the check is switched on or off: open dances' sign-up posts say how
 * Venmo is ticked now (by itself, or "press Sign up → Paid by Venmo").
 */
export async function redrawSignupPosts(env: Env, venmo: boolean): Promise<number> {
  const settings = await getDanceSettings(env);
  let n = 0;
  for (const dance of await openDances(env)) {
    if (!dance.signupPost || !dance.deposit) continue;
    try {
      const marks = await getJobMarks(env, dance.id);
      await editMessage(env, dance.signupPost.channelId, dance.signupPost.messageId, signupPostPayload(dance, settings.when2danceUrl, { venmo, closed: !!marks.postClosedAt }));
      n++;
    } catch (err) {
      console.error("venmo redraw post failed", dance.id, err);
    }
  }
  return n;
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
      // Shown once, so a payment the bot can't read still reaches a director.
      if (await env.KV.get(seenKey(`mail-${email.id}`))) continue;
      try {
        await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS, unreadablePayload(email));
        await markSeen(env, `mail-${email.id}`, "unreadable");
        out.unreadable++;
      } catch (err) {
        failed.push(`unreadable email ${email.id}: ${err instanceof Error ? err.message : String(err)}`);
      }
      continue;
    }
    if (await env.KV.get(seenKey(payment.id))) continue;
    try {
      open ??= await openDances(env);
      const outcome = await processPayment(env, payment, open, { now });
      if (outcome.kind === "ticked") out.ticked++;
      else out.asked++;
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
  if (waiting.done) return json(ephemeral(`<@${waiting.done.by}> already sorted this one out.`));
  const p = waiting.payment;
  const finish = (by: string) => env.KV.put(payKey(paymentId), JSON.stringify({ ...waiting, done: { by, at: new Date().toISOString() } }), { expirationTtl: 60 * 24 * 3600 });

  if (action === "skip") {
    await finish(who.id);
    return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: skippedPayload(p, who.id) });
  }
  // The rest reads and writes several records: answered at once, finished after.
  ctx.waitUntil(
    (async () => {
      try {
        const open = await openDances(env);
        const pool = p.simulated ? open.filter((d) => d.test) : open;
        if (action === "dance") {
          const picked = pool.find((d) => d.id === interaction.data?.values?.[0]);
          if (!picked) throw new Error("that dance isn't open for sign-ups any more");
          const views = await listSignups(env, picked.id);
          await editOriginalResponse(env, interaction.application_id, interaction.token, askPayload(p, waiting.reason, picked, pool, signupChoices(views)));
          return;
        }
        const dance = pool.find((d) => d.id === danceId);
        if (!dance) throw new Error("that dance isn't open for sign-ups any more");
        const userId = interaction.data?.values?.[0];
        if (!userId) throw new Error("pick who paid");
        let name: string | undefined;
        if (action === "whou") {
          const user = interaction.data?.resolved?.users?.[userId];
          if (!user || user.bot) throw new Error("pick a member, not a bot");
          name = interaction.data?.resolved?.members?.[userId]?.nick || user.global_name || user.username || userId;
        } else {
          name = (await listSignups(env, dance.id)).find((v) => v.signup.userId === userId)?.signup.name;
          if (!name) throw new Error("they're not signed up any more");
        }
        // Someone who paid without pressing Sign up is signed up now: they've paid.
        const { view } = await signUp(env, dance, { id: userId, name });
        // After Edit dance changed the deposit, money is counted as it came in (Alina, Dec 24).
        let opts: { shortCents?: number; stampCents?: number } = {};
        if (dance.depositEdited) {
          const due = dance.deposit * 100;
          const credit = await creditUsed(env, dance.id, userId);
          if (view.receipt) opts = { shortCents: due - paidCents(view, due, credit) };
          else if (credit + p.cents < due) opts = { stampCents: credit + p.cents };
        }
        const before = view.receipt?.topUps?.length ?? 0;
        const receipt = await saveVenmoReceipt(env, dance.id, userId, who.id, { paymentId: p.id, cents: p.cents, payer: p.payer }, new Date(), opts);
        await finish(who.id);
        await rememberName(env, p, userId);
        const topUp = (receipt.topUps?.length ?? 0) > before;
        const short = receipt.depositCents !== undefined && !view.receipt ? dance.deposit * 100 - receipt.depositCents : 0;
        await editOriginalResponse(env, interaction.application_id, interaction.token, pickedPayload(p, dance, userId, who.id, topUp ? "topup" : view.receipt ? "same" : short > 0 ? short : undefined));
        await refreshDance(env, dance, { signup: view.signup, receipt });
      } catch (err) {
        await followUp(env, interaction.application_id, interaction.token, {
          content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}.`,
          flags: MessageFlags.EPHEMERAL,
          allowed_mentions: { parse: [] },
        }).catch(() => {});
      }
    })(),
  );
  return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
}
