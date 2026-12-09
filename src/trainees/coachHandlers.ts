/**
 * `/coach` — what coaches do for trainees, outside running a cycle.
 *
 * Hidden from everyone by default_member_permissions and granted to coaches in
 * Server Settings -> Integrations, but that's only the visible layer: the coach
 * check here is the real one. Coaches are read off the caller's own roles,
 * which arrive in the interaction, so no member list is needed.
 *
 * Also answers `/audition reopen`, the retired name for the same thing.
 */
import { getCoachRoleId, getDirectorIds, isCoach } from "../config/directors";
import { isEnabled, type Flag } from "../config/flags";
import { ephemeral, json } from "../discord/respond";
import { editOriginalResponse, resolveChannelId } from "../discord/rest";
import {
  InteractionResponseType,
  MessageFlags,
  type Interaction,
  type MessagePayload,
} from "../discord/types";
import type { Env } from "../env";
import { currentAudition, reopenAudition } from "./auditionFlow";

/**
 * The feature each subcommand sits behind. A new subcommand has to be added
 * here or it's refused — so none can ship without a switch.
 */
const SUBCOMMAND_FLAGS: Record<string, Flag> = {
  reopen: "auditions",
};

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
  const flag = SUBCOMMAND_FLAGS[sub];
  if (!flag) return json(ephemeral("Unknown /coach subcommand."));
  if (!(await isEnabled(env, flag))) {
    return json(ephemeral("Auditions are switched off."));
  }

  const userId = interaction.member?.user?.id ?? interaction.user?.id;
  if (!userId) return json(ephemeral("Couldn't tell who ran that."));

  const [coachRoleId, directorIds] = await Promise.all([getCoachRoleId(env), getDirectorIds(env)]);
  if (!isCoach(interaction.member?.roles, coachRoleId, directorIds, userId)) {
    return json(ephemeral("That's for coaches and directors."));
  }

  const misplaced = await wrongChannel(env, interaction);
  if (misplaced) return json(ephemeral(misplaced));

  // Reopening DMs the trainee, which can run past Discord's 3 seconds.
  ctx.waitUntil(
    (async () => {
      let payload: MessagePayload;
      try {
        payload = await runSubcommand(env, interaction, sub);
      } catch (err) {
        payload = {
          content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      await editOriginalResponse(env, interaction.application_id, interaction.token, payload);
    })(),
  );

  return json({
    type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: MessageFlags.EPHEMERAL },
  });
}

async function runSubcommand(
  env: Env,
  interaction: Interaction,
  sub: string,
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

  return { content: "Unhandled subcommand." };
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
