/**
 * Clearing test dances: `/dance setup clear_test_dances:true` shows a director
 * everything the bot holds for dances marked test, and one **Delete all of
 * this** button removes it. Real dances are never touched. A real (not
 * simulated) Venmo payment waiting on a test dance is listed and kept.
 *
 * Deleted per test dance: its Discord role(s), dance channel, threads, card,
 * sign-up post and #member-deposits lines; then every bot record for it
 * (sign-ups, payments, lineup, cast, bookings, money tables and choices,
 * credit from or toward it). The dance record goes last, so a run that stops
 * half way shows the dance again and can be pressed again.
 */
import { getDirectorIds, isDirector } from "../config/directors";
import { ephemeral, json } from "../discord/respond";
import { deleteChannel, deleteMessage, deleteRole, editOriginalResponse, followUp } from "../discord/rest";
import { ButtonStyle, ComponentType, InteractionResponseType, MessageFlags, type Interaction } from "../discord/types";
import type { Env } from "../env";
import type { DanceRecord } from "./dance";
import { getCast, getLineup, listDances } from "./danceFlow";
import type { SongRecord } from "./diamondSet";

const PREFIXES = ["dance-signup", "dance-dates", "dance-paid", "dance-receipt", "dance-song", "dance-w2d-base", "dance-settle", "dance-choice", "dance-creditused"];
const SINGLES = ["dance-lineup", "dance-jobs", "dance-cast", "dance-buttons", "dance-bookings", "dance-told", "dance-overbudget", "dance-w2d-names", "dance-dumpreact", "dance-stage", "dance-edited", "dance-w2d-rescan"];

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

type Msg = { channelId: string; messageId: string };

interface Plan {
  dance: DanceRecord;
  keys: string[];
  roles: string[];
  channels: { id: string; what: string }[];
  messages: Msg[];
  signups: number;
}

export interface ClearPreview {
  plans: Plan[];
  credits: string[];
  /** Venmo asks for test dances: simulated ones are deleted, real ones kept and listed. */
  simulatedPays: string[];
  realPays: { key: string; payer: string; cents: number; note: string; dance: string }[];
  digest: string;
}

