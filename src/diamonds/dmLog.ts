/**
 * The directors' copy of what a Diamonds dancer was sent.
 *
 * Everything a dancer hears during the audition arrives by DM or as a reply
 * only they can see, so the directors had no record of the words a dancer was
 * actually given — only of what they themselves wrote. This is the copy, as it
 * goes into the dancer's own thread under their review card.
 *
 * Pure: the flow decides where it goes. Two rules hold whatever the message:
 *
 * - **Nobody is pinged.** Every part carries `parse: []`, so the dancer's name
 *   shows but neither they nor anyone named inside the message is notified.
 * - **No live buttons.** A copy is a record, not a second place to press
 *   Start; the buttons are listed by name instead.
 */
import { splitPayload } from "../discord/split";
import type { MessagePayload } from "../discord/types";

/** How the copy is headed: a DM, a DM that bounced, or a private reply. */
export type CopyKind = "dm" | "undelivered" | "reply";

function heading(discordId: string, kind: CopyKind): string {
  const who = `<@${discordId}>`;
  if (kind === "undelivered") {
    return (
      `⚠️ **Didn't reach ${who}**: Discord wouldn't deliver it (almost always ` +
      `because their DMs are closed), so they may not have seen it. This is ` +
      `what they would have got:`
    );
  }
  if (kind === "reply") return `📨 **Shown to ${who}** (a reply only they could see):`;
  return `📨 **Sent to ${who} by DM:**`;
}

/** The labels of any buttons in a message's component rows, in order. */
export function buttonLabels(components: unknown[] | undefined): string[] {
  const labels: string[] = [];
  for (const row of components ?? []) {
    const inner = (row as { components?: unknown[] }).components ?? [row];
    for (const one of inner) {
      const label = (one as { label?: unknown }).label;
      if (typeof label === "string" && label.trim()) labels.push(label.trim());
    }
  }
  return labels;
}

/** Each line quoted, so the copy reads as the dancer's message, not the bot's note. */
function quoted(text: string): string {
  return text
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
}

/**
 * The copy, ready to post: split for Discord's limit, mentions off on every
 * part, no components. Embeds are kept, since they are only something to read.
 */
export function dmCopy(discordId: string, payload: MessagePayload, kind: CopyKind): MessagePayload[] {
  const body = (payload.content ?? "").trim();
  const buttons = buttonLabels(payload.components);
  const content = [
    heading(discordId, kind),
    body ? quoted(body) : "",
    buttons.length ? `-# Buttons on it: ${buttons.join(" · ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const copy: MessagePayload = {
    content,
    ...(payload.embeds?.length ? { embeds: payload.embeds } : {}),
    allowed_mentions: { parse: [] },
  };
  return splitPayload(copy).map((part) => ({ ...part, allowed_mentions: { parse: [] } }));
}

/** The first message of a thread started only to hold copies. */
export function logThreadStarter(discordId: string): MessagePayload {
  return {
    content:
      `💎 **<@${discordId}> · Diamonds**\n` +
      `-# What the bot sends them is copied in the thread below. Their review card goes in there too when it's posted.`,
    allowed_mentions: { parse: [] },
  };
}
