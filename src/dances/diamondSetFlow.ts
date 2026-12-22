/**
 * Diamonds sets: the part that reads and writes. Rules and words are in
 * diamondSet.ts; who may press what is checked in danceHandlers.ts.
 *
 * The set's cast is the same `dance-cast:<id>` record a Majors dance uses
 * (so money, the activity clock and the dance counts read it unchanged). Its
 * songs live under their own key, `dance-songs:<id>`, so a song change never
 * rewrites the cast and a cast change never loses a song.
 */
import { addRole, createRole, deleteRole, removeRole } from "../discord/rest";
import type { Env } from "../env";
import type { DanceRecord } from "./dance";
import { getCast, getSongs, listSignups, refreshDance, updateCast, updateSongs } from "./danceFlow";
import { checkSongName, mergeSignups, setSongMembers, songRoleName, startCast, type SongRecord } from "./diamondSet";
import type { CastRecord } from "./lock";

type Outcome = { ok: true; message: string; notice?: boolean } | { ok: false; reason: string };

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The set's cast as it stands, with everyone who signed up laid on. Read only. */
export async function setCast(env: Env, dance: DanceRecord, now = new Date()): Promise<CastRecord> {
  const cast = (await getCast(env, dance.id)) ?? startCast(dance.id, now);
  return mergeSignups(cast, (await listSignups(env, dance.id)).map((v) => v.signup), now);
}

/** Final check: the confirm step opens on the panel. Only once the role is made. */
export async function openFinalCheck(env: Env, dance: DanceRecord, now = new Date()): Promise<Outcome> {
  let refusal = "Couldn't read the dancers.";
  const after = await updateCast(env, dance.id, (cur) => {
    if (cur.cancelled) refusal = "This set was cancelled.";
    else if (cur.finished) refusal = "This set is already finished.";
    else if (!cur.locked) refusal = "Press Create dance role first.";
    else if (cur.finalCheck) refusal = "The final check is already open on the panel.";
    else return { ...cur, finalCheck: { at: now.toISOString() }, updatedAt: now.toISOString() };
    return null;
  }, now);
  if (!after) return { ok: false, reason: refusal };
  await refreshDance(env, dance, { cast: after }, now);
  return { ok: true, message: "The final check is open on the panel." };
}

/**
 * Add a song: its role is made at once (named "INFINITE · Bad") and saved
 * with it, so the next step only gives it to people.
 */
export async function addSong(
  env: Env,
  dance: DanceRecord,
  rawName: string,
  by: string,
  now = new Date(),
): Promise<{ ok: true; song: SongRecord; cast: CastRecord } | { ok: false; reason: string }> {
  const cast = await getCast(env, dance.id);
  if (!cast?.locked || !cast.roleId) return { ok: false, reason: "Press Create dance role first: songs are for dancers who have the set's role." };
  if (cast.finished || cast.cancelled) return { ok: false, reason: "This set is over, so songs can't be added." };
  const check = checkSongName(rawName, await getSongs(env, dance.id));
  if (!check.ok) return check;
  let roleId: string;
  try {
    roleId = await createRole(env, env.GUILD_DANCE_ID, songRoleName(dance.name, check.name));
  } catch (err) {
    return { ok: false, reason: `Couldn't make the song's role (${errText(err)}). The bot needs Manage Roles.` };
  }
  const id = crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36);
  const song: SongRecord = { id, name: check.name, roleId, members: [], by, at: now.toISOString() };
  let refusal: string | null = null;
  let saved: SongRecord[] | null;
  try {
    saved = await updateSongs(env, dance.id, (songs) => {
      // Someone added the same song a moment ago: keep theirs.
      const again = checkSongName(check.name, songs);
      if (!again.ok) {
        refusal = again.reason;
        return null;
      }
      return [...songs, song];
    });
  } catch (err) {
    await deleteRole(env, env.GUILD_DANCE_ID, roleId).catch(() => {});
    return { ok: false, reason: `Couldn't save the song (${errText(err)}). Try again.` };
  }
  if (!saved) {
    await deleteRole(env, env.GUILD_DANCE_ID, roleId).catch(() => {});
    return { ok: false, reason: refusal ?? "Couldn't save the song." };
  }
  await refreshDance(env, dance, { songs: saved }, now);
  return { ok: true, song, cast };
}