export async function previewClear(env: Env): Promise<ClearPreview> {
  const tests = (await listDances(env)).filter((d) => d.test);
  const ids = new Set(tests.map((d) => d.id));
  const plans: Plan[] = [];
  for (const dance of tests) {
    const keys: string[] = [];
    for (const p of PREFIXES) keys.push(...(await listKeys(env, `${p}:${dance.id}:`)));
    for (const s of SINGLES) if ((await env.KV.get(`${s}:${dance.id}`)) !== null) keys.push(`${s}:${dance.id}`);
    const roles: string[] = [];
    const channels: Plan["channels"] = [];
    const messages: Msg[] = [];
    const cast = await getCast(env, dance.id);
    if (cast?.roleId) roles.push(cast.roleId);
    for (const k of keys.filter((k) => k.startsWith(`dance-song:${dance.id}:`))) {
      const song = (await env.KV.get(k, "json")) as SongRecord | null;
      if (song?.roleId) roles.push(song.roleId);
    }
    const lineup = await getLineup(env, dance.id);
    if (lineup?.channel?.id) channels.push({ id: lineup.channel.id, what: `#${lineup.channel.name}` });
    if (dance.threadId) channels.push({ id: dance.threadId, what: "leader thread" });
    if (dance.signupPost?.threadId) channels.push({ id: dance.signupPost.threadId, what: "sign-up thread" });
    if (dance.card) messages.push(dance.card);
    if (dance.signupPost) messages.push({ channelId: dance.signupPost.channelId, messageId: dance.signupPost.messageId });
    for (const k of keys.filter((k) => k.startsWith("dance-settle:") || k.startsWith("dance-choice:"))) {
      const v = (await env.KV.get(k, "json")) as { post?: Msg; refundPost?: Msg } | null;
      if (v?.post) messages.push(v.post);
      if (v?.refundPost) messages.push(v.refundPost);
    }
    plans.push({ dance, keys, roles, channels, messages, signups: keys.filter((k) => k.startsWith("dance-signup:")).length });
  }
  const realPays: ClearPreview["realPays"] = [];
  // A real Venmo payment the bot ticked onto a test dance: its receipt is kept, and listed.
  for (const pl of plans) {
    for (const k of pl.keys.filter((k) => k.startsWith(`dance-receipt:${pl.dance.id}:`))) {
      const v = (await env.KV.get(k, "json")) as { venmo?: { paymentId: string; cents: number; payer: string } } | null;
      if (v?.venmo && !v.venmo.paymentId.startsWith("sim-")) {
        realPays.push({ key: k, payer: v.venmo.payer, cents: v.venmo.cents, note: "ticked a sign-up", dance: pl.dance.name });
        pl.keys = pl.keys.filter((x) => x !== k);
      }
    }
  }
  const credits: string[] = [];
  for (const k of await listKeys(env, "dance-credit:")) {
    const v = (await env.KV.get(k, "json")) as { danceId?: string; test?: boolean } | null;
    if (v && (v.test || (v.danceId && ids.has(v.danceId)))) credits.push(k);
  }
  const simulatedPays: string[] = [];
  for (const k of await listKeys(env, "venmo-pay:")) {
    const v = (await env.KV.get(k, "json")) as { danceId?: string; payment?: { simulated?: boolean; payer: string; cents: number; note: string } } | null;
    if (!v?.danceId || !ids.has(v.danceId) || !v.payment) continue;
    if (v.payment.simulated) simulatedPays.push(k);
    else realPays.push({ key: k, payer: v.payment.payer, cents: v.payment.cents, note: `"${v.payment.note}"`, dance: tests.find((d) => d.id === v.danceId)!.name });
  }
  const everything = [...plans.flatMap((pl) => [pl.dance.id, ...pl.keys, ...pl.roles, ...pl.channels.map((c) => c.id)]), ...credits, ...simulatedPays, ...realPays.map((r) => r.key)];
  const digest = `${plans.length}-${hash(everything.sort().join("|"))}`;
  return { plans, credits, simulatedPays, realPays, digest };
}

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2).replace(/\.00$/, "")}`;

export function previewText(p: ClearPreview): string {
  if (!p.plans.length && !p.credits.length && !p.simulatedPays.length) return "There are no test dances or test deposit records to clear.";
  const lines = [
    `**Clear test dances: ${p.plans.length}.** Only dances marked test. Real dances, real credit and the past-dances list aren't touched.`,
    ...p.plans.map((pl) => {
      const bits = [
        `${pl.signups} sign-up${pl.signups === 1 ? "" : "s"}`,
        pl.roles.length ? `${pl.roles.length} role${pl.roles.length === 1 ? "" : "s"}` : "",
        ...pl.channels.map((c) => c.what),
      ].filter(Boolean);
      return `• **${pl.dance.name}**: ${bits.join(", ")}`;
    }),
    p.credits.length ? `• ${p.credits.length} test credit record${p.credits.length === 1 ? "" : "s"}` : "",
    p.simulatedPays.length ? `• ${p.simulatedPays.length} simulated Venmo payment${p.simulatedPays.length === 1 ? "" : "s"}` : "",
    "",
    "**Delete all of this** removes the roles, channels and threads, the cards and sign-up posts, the money tables in #member-deposits, and every record the bot keeps for these dances. It can't be undone. Venmo tick posts in #member-deposits and RISK Calendar events stay: delete those by hand if you want.",
    ...(p.realPays.length
      ? [
          "",
          "⚠️ **Real Venmo payments matched to a test dance (kept, sort these out by hand):**",
          ...p.realPays.map((r) => `• ${r.payer} paid ${dollars(r.cents)}, ${r.note} (${r.dance})`),
        ]
      : []),
  ].filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== ""));
  const text = lines.join("\n");
  return text.length > 1900 ? `${text.slice(0, 1890)}…` : text;
}

export function previewPayload(p: ClearPreview) {
  const empty = !p.plans.length && !p.credits.length && !p.simulatedPays.length;
  return {
    content: previewText(p),
    allowed_mentions: { parse: [] },
    flags: MessageFlags.EPHEMERAL,
    components: empty
      ? []
      : [{ type: ComponentType.ACTION_ROW, components: [{ type: ComponentType.BUTTON, style: ButtonStyle.DANGER, label: "Delete all of this", emoji: { name: "🗑️" }, custom_id: `dance|cleartests|${p.digest}` }] }],
  };
}

export interface ClearResult {
  dances: number;
  problems: string[];
  /** Stopped to stay inside Cloudflare's time limit: run it again for the rest. */
  more?: boolean;
}

