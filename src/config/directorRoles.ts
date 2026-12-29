/**
 * Who's a director, by role (code health scan, Dec 22).
 *
 * The Director role in the community server votes on applications and regular
 * auditions; the Diamonds Director role in the dance server scores Diamonds.
 * The two overlap. While `director_roles` is on, every 15 minutes the bot
 * copies each role's holders into KV, and getDirectorIds / getDiamondsJudgeIds
 * read those copies — so a button press never waits on a member list.
 *
 * `/director roles` shows both roles next to the typed list
 * (`config:director_ids`) before anyone switches over, and holds the switch.
 */
import type { Env } from "../env";
import type { Interaction } from "../discord/types";
import { InteractionResponseType, MessageFlags } from "../discord/types";
import { editOriginalResponse, followUp, listGuildMembers } from "../discord/rest";
import { callerId, ephemeral, json } from "../discord/respond";
import { splitContent } from "../discord/split";
import { getDiamondDirectorRoleId } from "../diamonds/config";
import { ROLE_DIRECTORS_KEY, ROLE_JUDGES_KEY, getDirectorIds, idList, isDirector } from "./directors";
import { isEnabled } from "./flags";

interface Member {
  user?: { id: string; username?: string; bot?: boolean };
  nick?: string | null;
  roles?: string[];
}

/** The ids of everyone holding a role, bots left out. Pure. */
export function holdersOf(members: readonly Member[], roleId: string): string[] {
  return members.filter((m) => m.user && !m.user.bot && m.roles?.includes(roleId)).map((m) => m.user!.id).sort();
}

