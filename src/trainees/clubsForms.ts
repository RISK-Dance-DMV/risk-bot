/**
 * Clubs auditions as buttons and forms (flag `clubs_forms`): the trainee's
 * three steps without typing a command.
 *
 *   Propose my audition   on the "Auditions are open" post, and on "pick another song"
 *   Submit my video       on the "song approved" DM, the due-soon DM, the day-before-training post
 *   Ask for more time     on the "song approved" and due-soon DMs
 *
 * Each opens a form; submitting it does exactly what `/clubs propose`,
 * `/clubs submit` and `/clubs extend` do (those keep working). Buttons work
 * wherever the message is, so there's no "use this in #trainee-bot".
 */
import { isEnabled } from "../config/flags";
import { ephemeral, formField, json } from "../discord/respond";
import { editOriginalResponse } from "../discord/rest";
import { ComponentType, InteractionResponseType, MessageFlags, TextInputStyle, type Interaction, type MessagePayload } from "../discord/types";
import type { Env } from "../env";
import { proposeAudition, requestExtension, submitAudition, type FlowResult } from "./auditionFlow";
import { clubsFormId, EXTEND_MAX_DAYS, F, parseClubsFormId, type ClubsFormAction } from "./clubsButtons";

export { clubsButtons } from "./clubsButtons";

function label(id: string, text: string, component: Record<string, unknown>, description?: string) {
  return { type: ComponentType.LABEL, label: text, ...(description ? { description } : {}), component: { custom_id: id, ...component } };
}

function box(max: number, opts: { required?: boolean; placeholder?: string; paragraph?: boolean } = {}) {
  return {
    type: ComponentType.TEXT_INPUT,
    style: opts.paragraph ? TextInputStyle.PARAGRAPH : TextInputStyle.SHORT,
    required: opts.required ?? true,
    max_length: max,
    ...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
  };
}

export function proposeModal(): unknown {
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: clubsFormId("propose-save"),
      title: "Propose my audition",
      components: [
        label(F.subunit, "Auditioning for", {
          type: ComponentType.RADIO_GROUP,
          required: true,
          options: [
            { label: "Hearts", value: "Hearts" },
            { label: "Spades", value: "Spades" },
          ],
        }),
        label(F.song, "Song and artist", box(200, { placeholder: "Genie, SNSD" })),
        label(F.link, "Link to the song or the choreography", box(400, { placeholder: "https://…" })),
        label(F.part, "Which part (optional)", box(100, { required: false, placeholder: "1:12 to 1:45" })),
      ],
    },
  };
}

export function submitModal(): unknown {
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: clubsFormId("submit-save"),
      title: "Submit my video",
      components: [label(F.video, "Link to your video", box(400, { placeholder: "Drive, YouTube, anything" }), "Check that anyone with the link can open it.")],
    },
  };
}

export function extendModal(): unknown {
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: clubsFormId("extend-save"),
      title: "Ask for more time",
      components: [
        label(F.days, `How many more days? (1 to ${EXTEND_MAX_DAYS})`, box(2, { placeholder: "3" })),
        label(F.reason, "What's happened?", box(1000, { paragraph: true }), "A coach reads this before answering."),
      ],
    },
  };
}

const said = (result: FlowResult, done: string): MessagePayload => ({
  content: result.ok ? (result.warning ? `${done}\n⚠️ ${result.warning}` : done) : `❌ ${result.reason}`,
});

function callerOf(interaction: Interaction): { id: string; name: string } | null {
  const user = interaction.member?.user ?? interaction.user;
  if (!user) return null;
  return { id: user.id, name: interaction.member?.nick ?? user.global_name ?? user.username ?? "" };
}

export function routeClubsForm(env: Env, interaction: Interaction, ctx: ExecutionContext): Promise<Response> | null {
  const action = parseClubsFormId(interaction.data?.custom_id ?? "");
  if (!action) return null;
  return handleClubsForm(env, interaction, ctx, action);
}

async function handleClubsForm(env: Env, interaction: Interaction, ctx: ExecutionContext, action: ClubsFormAction): Promise<Response> {
  const [auditionsOn, formsOn] = await Promise.all([isEnabled(env, "auditions"), isEnabled(env, "clubs_forms")]);
  if (!auditionsOn) return json(ephemeral("Auditions are switched off."));
  if (!formsOn) return json(ephemeral("These buttons are switched off for now. Ask a coach what to do instead."));
  const who = callerOf(interaction);
  if (!who) return json(ephemeral("Something went wrong on our side. Try again in a minute."));

  if (action === "propose") return json(proposeModal());
  if (action === "submit") return json(submitModal());
  if (action === "extend") return json(extendModal());

  const value = (id: string) => (formField(interaction, id).value ?? "").trim();

  // Checked before the slow part, so a typo is answered straight away.
  let days = 0;
  if (action === "extend-save") {
    const raw = value(F.days);
    days = /^\d{1,2}$/.test(raw) ? Number(raw) : 0;
    if (days < 1 || days > EXTEND_MAX_DAYS) {
      return json(ephemeral(`How many more days? Type a number from 1 to ${EXTEND_MAX_DAYS}, then press **Ask for more time** again.`));
    }
  }

  // Posting a card and DMing take longer than Discord's 3 seconds.
  ctx.waitUntil(
    (async () => {
      let payload: MessagePayload;
      try {
        if (action === "propose-save") {
          const result = await proposeAudition(env, who.id, {
            targetSubunit: value(F.subunit),
            song: value(F.song),
            songLink: value(F.link),
            timestamp: value(F.part),
            displayName: who.name,
          });
          payload = said(result, "🎵 **Proposed.** A coach will take a look and you'll get a DM either way.");
        } else if (action === "submit-save") {
          const result = await submitAudition(env, who.id, value(F.video));
          payload = said(result, "📼 **Submitted.** It's with the reviewers now. You'll get a DM with the result.");
        } else {
          const result = await requestExtension(env, who.id, days, value(F.reason));
          payload = said(result, "⏳ **Asked.** A coach will answer and you'll get a DM.");
        }
      } catch (err) {
        console.error("clubs form failed", action, err);
        payload = { content: "Something went wrong on our side and nothing was saved. Try again in a minute, or tell a coach." };
      }
      await editOriginalResponse(env, interaction.application_id, interaction.token, payload);
    })(),
  );
  return json({ type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE, data: { flags: MessageFlags.EPHEMERAL } });
}
