/**
 * Pressing the Diamonds pinned post's buttons (see registerPost.ts).
 *
 * Register does exactly what `/diamonds register` does (same register() call,
 * same panel back, the same copy into the directors' thread), and Where am I
 * in the process? exactly what `/diamonds status` does. The commands stay as a
 * backup.
 */
import { getSubunitRoleId } from "../config/directors";
import { isEnabled } from "../config/flags";
import { ensurePinned, removePinned, type PinnedSpec } from "../discord/pinnedPost";
import { ephemeral, formField, json } from "../discord/respond";
import { editOriginalResponse } from "../discord/rest";
import { splitPayload } from "../discord/split";
import { InteractionResponseType, MessageFlags, type Interaction, type MessagePayload } from "../discord/types";
import type { Env } from "../env";
import { activeRound, type Cohort } from "./audition";
import { roundPanel, statusPanel } from "./card";
import { getDiamondsPolicy, getDiamondsTimeline } from "./config";
import { getRecord, logToThread, panelContext, register } from "./flow";
import {
  NOT_REGISTERED,
  parseRegisterCustomId,
  REGISTER_ERROR,
  REGISTER_OFF,
  REGISTER_PIN_KEY,
  REGISTER_PIN_TEXT,
  REG_FIELD,
  registerCustomId,
  registerModal,
  registerPinComponents,
} from "./registerPost";

export function registerPinSpec(env: Env): PinnedSpec {
  return {
    key: REGISTER_PIN_KEY,
    guildId: env.GUILD_DANCE_ID,
    channelName: env.CH_DIAMONDS_BOT,
    defaultText: REGISTER_PIN_TEXT,
    components: registerPinComponents(),
    marker: registerCustomId("go"),
  };
}

/** The directors' switch: posts and pins the buttons, or takes them down. Returns the line to show. */
export async function switchRegisterPost(env: Env, on: boolean): Promise<string> {
  await env.KV.put("config:features.diamonds_register_post", on ? "true" : "false");
  if (!on) {
    await removePinned(env, REGISTER_PIN_KEY);
    return "The Register buttons are off, and their pinned post is gone. `/diamonds register` and `/diamonds status` still work.";
  }
  const r = await ensurePinned(env, registerPinSpec(env));
  const off = (await isEnabled(env, "diamonds")) ? "" : " Diamonds auditions themselves are off, so pressing a button says so until they're on.";
  if (r.state === "posted" && !r.pinned) {
    return `The Register buttons are on and posted in <#${r.channelId}>, but pinning failed (${r.pinError}). Give the bot Pin Messages there, or pin it by hand.${off}`;
  }
  return `The Register buttons are on${r.state === "posted" ? `, pinned in <#${r.channelId}>` : ", and their pinned post is already up"}. If someone deletes the post, the bot puts it back within 15 minutes.${off}`;
}

/** The 15-minute timer: puts the post back if someone deleted it. */
export async function keepRegisterPin(env: Env): Promise<void> {
  if (!(await isEnabled(env, "diamonds")) || !(await isEnabled(env, "diamonds_register_post"))) return;
  await ensurePinned(env, registerPinSpec(env), { repostOnly: true });
}

async function cohortOf(env: Env, interaction: Interaction): Promise<Cohort> {
  const roleId = await getSubunitRoleId(env, "Diamonds");
  if (!roleId) return "new";
  return (interaction.member?.roles ?? []).includes(roleId) ? "returning" : "new";
}

function displayNameOf(interaction: Interaction): string {
  const user = interaction.member?.user ?? interaction.user;
  return interaction.member?.nick ?? user?.global_name ?? user?.username ?? "";
}

/** Private reply after a deferral; a long panel is cut into Discord-sized parts, the first kept. */
async function reply(env: Env, interaction: Interaction, payload: MessagePayload): Promise<void> {
  const [first] = splitPayload(payload);
  await editOriginalResponse(env, interaction.application_id, interaction.token, first!);
}

const DEFER = () =>
  json({ type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE, data: { flags: MessageFlags.EPHEMERAL } });

/** Register (opens the form), the form itself, and Where am I in the process? */
export function routeRegisterInteraction(env: Env, interaction: Interaction, ctx: ExecutionContext): Promise<Response> | null {
  const action = parseRegisterCustomId(interaction.data?.custom_id ?? "");
  if (!action) return null;
  return (async () => {
    const userId = (interaction.member?.user ?? interaction.user)?.id;
    if (!userId) return json(ephemeral("Something went wrong on our side. Try again in a minute."));
    const [diamondsOn, postOn] = await Promise.all([isEnabled(env, "diamonds"), isEnabled(env, "diamonds_register_post")]);
    if (!diamondsOn) return json(ephemeral("Diamonds auditions are switched off right now."));
    if (!postOn) return json(ephemeral(REGISTER_OFF));

    // A form has to be the immediate answer, so this only opens it.
    if (action === "go") return json(registerModal(await cohortOf(env, interaction)));

    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          payload = action === "save" ? await doRegister(env, interaction, userId) : await whereAmI(env, userId);
        } catch (err) {
          console.error("diamonds register button", action, err);
          payload = { content: REGISTER_ERROR };
        }
        await reply(env, interaction, { ...payload, allowed_mentions: { parse: [] } });
      })(),
    );
    return DEFER();
  })();
}

async function doRegister(env: Env, interaction: Interaction, userId: string): Promise<MessagePayload> {
  const now = new Date();
  const [timeline, policy, cohort] = await Promise.all([getDiamondsTimeline(env), getDiamondsPolicy(env), cohortOf(env, interaction)]);
  const cover = formField(interaction, REG_FIELD.cover).value?.trim();
  const practice = formField(interaction, REG_FIELD.how).value === "practice";
  const result = await register(env, userId, displayNameOf(interaction), cohort, cohort === "new" ? cover || undefined : undefined, timeline, policy, now, practice);
  if (!result.ok) return { content: result.reason };
  // The panel for whichever round is live, the same as the command gives.
  const live = activeRound(result.record, now);
  const panel = roundPanel(result.record, live.ok ? live.round : 0, panelContext(timeline, policy), now);
  await logToThread(env, userId, panel, "reply", result.record);
  return panel;
}

async function whereAmI(env: Env, userId: string): Promise<MessagePayload> {
  const now = new Date();
  const record = await getRecord(env, userId);
  if (!record) return { content: NOT_REGISTERED };
  const [timeline, policy] = await Promise.all([getDiamondsTimeline(env), getDiamondsPolicy(env)]);
  const panel = panelContext(timeline, policy);
  const live = activeRound(record, now);
  // Status answers even when there's no round to be in, as the command does.
  return live.ok ? statusPanel(record, live.round, panel, now) : statusPanel(record, 0, panel, now, live.reason);
}
