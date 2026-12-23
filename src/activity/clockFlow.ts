/**
 * The activity clock, part 9a (watch only): each morning, reads the Member
 * Directory and the dance server, works out everyone's clock, fills in the
 * Directory's Discord and Last Active columns, and keeps the result for
 * `/activity list` and `/status`. Rules and words are in clock.ts.
 *
 * Off while `activity_clock` is off. Never DMs anyone, gives or takes a role,
 * or removes anyone.
 */
import { readDirectory, readYouTube, writeDirectory } from "../appsScript";
import { backfillTabs, dirCellsFrom, directoryCellsOn, saveDirCells } from "./directoryCells";
import { getCoachRoleId, getDirectorIds, getSubunitRoleId } from "../config/directors";
import { isEnabled } from "../config/flags";
import { getTimeZone } from "../config/settings";
import { listClosedCycles } from "../cycles/cycleFlow";
import { localToday } from "../dances/bookings";
import type { CycleCloseout } from "../cycles/closeout";
import { getCast, listDances } from "../dances/danceFlow";
import { PAST_KEY } from "../dances/lineupFlow";
import type { MemberLike, PastLoaded } from "../dances/pastDances";
import { listGuildMembers, postToChannelByName } from "../discord/rest";
import { ButtonStyle, ComponentType } from "../discord/types";
import type { Env } from "../env";
import {
  DISCORD_COLUMN,
  discordCell,
  linkRows,
  linkSuggestionText,
  STATUS_COLUMN,
  suggestLinks,
  type LinkSuggestion,
  type Links,
  memberForCell,
  monthOf,
  runClock,
  type Credit,
  type DirectoryRow,
  type Pauses,
  type Snapshot,
} from "./clock";
import { runSteps } from "./stepsFlow";
import { checkSubunits } from "./subunitsFlow";
import { runRemoval } from "./removalFlow";
import { listTrainees } from "../trainees/rosterFlow";
import { crewCandidates, crewKey, isPrimarilyMM, nameKey, parseCrew, unlinkedFits, type Video } from "./youtube";

export const DIRECTORY_URL_KEY = "config:activity.directory_url";
export const SNAPSHOT_KEY = "activity:snapshot";
export const PAUSES_KEY = "activity:pauses";
/** M&M from YouTube: the channel (handle or id; blank = the Apps Script account's own). */
export const YT_CHANNEL_KEY = "config:activity.youtube_channel";
/** A director's answer to "who is this crew name?", one key each so two answers never overwrite: user id, or "none". */
export const YT_ANSWER_PREFIX = "activity:yt-answer:";
/** Crew names already asked about, so each is asked once. */
export const YT_ASKED_KEY = "activity:yt-asked";
const YT_ASKS_PER_RUN = 5;
/**
 * A crew name that fits nobody in the Directory (a nickname, or outside crew),
 * answered once for every video: looseKey(name) → user id, or "none" for not a
 * member (Alina, Dec 22). `/activity setup youtube_forget:` clears one.
 */
export const YT_NAME_PREFIX = "activity:yt-name:";
/** Unmatched names already posted, one key each (value: the name as written), so each is posted once. */
export const YT_NAME_ASKED_PREFIX = "activity:yt-name-asked:";
/** Two names per post (a member picker and a Not a member button each); at most this many posts a morning. */
const YT_NAME_POSTS_PER_RUN = 5;

export interface YouTubeResult {
  credits: Credit[];
  videos: number;
  credited: number;
  /** Names that fit nobody linked and no director has answered: asked once per name. */
  nobody: { video: string; videoId: string; role: string; name: string }[];
  /** Names that fit several people: asked of the directors once. */
  asks: { key: string; video: Video; role: string; name: string; candidates: { userId: string; rowName: string }[] }[];
  error?: string;
}

/**
 * M&M credits from RISK's YouTube crew lines. A name counts when exactly one
 * linked Directory row fits it, or a director said who it is.
 */