/** Who holds each role right now, read live. A side that can't be read is null. */
async function readHolders(env: Env, judgeRoleOverride?: string): Promise<{ directors: string[] | null; judges: string[] | null; judgeRoleId: string | null; errors: string[] }> {
  // A role just picked is used as given: KV can lag behind its own write.
  const judgeRoleId = judgeRoleOverride ?? (await getDiamondDirectorRoleId(env));
  const errors: string[] = [];
  const read = async (guildId: string, roleId: string | null | undefined, label: string) => {
    if (!roleId) return null;
    try {
      return holdersOf((await listGuildMembers(env, guildId)) as Member[], roleId);
    } catch (err) {
      errors.push(`Couldn't read the ${label} role's holders: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };
  const [directors, judges] = await Promise.all([
    read(env.GUILD_COMMUNITY_ID, env.ROLE_DIRECTOR_ID?.trim(), "Director"),
    read(env.GUILD_DANCE_ID, judgeRoleId, "Diamonds Director"),
  ]);
  return { directors, judges, judgeRoleId, errors };
}

/**
 * The 15-minute copy. Does nothing while `director_roles` is off. A role that
 * can't be read, or has nobody in it, leaves the last copy alone, so a bad
 * read never empties the director list.
 */
export async function syncDirectorRoles(env: Env): Promise<{ directors?: number; judges?: number; errors: string[] }> {
  if (!(await isEnabled(env, "director_roles"))) return { errors: [] };
  const { directors, judges, errors } = await readHolders(env);
  const out: { directors?: number; judges?: number; errors: string[] } = { errors };
  const keep = async (key: string, ids: string[] | null) => {
    if (!ids || ids.length === 0) return undefined;
    const value = ids.join(",");
    if ((await env.KV.get(key)) !== value) await env.KV.put(key, value);
    return ids.length;
  };
  const d = await keep(ROLE_DIRECTORS_KEY, directors);
  const j = await keep(ROLE_JUDGES_KEY, judges);
  if (d !== undefined) out.directors = d;
  if (j !== undefined) out.judges = j;
  return out;
}

/** The side-by-side readout. Pure. */
export function rolesReadout(input: {
  on: boolean;
  typed: readonly string[];
  directors: readonly string[] | null;
  judges: readonly string[] | null;
  directorRoleId: string | null;
  judgeRoleId: string | null;
  errors: readonly string[];
}): string {
  const who = (ids: readonly string[]) => (ids.length ? ids.map((id) => `<@${id}>`).join(", ") : "nobody");
  const lines = [
    input.on
      ? "**Who's a director** — ✅ switched on: the Director role decides who's a director, and only the Diamonds Director role scores Diamonds."
      : "**Who's a director** — switched off: the bot still uses its typed director list for directors and lets any director score.",
    "",
    `**Typed list today** (${input.typed.length}): ${who(input.typed)}`,
  ];
  if (!input.directorRoleId) lines.push("⚠️ The Director role isn't set (`ROLE_DIRECTOR_ID` in wrangler.toml).");
  else if (input.directors) {
    lines.push(`**Director role** (community server, ${input.directors.length}): ${who(input.directors)}`);
    const missing = input.typed.filter((id) => !input.directors!.includes(id));
    const added = input.directors.filter((id) => !input.typed.includes(id));
    if (missing.length === 0 && added.length === 0) lines.push("✅ Same people as the typed list.");
    if (missing.length) lines.push(`⚠️ On the list but **without** the Director role — they'd stop being directors: ${who(missing)}`);
    if (added.length) lines.push(`⚠️ Have the Director role but **not** on the list — they'd become directors and their votes would be waited for: ${who(added)}`);
  }
  if (!input.judgeRoleId) {
    lines.push("", "⚠️ The Diamonds Director role isn't set. Set it with `diamonds_director_role:` here before switching on.");
  } else if (input.judges) {
    lines.push("", `**Diamonds Director role** (<@&${input.judgeRoleId}>, dance server, ${input.judges.length}): ${who(input.judges)}`);
    const base = input.directors ?? input.typed;
    const notDirectors = input.judges.filter((id) => !base.includes(id));
    const nonJudges = base.filter((id) => !input.judges!.includes(id));
    if (nonJudges.length) lines.push(`Directors who **won't** score Diamonds (they keep every other Diamonds tool): ${who(nonJudges)}`);
    if (notDirectors.length) lines.push(`Diamonds Directors who aren't directors: they'll score and use the Diamonds tools, nothing else: ${who(notDirectors)}`);
  }
  for (const e of input.errors) lines.push(`⚠️ ${e}`);
  lines.push(
    "",
    "Scores already given stay counted when this is switched on, so no audition in progress gets stuck. The roles are copied every 15 minutes; switching off goes back to the typed list.",
  );
  return lines.join("\n");
}

/** `/director roles [diamonds_director_role] [switched_on]`. */
export async function handleDirectorRoles(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  options: { name: string; value?: unknown }[],
): Promise<Response> {
  if (!isDirector(await getDirectorIds(env), callerId(interaction))) return json(ephemeral("`/director` is for directors."));
  const get = (name: string) => options.find((o) => o.name === name)?.value;
  const role = String(get("diamonds_director_role") ?? "").trim();
  const switched = get("switched_on");
  const threads = get("leader_threads");
  const stages = get("stage_posts");
  // edit_dance (deposit_edit before Edit dance grew past the deposit): the same switch.
  const deposits = get("edit_dance") ?? get("deposit_edit");
  const adding = get("add_to_lineup");
  const early = get("early_reminder");
  const schedule = get("schedule_posts");
  ctx.waitUntil(
    (async () => {
      let text: string;
      try {
        if (/^\d{5,25}$/.test(role)) await env.KV.put("config:role.diamonds_director", role);
        const picked = /^\d{5,25}$/.test(role) ? role : undefined;
        const { directors, judges: judgeIds, judgeRoleId: judgeRole, errors } = await readHolders(env, picked);
        let on = await isEnabled(env, "director_roles");
        const notes: string[] = [];
        if (switched === true) {
          if (!directors?.length || !judgeIds?.length) {
            notes.push("❌ Not switched on: both roles need to be set and readable, with somebody in each.");
          } else {
            await env.KV.put(ROLE_DIRECTORS_KEY, directors.join(","));
            await env.KV.put(ROLE_JUDGES_KEY, judgeIds.join(","));
            await env.KV.put("config:features.director_roles", "true");
            on = true;
            notes.push("✅ Switched on. It can take a minute to reach every button.");
          }
        } else if (switched === false) {
          await env.KV.put("config:features.director_roles", "false");
          on = false;
          notes.push("Switched off: back to the typed list. It can take a minute to reach every button.");
        }
        if (threads === true || threads === false) {
          await env.KV.put("config:features.dance_thread_directors", threads ? "true" : "false");
          notes.push(threads ? "✅ Directors will be added to each new dance's leader thread." : "Directors won't be added to new leader threads.");
        }
        if (stages === true || stages === false) {
          await env.KV.put("config:features.dance_stage_posts", stages ? "true" : "false");
          notes.push(stages ? "✅ Each stage change will be posted in the dance's leader thread." : "Stage changes won't be posted in leader threads.");
        }
        if (deposits === true || deposits === false) {
          await env.KV.put("config:features.dance_deposit_edit", deposits ? "true" : "false");
          // Redrawn now, so the button shows (or goes) without waiting for the next sign-up.
          const { listDances, refreshDance } = await import("../dances/danceFlow");
          for (const d of await listDances(env)) if (d.stage === "signups") await refreshDance(env, d, { depositEditOn: deposits });
          notes.push(deposits ? "✅ Edit dance now shows on each posted dance's sign-up panel. It can take a minute to answer." : "Edit dance is gone from dance panels.");
        }
        if (adding === true || adding === false) {
          await env.KV.put("config:features.dance_pick_add", adding ? "true" : "false");
          notes.push(adding ? "✅ Pick dancers can now add someone who didn't sign up." : "Pick dancers lists only people who signed up, reacted or were picked.");
        }
        if (early === true || early === false) {
          await env.KV.put("config:features.dance_early_reminder", early ? "true" : "false");
          notes.push(early ? "✅ Dancers with something left get an extra reminder 3 days before the sign-up deadline." : "Only the day-before reminder goes out now.");
        }
        if (schedule === true || schedule === false) {
          await env.KV.put("config:features.dance_schedule_posts", schedule ? "true" : "false");
          notes.push(schedule ? "✅ Rehearsal changes in the booking sheet will be posted in the dance channel each morning." : "Rehearsal changes won't be posted in dance channels. Leaders tell their dancers.");
        }
        // The values just written, since a read-back can be up to a minute stale.
        const threadsOn = typeof threads === "boolean" ? threads : await isEnabled(env, "dance_thread_directors");
        const stagesOn = typeof stages === "boolean" ? stages : await isEnabled(env, "dance_stage_posts");
        const depositsOn = typeof deposits === "boolean" ? deposits : await isEnabled(env, "dance_deposit_edit");
        const addingOn = typeof adding === "boolean" ? adding : await isEnabled(env, "dance_pick_add");
        const earlyOn = typeof early === "boolean" ? early : await isEnabled(env, "dance_early_reminder");
        const scheduleOn = typeof schedule === "boolean" ? schedule : await isEnabled(env, "dance_schedule_posts");
        text = [
          ...notes,
          ...(notes.length ? [""] : []),
          rolesReadout({
            on,
            typed: idList(await env.KV.get("config:director_ids")),
            directors,
            judges: judgeIds,
            directorRoleId: env.ROLE_DIRECTOR_ID?.trim() || null,
            judgeRoleId: judgeRole,
            errors,
          }),
          "",
          threadsOn
            ? "**Leader threads:** ✅ every director is added to each new dance's private leader thread, without a ping (not test dances or Diamonds sets)."
            : "**Leader threads:** directors aren't added to new leader threads. Switch on with `leader_threads: True`.",
          stagesOn
            ? "**Stage posts:** ✅ when a dance's card moves to another stage, the new stage and next step are posted in its leader thread, without a ping."
            : "**Stage posts:** off. Switch on with `stage_posts: True` to post each stage change in the leader thread.",
          depositsOn
            ? "**Edit dance:** ✅ a posted dance's leaders and directors can change its details from the sign-up panel or `/dance edit`, until the lineup channel is made."
            : "**Edit dance:** off. Switch on with `edit_dance: True` to let leaders change a posted dance's details from its sign-up panel.",
          addingOn
            ? "**Add to lineup:** ✅ Pick dancers can add someone who didn't sign up. They're signed up and tagged in the sign-up thread to finish."
            : "**Add to lineup:** off. Switch on with `add_to_lineup: True` to let Pick dancers add someone who didn't sign up.",
          earlyOn
            ? "**Early reminder:** ✅ besides the day-before reminder, anyone with when2dance or the deposit left is tagged in the sign-up thread 3 days before the deadline (not on a dance up less than 2 days)."
            : "**Early reminder:** off. Switch on with `early_reminder: True` to also remind dancers 3 days before the sign-up deadline.",
          scheduleOn
            ? "**Schedule posts:** ✅ each morning, rehearsals added, moved or cancelled in the booking sheet are posted in the dance channel, tagging the cast."
            : "**Schedule posts:** off. Leaders tell their dancers about rehearsal changes. Switch on with `schedule_posts: True` to post them each morning.",
        ].join("\n");
      } catch (err) {
        text = `That didn't go through: ${err instanceof Error ? err.message : String(err)}`;
      }
      const [first, ...rest] = splitContent(text);
      await editOriginalResponse(env, interaction.application_id, interaction.token, { content: first ?? "", allowed_mentions: { parse: [] } });
      for (const part of rest) await followUp(env, interaction.application_id, interaction.token, { content: part, flags: MessageFlags.EPHEMERAL, allowed_mentions: { parse: [] } });
    })().catch((err) => console.error("director roles failed", err)),
  );
  return json({ type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE, data: { flags: MessageFlags.EPHEMERAL } });
}
