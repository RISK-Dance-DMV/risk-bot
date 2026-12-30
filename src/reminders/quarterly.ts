/**
 * The quarterly reminder to members (flag `member_reminder`, `/director
 * reminder`): on the 1st of January, April, July and October, what members
 * can grow into: leading a dance, Diamonds (or just practice rounds), M&M.
 *
 * The bot never posts it by itself. On the day it puts the draft in the
 * directors' channel with Post it and Edit the words; a director reads it and
 * presses Post it (nothing reaches members without a director reading it
 * first). Nobody pressed it after 3 days: one nudge.
 *
 * The rules and words only: no KV, no Discord. The doing is in quarterlyFlow.ts.
 */
import type { YearlyDay } from "../config/yearly";
import { ButtonStyle, ComponentType, InteractionResponseType, TextInputStyle } from "../discord/types";

/** The 1st of January, April, July and October (0-based months). */
export const QUARTER_DAYS: readonly YearlyDay[] = [0, 3, 6, 9].map((month) => ({ month, day: 1 }));

/** Days after the draft before the directors are nudged, once. Within dueOccurrence's 7-day grace. */
export const NUDGE_DAYS = 3;

/** Room for the draft's header line inside Discord's 2000. */
export const REMINDER_TEXT_MAX = 1800;

const DANCE_LEADER_FORM = "https://docs.google.com/forms/d/e/1FAIpQLSd7QAlnUbGZ4epUSzX3srJYZcB1o3sMU78zQY0ckcdjuncqcg/viewform";
const DANCE_LEADER_GUIDELINES = "https://docs.google.com/document/d/1jF-HkGJcNMPSDodj_tBoU-9-aV04RdgDdxmQRNH_5ZA/edit";

/** Alina's words (Dec 30). A director's saved words replace them. #channel-names become links when posted. */
export const DEFAULT_REMINDER_TEXT = [
  "## **Looking for more ways to grow in RISK?** 🎉",
  "",
  "**Interested in leading a dance?**",
  "- Members qualify if they have been in at least 2 Majors/Diamonds projects.",
  `- Apply by filling out the [form](${DANCE_LEADER_FORM}) here!`,
  `- Read the [Dance Leader Guidelines](${DANCE_LEADER_GUIDELINES}) for more details.`,
  "",
  "**Interested in becoming a Diamond? Or getting feedback and practice?**",
  "- Auditions are always open in the #diamonds-bot channel, at your own pace. Anyone can go through the rounds for feedback and practice.",
  "- To qualify for a Diamond position, you need at least one Majors/Diamonds project. Press **Register** on the pinned post to start.",
  "",
  "**Interested in getting more involved in Media & Marketing (M&M)?**",
  "- Reach out to Tessie or the #m-and-m-chat channel!",
  "- Got a reel you want posted? Press **Submit a reel** in #m-and-m-chat.",
  "",
  "Got any questions, comments, or concerns? Ask any director (Alina, Jisoo, Huy).",
].join("\n");