export async function youtubeCredits(env: Env, links: Links, rows: DirectoryRow[], tz: string): Promise<YouTubeResult> {
  const out: YouTubeResult = { credits: [], videos: 0, credited: 0, nobody: [], asks: [] };
  let videos: Video[];
  try {
    videos = (await readYouTube(env, (await env.KV.get(YT_CHANNEL_KEY))?.trim() || null)).videos;
  } catch (err) {
    return { ...out, error: err instanceof Error ? err.message : String(err) };
  }
  out.videos = videos.length;
  const linked = [...links.byUser.entries()].map(([userId, row]) => ({ userId, row }));
  const linkedRows = new Set(linked.map((l) => l.row.row));
  const nobody = new Set<string>();
  // A director's answer for a name, read once per name per run.
  const nameAnswers = new Map<string, string | null>();
  const nameAnswer = async (k: string) => {
    if (!nameAnswers.has(k)) nameAnswers.set(k, await env.KV.get(YT_NAME_PREFIX + k));
    return nameAnswers.get(k)!;
  };
  const localMonth = (iso: string) => monthOf(localToday(new Date(iso), tz).toISOString());
  for (const video of videos) {
    for (const { role, name } of parseCrew(video.description)) {
      const key = crewKey(video.id, name);
      const nk = nameKey(name);
      if (!nk) continue;
      // A director who said who a name is wins (a nickname); "Not a member" only holds while nobody in the Directory fits.
      const named = await nameAnswer(nk);
      if (named && named !== "none") {
        out.credits.push({ userId: named, month: localMonth(video.publishedAt), kind: "mm", why: `${role} on "${video.title}"` });
        out.credited++;
        continue;
      }
      const candidates = crewCandidates(name, linked);
      // One linked fit counts only if no unlinked row fits too; otherwise it's a question for the directors.
      const sure = candidates.length === 1 && unlinkedFits(name, rows, linkedRows) === 0;
      const answer = sure ? null : candidates.length ? await env.KV.get(YT_ANSWER_PREFIX + key) : named;
      const userId = answer ? (answer === "none" ? null : answer) : sure ? candidates[0]! : null;
      if (userId) {
        out.credits.push({ userId, month: localMonth(video.publishedAt), kind: "mm", why: `${role} on "${video.title}"` });
        out.credited++;
      } else if (!answer && candidates.length >= 1) {
        out.asks.push({ key, video, role, name, candidates: candidates.map((id) => ({ userId: id, rowName: links.byUser.get(id)!.name })) });
      } else if (!answer && !nobody.has(`${role}|${name}`)) {
        nobody.add(`${role}|${name}`);
        out.nobody.push({ video: video.title, videoId: video.id, role, name });
      }
    }
  }
  return out;
}

/** One post per ambiguous crew name in #directors-bot-confirmation, a button per person who fits. */
async function postCrewAsks(env: Env, asks: YouTubeResult["asks"], now: Date): Promise<void> {
  if (!asks.length) return;
  const asked = (await env.KV.get<Record<string, string>>(YT_ASKED_KEY, "json")) ?? {};
  let posted = 0;
  for (const a of asks) {
    if (asked[a.key] || posted >= YT_ASKS_PER_RUN) continue;
    try {
      await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_DIRECTORS_CONFIRMATION, {
        content: [
          `🎬 **Who is "${a.name}"?** ${a.role} on **${a.video.title}** (https://youtu.be/${a.video.id}).`,
          `More than one row in the Member Directory fits, so the bot didn't guess. Press who it is, and they get M&M credit for the month it was posted.${a.candidates.length > 4 ? ` (Only 4 fit on buttons; ${a.candidates.length - 4} more people fit too.)` : ""}`,
        ].join("\n"),
        allowed_mentions: { parse: [] },
        components: [
          {
            type: ComponentType.ACTION_ROW,
            components: [
              ...a.candidates.slice(0, 4).map((c) => ({ type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, label: c.rowName.slice(0, 80), custom_id: `majors|yt|${c.userId}|${a.key}` })),
              { type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, label: "None of them", custom_id: `majors|yt|none|${a.key}` },
            ],
          },
        ],
      });
      asked[a.key] = now.toISOString();
      posted++;
    } catch (err) {
      console.error("activity clock: crew-name post failed", err);
    }
  }
  if (posted) await env.KV.put(YT_ASKED_KEY, JSON.stringify(asked));
}