/** One song's dancers dropdown: the role follows who's ticked. */
export async function saveSongDancers(
  env: Env,
  dance: DanceRecord,
  songId: string,
  shown: string[],
  ticked: string[],
  now = new Date(),
): Promise<{ ok: true; song: SongRecord; cast: CastRecord; problems: string[] } | { ok: false; reason: string }> {
  const cast = await getCast(env, dance.id);
  if (!cast?.locked) return { ok: false, reason: "Press Create dance role first." };
  if (cast.finished || cast.cancelled) return { ok: false, reason: "This set is over, so its songs can't change." };
  let before: SongRecord | undefined;
  let after: SongRecord | undefined;
  const saved = await updateSongs(env, dance.id, (songs) => {
    const i = songs.findIndex((s) => s.id === songId);
    if (i < 0) return null;
    before = songs[i]!;
    after = { ...before, members: setSongMembers(before, cast, shown, ticked) };
    return songs.map((s, j) => (j === i ? after! : s));
  });
  if (!saved || !before || !after) return { ok: false, reason: "That song was removed." };
  const problems: string[] = [];
  if (after.roleId) {
    for (const id of after.members.filter((m) => !before!.members.includes(m))) {
      await addRole(env, env.GUILD_DANCE_ID, id, after.roleId).catch(() => problems.push(`couldn't give <@${id}> the role`));
    }
    for (const id of before.members.filter((m) => !after!.members.includes(m))) {
      await removeRole(env, env.GUILD_DANCE_ID, id, after.roleId).catch(() => problems.push(`couldn't take the role off <@${id}>`));
    }
  }
  await refreshDance(env, dance, { songs: saved }, now);
  return { ok: true, song: after, cast, problems };
}

/** Remove this song: its role is deleted. */
export async function removeSong(env: Env, dance: DanceRecord, songId: string, now = new Date()): Promise<Outcome> {
  let gone: SongRecord | undefined;
  const saved = await updateSongs(env, dance.id, (songs) => {
    gone = songs.find((s) => s.id === songId);
    return gone ? songs.filter((s) => s.id !== songId) : null;
  });
  if (!saved || !gone) return { ok: false, reason: "That song was already removed." };
  const problems: string[] = [];
  if (gone.roleId) {
    await deleteRole(env, env.GUILD_DANCE_ID, gone.roleId).catch((err) => problems.push(`couldn't delete its role <@&${gone!.roleId}> (${errText(err)}); a director can delete it by hand`));
  }
  await refreshDance(env, dance, { songs: saved }, now);
  return problems.length ? { ok: false, reason: `Removed **${gone.name}**, but ${problems.join("; ")}.` } : { ok: true, message: `Removed **${gone.name}** and its role.` };
}

/**
 * Someone taken off Final dancers leaves every song: off its list, and its
 * role taken off. Returns what failed.
 */
export async function dropFromSongs(env: Env, danceId: string, removed: string[]): Promise<string[]> {
  const songs = await getSongs(env, danceId);
  if (!songs.some((s) => s.members.some((m) => removed.includes(m)))) return [];
  const failed: string[] = [];
  const before = songs;
  await updateSongs(env, danceId, (cur) => cur.map((s) => ({ ...s, members: s.members.filter((m) => !removed.includes(m)) })));
  for (const song of before) {
    if (!song.roleId) continue;
    for (const id of song.members.filter((m) => removed.includes(m))) {
      await removeRole(env, env.GUILD_DANCE_ID, id, song.roleId).catch(() => failed.push(`couldn't take the ${song.name} role off <@${id}>`));
    }
  }
  return failed;
}

/** At Finish: every song's role is deleted. Returns what failed. */
export async function deleteSongRoles(env: Env, danceId: string): Promise<string[]> {
  const failed: string[] = [];
  for (const song of await getSongs(env, danceId)) {
    if (!song.roleId) continue;
    await deleteRole(env, env.GUILD_DANCE_ID, song.roleId).catch((err) =>
      failed.push(`couldn't delete the ${song.name} role <@&${song.roleId}> (${errText(err)}); a director can delete it by hand`),
    );
  }
  return failed;
}