/** Deletes what previewClear found. Discord first, records after, the dance record last. */
export async function runClear(env: Env, p: ClearPreview, stopAt = Infinity): Promise<ClearResult> {
  const problems: string[] = [];
  const why = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 120);
  const kept = new Set(p.realPays.map((r) => r.key));
  for (const k of [...p.credits, ...p.simulatedPays]) await env.KV.delete(k);
  let done = 0;
  for (const pl of p.plans) {
    if (Date.now() > stopAt) return { dances: done, problems, more: true };
    for (const r of pl.roles) await deleteRole(env, env.GUILD_DANCE_ID, r).catch((err) => problems.push(`${pl.dance.name}: its dance role, id ${r} (${why(err)})`));
    for (const c of pl.channels) await deleteChannel(env, c.id).catch((err) => problems.push(`${pl.dance.name}: ${c.what} (${why(err)})`));
    for (const m of pl.messages) await deleteMessage(env, m.channelId, m.messageId).catch(() => {});
    for (const k of pl.keys) await env.KV.delete(k);
    await env.KV.delete(`dance:${pl.dance.id}`);
    // Once more, now the dance is gone: anything a timer wrote for it meanwhile.
    for (const prefix of PREFIXES) for (const k of await listKeys(env, `${prefix}:${pl.dance.id}:`)) if (!kept.has(k)) await env.KV.delete(k);
    for (const s of SINGLES) await env.KV.delete(`${s}:${pl.dance.id}`);
    done++;
  }
  return { dances: done, problems };
}

/** The button: `dance|cleartests|<digest>`. Directors only; refused if the list changed since it was shown. */
export function routeClearTestsInteraction(env: Env, interaction: Interaction, ctx: ExecutionContext): Promise<Response> | null {
  const m = /^dance\|cleartests\|([a-z0-9-]+)$/.exec(interaction.data?.custom_id ?? "");
  if (!m) return null;
  return pressClear(env, interaction, ctx, m[1]!);
}

async function pressClear(env: Env, interaction: Interaction, ctx: ExecutionContext, digest: string): Promise<Response> {
  const userId = (interaction.member?.user ?? interaction.user)?.id;
  if (!isDirector(await getDirectorIds(env), userId)) return json(ephemeral("Only directors can clear test dances."));
  ctx.waitUntil(
    (async () => {
      const p = await previewClear(env);
      if (p.digest !== digest) {
        await editOriginalResponse(env, interaction.application_id, interaction.token, {
          ...previewPayload(p),
          content: `Something changed since this list was shown, so nothing was deleted. Here's the list as it is now:\n\n${previewText(p)}`.slice(0, 2000),
          flags: undefined,
        });
        return;
      }
      await editOriginalResponse(env, interaction.application_id, interaction.token, {
        content: "🗑️ Clearing test dances… If this message doesn't change within a minute, run `/dance setup clear_test_dances:true` again to see what's left.",
        components: [],
        allowed_mentions: { parse: [] },
      });
      // waitUntil gets about 30 seconds: stop between dances well before that.
      const res = await runClear(env, p, Date.now() + 18_000);
      const text = [
        `✅ Cleared ${res.dances} test dance${res.dances === 1 ? "" : "s"} (by <@${userId}>).`,
        ...(res.more ? ["⏳ Not finished yet: run `/dance setup clear_test_dances:true` again and press Delete for the rest."] : []),
        ...(res.problems.length ? ["⚠️ Couldn't delete these, so please delete them by hand:", ...res.problems.map((x) => `• ${x}`)] : []),
        ...(p.realPays.length ? [`Kept ${p.realPays.length} real Venmo payment${p.realPays.length === 1 ? "" : "s"} listed before: sort ${p.realPays.length === 1 ? "it" : "them"} out by hand.`] : []),
      ].join("\n");
      await editOriginalResponse(env, interaction.application_id, interaction.token, { content: text.slice(0, 2000), components: [], allowed_mentions: { parse: [] } });
    })().catch(async (err) => {
      console.error("clear test dances failed", err);
      await followUp(env, interaction.application_id, interaction.token, { content: `That didn't finish: ${err instanceof Error ? err.message : String(err)}. Run \`/dance setup clear_test_dances:true\` again to see what's left.`, flags: MessageFlags.EPHEMERAL }).catch(() => {});
    }),
  );
  return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
}