/**
 * Crew names that fit nobody: posted in #directors-bot-confirmation, two to a
 * post, each with a picker for any member and a Not a member button. Asked
 * once per name; the answer counts for every video with that name.
 */
async function postNameAsks(env: Env, nobody: YouTubeResult["nobody"], now: Date): Promise<void> {
  const fresh = new Map<string, YouTubeResult["nobody"][number]>();
  for (const n of nobody) {
    const k = nameKey(n.name);
    if (!k || fresh.has(k)) continue;
    if (await env.KV.get(YT_NAME_ASKED_PREFIX + k)) continue;
    fresh.set(k, n);
  }
  const list = [...fresh.entries()];
  let posts = 0;
  for (let i = 0; i < list.length && posts < YT_NAME_POSTS_PER_RUN; i += 2) {
    const pair = list.slice(i, i + 2);
    try {
      await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_DIRECTORS_CONFIRMATION, {
        content: [
          "🎬 **YouTube crew names the bot couldn't match** to anyone linked in the Member Directory. Pick who each one is, or press **Not a member** for outside crew. Your answer counts for every video with that name.",
          ...pair.map(([, n]) => `• **${n.name}**: ${n.role} on **${n.video}** (https://youtu.be/${n.videoId})`),
        ].join("\n"),
        allowed_mentions: { parse: [] },
        components: pair.flatMap(([k, n]) => [
          { type: ComponentType.ACTION_ROW, components: [{ type: ComponentType.USER_SELECT, custom_id: `majors|ytn|${k}`, placeholder: `Who is ${n.name}?`.slice(0, 150), min_values: 1, max_values: 1 }] },
          { type: ComponentType.ACTION_ROW, components: [{ type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, label: `${n.name}: Not a member`.slice(0, 80), custom_id: `majors|ytn-none|${k}` }] },
        ]),
      });
      for (const [k, n] of pair) await env.KV.put(YT_NAME_ASKED_PREFIX + k, n.name);
      posts++;
    } catch (err) {
      console.error("activity clock: crew-name post failed", err);
    }
  }
}

/** A director's answer for an unmatched name: every video with it, from the next morning. */
export async function answerCrewName(env: Env, key: string, userId: string | "none"): Promise<{ name: string; onClock: boolean }> {
  await env.KV.put(YT_NAME_PREFIX + key, userId);
  const name = (await env.KV.get(YT_NAME_ASKED_PREFIX + key)) ?? key;
  const snap = await getSnapshot(env);
  // Only people on the clock get dates; anyone else is saved but nothing shows until they're linked and on it.
  const onClock = userId === "none" || !snap || snap.lines.some((l) => l.userId === userId) || !!snap.paused?.some((p) => p.userId === userId);
  return { name, onClock };
}

/** `/activity setup youtube_forget:` — clears a name's answer, so it's asked again. Returns whether there was one. */
export async function forgetCrewName(env: Env, name: string): Promise<boolean> {
  const k = nameKey(name);
  if (!k) return false;
  const had = !!(await env.KV.get(YT_NAME_PREFIX + k));
  await env.KV.delete(YT_NAME_PREFIX + k);
  await env.KV.delete(YT_NAME_ASKED_PREFIX + k);
  return had;
}

/** A director's answer to "who is this crew name?". Counts from the next morning. */
export async function answerCrew(env: Env, key: string, userId: string | "none"): Promise<void> {
  await env.KV.put(YT_ANSWER_PREFIX + key, userId);
}

