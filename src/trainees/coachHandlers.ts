/**
 * `/coach` — what coaches do for trainees, outside running a cycle.
 *
 * Hidden from everyone by default_member_permissions and granted to coaches in
 * Server Settings -> Integrations, but that's only the visible layer: the coach
 * check here is the real one. Coaches are read off the caller's own roles,
 * which arrive in the interaction, so no member list is needed.
 *
 * Also answers `/audition reopen`, the retired name for the same thing.
 *
 *   reopen   a trainee's audition that closed as missed      (auditions)
 *   list     the trainee list                                (trainee_list)
 *   add      someone with the Club role, straight away       (trainee_list)
 *   edit     a trainee's counts, start date or status        (trainee_list)
 *   setup    directors' switches for the trainee side          (always on)
 */
import { withRetry } from "../auditions/send";
import { getCoachRoleId, getDirectorIds, isCoach } from "../config/directors";
import { isEnabled, type Flag } from "../config/flags";
import { ephemeral, json } from "../discord/respond";
import { editOriginalResponse, followUp, resolveChannelId } from "../discord/rest";
import { splitPayload } from "../discord/split";
import {
  InteractionResponseType,
  MessageFlags,
  type Interaction,
  type MessagePayload,
} from "../discord/types";
import type { Env } from "../env";
import { currentAudition, reopenAudition } from "./auditionFlow";
import { rosterText, traineeLine, type MemberLike } from "./roster";
import { addTrainee, editTrainee, getTrainee, listTrainees, patchTrainee } from "./rosterFlow";
import { postGraduationCard } from "./graduationFlow";

/**
 * The feature each subcommand sits behind. A new subcommand has to be added
 * here or it's refused — so none can ship without a switch.
 */
const SUBCOMMAND_FLAGS: Record<string, Flag> = {
  reopen: "auditions",
  list: "trainee_list",
  add: "trainee_list",
  edit: "trainee_list",
};

const SWITCHED_OFF: Record<Flag, string> = {
  auditions: "Auditions are switched off.",
  trainee_list: "The trainee list is switched off.",
} as Record<Flag, string>;

function subcommandName(interaction: Interaction): string {
  const first = (interaction.data?.options ?? [])[0] as { name?: string } | undefined;
  return first?.name ?? "";
}

function option(interaction: Interaction, name: string): string {
  const first = (interaction.data?.options ?? [])[0] as
    | { options?: { name?: string; value?: unknown }[] }
    | undefined;
  const found = (first?.options ?? []).find((o) => o.name === name);
  return found?.value === undefined ? "" : String(found.value);
}

/**
 * Where coaches may run it: their own channel, or #trainee-bot, where
 * `/audition reopen` used to have to be run. Replies are only ever seen by the
 * coach, so either is safe.
 */
async function wrongChannel(env: Env, interaction: Interaction): Promise<string | null> {
  const names = [env.CH_COACHES_CONFIRMATION, env.CH_TRAINEE_BOT];
  const allowed: string[] = [];
  for (const name of names) {
    try {
      allowed.push(await resolveChannelId(env, env.GUILD_DANCE_ID, name));
    } catch {
      // One missing channel shouldn't lock coaches out of the other.
    }
  }
  if (allowed.length === 0) return `Couldn't find #${names.join(" or #")}.`;
  return interaction.channel_id && allowed.includes(interaction.channel_id)
    ? null
    : `Use this in #${env.CH_COACHES_CONFIRMATION} or #${env.CH_TRAINEE_BOT}.`;
}

