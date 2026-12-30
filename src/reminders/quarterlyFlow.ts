/**
 * The quarterly reminder to members, doing things: the morning job that puts
 * the draft in front of the directors (and nudges once), the Post it and Edit
 * the words buttons, and `/director reminder`. Rules and words: quarterly.ts.
 *
 * KV:
 * - `config:features.member_reminder` the switch (off by default)
 * - `config:member_reminder.channel` where it's posted (a channel id)
 * - `config:member_reminder.role` who's tagged (a role id; the server's id = @everyone)
 * - `config:member_reminder.text` a director's words, kept for next quarter
 * - `reminder:quarterly:<occurrence>` one draft: where it is, whether it's out
 */
import { getDirectorIds, isDirector } from "../config/directors";
import { isEnabled } from "../config/flags";
import { dueOccurrence } from "../config/yearly";
import { editMessage, editOriginalResponse, postMessage, postToChannelByName, resolveChannelId } from "../discord/rest";
import { callerId, ephemeral, formField, json } from "../discord/respond";
import { InteractionResponseType, MessageFlags, type Interaction } from "../discord/types";
import type { Env } from "../env";
import {
  channelNames,
  DEFAULT_REMINDER_TEXT,
  draftPayload,
  editReminderModal,
  linkChannels,
  mentionFor,
  NUDGE_DAYS,
  parseReminderCustomId,
  postedPayload,
  QUARTER_DAYS,
  REMINDER_TEXT_MAX,
} from "./quarterly";

const CHANNEL_KEY = "config:member_reminder.channel";
const ROLE_KEY = "config:member_reminder.role";
const TEXT_KEY = "config:member_reminder.text";
const recordKey = (occurrence: string) => `reminder:quarterly:${occurrence}`;

