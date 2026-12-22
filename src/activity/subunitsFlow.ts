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

export type SyncOutcome = { wrote: true; row: number; name: string; from: string; to: string } | { wrote: false; why: string; now?: string };

/** Someone whose roles the bot itself changed: the next morning writes their cell without asking. */
const DUE_PREFIX = "activity:subunit-due:";
type Due = { graduated?: boolean; at: string };

/**
 * Called by the audition and graduation sends after the bot changes a role.
 * One KV write and nothing else, so the send is never slowed or failed: the
 * sheet is written by the next morning's check.
 */
export async function markSubunitDue(env: Env, userId: string, graduated = false): Promise<void> {
  try {
    if (!(await isEnabled(env, "subunit_sync"))) return;
    const prev = await env.KV.get<Due>(DUE_PREFIX + userId, "json");
    await env.KV.put(DUE_PREFIX + userId, JSON.stringify({ graduated: graduated || !!prev?.graduated, at: new Date().toISOString() } satisfies Due), { expirationTtl: 30 * 86_400 });
  } catch (err) {
    console.error("subunit due mark failed", userId, err);
  }
}

/** Only rows whose Discord cell names the person: a row the bot merely guessed by name isn't written. */
function linkedRow(links: Links, userId: string): DirectoryRow | undefined {
  const row = links.byUser.get(userId);
  return row && row.discord.trim() ? row : undefined;
}

async function writeCell(env: Env, url: string, row: DirectoryRow, want: string): Promise<SyncOutcome> {
  const res = await writeDirectory(env, url, [{ row: row.row, column: SUBUNIT_COLUMN, value: want, expect: row.subunit, name: row.name }]);
  if (!res.wrote) return { wrote: false, why: `row ${row.row} changed since the bot read it, or the sheet's Apps Script is older than this (paste the new Code.gs)` };
  return { wrote: true, row: row.row, name: row.name, from: row.subunit, to: want };
}

/**
 * The Update Directory button: writes the cell from the roles now, but only if
 * that's still what the post showed (`shown`); otherwise says what changed.
 */
export async function syncSubunit(env: Env, userId: string, shown?: string): Promise<SyncOutcome> {
  if (!(await isEnabled(env, "subunit_sync"))) return { wrote: false, why: "subunit sync is switched off" };
  const url = (await env.KV.get(DIRECTORY_URL_KEY))?.trim();
  if (!url) return { wrote: false, why: "no Member Directory link" };
  const [dir, members, roleIds, due] = await Promise.all([
    readDirectory(env, url),
    listGuildMembers(env, env.GUILD_DANCE_ID) as Promise<Member[]>,
    subunitRoleIds(env),
    env.KV.get<Due>(DUE_PREFIX + userId, "json"),
  ]);
  const row = linkedRow(linkRows(dir.rows, members), userId);
  if (!row) return { wrote: false, why: "their Directory row's Discord cell doesn't name them" };
  const want = wantedSubunits(row, heldSubunits(members.find((m) => m.user?.id === userId), roleIds), !!due?.graduated);
  if (want === null) return { wrote: false, why: "the Directory already matches (or the row is one the bot leaves alone)" };
  if (shown !== undefined && `${row.subunit} → ${want}` !== shown) return { wrote: false, now: `${row.subunit} → ${want}`, why: `something moved since this was posted: now it would be **${row.subunit.trim() || "(blank)"}** → **${want}**. Press again to write that` };
  const out = await writeCell(env, url, row, want);
  if (out.wrote) await env.KV.delete(DUE_PREFIX + userId);
  return out;
}

export async function askedFor(env: Env, userId: string): Promise<string | null> {
  return env.KV.get(askedKey(userId));
}
export async function setAsked(env: Env, userId: string, ask: string): Promise<void> {
  await env.KV.put(askedKey(userId), ask, { expirationTtl: 180 * 86_400 });
}

/**
 * The morning check. People whose roles the bot changed are written straight
 * away; any other difference gets one post each (at most 5 a morning).
 */
export async function checkSubunits(env: Env, url: string, links: Links, members: Member[]): Promise<{ wrote: number; posted: number }> {
  const out = { wrote: 0, posted: 0 };
  if (!(await isEnabled(env, "subunit_sync"))) return out;
  const roleIds = await subunitRoleIds(env);
  const byId = new Map(members.map((m) => [m.user?.id, m]));
  const dueIds = new Set<string>();
  for (let cursor: string | undefined; ; ) {
    const page = await env.KV.list({ prefix: DUE_PREFIX, cursor });
    for (const k of page.keys) dueIds.add(k.name.slice(DUE_PREFIX.length));
    if (page.list_complete) break;
    cursor = (page as { cursor?: string }).cursor;
  }
  for (const userId of dueIds) {
    const row = linkedRow(links, userId);
    const due = await env.KV.get<Due>(DUE_PREFIX + userId, "json");
    const want = row && wantedSubunits(row, heldSubunits(byId.get(userId), roleIds), !!due?.graduated);
    if (!row || want == null) {
      // Nothing to write (already matches, or a row the bot leaves alone): done.
      if (row || !links.byUser.has(userId)) await env.KV.delete(DUE_PREFIX + userId);
      continue;
    }
    const res = await writeCell(env, url, row, want);
    if (res.wrote) {
      out.wrote++;
      await env.KV.delete(DUE_PREFIX + userId);
    }
  }
  for (const [userId, row] of links.byUser) {
    if (out.posted >= POSTS_PER_RUN) break;
    if (dueIds.has(userId) || !row.discord.trim()) continue;
    const want = wantedSubunits(row, heldSubunits(byId.get(userId), roleIds));
    if (want === null) continue;
    const ask = `${row.subunit} → ${want}`;
    if ((await askedFor(env, userId)) === ask) continue;
    await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_DIRECTORS_CONFIRMATION, subunitAsk(userId, row, want));
    await setAsked(env, userId, ask);
    out.posted++;
  }
  return out;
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
