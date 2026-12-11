/**
 * Graduation buttons and the Review & send form (piece 7). Coaches only.
 */
import { sendForm, SEND_FORM_INPUT } from "../auditions/sendForm";
import { getCoachRoleId, getDirectorIds, isCoach } from "../config/directors";
import { isEnabled } from "../config/flags";
import { ephemeral, json, modalValue } from "../discord/respond";
import { editOriginalResponse } from "../discord/rest";
import {
  InteractionResponseType,
  MessageFlags,
  type Interaction,
  type MessagePayload,
} from "../discord/types";
import type { Env } from "../env";
import {
  graduationCustomId,
  graduationDigest,
  graduationMessage,
  parseGraduationCustomId,
} from "./graduation";
import { graduate, graduationToReview, sendGraduation } from "./graduationFlow";

function callerId(interaction: Interaction): string | undefined {
  return interaction.member?.user?.id ?? interaction.user?.id;
}

/** Handles a `grad|…` button or form, or returns null if it isn't one. */
export function routeGraduationInteraction(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
): Promise<Response> | null {
  const parsed = parseGraduationCustomId(interaction.data?.custom_id ?? "");
  if (!parsed) return null;
  return handle(env, interaction, ctx, parsed.action, parsed.discordId, parsed.extra);
}

async function handle(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  action: "go" | "review" | "send",
  discordId: string,
  extra?: string,
): Promise<Response> {
  if (!(await isEnabled(env, "graduation"))) return json(ephemeral("Graduation is switched off."));
  const userId = callerId(interaction);
  if (!userId) return json(ephemeral("Couldn't tell who clicked that."));
  const [coachRoleId, directorIds] = await Promise.all([getCoachRoleId(env), getDirectorIds(env)]);
  if (!isCoach(interaction.member?.roles, coachRoleId, directorIds, userId)) {
    return json(ephemeral("Graduation is for coaches and directors."));
  }

  // The form has to be the immediate response. It opens on exactly what will
  // be sent, and carries what it was read against.
  if (action === "review") {
    const ready = await graduationToReview(env, discordId);
    if (!ready.ok) return json(ephemeral(ready.reason));
    const form = sendForm(
      graduationCustomId("send", discordId, graduationDigest(ready.record)),
      graduationMessage(ready.record),
    );
    return json(form.ok ? form.modal : ephemeral(form.reason));
  }

  const body = action === "send" ? modalValue(interaction, SEND_FORM_INPUT) : "";
  ctx.waitUntil(
    (async () => {
      let payload: MessagePayload;
      try {
        if (action === "go") {
          const res = await graduate(env, discordId, "cycles", userId);
          payload = {
            content: res.ok
              ? `🎓 Marked <@${discordId}> graduated. Their card is in #${env.CH_COACHES_CONFIRMATION}: **Review & send** tells them.`
              : `❌ ${res.reason}`,
          };
        } else {
          const res = await sendGraduation(env, discordId, body, extra ?? "", userId);
          payload = {
            content: res.ok
              ? `🎓 Sent. <@${discordId}> has the Graduate role, the Club role is off, and they've been told.` +
                (res.note ? `\n⚠️ ${res.note}` : "")
              : `❌ ${res.reason}`,
          };
        }
      } catch (err) {
        payload = { content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}` };
      }
      await editOriginalResponse(env, interaction.application_id, interaction.token, {
        ...payload,
        allowed_mentions: { parse: [] },
      });
    })(),
  );
  return json({
    type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: MessageFlags.EPHEMERAL },
  });
}

