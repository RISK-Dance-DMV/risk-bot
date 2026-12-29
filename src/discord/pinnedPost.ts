/**
 * A pinned message with buttons that the bot keeps in a channel: "Start a
 * dance" in #dance-leader-bot, and later the trainee and Diamonds ones.
 *
 * Nobody posts these by hand. Switching a part on posts and pins it; switching
 * it off takes it down; if someone deletes it, the 15-minute timer puts it
 * back. Discord won't let anyone edit a bot's message, so a director changes
 * the words through a form (Edit the pinned post), and the bot keeps their
 * words from then on, re-posts included. The buttons never change.
 *
 * KV: `pinned:<key>` where the message is; `pinned-text:<key>` the director's
 * words, kept apart so they survive switching the part off and on.
 */
import { DiscordError, deleteMessage, editMessage, getMessage, listPins, pinMessage, postMessage, resolveChannelId } from "./rest";
import { ButtonStyle, ComponentType, InteractionResponseType, TextInputStyle, type MessagePayload } from "./types";
import type { Env } from "../env";

export interface PinnedSpec {
  /** Short and fixed: it's in KV keys and button ids. */
  key: string;
  guildId: string;
  /** The channel's name, as resolveChannelId takes it. */
  channelName: string;
  /** The channel itself, when a director picked it: wins over channelName. */
  channelId?: string;
  /** The words until a director changes them. */
  defaultText: string;
  /** The buttons under the words. Never editable. */
  components: unknown[];
  /** A custom id only this post's buttons carry: how an untracked copy is recognised among the pins. */
  marker: string;
  /** The timer also puts the current words on a post that shows older ones (after a wording change in code). */
  syncText?: boolean;
}

interface PinnedRecord {
  channelId: string;
  messageId: string;
}

/** Discord's limit for a message's text. */
export const PINNED_TEXT_MAX = 2000;
const TEXT_INPUT_ID = "text";

const recordKey = (key: string) => `pinned:${key}`;
const textKey = (key: string) => `pinned-text:${key}`;

export async function pinnedText(env: Env, spec: Pick<PinnedSpec, "key" | "defaultText">): Promise<string> {
  return (await env.KV.get(textKey(spec.key)))?.trim() || spec.defaultText;
}

async function payloadFor(env: Env, spec: PinnedSpec): Promise<MessagePayload> {
  return { content: await pinnedText(env, spec), components: spec.components, allowed_mentions: { parse: [] } };
}

export type EnsureResult =
  | { state: "there" }
  | { state: "posted"; channelId: string; pinned: boolean; pinError?: string }
  | { state: "not-recorded" };

/**
 * Makes sure the post is up. `repostOnly` (the timer) only replaces a post the
 * bot already made and someone deleted: it never posts a first one, so a
 * stale read just after a director switches the part on can't post a second.
 */
export async function ensurePinned(env: Env, spec: PinnedSpec, opts: { repostOnly?: boolean } = {}): Promise<EnsureResult> {
  const rec = (await env.KV.get(recordKey(spec.key), "json")) as PinnedRecord | null;
  if (rec) {
    try {
      const msg = await getMessage(env, rec.channelId, rec.messageId);
      if (spec.syncText) {
        const want = await pinnedText(env, spec);
        if (typeof msg.content === "string" && msg.content !== want) {
          await editMessage(env, rec.channelId, rec.messageId, { content: want, components: spec.components, allowed_mentions: { parse: [] } }).catch(() => {});
        }
      }
      return { state: "there" };
    } catch (err) {
      // Only a deleted message is re-posted. Anything else (no access, Discord
      // down) leaves it alone rather than risk a second post.
      if (!(err instanceof DiscordError) || err.status !== 404) return { state: "there" };
    }
  } else if (opts.repostOnly) {
    return { state: "not-recorded" };
  }
  const channelId = spec.channelId ?? (await resolveChannelId(env, spec.guildId, spec.channelName));
  // KV can be a minute behind, so the pins are the truth: a copy already
  // pinned is taken over rather than posted again, and any extra copies go.
  const pinned = await listPins(env, channelId).catch(() => [] as { id: string; components?: unknown[] }[]);
  const copies = pinned.filter((m) => m.id !== rec?.messageId && JSON.stringify(m.components ?? []).includes(`"${spec.marker}"`));
  if (copies.length) {
    for (const extra of copies.slice(1)) await deleteMessage(env, channelId, extra.id).catch(() => {});
    await env.KV.put(recordKey(spec.key), JSON.stringify({ channelId, messageId: copies[0]!.id } satisfies PinnedRecord));
    return { state: "there" };
  }
  const msg = await postMessage(env, channelId, await payloadFor(env, spec));
  await env.KV.put(recordKey(spec.key), JSON.stringify({ channelId, messageId: msg.id } satisfies PinnedRecord));
  try {
    await pinMessage(env, channelId, msg.id);
    return { state: "posted", channelId, pinned: true };
  } catch (err) {
    return { state: "posted", channelId, pinned: false, pinError: err instanceof Error ? err.message : String(err) };
  }
}

