/**
 * Keeping the Directory's subunit column in step with the roles, behind
 * `subunit_sync`:
 *
 *   right away   when the bot itself changes a role (an audition pass, a graduation), it writes the cell
 *   morning      any other difference (a role changed by hand) gets one post in #directors-bot-confirmation
 *                with an Update Directory button; nothing is rewritten in bulk
 */
import { readDirectory, writeDirectory } from "../appsScript";
import { getDirectorIds, getSubunitRoleId, isDirector } from "../config/directors";
import { isEnabled } from "../config/flags";
import { listGuildMembers, postToChannelByName } from "../discord/rest";
import { ButtonStyle, ComponentType } from "../discord/types";
import type { Env } from "../env";
import type { MemberLike } from "../dances/pastDances";
import { linkRows, type DirectoryRow, type Links } from "./clock";
import { SUBUNIT_COLUMN, SUBUNIT_WORD, wantedSubunits, type SubunitWord } from "./subunits";

type Member = MemberLike & { roles?: string[] };
const DIRECTORY_URL_KEY = "config:activity.directory_url";
/** One key per person: the cell last asked about, so a difference is posted once. */
const askedKey = (userId: string) => `activity:subunit-asked:${userId}`;
/** At most this many posts a morning, so a backlog at switch-on doesn't flood the channel. */
const POSTS_PER_RUN = 5;

export async function subunitRoleIds(env: Env): Promise<Record<string, string | null>> {
  const keys = Object.keys(SUBUNIT_WORD);
  const ids = await Promise.all(keys.map((k) => getSubunitRoleId(env, k)));
  return Object.fromEntries(keys.map((k, i) => [k, ids[i] ?? null]));
}

export function heldSubunits(member: Member | undefined, roleIds: Record<string, string | null>): SubunitWord[] {
  const roles = member?.roles ?? [];
  return Object.entries(roleIds)
    .filter(([, id]) => !!id && roles.includes(id))
    .map(([k]) => SUBUNIT_WORD[k]!);
}

export type SyncOutcome = { wrote: true; row: number; name: string; from: string; to: string } | { wrote: false; why: string };

/**
 * Writes one person's subunit cell from their roles now. Used straight after
 * the bot changes a role, and by the Update Directory button.
 */
export async function syncSubunit(env: Env, userId: string): Promise<SyncOutcome> {
  if (!(await isEnabled(env, "subunit_sync"))) return { wrote: false, why: "subunit sync is switched off" };
  const url = (await env.KV.get(DIRECTORY_URL_KEY))?.trim();
  if (!url) return { wrote: false, why: "no Member Directory link" };
  const [dir, members, roleIds] = await Promise.all([
    readDirectory(env, url),
    listGuildMembers(env, env.GUILD_DANCE_ID) as Promise<Member[]>,
    subunitRoleIds(env),
  ]);
  const row = linkRows(dir.rows, members).byUser.get(userId);
  if (!row) return { wrote: false, why: "no linked Directory row" };
  const held = heldSubunits(members.find((m) => m.user?.id === userId), roleIds);
  const want = wantedSubunits(row, held);
  if (want === null) return { wrote: false, why: "the Directory already matches (or the row is one the bot leaves alone)" };
  const res = await writeDirectory(env, url, [{ row: row.row, column: SUBUNIT_COLUMN, value: want, expect: row.subunit, name: row.name }]);
  if (!res.wrote) return { wrote: false, why: `row ${row.row} changed while the bot was writing` };
  return { wrote: true, row: row.row, name: row.name, from: row.subunit, to: want };
}

/** After the bot changes someone's roles: never fails the step it follows. */
export async function syncSubunitQuietly(env: Env, userId: string): Promise<void> {
  try {
    const res = await syncSubunit(env, userId);
    if (!res.wrote) console.log("subunit sync:", userId, res.why);
  } catch (err) {
    console.error("subunit sync failed", userId, err);
  }
}

/** The morning check: one post per person whose roles and cell disagree. Returns how many were posted. */
export async function checkSubunits(env: Env, links: Links, members: Member[]): Promise<number> {
  if (!(await isEnabled(env, "subunit_sync"))) return 0;
  const roleIds = await subunitRoleIds(env);
  let posted = 0;
  for (const [userId, row] of links.byUser) {
    if (posted >= POSTS_PER_RUN) break;
    const want = wantedSubunits(row, heldSubunits(members.find((m) => m.user?.id === userId), roleIds));
    if (want === null) continue;
    const ask = `${row.subunit} → ${want}`;
    if ((await env.KV.get(askedKey(userId))) === ask) continue;
    await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_DIRECTORS_CONFIRMATION, subunitAsk(userId, row, want));
    await env.KV.put(askedKey(userId), ask, { expirationTtl: 180 * 86_400 });
    posted++;
  }
  return posted;
}

export function subunitAsk(userId: string, row: DirectoryRow, want: string) {
  return {
    content: `**Subunit check** · <@${userId}> (Directory row ${row.row}, ${row.name}): their roles say **${want}**, the Directory says **${row.subunit.trim() || "(blank)"}**. Update the Directory to match the roles? If the roles are what's wrong, fix the roles instead and this goes away.`,
    allowed_mentions: { parse: [] as never[] },
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [{ type: ComponentType.BUTTON, style: ButtonStyle.PRIMARY, label: "Update Directory", custom_id: `majors|sub|${userId}` }],
      },
    ],
  };
}

export async function mayUpdate(env: Env, userId: string | undefined): Promise<boolean> {
  return isDirector(await getDirectorIds(env), userId);
}