/** The #channel-names a text mentions, once each. Pure. */
export function channelNames(text: string): string[] {
  return [...new Set([...text.matchAll(/(?<![\w#&<\/=?.`])#([a-z][a-z0-9_-]*)/gi)].map((m) => m[1]!.toLowerCase()))];
}

/** Turns #channel-name into a Discord channel link where the channel was found; the rest stay as typed. Pure. */
export function linkChannels(text: string, ids: ReadonlyMap<string, string>): string {
  return text.replace(/(?<![\w#&<\/=?.`])#([a-z][a-z0-9_-]*)/gi, (whole, name: string) => {
    const id = ids.get(name.toLowerCase());
    return id ? `<#${id}>` : whole;
  });
}

/** What goes above the text: a role or @everyone, or nothing. Pure. */
export function mentionFor(roleId: string | undefined, guildIds: readonly string[]): { prefix: string; allowed: { parse: string[]; roles?: string[] } } {
  if (!roleId) return { prefix: "", allowed: { parse: [] } };
  if (guildIds.includes(roleId)) return { prefix: "@everyone\n", allowed: { parse: ["everyone"] } };
  return { prefix: `<@&${roleId}>\n`, allowed: { parse: [], roles: [roleId] } };
}

/* -------------------------------------------------------------------------- */
/* Buttons and the form                                                        */
/* -------------------------------------------------------------------------- */

export type ReminderAction = "post" | "edit" | "save";

export function reminderCustomId(action: ReminderAction, occurrence: string): string {
  return `qrem|${action}|${occurrence}`;
}

export function parseReminderCustomId(customId: string): { action: ReminderAction; occurrence: string } | null {
  const [prefix, action, occurrence] = customId.split("|");
  if (prefix !== "qrem" || (action !== "post" && action !== "edit" && action !== "save") || !occurrence) return null;
  return { action, occurrence };
}

/** The draft in the directors' channel. Pure. */
export function draftPayload(text: string, occurrence: string, where: string | undefined, tag = "nobody"): {
  content: string;
  components: unknown[];
  allowed_mentions: { parse: never[] };
  flags: number;
} {
  const header = where
    ? `📣 **The quarterly reminder for members is ready.** Read it, then press **Post it** to post it in ${where}, tagging ${tag}.`
    : "📣 **The quarterly reminder for members is ready**, but no channel is set. Pick one with `/director reminder channel:`, then press **Post it**.";
  return {
    content: `${header}${SEPARATOR}${text}`.slice(0, 2000),
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [
          { type: ComponentType.BUTTON, style: ButtonStyle.SUCCESS, label: "Post it", custom_id: reminderCustomId("post", occurrence) },
          { type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, label: "Edit the words", custom_id: reminderCustomId("edit", occurrence) },
        ],
      },
    ],
    allowed_mentions: { parse: [] },
    // The form and doc links would each grow a preview card.
    flags: 1 << 2,
  };
}

const SEPARATOR = "\n───\n";

/** The words a draft message shows, which is what Post it sends: what the director read. Pure. */
export function textFromDraft(content: string | undefined): string | undefined {
  const at = content?.indexOf(SEPARATOR) ?? -1;
  if (!content || at < 0) return undefined;
  return content.slice(at + SEPARATOR.length).trim() || undefined;
}

/**
 * The quarter a reminder posted now counts for: from 14 days before its 1st to
 * 7 days after. Lets an early post (or a late nudge) find its quarter. Pure.
 */
export function quarterNear(now: Date): string | undefined {
  const DAY = 86_400_000;
  for (const year of [now.getUTCFullYear(), now.getUTCFullYear() + 1]) {
    for (const { month, day } of QUARTER_DAYS) {
      const due = Date.UTC(year, month, day);
      if (now.getTime() >= due - 14 * DAY && now.getTime() < due + 7 * DAY) return `${year}-${String(month + 1).padStart(2, "0")}`;
    }
  }
  return undefined;
}

/** The draft once it's out: no buttons. Pure. */
export function postedPayload(text: string, by: string, where: string): { content: string; components: never[]; allowed_mentions: { parse: never[] }; flags: number } {
  return {
    content: `✅ **Posted in ${where} by <@${by}>.**${SEPARATOR}${text}`.slice(0, 2000),
    components: [],
    allowed_mentions: { parse: [] },
    flags: 1 << 2,
  };
}

export function editReminderModal(occurrence: string, current: string): unknown {
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: reminderCustomId("save", occurrence),
      title: "Edit the quarterly reminder",
      components: [
        {
          type: ComponentType.LABEL,
          label: "What members will see",
          description: "Kept for next quarter too. Leave it empty to go back to the bot's words.",
          component: {
            type: ComponentType.TEXT_INPUT,
            custom_id: "text",
            style: TextInputStyle.PARAGRAPH,
            required: false,
            max_length: REMINDER_TEXT_MAX,
            value: current.slice(0, REMINDER_TEXT_MAX),
          },
        },
      ],
    },
  };
}