interface DraftRecord {
  draftChannelId: string;
  draftMessageId: string;
  draftedAt: string;
  nudged?: boolean;
  postedBy?: string;
  postedAt?: string;
  postedChannelId?: string;
  postedMessageId?: string;
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function reminderText(env: Env): Promise<string> {
  return (await env.KV.get(TEXT_KEY))?.trim() || DEFAULT_REMINDER_TEXT;
}

async function readRecord(env: Env, occurrence: string): Promise<DraftRecord | null> {
  return (await env.KV.get(recordKey(occurrence), "json")) as DraftRecord | null;
}

async function memberChannel(env: Env): Promise<string | undefined> {
  return (await env.KV.get(CHANNEL_KEY))?.trim() || undefined;
}

/** The text as members get it: #names as channel links, and the tag on top. */
export async function renderForMembers(env: Env, text: string): Promise<{ content: string; allowed: { parse: string[]; roles?: string[] } }> {
  const ids = new Map<string, string>();
  for (const name of channelNames(text)) {
    for (const guild of [env.GUILD_DANCE_ID, env.GUILD_COMMUNITY_ID]) {
      try {
        ids.set(name, await resolveChannelId(env, guild, name));
        break;
      } catch {
        // Not in this server: try the other, then leave it as typed.
      }
    }
  }
  const role = (await env.KV.get(ROLE_KEY))?.trim() || undefined;
  const { prefix, allowed } = mentionFor(role, [env.GUILD_DANCE_ID, env.GUILD_COMMUNITY_ID]);
  return { content: `${prefix}${linkChannels(text, ids)}`, allowed };
}

/** Puts a draft in the directors' channel and remembers where. */
export async function sendDraft(env: Env, occurrence: string, now = new Date()): Promise<DraftRecord> {
  const channel = await memberChannel(env);
  const msg = await postToChannelByName(
    env,
    env.GUILD_COMMUNITY_ID,
    env.CH_DIRECTORS_CONFIRMATION,
    draftPayload(await reminderText(env), occurrence, channel ? `<#${channel}>` : undefined),
  );
  const rec: DraftRecord = { draftChannelId: msg.channelId, draftMessageId: msg.id, draftedAt: now.toISOString() };
  await env.KV.put(recordKey(occurrence), JSON.stringify(rec));
  return rec;
}

export interface MemberReminderResult {
  skipped?: "flag_off";
  drafted?: string;
  nudged?: string;
}

/** The morning job (13:43 UTC): the draft on the 1st of each quarter, a nudge 3 days on if it's still waiting. */
export async function runMemberReminder(env: Env, now = new Date()): Promise<MemberReminderResult> {
  if (!(await isEnabled(env, "member_reminder"))) return { skipped: "flag_off" };
  const occurrence = dueOccurrence(QUARTER_DAYS, now);
  if (!occurrence) return {};
  const rec = await readRecord(env, occurrence);
  if (!rec) {
    // Throws on failure, so the batch reports it and tomorrow tries again.
    await sendDraft(env, occurrence, now);
    return { drafted: occurrence };
  }
  // An hour's slack, since the timer doesn't fire on the exact second.
  const waited = now.getTime() - Date.parse(rec.draftedAt) >= NUDGE_DAYS * 86_400_000 - 3_600_000;
  if (!rec.postedAt && !rec.nudged && waited) {
    const link = `https://discord.com/channels/${env.GUILD_COMMUNITY_ID}/${rec.draftChannelId}/${rec.draftMessageId}`;
    await postMessage(env, rec.draftChannelId, {
      content: `📣 The quarterly reminder for members still hasn't been posted. Read it and press **Post it** on the draft: ${link}`,
      allowed_mentions: { parse: [] },
    });
    await env.KV.put(recordKey(occurrence), JSON.stringify({ ...rec, nudged: true } satisfies DraftRecord));
    return { nudged: occurrence };
  }
  return {};
}

/* -------------------------------------------------------------------------- */
/* Post it, Edit the words                                                     */
/* -------------------------------------------------------------------------- */

export function routeReminderInteraction(env: Env, interaction: Interaction, ctx: ExecutionContext): Promise<Response> | null {
  const parsed = parseReminderCustomId(interaction.data?.custom_id ?? "");
  if (!parsed) return null;
  return (async () => {
    const userId = callerId(interaction);
    if (!userId || !isDirector(await getDirectorIds(env), userId)) return json(ephemeral("Only directors can do this."));
    const { action, occurrence } = parsed;

    if (action === "edit") return json(editReminderModal(occurrence, await reminderText(env)));

    if (action === "save") {
      const typed = (formField(interaction, "text").value ?? "").trim().slice(0, REMINDER_TEXT_MAX);
      if (typed) await env.KV.put(TEXT_KEY, typed);
      else await env.KV.delete(TEXT_KEY);
      const text = typed || DEFAULT_REMINDER_TEXT;
      const rec = await readRecord(env, occurrence);
      if (rec && !rec.postedAt) {
        const channel = await memberChannel(env);
        await editMessage(env, rec.draftChannelId, rec.draftMessageId, draftPayload(text, occurrence, channel ? `<#${channel}>` : undefined)).catch(() => {});
      }
      return json(ephemeral(`Saved${typed ? "" : " (back to the bot's words)"}. The draft shows it now, and next quarter's starts from it too. **Not posted yet:** press Post it when it reads right.`));
    }

    // Post it.
    const rec = await readRecord(env, occurrence);
    if (rec?.postedAt) return json(ephemeral(`Already posted by <@${rec.postedBy}>.`));
    const channel = await memberChannel(env);
    if (!channel) return json(ephemeral("No channel is set yet. Pick one with `/director reminder channel:`, then press Post it again."));
    ctx.waitUntil(
      (async () => {
        let reply: string;
        try {
          const text = await reminderText(env);
          const draftChannelId = rec?.draftChannelId ?? interaction.channel_id;
          const draftMessageId = rec?.draftMessageId ?? interaction.message?.id;
          // Buttons off first, so a second press while this runs finds nothing to press.
          if (draftChannelId && draftMessageId) {
            await editMessage(env, draftChannelId, draftMessageId, { ...draftPayload(text, occurrence, `<#${channel}>`), components: [] }).catch(() => {});
          }
          const { content, allowed } = await renderForMembers(env, text);
          const msg = await postMessage(env, channel, { content, allowed_mentions: allowed, flags: MessageFlags.SUPPRESS_EMBEDS });
          const now = new Date().toISOString();
          await env.KV.put(
            recordKey(occurrence),
            JSON.stringify({
              draftChannelId: draftChannelId ?? "",
              draftMessageId: draftMessageId ?? "",
              draftedAt: rec?.draftedAt ?? now,
              ...(rec?.nudged ? { nudged: true } : {}),
              postedBy: userId,
              postedAt: now,
              postedChannelId: channel,
              postedMessageId: msg.id,
            } satisfies DraftRecord),
          );
          if (draftChannelId && draftMessageId) {
            await editMessage(env, draftChannelId, draftMessageId, postedPayload(text, userId, `<#${channel}>`)).catch(() => {});
          }
          reply = `Posted in <#${channel}>.`;
        } catch (err) {
          // Buttons back, so it can be tried again.
          if (rec && !rec.postedAt) {
            await editMessage(env, rec.draftChannelId, rec.draftMessageId, draftPayload(await reminderText(env), occurrence, `<#${channel}>`)).catch(() => {});
          }
          reply = `That didn't post: ${errText(err)}. The bot needs to see <#${channel}> and send messages there.`;
        }
        await editOriginalResponse(env, interaction.application_id, interaction.token, { content: reply, allowed_mentions: { parse: [] } });
      })().catch((err) => console.error("member reminder post failed", err)),
    );
    return json({ type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE, data: { flags: MessageFlags.EPHEMERAL } });
  })();
}

/* -------------------------------------------------------------------------- */
/* /director reminder                                                          */
/* -------------------------------------------------------------------------- */

/** `/director reminder [switched_on] [channel] [mention_role] [no_mention] [draft_now]`. */
export async function handleDirectorReminder(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  options: { name: string; value?: unknown }[],
): Promise<Response> {
  if (!isDirector(await getDirectorIds(env), callerId(interaction))) return json(ephemeral("`/director` is for directors."));
  const get = (name: string) => options.find((o) => o.name === name)?.value;
  const switched = get("switched_on");
  const channel = String(get("channel") ?? "").trim();
  const role = String(get("mention_role") ?? "").trim();
  const noMention = get("no_mention") === true;
  const draftNow = get("draft_now") === true;
  ctx.waitUntil(
    (async () => {
      const notes: string[] = [];
      try {
        if (switched === true || switched === false) {
          await env.KV.put("config:features.member_reminder", switched ? "true" : "false");
          notes.push(switched ? "✅ Switched on." : "Switched off: no more drafts until it's switched on again.");
        }
        if (/^\d{5,25}$/.test(channel)) {
          await env.KV.put(CHANNEL_KEY, channel);
          notes.push(`✅ It will post in <#${channel}>.`);
        }
        if (noMention) {
          await env.KV.delete(ROLE_KEY);
          notes.push("It won't tag anyone.");
        } else if (/^\d{5,25}$/.test(role)) {
          await env.KV.put(ROLE_KEY, role);
          notes.push("✅ Tag set.");
        }
        if (draftNow) {
          const rec = await sendDraft(env, `now-${Date.now()}`);
          notes.push(`✅ A draft is waiting in <#${rec.draftChannelId}>. Nothing goes to members until someone presses Post it.`);
        }
        // The values just written, since a read-back can be a minute stale.
        const on = typeof switched === "boolean" ? switched : await isEnabled(env, "member_reminder");
        const where = /^\d{5,25}$/.test(channel) ? channel : await memberChannel(env);
        const tag = noMention ? undefined : /^\d{5,25}$/.test(role) ? role : (await env.KV.get(ROLE_KEY))?.trim() || undefined;
        const tagWords = !tag ? "nobody" : [env.GUILD_DANCE_ID, env.GUILD_COMMUNITY_ID].includes(tag) ? "@everyone" : `<@&${tag}>`;
        notes.push(
          "",
          on
            ? "**Quarterly reminder:** ✅ on. At 8:43 AM ET on the 1st of January, April, July and October, the draft comes here with **Post it** and **Edit the words**. Nobody pressed it after 3 days: one nudge. It never posts by itself."
            : "**Quarterly reminder:** off. Switch on with `switched_on: True`.",
          `**Posts in:** ${where ? `<#${where}>` : "no channel yet. Pick one with `channel:`."}`,
          `**Tags:** ${tagWords}.`,
          "`draft_now: True` puts a draft here now (for a test, or to post one early).",
        );
      } catch (err) {
        notes.push(`That didn't go through: ${errText(err)}`);
      }
      await editOriginalResponse(env, interaction.application_id, interaction.token, { content: notes.join("\n").trim(), allowed_mentions: { parse: [] } });
    })().catch((err) => console.error("director reminder failed", err)),
  );
  return json({ type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE, data: { flags: MessageFlags.EPHEMERAL } });
}
