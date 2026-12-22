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
import { currentAudition, proposeAudition, requestExtension, submitAudition, type FlowResult } from "./auditionFlow";
import { auditionState, isUnresolved } from "./audition";
import { getCoachRoleId, getDirectorIds, getSubunitRoleId, isCoach } from "../config/directors";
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

/**
 * Who may propose a Clubs audition: trainees (the Club role), or a coach or
 * director trying it out. Used by the Propose button and `/clubs propose`, so
 * the two always agree. In a DM there are no roles to read, and the DM only
 * ever went to a trainee, so it's allowed. With no Club role set up, nobody is
 * refused (the check can't be made).
 */
export async function proposeRefusal(env: Env, interaction: Interaction, userId: string): Promise<string | null> {
  if (!interaction.member) return null;
  const [clubRole, coachRole, directorIds] = await Promise.all([getSubunitRoleId(env, "Clubs"), getCoachRoleId(env), getDirectorIds(env)]);
  const roles = interaction.member.roles ?? [];
  if (clubRole && !roles.includes(clubRole) && !isCoach(roles, coachRole, directorIds, userId)) {
    return "Only trainees (the Club role) can propose a Clubs audition.";
  }
  return null;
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
  if (!formsOn) return json(ephemeral(`These buttons are switched off for now. Use \`/clubs\` in #${env.CH_TRAINEE_BOT} instead.`));
  const who = callerOf(interaction);
  if (!who) return json(ephemeral("Something went wrong on our side. Try again in a minute."));

  // Checked on the press, so nobody fills in a whole form only to be refused.
  if (action === "propose" || action === "propose-save") {
    // The Propose button sits on a public post; only trainees may use it (or a
    // coach or director trying it out). In a DM it was sent to a trainee.
    const refused = await proposeRefusal(env, interaction, who.id);
    if (refused) return json(ephemeral(refused));
  }
  if (action === "propose" || action === "submit" || action === "extend") {
    const current = await currentAudition(env, who.id);
    const state = current ? auditionState(current) : null;
    if (action === "propose" && current && isUnresolved(current)) {
      return json(ephemeral(state === "proposed" ? "You already have a proposal waiting on a coach. They'll get back to you." : state === "approved" ? "Your song is already approved. Press **Submit my video** when it's ready." : "Your audition is submitted and waiting on a result."));
    }
    if (action !== "propose" && (!current || !isUnresolved(current) || state === "proposed")) {
      return json(ephemeral(!current || !isUnresolved(current) ? "You don't have an audition open. Propose one first." : "Your song hasn't been approved yet. Hold off until a coach answers."));
    }
    return json(action === "propose" ? proposeModal() : action === "submit" ? submitModal() : extendModal());
  }

  const value = (id: string) => (formField(interaction, id).value ?? "").trim();

  // Checked before the slow part, so a typo is answered straight away.
  let days = 0;
  if (action === "extend-save") {
    // "3", "3 days" and "about 3" all mean 3.
    const raw = value(F.days).match(/\d{1,2}/)?.[0] ?? "";
    days = raw ? Number(raw) : 0;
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
        payload = { content: "Something went wrong on our side, so this may not have gone through. Check with a coach before trying again." };
      }
      await editOriginalResponse(env, interaction.application_id, interaction.token, payload);
    })(),
  );
  return json({ type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE, data: { flags: MessageFlags.EPHEMERAL } });
}