/** New members already posted to #directors-bot-confirmation (each once), with the rows offered. */
export const LINK_ASKED_KEY = "activity:link-asked";
/** At most this many new-member posts a morning, so switching on with a backlog doesn't flood the channel. */
const LINK_POSTS_PER_RUN = 5;
export type LinkAsked = Record<string, { rows: { row: number; name: string }[]; at: string }>;
/** The roles that put someone on the clock, by their `config:role.<name>` key. */
export const CLOCK_ROLES = ["hearts", "spades", "clubs", "diamonds"] as const;

export async function clockOn(env: Env): Promise<boolean> {
  return isEnabled(env, "activity_clock");
}

export async function getDirectoryUrl(env: Env): Promise<string | null> {
  return (await env.KV.get(DIRECTORY_URL_KEY))?.trim() || null;
}

export async function getSnapshot(env: Env): Promise<Snapshot | null> {
  return env.KV.get<Snapshot>(SNAPSHOT_KEY, "json");
}

const nameOf = (m: MemberLike) => m.nick || m.user?.global_name || m.user?.username || m.user?.id || "?";

/** The role IDs that put someone on the clock, and the ones that keep them off it. */
export async function clockRoles(env: Env): Promise<{ on: Record<string, string | null>; coach: string | null; directors: string[] }> {
  const ids = await Promise.all(CLOCK_ROLES.map((r) => getSubunitRoleId(env, r)));
  return {
    on: Object.fromEntries(CLOCK_ROLES.map((r, i) => [r, ids[i] ?? null])),
    coach: await getCoachRoleId(env),
    directors: await getDirectorIds(env),
  };
}

/** Everyone holding a clock role, minus directors and coaches. */
export function onTheClock(
  members: (MemberLike & { roles?: string[] })[],
  roles: { on: Record<string, string | null>; coach: string | null; directors: string[] },
  /** When given, "Primarily M&M" rows are on the clock too, with or without a dance role. */
  links?: Links,
): { member: MemberLike; name: string }[] {
  const clockIds = Object.values(roles.on).filter((v): v is string => !!v);
  return members
    .filter((m) => m.user?.id && !m.user.bot)
    .filter((m) => (m.roles ?? []).some((r) => clockIds.includes(r)) || (!!links && isPrimarilyMM(links.byUser.get(m.user!.id))))
    .filter((m) => !roles.directors.includes(m.user!.id) && !(roles.coach && (m.roles ?? []).includes(roles.coach)))
    .map((m) => ({ member: m, name: nameOf(m) }));
}

/**
 * Every credit the bot can see for itself, and the dance roles held now.
 * Test dances never count.
 */
export async function gatherCredits(env: Env, tz: string, now: Date): Promise<{ credits: Credit[]; holding: Map<string, string> }> {
  const localMonth = (iso: string) => monthOf(localToday(new Date(iso), tz).toISOString());
  // Older than this can't move anyone's clock (removal is at 9 months), so it isn't read.
  const since = monthOf(new Date(now.getTime() - 400 * 86_400_000).toISOString());
  const credits: Credit[] = [];
  const holding = new Map<string, string>();
  for (const dance of await listDances(env)) {
    if (dance.test) continue;
    const cast = await getCast(env, dance.id);
    if (!cast?.locked || cast.cancelled) continue;
    if (cast.finished) {
      for (const userId of cast.confirmed?.final ?? cast.final) credits.push({ userId, month: localMonth(cast.finished.at), kind: "dancer", why: dance.name });
    } else {
      for (const userId of cast.final) holding.set(userId, dance.name);
    }
  }
  const past = await env.KV.get<PastLoaded>(PAST_KEY, "json");
  for (const d of past?.dances ?? []) for (const userId of d.userIds) credits.push({ userId, month: d.month, kind: "dancer", why: d.dance });
  for (const cycle of await listClosedCycles(env)) {
    if (monthOf(cycle.endsOn) < since) continue;
    // A closed card keeps who completed; its tick keys aren't needed.
    const co = await env.KV.get<CycleCloseout>(`cycle:closeout:${cycle.cycleId}`, "json");
    for (const userId of co?.completed ?? []) credits.push({ userId, month: monthOf(cycle.endsOn), kind: "dancer", why: `the ${cycle.name} trainee cycle` });
  }
  return { credits, holding };
}

