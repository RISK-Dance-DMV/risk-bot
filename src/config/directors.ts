import type { Env } from "../env";
import { isEnabled } from "./flags";

/**
 * The director roster, as explicit Discord IDs.
 *
 * Not a role check: design doc s2 rules out privileged intents, and enumerating a
 * role's members over REST needs GUILD_MEMBERS. "Once all directors have
 * submitted" needs a denominator, so the roster is stated rather than derived.
 * An explicit ID list is also a stricter check than a role, not a looser one -
 * it is never a permission bit standing in for "director".
 *
 *   wrangler kv:key put --binding=KV config:director_ids "111,222,333" --preview false
 */
export async function getDirectorIds(env: Env): Promise<string[]> {
  // With `director_roles` on, the Director role decides: the 15-minute copy of
  // its holders. An empty or missing copy falls back to the typed list, so a
  // failed read never leaves the bot with no directors.
  //
  // Read on every button press, inside Discord's 3-second window, so all three
  // reads run at once and are cached at the edge for a minute. A change to the
  // director list takes up to a minute to apply.
  const [on, fromRole, typed] = await Promise.all([
    isEnabled(env, "director_roles"),
    env.KV.get(ROLE_DIRECTORS_KEY, { cacheTtl: 60 }),
    env.KV.get("config:director_ids", { cacheTtl: 60 }),
  ]);
  const roleIds = on ? idList(fromRole) : [];
  return roleIds.length > 0 ? roleIds : typedList(typed);
}

/** The 15-minute copies of each role's holders (src/config/directorRoles.ts). */
export const ROLE_DIRECTORS_KEY = "config:director_ids.from_role";
export const ROLE_JUDGES_KEY = "config:diamonds_judge_ids.from_role";

/** The typed list as it always read: duplicates and all, so vote counts don't move. */
function typedList(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((id) => id.trim())
    .filter((id) => /^\d+$/.test(id));
}

export function idList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(",").map((id) => id.trim()).filter((id) => /^\d+$/.test(id)))];
}

/**
 * Who may score Diamonds: the Diamonds Director role's holders while
 * `director_roles` is on. Null means no limit beyond being a director, which
 * is how it was before (and what an empty copy falls back to).
 */
export async function getDiamondsJudgeIds(env: Env): Promise<string[] | null> {
  if (!(await isEnabled(env, "director_roles"))) return null;
  const judges = idList(await env.KV.get(ROLE_JUDGES_KEY, { cacheTtl: 60 }));
  return judges.length > 0 ? judges : null;
}

/**
 * Everyone who works on Diamonds: the directors, plus any Diamonds Director
 * who doesn't hold the Director role. They use every Diamonds director tool;
 * only scoring is narrower (getDiamondsJudgeIds).
 */
export async function getDiamondsStaffIds(env: Env): Promise<string[]> {
  const [directors, judges] = await Promise.all([getDirectorIds(env), getDiamondsJudgeIds(env)]);
  return [...new Set([...directors, ...(judges ?? [])])];
}

export function isDirector(directorIds: readonly string[], userId: string | undefined): boolean {
  return !!userId && directorIds.includes(userId);
}

/**
 * Coaches are checked by **role**, not by an enumerated list.
 *
 * The directors are a list because "once all directors have submitted" needs a
 * denominator, and enumerating a role's members over REST would need the
 * GUILD_MEMBERS intent that §2 rules out. Coaches never need a denominator —
 * the only question ever asked is "did a coach click this" — and the answer
 * arrives in the interaction itself, in member.roles. No intent, no list to
 * keep in step with the server.
 *
 *   wrangler kv:key put --binding=KV config:role.coach "123..." --preview false
 */
export async function getCoachRoleId(env: Env): Promise<string | null> {
  const raw = await env.KV.get("config:role.coach");
  const id = (raw ?? "").trim();
  return /^\d+$/.test(id) ? id : null;
}

/** Directors count as coaches. There is nobody a director can't overrule. */
export function isCoach(
  memberRoles: readonly string[] | undefined,
  coachRoleId: string | null,
  directorIds: readonly string[],
  userId: string | undefined,
): boolean {
  if (isDirector(directorIds, userId)) return true;
  return !!coachRoleId && !!memberRoles?.includes(coachRoleId);
}

/**
 * The Discord role for a subunit, used when a passed trainee is placed.
 *
 *   wrangler kv:key put --binding=KV config:role.hearts "123..." --preview false
 */
export async function getSubunitRoleId(env: Env, subunit: string): Promise<string | null> {
  const raw = await env.KV.get(`config:role.${subunit.toLowerCase()}`);
  const id = (raw ?? "").trim();
  return /^\d+$/.test(id) ? id : null;
}

/**
 * A line that mentions every director, for the message that tells them there's
 * something new to look at — a submission, in any of the three flows. Honours
 * `features.quiet_pings`: while that's on, the line says the same thing with
 * nobody pinged.
 */
export async function mentionDirectors(
  env: Env,
  text: string,
): Promise<{ content: string; allowed_mentions: { parse: string[]; users: string[] } }> {
  const [ids, quiet] = await Promise.all([getDirectorIds(env), isEnabled(env, "quiet_pings")]);
  if (quiet || ids.length === 0) return { content: text, allowed_mentions: { parse: [], users: [] } };
  return {
    content: `${ids.map((id) => `<@${id}>`).join(" ")} — ${text}`,
    allowed_mentions: { parse: [], users: ids },
  };
}

/**
 * The Graduate role, in the community server (piece 7). Set with
 *   wrangler kv:key put --binding=KV config:role.graduate "123..." --preview false
 */
export async function getGraduateRoleId(env: Env): Promise<string | null> {
  const raw = await env.KV.get("config:role.graduate");
  return raw && /^\d{5,25}$/.test(raw.trim()) ? raw.trim() : null;
}