/** Where the post is, as the bot last recorded it, or null. */
export async function pinnedWhere(env: Env, key: string): Promise<{ channelId: string; messageId: string } | null> {
  const rec = (await env.KV.get(recordKey(key), "json")) as PinnedRecord | null;
  return rec?.channelId && rec.messageId ? { channelId: rec.channelId, messageId: rec.messageId } : null;
}

/** Whether a message is the one the bot is keeping up now. */
export async function isTrackedPin(env: Env, key: string, messageId: string): Promise<boolean> {
  const rec = (await env.KV.get(recordKey(key), "json")) as PinnedRecord | null;
  return rec?.messageId === messageId;
}

/** Takes the post down (switching the part off). The director's words are kept. */
export async function removePinned(env: Env, key: string): Promise<void> {
  const rec = (await env.KV.get(recordKey(key), "json")) as PinnedRecord | null;
  if (!rec) return;
  await deleteMessage(env, rec.channelId, rec.messageId);
  await env.KV.delete(recordKey(key));
}

/** Saves a director's words and puts them on the post, if it's up. Blank goes back to the default. */
export async function setPinnedText(env: Env, spec: PinnedSpec, text: string): Promise<"edited" | "saved"> {
  const clean = text.trim();
  if (clean) await env.KV.put(textKey(spec.key), clean);
  else await env.KV.delete(textKey(spec.key));
  const rec = (await env.KV.get(recordKey(spec.key), "json")) as PinnedRecord | null;
  if (!rec) return "saved";
  await editMessage(env, rec.channelId, rec.messageId, {
    content: clean || spec.defaultText,
    components: spec.components,
    allowed_mentions: { parse: [] },
  });
  return "edited";
}

/* -------------------------------------------------------------------------- */
/* The director's edit button and form                                         */
/* -------------------------------------------------------------------------- */

export function pinnedCustomId(action: "edit" | "save", key: string): string {
  return `pin|${action}|${key}`;
}

export function parsePinnedCustomId(customId: string): { action: "edit" | "save"; key: string } | null {
  const [prefix, action, key] = customId.split("|");
  if (prefix !== "pin" || (action !== "edit" && action !== "save") || !key) return null;
  return { action, key };
}

export function editPinnedButton(key: string, label = "Edit the pinned post"): unknown {
  return { type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, label, custom_id: pinnedCustomId("edit", key) };
}

export function editPinnedModal(key: string, current: string): unknown {
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: pinnedCustomId("save", key),
      title: "Edit the pinned post",
      components: [
        {
          type: ComponentType.LABEL,
          label: "What the post says",
          description: "The buttons under it stay the same. Leave it empty to go back to the bot's words.",
          component: {
            type: ComponentType.TEXT_INPUT,
            custom_id: TEXT_INPUT_ID,
            style: TextInputStyle.PARAGRAPH,
            required: false,
            max_length: PINNED_TEXT_MAX,
            value: current.slice(0, PINNED_TEXT_MAX),
          },
        },
      ],
    },
  };
}

export const PINNED_TEXT_INPUT_ID = TEXT_INPUT_ID;