export interface ClockResult {
  skipped?: string;
  onClock?: number;
  wrote?: number;
  skippedWrites?: number;
  notLinked?: number;
}

/** The morning run. */
export async function runClockMorning(env: Env, now = new Date()): Promise<ClockResult> {
  if (!(await clockOn(env))) return { skipped: "switched off" };
  const url = await getDirectoryUrl(env);
  if (!url) return { skipped: "no Member Directory link: /activity setup directory_link:" };
  const tz = await getTimeZone(env);
  const [directory, members, roles, gathered] = await Promise.all([
    readDirectory(env, url),
    listGuildMembers(env, env.GUILD_DANCE_ID) as Promise<(MemberLike & { roles?: string[] })[]>,
    clockRoles(env),
    gatherCredits(env, tz, now),
  ]);
  const rows: DirectoryRow[] = directory.rows;
  const links = linkRows(rows, members);
  // The Directory's when2dance cells, kept for button presses (directoryCells.ts).
  if (await directoryCellsOn(env)) {
    const cells = dirCellsFrom(rows, links, now);
    await saveDirCells(env, cells).catch((err) => console.error("dircells save failed", err));
    // Tabs dancers picked before the column was kept go into its empty cells, once.
    await backfillTabs(env, cells).catch((err) => console.error("when2dance backfill failed", err));
  }
  const ytOn = await isEnabled(env, "activity_youtube");
  const yt = ytOn ? await youtubeCredits(env, links, rows, tz) : null;
  // "Primarily M&M" rows are on the clock without a dance role, while the YouTube part is on.
  const onClock = onTheClock(members, roles, ytOn ? links : undefined);
  const month = monthOf(localToday(now, tz).toISOString());
  const pauses = (await env.KV.get<Pauses>(PAUSES_KEY, "json")) ?? {};
  const result = runClock({ onClock, rows, links, credits: [...gathered.credits, ...(yt?.credits ?? [])], holding: gathered.holding, month, pauses });
  // Pauses first: a failed sheet write mustn't move someone's comeback month.
  if (JSON.stringify(result.pauses) !== JSON.stringify(pauses)) await env.KV.put(PAUSES_KEY, JSON.stringify(result.pauses));
  // Status writes go on their own: an Apps Script from before Dec 22 refuses that column, and
  // mustn't take the date and Discord writes down with it.
  const stepsOn = await isEnabled(env, "activity_steps");
  const statusWrites = [
    ...result.writes.filter((w) => w.column === STATUS_COLUMN),
    // 9b: a paused member with new activity goes back to Active by themselves.
    ...(stepsOn ? result.unpause.map((u) => ({ row: u.row, column: STATUS_COLUMN, value: "Active", expect: u.status, name: u.rowName })) : []),
  ];
  const writes = [...links.filled, ...result.writes.filter((w) => w.column !== STATUS_COLUMN)];
  const written = writes.length ? await writeDirectory(env, url, writes) : { wrote: 0, skipped: 0 };
  if (statusWrites.length) {
    try {
      const s = await writeDirectory(env, url, statusWrites);
      written.wrote += s.wrote;
      written.skipped += s.skipped;
    } catch (err) {
      console.error("activity clock: status writes refused (paste the new Code.gs?)", err);
    }
  }
  await postLinkSuggestions(env, suggestLinks(rows, links, onClock, now), now);
  try {
    await checkSubunits(env, url, links, members);
  } catch (err) {
    console.error("subunit check failed", err);
  }
  if (yt) {
    await postCrewAsks(env, yt.asks, now);
    await postNameAsks(env, yt.nobody, now);
  }
  const snap: Snapshot = {
    at: now.toISOString(),
    month,
    lines: result.lines,
    notLinked: result.notLinked,
    unreadable: links.unreadable.map((r) => ({ row: r.row, name: r.name, discord: r.discord })),
    oddDates: result.oddDates,
    wrote: written.wrote,
    skipped: written.skipped,
    paused: result.paused,
    ...(yt ? { youtube: { videos: yt.videos, credited: yt.credited, nobody: yt.nobody.slice(0, 30), asked: yt.asks.length, ...(yt.error ? { error: yt.error } : {}) } } : {}),
  };
  if (stepsOn && result.unpause.length) snap.unpaused = result.unpause.map((u) => ({ userId: u.userId, why: u.why }));
  await env.KV.put(SNAPSHOT_KEY, JSON.stringify(snap));
  if (stepsOn) {
    try {
      snap.steps = await runSteps(env, snap, members, now);
    } catch (err) {
      console.error("activity steps failed", err);
      snap.steps = { error: err instanceof Error ? err.message : String(err) };
    }
    await env.KV.put(SNAPSHOT_KEY, JSON.stringify(snap));
  }
  if (stepsOn && (await isEnabled(env, "activity_removal"))) {
    try {
      snap.removal = await runRemoval(env, snap, links, url, await listTrainees(env), members, now);
    } catch (err) {
      console.error("activity removal failed", err);
      snap.removal = { error: err instanceof Error ? err.message : String(err) };
    }
    await env.KV.put(SNAPSHOT_KEY, JSON.stringify(snap));
  }
  await saveRowNames(env, rows, new Set([...links.byUser.values()].map((r) => r.row)));
  return { onClock: result.lines.length, wrote: written.wrote, skippedWrites: written.skipped, notLinked: result.notLinked.length };
}

