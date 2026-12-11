/**
 * Graduation (piece 7). Pure.
 *
 * Three ways to graduate: five completed cycles (a coach confirms from the
 * close-out card), auditioning into both Hearts and Spades (the morning check
 * sees it), or a coach saying so with `/coach edit`. All three end the same
 * way: a card for coaches with Review & send. Sending takes the Club role off
 * in the dance server, gives the Graduate role in the community server, and
 * DMs the trainee the message as the coach left it. Nothing reaches the
 * trainee before a coach has read it.
 */
import { readBackDigest } from "../auditions/send";
import { escapeMd } from "../applications/text";
import { ButtonStyle, ComponentType, type MessagePayload } from "../discord/types";
import type { TraineeRecord } from "./roster";

export const GRAD_PREFIX = "grad";
export type GraduationAction = "go" | "review" | "send";

export function graduationCustomId(action: GraduationAction, discordId: string, extra?: string): string {
  return `${GRAD_PREFIX}|${action}|${discordId}${extra ? `|${extra}` : ""}`;
}

export function parseGraduationCustomId(
  value: string,
): { action: GraduationAction; discordId: string; extra?: string } | null {
  const [prefix, action, discordId, extra] = value.split("|");
  if (prefix !== GRAD_PREFIX || !discordId || !/^\d{5,25}$/.test(discordId)) return null;
  if (action !== "go" && action !== "review" && action !== "send") return null;
  return { action, discordId, ...(extra ? { extra } : {}) };
}

const WHY: Record<string, string> = {
  cycles: " after completing 5 training cycles",
  "auditioned-out": " by auditioning into both Hearts and Spades",
};

/** The DM as it opens in Review & send. The coach changes whatever they like. */
export function graduationMessage(record: Pick<TraineeRecord, "name" | "graduatedBecause">): string {
  const name = record.name?.trim() || "there";
  return [
    `🎓 Congratulations, ${name}! You've graduated from the RISK training program` +
      `${WHY[record.graduatedBecause ?? ""] ?? ""}.`,
    "",
    "You now have the Graduate role in the RISK community server, and your Club role has been taken off.",
    "",
    "Thank you for everything you've put into training. We're so proud of you!",
  ].join("\n");
}

/** What the message was read against: who graduated, when, and why. */
export function graduationDigest(record: TraineeRecord): string {
  return readBackDigest(record.discordId, record.status, record.graduatedOn ?? "", record.graduatedBecause ?? "");
}

const HOW: Record<string, string> = {
  cycles: "completed 5 cycles",
  "auditioned-out": "now in both Hearts and Spades",
  coach: "marked graduated by a coach",
};

/** The coaches' card: who, why, and Review & send until it has gone. */
export function graduationCard(record: TraineeRecord, note?: string): MessagePayload {
  const sent = !!record.graduationSentAt;
  const content = [
    `🎓 **${escapeMd(record.name || "?")}** (<@${record.discordId}>) graduated — ${HOW[record.graduatedBecause ?? ""] ?? "graduated"}.`,
    sent
      ? `✅ Told by DM, sent by <@${record.graduationSentBy}>. Club role off, Graduate role on.`
      : record.graduationRolesAt
        ? "Roles are done (Club off, Graduate on), but the DM hasn't gone. **Review & send** tries it again."
        : "**Review & send** shows the message first. Sending takes their Club role off, gives them the Graduate role in the community server, then DMs them.",
    ...(note ? ["", `⚠️ ${note}`] : []),
  ].join("\n");
  return {
    content,
    allowed_mentions: { parse: [] },
    components: sent
      ? []
      : [
          {
            type: ComponentType.ACTION_ROW,
            components: [
              {
                type: ComponentType.BUTTON,
                style: ButtonStyle.PRIMARY,
                label: "Review & send",
                custom_id: graduationCustomId("review", record.discordId),
              },
            ],
          },
        ],
  };
}

/** [Graduate …] buttons for the closed close-out card: one per person who reached five. */
export function graduateButtons(people: readonly Pick<TraineeRecord, "discordId" | "name">[]): unknown[] {
  const rows: unknown[] = [];
  for (let i = 0; i < people.length && rows.length < 5; i += 5) {
    rows.push({
      type: ComponentType.ACTION_ROW,
      components: people.slice(i, i + 5).map((p) => ({
        type: ComponentType.BUTTON,
        style: ButtonStyle.SUCCESS,
        label: `Graduate ${p.name || "?"}`.slice(0, 80),
        custom_id: graduationCustomId("go", p.discordId),
      })),
    });
  }
  return rows;
}