export async function handleCoachCommand(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
): Promise<Response> {
  // Each subcommand belongs to a feature, and a switched-off feature says so
  // before anything else — the order /audition reopen always answered in.
  const sub = subcommandName(interaction);
  // setup is the switch itself, so no switch sits in front of it.
  if (sub === "setup") return json(ephemeral(await coachSetup(env, interaction)));
  const flag = SUBCOMMAND_FLAGS[sub];
  if (!flag) return json(ephemeral("Unknown /coach subcommand."));
  if (!(await isEnabled(env, flag))) {
    return json(ephemeral(SWITCHED_OFF[flag] ?? "That's switched off."));
  }

  const userId = interaction.member?.user?.id ?? interaction.user?.id;
  if (!userId) return json(ephemeral("Couldn't tell who ran that."));

  const [coachRoleId, directorIds] = await Promise.all([getCoachRoleId(env), getDirectorIds(env)]);
  if (!isCoach(interaction.member?.roles, coachRoleId, directorIds, userId)) {
    return json(ephemeral("That's for coaches and directors."));
  }

  const misplaced = await wrongChannel(env, interaction);
  if (misplaced) return json(ephemeral(misplaced));

  // Reopening DMs the trainee and the list reads every record, either of
  // which can run past Discord's 3 seconds.
  ctx.waitUntil(
    (async () => {
      let payload: MessagePayload;
      try {
        payload = await runSubcommand(env, interaction, sub, userId);
      } catch (err) {
        payload = {
          content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      // A long list is several messages: the reply, then follow-ups, all
      // seen only by the coach. Mentions are names here, never pings.
      const [first, ...rest] = splitPayload({ ...payload, allowed_mentions: { parse: [] } });
      await editOriginalResponse(env, interaction.application_id, interaction.token, first!);
      for (const part of rest) {
        await followUp(env, interaction.application_id, interaction.token, {
          ...part,
          flags: MessageFlags.EPHEMERAL,
        });
      }
    })(),
  );

  return json({
    type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: MessageFlags.EPHEMERAL },
  });
}

/**
 * `/coach setup`: directors' switches for the trainee side. Today only the
 * Clubs audition buttons and forms (flag `clubs_forms`).
 */
async function coachSetup(env: Env, interaction: Interaction): Promise<string> {
  const userId = interaction.member?.user?.id ?? interaction.user?.id;
  if (!userId || !(await getDirectorIds(env)).includes(userId)) {
    return "Only directors can change the trainee settings.";
  }
  const given = option(interaction, "forms_switched_on");
  let formsOn: boolean;
  if (given !== "") {
    formsOn = given === "true";
    await env.KV.put("config:features.clubs_forms", formsOn ? "true" : "false");
  } else {
    formsOn = await isEnabled(env, "clubs_forms");
  }
  return [
    given !== "" ? "Saved. A change takes up to a minute to reach everyone." : "Trainee settings:",
    formsOn
      ? "✅ Clubs audition buttons and forms are **on**. New audition posts and DMs carry Propose, Submit and Ask for more time buttons."
      : "⬜ Clubs audition buttons and forms are **off**. Trainees use `/clubs` in #trainee-bot.",
  ].join("\n");
}

async function runSubcommand(
  env: Env,
  interaction: Interaction,
  sub: string,
  coachId: string,
): Promise<MessagePayload> {
  if (sub === "reopen") {
    const trainee = option(interaction, "trainee");
    const audition = await currentAudition(env, trainee);
    if (!audition) return { content: `❌ <@${trainee}> has no audition on file.` };
    const result = await reopenAudition(env, audition.auditionId);
    return {
      content: result.ok
        ? result.warning
          ? `Reopened <@${trainee}>'s audition and let them know.\n⚠️ ${result.warning}`
          : `Reopened <@${trainee}>'s audition and let them know.`
        : `❌ ${result.reason}`,
    };
  }

  if (sub === "list") {
    return { content: rosterText(await listTrainees(env)) };
  }

  if (sub === "add") {
    const result = await addTrainee(env, resolvedMember(interaction, option(interaction, "trainee")), coachId);
    return {
      content: result.ok
        ? `➕ Added to the trainee list:\n${traineeLine(result.record)}\n` +
          "Change their start date or past cycles with `/coach edit`."
        : `❌ ${result.reason}`,
    };
  }

  if (sub === "edit") {
    const count = (name: string) => {
      const raw = option(interaction, name);
      return raw === "" ? undefined : Number(raw);
    };
    const text = (name: string) => option(interaction, name) || undefined;
    const graduation = await isEnabled(env, "graduation");
    const before = await getTrainee(env, option(interaction, "trainee"));
    // Graduates don't come back to training.
    if (graduation && before?.status === "graduated" && text("status") === "active") {
      return { content: `❌ <@${before.discordId}> has graduated, and graduates don't go back to training.` };
    }
    const result = await editTrainee(
      env,
      option(interaction, "trainee"),
      {
        cyclesCompleted: count("completed"),
        cyclesSkipped: count("skipped"),
        excusedSkips: count("excused"),
        startedOn: text("started"),
        status: text("status"),
      },
      coachId,
      new Date(),
      { stampGraduation: graduation },
    );
    if (!result.ok) return { content: `❌ ${result.reason}` };
    // Graduated by a coach — or set to graduated again, for someone graduated
    // before cards existed: the card that tells them, once read.
    if (graduation && result.record.status === "graduated" && !result.record.graduationCardMessageId) {
      const id = result.record.discordId;
      if (!result.record.graduatedOn) await withRetry(() => patchTrainee(env, id, { graduatedOn: new Date().toISOString() }));
      await postGraduationCard(env, id);
      return {
        content:
          `✏️ Updated (graduated):\n${traineeLine(result.record)}\n` +
          `🎓 Their graduation card is in #${env.CH_COACHES_CONFIRMATION}: **Review & send** changes their roles and tells them.`,
      };
    }
    return { content: `✏️ Updated (${result.record.status}):\n${traineeLine(result.record)}` };
  }

  return { content: "Unhandled subcommand." };
}

/**
 * The member a USER option pointed at, as Discord sent it with the command —
 * their roles right now, without reading the member list.
 */
function resolvedMember(interaction: Interaction, id: string): MemberLike {
  const resolved = interaction.data?.resolved;
  const user = resolved?.users?.[id] ?? { id };
  const member = resolved?.members?.[id];
  return { user, nick: member?.nick, roles: member?.roles ?? [], joined_at: member?.joined_at };
}

/**
 * Which handler a trainee-program command goes to, or null if it isn't one.
 *
 * `/audition` is the retired name, answered until everyone's Discord has
 * dropped it: its `reopen` moved to /coach, the rest to /clubs.
 */
export function traineeCommandFor(
  name: string | undefined,
  sub: string | undefined,
): "clubs" | "coach" | null {
  if (name === "clubs") return "clubs";
  if (name === "coach") return "coach";
  if (name === "audition") return sub === "reopen" ? "coach" : "clubs";
  return null;
}