/** One post per new member in #directors-bot-confirmation, a Link button per offered row. */
async function postLinkSuggestions(env: Env, suggestions: LinkSuggestion[], now: Date): Promise<void> {
  if (!suggestions.length) return;
  const asked = (await env.KV.get<LinkAsked>(LINK_ASKED_KEY, "json")) ?? {};
  let posted = 0;
  for (const s of suggestions) {
    if (asked[s.userId] || posted >= LINK_POSTS_PER_RUN) continue;
    try {
      await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_DIRECTORS_CONFIRMATION, {
        content: linkSuggestionText(s),
        allowed_mentions: { parse: [] },
        components: s.rows.length
          ? [
              {
                type: ComponentType.ACTION_ROW,
                components: s.rows.map((r) => ({
                  type: ComponentType.BUTTON,
                  style: ButtonStyle.SECONDARY,
                  label: `Row ${r.row}: ${r.name}`.slice(0, 80),
                  custom_id: `majors|link|${s.userId}|${r.row}`,
                })),
              },
            ]
          : [],
      });
      asked[s.userId] = { rows: s.rows, at: now.toISOString() };
      posted++;
    } catch (err) {
      console.error("activity clock: new-member post failed", err);
    }
  }
  if (posted) await env.KV.put(LINK_ASKED_KEY, JSON.stringify(asked));
}

/** A Link button: the row it names, as offered in the post. */
export async function linkFromSuggestion(env: Env, userId: string, rowNumber: number): Promise<LinkOutcome> {
  const asked = (await env.KV.get<LinkAsked>(LINK_ASKED_KEY, "json")) ?? {};
  const offered = asked[userId]?.rows?.find((r) => r.row === rowNumber);
  if (!offered) return { ok: false, reason: "The bot no longer has that row on record for them. Use `/activity link`." };
  return linkMember(env, userId, `row ${offered.row}: ${offered.name}`);
}

export type LinkOutcome = { ok: true; message: string } | { ok: false; reason: string };

/**
 * `/activity link`: writes the member's @username into the Discord cell of the
 * Directory row with that name. Refused if that row already names someone
 * else, or if the member is already on another row.
 */
export async function linkMember(env: Env, userId: string, rowName: string): Promise<LinkOutcome> {
  const url = await getDirectoryUrl(env);
  if (!url) return { ok: false, reason: "Set the Member Directory link first: `/activity setup directory_link:`." };
  const [directory, members] = await Promise.all([readDirectory(env, url), listGuildMembers(env, env.GUILD_DANCE_ID) as Promise<MemberLike[]>]);
  const member = members.find((m) => m.user?.id === userId);
  if (!member) return { ok: false, reason: "They're not in the dance server." };
  const want = rowName.trim().toLowerCase();
  // "row 12: Ivy" (two rows share the name): the row number and the name must both still fit, in case the sheet was sorted since.
  const byRow = /^row (\d+): (.*)$/i.exec(rowName.trim());
  const matches = directory.rows.filter((r) =>
    byRow ? r.row === Number(byRow[1]) && r.name.trim().toLowerCase() === byRow[2]!.trim().toLowerCase() : r.name.trim().toLowerCase() === want,
  );
  if (matches.length === 0) return { ok: false, reason: `No row in the Member Directory is named "${rowName}"${byRow ? " any more (the sheet may have been sorted)" : ""}. Pick one from the list as you type.` };
  if (matches.length > 1) return { ok: false, reason: `${matches.length} rows are named "${rowName}". Pick the one with its row number from the list as you type.` };
  const row = matches[0]!;
  const already = directory.rows.find((r) => r.row !== row.row && r.discord.trim() && memberForCell(r.discord, members) === userId);
  if (already) return { ok: false, reason: `<@${userId}> is already on row ${already.row} (${already.name}). Clear that row's Discord cell first.` };
  if (row.discord.trim()) {
    const named = memberForCell(row.discord, members);
    if (named === userId) return { ok: true, message: `Row ${row.row} (${row.name}) is already <@${userId}>.` };
    return { ok: false, reason: `Row ${row.row} (${row.name}) already says "${row.discord}". Clear it in the sheet first if that's wrong.` };
  }
  const res = await writeDirectory(env, url, [{ row: row.row, column: DISCORD_COLUMN, value: discordCell(member), expect: "", name: row.name }]);
  if (!res.wrote) return { ok: false, reason: "Someone changed that row while the bot was writing. Try again." };
  return { ok: true, message: `Linked <@${userId}> to row ${row.row} (${row.name}). They'll show up there in the next morning's list.` };
}

/** Autocomplete for `/activity link row:`: Directory names, from the last morning's read. */
export async function rowChoices(env: Env, typed: string): Promise<{ name: string; value: string }[]> {
  const rows = (await env.KV.get<{ row: number; name: string; linked: boolean }[]>(ROWS_KEY, "json")) ?? [];
  const t = typed.trim().toLowerCase();
  const names = rows.map((r) => r.name.trim().toLowerCase());
  return rows
    .filter((r) => !r.linked && (!t || r.name.toLowerCase().includes(t)))
    .slice(0, 25)
    .map((r) => {
      const dup = names.filter((n) => n === r.name.trim().toLowerCase()).length > 1;
      const label = dup ? `row ${r.row}: ${r.name}` : r.name;
      return { name: label.slice(0, 100), value: label.slice(0, 100) };
    });
}

/** Names and rows only (no other column), for link's autocomplete. */
export const ROWS_KEY = "activity:rows";

export async function saveRowNames(env: Env, rows: DirectoryRow[], linked: Set<number>): Promise<void> {
  await env.KV.put(ROWS_KEY, JSON.stringify(rows.filter((r) => r.name.trim()).map((r) => ({ row: r.row, name: r.name.trim(), linked: linked.has(r.row) }))));
}
