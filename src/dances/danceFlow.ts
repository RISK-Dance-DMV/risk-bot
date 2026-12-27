/**
 * Dance leader tools, build step 1: the part that reads and writes. See
 * dance.ts for the rules and the words.
 *
 * Storage, and why it's split up: KV has no compare-and-set, so a record two
 * people can write at once loses one of the writes. Here nothing has two
 * writers:
 *
 *   dance:<id>                   the dance. Only the leader's own presses write it.
 *   dance-signup:<id>:<user>     one dancer signing up. Written once, when they first press Sign up.
 *   dance-dates:<id>:<user>      "I've filled in when2dance". Only that dancer writes it.
 *   dance-paid:<id>:<user>       "I paid by Zelle/Venmo". Only that dancer writes it.
 *   dance-receipt:<id>:<user>    a director confirming the money. Only directors write it.
 *
 * Step 5 (when2dance) adds:
 *   w2d-tab:<user>               which when2dance tab is theirs. Only that dancer writes it.
 *   w2d-tabs                     every tab's name, as last read. The 15-minute check rewrites it from the sheet;
 *                                setup and "Make my tab" add to it in between (a lost write heals at the next check).
 *   dance-w2d-base:<id>:<tab>    what a tab looked like for the dance's dates. Only the bot writes it.
 *   dance-w2d-names:<id>         the tabs that existed when the dance was posted. Written once, at posting.
 * and the 15-minute check writes dance-dates:<id>:<user> for a dancer whose
 * tab changed. That's the same "done" the dancer's own press writes, so the
 * two can't undo each other.
 *
 * Diamonds sets add:
 *   dance-song:<id>:<song>       one song of a set and its role. Only the set's leaders and directors write it.
 *
 * Dates and payment are separate keys so a quick "dates" then "Venmo" can't
 * have the second write erase the first. KV also refuses more than about one
 * write a second to a key, so writes retry once after a pause.
 */
import { getDirectorIds } from "../config/directors";
import { isEnabled } from "../config/flags";
import { matchChannel } from "../discord/channelName";
import {
  addThreadMember,
  memberName,
  createForumPost,
  createPrivateThread,
  createThreadOnMessage,
  editMessage,
  DiscordError,
  getChannel,
  listGuildChannels,
  pinMessage,
  postMessage,
  postMessageWithFileFrom,
  postToChannelByName,
  reactors,
  resolveChannelId,
  unarchiveThread,
} from "../discord/rest";
import { splitPayload } from "../discord/split";
import type { MessagePayload } from "../discord/types";
import type { Env } from "../env";
import {
  cardPayload,
  cardStage,
  stageChangePayload,
  STAGES,
  danceIdFor,
  depositCheckPayload,
  depositReceivedPayload,
  panelPayload,
  parseMessageLink,
  reactorsPayload,
  signupPostPayload,
  threadWelcome,
  type DanceRecord,
  type ReceiptRecord,
  type SignupRecord,
  type SignupView,
  type LineupView,
  leadersJoinedPayload,
  deadlinePassed,
} from "./dance";
import type { BookingSnapshot, Rehearsal } from "./bookings";
import { emptyLineup, type DanceJobMarks, type LineupRecord } from "./lineup";
import { castFromLineup, type CastRecord } from "./lock";
import { mergeSignups, parseChannelLink, PERF_FORUM, SET_STAGES, startCast, type SetView, type SongRecord } from "./diamondSet";
import type { Baseline } from "./when2dance";

/* -------------------------------------------------------------------------- */
/* Settings                                                                    */
/* -------------------------------------------------------------------------- */

export interface DanceSettings {
  test: boolean;
  danceLeaderRoleId: string | null;
  trialLeaderRoleId: string | null;
  /** The Artistic Director(s), added to every leader thread. */
  adIds: string[];
  when2danceUrl: string | null;
  /** The booking sheet, linked from the scheduling panel (step 3). */
  bookingUrl: string | null;
}

const KEY = {
  test: "config:dances.test",
  danceLeaderRole: "config:role.dance_leader",
  trialLeaderRole: "config:role.trial_leader",
  adIds: "config:dances.ad_ids",
  when2danceUrl: "config:dances.when2dance_url",
  bookingUrl: "config:dances.booking_url",
};

const idOrNull = (raw: string | null) => (raw && /^\d{5,25}$/.test(raw.trim()) ? raw.trim() : null);

export async function getDanceSettings(env: Env): Promise<DanceSettings> {
  const [test, dl, tl, ads, w2d, booking] = await Promise.all([
    env.KV.get(KEY.test, { cacheTtl: 60 }),
    env.KV.get(KEY.danceLeaderRole),
    env.KV.get(KEY.trialLeaderRole),
    env.KV.get(KEY.adIds),
    env.KV.get(KEY.when2danceUrl),
    env.KV.get(KEY.bookingUrl),
  ]);
  return {
    test: test === "true" || test === "1",
    danceLeaderRoleId: idOrNull(dl),
    trialLeaderRoleId: idOrNull(tl),
    adIds: (ads ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => /^\d{5,25}$/.test(s)),
    when2danceUrl: w2d && /^https:\/\//.test(w2d.trim()) ? w2d.trim() : null,
    bookingUrl: booking && /^https:\/\//.test(booking.trim()) ? booking.trim() : null,
  };
}

/** What `/dance setup` can change. Only what was given is written. */
export async function saveDanceSettings(
  env: Env,
  changes: {
    test?: boolean;
    danceLeaderRoleId?: string;
    trialLeaderRoleId?: string;
    adIds?: string[];
    when2danceUrl?: string;
    bookingUrl?: string;
  },
): Promise<void> {
  const writes: Promise<void>[] = [];
  if (changes.test !== undefined) writes.push(env.KV.put(KEY.test, changes.test ? "true" : "false"));
  if (changes.danceLeaderRoleId) writes.push(env.KV.put(KEY.danceLeaderRole, changes.danceLeaderRoleId));
  if (changes.trialLeaderRoleId) writes.push(env.KV.put(KEY.trialLeaderRole, changes.trialLeaderRoleId));
  if (changes.adIds?.length) writes.push(env.KV.put(KEY.adIds, changes.adIds.join(",")));
  if (changes.when2danceUrl) writes.push(env.KV.put(KEY.when2danceUrl, changes.when2danceUrl));
  if (changes.bookingUrl) writes.push(env.KV.put(KEY.bookingUrl, changes.bookingUrl));
  await Promise.all(writes);
}

export function signupChannel(env: Env, settings: Pick<DanceSettings, "test">): string {
  return settings.test ? env.CH_DANCE_COORDINATION_TEST : env.CH_DANCE_COORDINATION;
}

export const DANCE_CATEGORIES = [
  "Confirming Dances",
  "Confirmed Dances",
  "Active Dances",
  "Promoting Dances",
  "Finished Dances",
];

/** The checklist `/dance setup` shows: each line ok or not. */
export async function setupChecklist(
  env: Env,
  flagOn: boolean,
): Promise<{ ok: boolean; line: string }[]> {
  const settings = await getDanceSettings(env);
  const out: { ok: boolean; line: string }[] = [
    {
      ok: flagOn,
      line: flagOn
        ? "Dance tools are switched on (`config:features.dances`). A change takes up to a minute to reach everyone."
        : "Dance tools are switched off. Run `/dance setup switched_on: True` to turn them on.",
    },
    {
      ok: true,
      line: settings.test
        ? `🧪 Test mode is on: new dances are test dances, and sign-ups go to #${env.CH_DANCE_COORDINATION_TEST}.`
        : `Test mode is off: sign-ups go to #${env.CH_DANCE_COORDINATION}.`,
    },
    {
      ok: !!settings.danceLeaderRoleId,
      line: settings.danceLeaderRoleId
        ? `Dance Leader role: <@&${settings.danceLeaderRoleId}>.`
        : "Dance Leader role isn't set. Use `/dance setup dance_leader_role:`.",
    },
    {
      ok: !!settings.trialLeaderRoleId,
      line: settings.trialLeaderRoleId
        ? `Trial Leader role: <@&${settings.trialLeaderRoleId}>.`
        : "Trial Leader role isn't set. Use `/dance setup trial_leader_role:`.",
    },
    {
      ok: settings.adIds.length > 0,
      line: settings.adIds.length
        ? `Artistic Director: ${settings.adIds.map((id) => `<@${id}>`).join(", ")}.`
        : "Artistic Director isn't set, so leader threads won't include them. Use `/dance setup artistic_director:`.",
    },
    {
      ok: !!settings.when2danceUrl,
      line: settings.when2danceUrl
        ? `when2dance link: ${settings.when2danceUrl}`
        : "when2dance link isn't set, so Sign up can't link to it. Use `/dance setup when2dance_link:`.",
    },
  ];

  try {
    const all = await listGuildChannels(env, env.GUILD_DANCE_ID);
    const categories = all.filter((c) => c.type === 4);
    const channels = all.filter((c) => c.type === 0 || c.type === 5);
    // The same matching the bot uses when it posts, so "found" here means it works.
    for (const name of [env.CH_DANCE_LEADER_BOT, signupChannel(env, settings)]) {
      const match = matchChannel(channels, name);
      out.push(
        match.ok
          ? { ok: true, line: `#${name} found (#${match.name}).` }
          : { ok: false, line: `#${name} not found. ${similar(channels, name)}` },
      );
    }
    const missingCats = DANCE_CATEGORIES.filter((name) => !matchChannel(categories, name).ok);
    out.push({
      ok: missingCats.length === 0,
      line: missingCats.length
        ? `Categories not found: ${missingCats.join(", ")}. Categories the bot sees: ${categories.map((c) => c.name).join(", ") || "none"}.`
        : "All five dance categories found.",
    });
  } catch (err) {
    out.push({ ok: false, line: `Couldn't read the dance server's channels: ${err instanceof Error ? err.message : String(err)}` });
  }
  try {
    // #member-deposits is in the community server, next to #secret-money.
    const community = (await listGuildChannels(env, env.GUILD_COMMUNITY_ID)).filter((c) => c.type === 0 || c.type === 5);
    const deposits = matchChannel(community, env.CH_MEMBER_DEPOSITS);
    out.push(
      deposits.ok
        ? { ok: true, line: `#${env.CH_MEMBER_DEPOSITS} found in ${env.GUILD_COMMUNITY_NAME} (#${deposits.name}).` }
        : { ok: false, line: `#${env.CH_MEMBER_DEPOSITS} not found in ${env.GUILD_COMMUNITY_NAME}. ${similar(community, env.CH_MEMBER_DEPOSITS)}` },
    );
  } catch (err) {
    out.push({ ok: false, line: `Couldn't read ${env.GUILD_COMMUNITY_NAME}'s channels: ${err instanceof Error ? err.message : String(err)}` });
  }
  return out;
}

/** Channels whose names share a word with the one wanted, to spot a typo. */
function similar(channels: { name: string }[], wanted: string): string {
  const words = wanted.split(/[^a-z0-9]+/i).filter((w) => w.length > 3 && w !== "dance");
  const hits = channels
    .filter((c) => words.some((w) => c.name.toLowerCase().includes(w.toLowerCase())))
    .map((c) => `#${c.name}`)
    .slice(0, 5);
  return hits.length ? `Closest the bot can see: ${hits.join(", ")}.` : "The bot can't see any channel with a similar name; check it can view the channel.";
}

/* -------------------------------------------------------------------------- */
/* Records                                                                     */
/* -------------------------------------------------------------------------- */

const danceKey = (id: string) => `dance:${id}`;
const signupPrefix = (id: string) => `dance-signup:${id}:`;
const datesKey = (id: string, user: string) => `dance-dates:${id}:${user}`;
const paidKey = (id: string, user: string) => `dance-paid:${id}:${user}`;
const receiptPrefix = (id: string) => `dance-receipt:${id}:`;
const lineupKey = (id: string) => `dance-lineup:${id}`;
const jobMarksKey = (id: string) => `dance-jobs:${id}`;
const castKey = (id: string) => `dance-cast:${id}`;
const buttonsKey = (id: string) => `dance-buttons:${id}`;

/** A message in the leader thread that carries a button, so the button can come off once it's done its job. */
export interface ButtonMessage {
  channelId: string;
  messageId: string;
  action: "pick" | "approve" | "channel" | "lock" | "confirm";
}

/** Cosmetic only, so it never throws: a failure just leaves an old button on. */
export async function rememberButtons(env: Env, danceId: string, msg: ButtonMessage): Promise<void> {
  try {
    const list = ((await env.KV.get(buttonsKey(danceId), "json")) as ButtonMessage[] | null) ?? [];
    await env.KV.put(buttonsKey(danceId), JSON.stringify([...list, msg].slice(-30)));
  } catch (err) {
    console.error("rememberButtons failed", danceId, err);
  }
}

/**
 * Takes the buttons off thread messages whose step is done, so old messages
 * read as history. A message that can't be edited (deleted) is just dropped.
 */
export async function clearButtons(env: Env, danceId: string, actions: ButtonMessage["action"][]): Promise<void> {
  try {
    const list = ((await env.KV.get(buttonsKey(danceId), "json")) as ButtonMessage[] | null) ?? [];
    const done = list.filter((m) => actions.includes(m.action));
    if (done.length === 0) return;
    for (const m of done) await editMessage(env, m.channelId, m.messageId, { components: [] }).catch(() => {});
    const fresh = ((await env.KV.get(buttonsKey(danceId), "json")) as ButtonMessage[] | null) ?? [];
    await env.KV.put(buttonsKey(danceId), JSON.stringify(fresh.filter((m) => !actions.includes(m.action))));
  } catch (err) {
    console.error("clearButtons failed", danceId, err);
  }
}

const bookingsKey = (id: string) => `dance-bookings:${id}`;
const COLOURS_KEY = "dance-calendar:colours";
const toldKey = (id: string) => `dance-told:${id}`;
const overBudgetKey = (id: string) => `dance-overbudget:${id}`;
const CALENDAR_ON_AT = "config:dances.calendar_on_at";

/**
 * Step 4: the rehearsals as the dancers were last told. Its own key, written
 * only by the morning job, so no other job's write can undo it.
 */
export async function getTold(env: Env, danceId: string): Promise<{ rehearsals: Rehearsal[]; at: string } | null> {
  return (await env.KV.get(toldKey(danceId), "json")) as { rehearsals: Rehearsal[]; at: string } | null;
}

export async function putTold(env: Env, danceId: string, rehearsals: Rehearsal[], now: Date): Promise<void> {
  await put(env, toldKey(danceId), JSON.stringify({ rehearsals, at: now.toISOString() }));
}

/** Step 4: when the leaders were tagged about going over budget. Its own key; written once. */
export async function getOverBudgetTag(env: Env, danceId: string): Promise<string | null> {
  return env.KV.get(overBudgetKey(danceId));
}

export async function putOverBudgetTag(env: Env, danceId: string, now: Date): Promise<void> {
  await put(env, overBudgetKey(danceId), now.toISOString());
}

/** Step 4: when the booking sheet check was last switched on, so dances made after it get their first rehearsals posted. */
export async function getCalendarOnAt(env: Env): Promise<string | null> {
  return env.KV.get(CALENDAR_ON_AT);
}

export async function putCalendarOnAt(env: Env, now: Date): Promise<void> {
  await env.KV.put(CALENDAR_ON_AT, now.toISOString());
}

/** Step 4: what the bot last read from the booking sheet for a dance. Only the booking sheet check writes it. */
export async function getBookings(env: Env, danceId: string): Promise<BookingSnapshot | null> {
  return (await env.KV.get(bookingsKey(danceId), "json")) as BookingSnapshot | null;
}

export async function putBookings(env: Env, snapshot: BookingSnapshot): Promise<void> {
  await put(env, bookingsKey(snapshot.danceId), JSON.stringify(snapshot));
}

/** Step 4: each ongoing dance's calendar colour, by danceKey. */
export async function getCalendarColours(env: Env): Promise<Record<string, string>> {
  return ((await env.KV.get(COLOURS_KEY, "json")) as Record<string, string> | null) ?? {};
}

export async function putCalendarColours(env: Env, colours: Record<string, string>): Promise<void> {
  await put(env, COLOURS_KEY, JSON.stringify(colours));
}

export async function getCast(env: Env, danceId: string): Promise<CastRecord | null> {
  return (await env.KV.get(castKey(danceId), "json")) as CastRecord | null;
}

/**
 * Changes the cast without undoing what someone else just did: re-reads it
 * right before writing (starting from the approved lineup the first time),
 * and `change` only touches the fields its action owns.
 */
export async function updateCast(
  env: Env,
  danceId: string,
  change: (current: CastRecord) => CastRecord | null,
  now = new Date(),
): Promise<CastRecord | null> {
  let current = await getCast(env, danceId);
  if (!current) {
    const lineup = await getLineup(env, danceId);
    if (lineup?.channel) current = castFromLineup(lineup, now);
    else if ((await getDance(env, danceId))?.diamonds) current = startCast(danceId, now);
    else return null;
  }
  // A Diamonds set: everyone who signed up since the last write comes in first.
  if (current.set) current = mergeSignups(current, (await listSignups(env, danceId)).map((v) => v.signup), now);
  const next = change(current);
  if (!next) return null;
  // Lock, Cancel, the role and step 7's marks are never undone by a write that started
  // before them: carry them over from what's stored now.
  const stored = await getCast(env, danceId);
  for (const k of ["locked", "cancelled", "roleId", "activeAt", "finalCheck", "finished"] as const) {
    if (stored?.[k] && !next[k]) (next as unknown as Record<string, unknown>)[k] = stored[k];
  }
  await put(env, castKey(danceId), JSON.stringify(next));
  return next;
}

const songPrefix = (id: string) => `dance-song:${id}:`;

/**
 * A Diamonds set's songs, oldest first. Each song is its own key, so two
 * directors adding or changing different songs at once never undo each
 * other. KV lists can be a minute behind, so `fresh` (what was just written
 * or deleted) wins over what the list says.
 */
export async function getSongs(env: Env, danceId: string, fresh: { song?: SongRecord; gone?: string } = {}): Promise<SongRecord[]> {
  const ids = new Set((await listKeys(env, songPrefix(danceId))).map((k) => k.slice(songPrefix(danceId).length)));
  if (fresh.song) ids.add(fresh.song.id);
  if (fresh.gone) ids.delete(fresh.gone);
  const songs = await Promise.all([...ids].map((id) => (fresh.song?.id === id ? fresh.song : getSong(env, danceId, id))));
  return songs.filter((x): x is SongRecord => !!x).sort((a, b) => a.at.localeCompare(b.at) || a.name.localeCompare(b.name));
}

export async function getSong(env: Env, danceId: string, songId: string): Promise<SongRecord | null> {
  return (await env.KV.get(`${songPrefix(danceId)}${songId}`, "json")) as SongRecord | null;
}

export async function putSong(env: Env, danceId: string, song: SongRecord): Promise<void> {
  await put(env, `${songPrefix(danceId)}${song.id}`, JSON.stringify(song));
}

export async function deleteSong(env: Env, danceId: string, songId: string): Promise<void> {
  await env.KV.delete(`${songPrefix(danceId)}${songId}`);
}

/** What a Diamonds set's card and panel are drawn with. */
export async function setView(
  env: Env,
  danceId: string,
  fresh: { cast?: CastRecord | null; songs?: SongRecord[]; bookings?: BookingSnapshot | null } = {},
): Promise<SetView> {
  const [cast, songs, settings, bookings] = await Promise.all([
    fresh.cast !== undefined ? fresh.cast : getCast(env, danceId),
    fresh.songs ?? getSongs(env, danceId),
    getDanceSettings(env),
    fresh.bookings !== undefined ? fresh.bookings : isEnabled(env, "dance_calendar").then((on) => (on ? getBookings(env, danceId) : null)),
  ]);
  return { cast, songs, bookingUrl: settings.bookingUrl, bookings };
}

export async function getLineup(env: Env, danceId: string): Promise<LineupRecord | null> {
  return (await env.KV.get(lineupKey(danceId), "json")) as LineupRecord | null;
}

export async function putLineup(env: Env, lineup: LineupRecord): Promise<void> {
  await put(env, lineupKey(lineup.danceId), JSON.stringify(lineup));
}

/**
 * Changes the lineup without undoing what someone else just did: re-reads it
 * right before writing, and `change` only touches the fields its action owns.
 * Returns null (and writes nothing) if `change` does.
 */
export async function updateLineup(
  env: Env,
  danceId: string,
  change: (current: LineupRecord) => LineupRecord | null,
): Promise<LineupRecord | null> {
  const current = (await getLineup(env, danceId)) ?? emptyLineup(danceId);
  const next = change(current);
  if (!next) return null;
  await putLineup(env, next);
  return next;
}

export async function getJobMarks(env: Env, danceId: string): Promise<DanceJobMarks> {
  return ((await env.KV.get(jobMarksKey(danceId), "json")) as DanceJobMarks | null) ?? {};
}

export async function putJobMarks(env: Env, danceId: string, marks: DanceJobMarks): Promise<void> {
  await put(env, jobMarksKey(danceId), JSON.stringify(marks));
}

/* ------------------------------------------------- step 5: when2dance */

const w2dTabKey = (user: string) => `w2d-tab:${user}`;
const W2D_TABS = "w2d-tabs";
const w2dBaseKey = (id: string, tab: string) => `dance-w2d-base:${id}:${encodeURIComponent(tab).slice(0, 300)}`;

export async function getW2dTab(env: Env, userId: string): Promise<string | null> {
  const got = (await env.KV.get(w2dTabKey(userId), "json")) as { tab: string } | null;
  return got?.tab ?? null;
}

export async function putW2dTab(env: Env, userId: string, tab: string, now = new Date()): Promise<void> {
  await put(env, w2dTabKey(userId), JSON.stringify({ tab, at: now.toISOString() }));
}

export async function getW2dTabs(env: Env): Promise<{ tabs: string[]; at: string } | null> {
  return (await env.KV.get(W2D_TABS, "json")) as { tabs: string[]; at: string } | null;
}

export async function putW2dTabs(env: Env, tabs: string[], now = new Date()): Promise<void> {
  await put(env, W2D_TABS, JSON.stringify({ tabs, at: now.toISOString() }));
}

export async function getW2dBaseline(env: Env, danceId: string, tab: string): Promise<Baseline | null> {
  return (await env.KV.get(w2dBaseKey(danceId, tab), "json")) as Baseline | null;
}

export async function putW2dBaseline(env: Env, danceId: string, tab: string, base: Baseline): Promise<void> {
  // Gone a while after the dance is: a baseline is only read while sign-ups run.
  await put(env, w2dBaseKey(danceId, tab), JSON.stringify(base), { expirationTtl: 200 * 24 * 60 * 60 });
}

const w2dNamesKey = (id: string) => `dance-w2d-names:${id}`;

/** The tabs that existed when the dance was posted, so a tab made later is known to be new. */
export async function getW2dPostedNames(env: Env, danceId: string): Promise<string[] | null> {
  return (await env.KV.get(w2dNamesKey(danceId), "json")) as string[] | null;
}

export async function putW2dPostedNames(env: Env, danceId: string, names: string[]): Promise<void> {
  await put(env, w2dNamesKey(danceId), JSON.stringify(names), { expirationTtl: 200 * 24 * 60 * 60 });
}

/** The 15-minute check saw their tab change: the same "done" as their own press. */
/** Edit dance: new dates (or when2dance switched on) take the tick off, for the check to decide again. */
export async function clearDates(env: Env, danceId: string, userId: string): Promise<void> {
  await env.KV.delete(datesKey(danceId, userId));
}

/**
 * Edit dance: the dance's dates moved, or when2dance was switched on, so the check
 * reads every tab afresh for it: anything highlighted in the dance's dates ticks,
 * as with when2dance_any_highlight. Kept as long as the dance could need it.
 */
export async function markW2dRescan(env: Env, danceId: string, now = new Date()): Promise<void> {
  await put(env, `dance-w2d-rescan:${danceId}`, JSON.stringify({ at: now.toISOString() }), { expirationTtl: 180 * 24 * 3600 });
}

export async function hasW2dRescan(env: Env, danceId: string): Promise<boolean> {
  return !!(await env.KV.get(`dance-w2d-rescan:${danceId}`));
}

export async function markDatesByBot(env: Env, danceId: string, userId: string, now = new Date()): Promise<void> {
  await put(env, datesKey(danceId, userId), JSON.stringify({ at: now.toISOString(), by: "bot" }));
}

/** Every posted dance, for the morning job. */
export async function listDances(env: Env): Promise<DanceRecord[]> {
  const out: DanceRecord[] = [];
  for (const key of await listKeys(env, "dance:")) {
    const d = (await env.KV.get(key, "json")) as DanceRecord | null;
    if (d) out.push(d);
  }
  return out;
}

/**
 * What the card and panel need from step 2, or undefined while it's off, so
 * they look exactly as in step 1.
 */
export async function lineupView(
  env: Env,
  danceId: string,
  fresh?: LineupRecord | null,
  /** Set right after the switch changes: the flag read is cached for a minute. */
  on?: boolean,
  freshCast?: CastRecord | null,
  lockOn?: boolean,
  freshBookings?: BookingSnapshot | null,
): Promise<LineupView | undefined> {
  if (!(on ?? (await isEnabled(env, "dance_lineup")))) return undefined;
  const [lineup, settings, lock] = await Promise.all([
    fresh !== undefined ? fresh : getLineup(env, danceId),
    getDanceSettings(env),
    lockOn ?? isEnabled(env, "dance_lock"),
  ]);
  if (!lock || !lineup?.channel) return { lineup, adIds: settings.adIds };
  const [cast, bookings] = await Promise.all([
    freshCast !== undefined ? freshCast : getCast(env, danceId),
    // Step 4's running cost, only while it's switched on.
    freshBookings !== undefined ? freshBookings : isEnabled(env, "dance_calendar").then((on) => (on ? getBookings(env, danceId) : null)),
  ]);
  return { lineup, adIds: settings.adIds, lock: { cast, bookingUrl: settings.bookingUrl, bookings } };
}

/**
 * A KV write, tried again after a pause if it's refused: KV allows about one
 * write a second to the same key.
 */
async function put(env: Env, key: string, value: string, options?: KVNamespacePutOptions): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await env.KV.put(key, value, options);
      return;
    } catch (err) {
      if (attempt >= 2) throw err;
      await new Promise((r) => setTimeout(r, 1100));
    }
  }
}

export async function getDance(env: Env, id: string): Promise<DanceRecord | null> {
  return (await env.KV.get(danceKey(id), "json")) as DanceRecord | null;
}

async function putDance(env: Env, dance: DanceRecord): Promise<void> {
  // A draft nobody posts goes away by itself after a day.
  await put(
    env,
    danceKey(dance.id),
    JSON.stringify(dance),
    dance.stage === "signups" ? undefined : { expirationTtl: 24 * 60 * 60 },
  );
}

/** One dancer's sign-up, with their when2dance and payment ticks laid on. */
export async function getSignup(env: Env, danceId: string, userId: string): Promise<SignupRecord | null> {
  const [base, dates, paid] = await Promise.all([
    env.KV.get(`${signupPrefix(danceId)}${userId}`, "json") as Promise<SignupRecord | null>,
    env.KV.get(datesKey(danceId, userId), "json") as Promise<{ at: string } | null>,
    env.KV.get(paidKey(danceId, userId), "json") as Promise<SignupRecord["paid"] | null>,
  ]);
  if (!base) return null;
  return {
    danceId: base.danceId,
    userId: base.userId,
    name: base.name,
    signedUpAt: base.signedUpAt,
    ...(dates ? { datesAt: dates.at } : {}),
    ...(paid ? { paid } : {}),
  };
}

export async function getReceipt(env: Env, danceId: string, userId: string): Promise<ReceiptRecord | null> {
  return (await env.KV.get(`${receiptPrefix(danceId)}${userId}`, "json")) as ReceiptRecord | null;
}

async function listKeys(env: Env, prefix: string): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix, ...(cursor ? { cursor } : {}) });
    names.push(...page.keys.map((k) => k.name));
    cursor = page.list_complete ? undefined : (page as { cursor?: string }).cursor;
  } while (cursor);
  return names;
}

/**
 * Everyone signed up, with their receipts. KV lists can be up to a minute
 * behind, so `fresh` (whatever was just written) wins over what the list says.
 */
export async function listSignups(
  env: Env,
  danceId: string,
  fresh: { signup?: SignupRecord; receipt?: ReceiptRecord; signups?: SignupRecord[] } = {},
): Promise<SignupView[]> {
  const ids = new Set<string>();
  for (const key of await listKeys(env, signupPrefix(danceId))) ids.add(key.slice(signupPrefix(danceId).length));
  const freshSignups = new Map((fresh.signups ?? []).map((s) => [s.userId, s]));
  if (fresh.signup) freshSignups.set(fresh.signup.userId, fresh.signup);
  for (const id of freshSignups.keys()) ids.add(id);
  const views = await Promise.all(
    [...ids].map(async (userId) => {
      const signup = freshSignups.get(userId) ?? (await getSignup(env, danceId, userId));
      if (!signup) return null;
      const receipt =
        fresh.receipt?.userId === userId ? fresh.receipt : await getReceipt(env, danceId, userId);
      return { signup, ...(receipt ? { receipt } : {}) } as SignupView;
    }),
  );
  return views
    .filter((v): v is SignupView => !!v)
    .sort((a, b) => a.signup.signedUpAt.localeCompare(b.signup.signedUpAt));
}

/* -------------------------------------------------------------------------- */
/* Starting a dance                                                            */
/* -------------------------------------------------------------------------- */

export async function saveDraft(
  env: Env,
  fields: Omit<DanceRecord, "id" | "createdAt" | "stage">,
  now = new Date(),
): Promise<DanceRecord> {
  const random = crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36).padStart(4, "0");
  const dance: DanceRecord = {
    ...fields,
    id: danceIdFor(fields.name, random),
    createdAt: now.toISOString(),
    stage: "draft",
  };
  await putDance(env, dance);
  return dance;
}

/**
 * Edit dance (flag dance_deposit_edit): a posted dance, saved as edited. The
 * checks are in the caller (danceEdit.ts); this only writes. A posted dance's
 * record is written nowhere else, and edits wait 90 seconds for each other,
 * so nothing else is overwritten.
 */
export async function savePostedDance(env: Env, next: DanceRecord): Promise<DanceRecord> {
  if (next.stage !== "signups") throw new Error("Only a posted dance can change here.");
  await putDance(env, next);
  return next;
}

/**
 * Before a posted dance's deposit changes: each receipt, and each "said they
 * paid" not yet confirmed, keeps the deposit it was for. Already kept: unchanged.
 * Returns the view as it now reads.
 */
export async function keepAskedDeposit(env: Env, view: SignupView, cents: number): Promise<SignupView> {
  const { receipt, signup } = view;
  if (receipt) {
    if (receipt.depositCents !== undefined) return view;
    const kept = { ...receipt, depositCents: cents };
    await put(env, `${receiptPrefix(receipt.danceId)}${receipt.userId}`, JSON.stringify(kept));
    return { ...view, receipt: kept };
  }
  if (signup.paid && signup.paid.depositCents === undefined) {
    const paid = { ...signup.paid, depositCents: cents };
    await put(env, paidKey(signup.danceId, signup.userId), JSON.stringify(paid));
    return { ...view, signup: { ...signup, paid } };
  }
  return view;
}

/** Saves changes to a draft (the form's Edit details pages). Only a draft. */
export async function updateDraft(env: Env, dance: DanceRecord): Promise<DanceRecord | null> {
  // Read again just before writing: a draft someone has started posting is never written back as a draft.
  const now = await getDance(env, dance.id);
  if (!now || now.stage !== "draft" || dance.stage !== "draft") return null;
  const next = { ...dance, rev: Math.max(now.rev ?? 0, dance.rev ?? 0) + 1 };
  await putDance(env, next);
  return next;
}

export async function discardDraft(env: Env, dance: DanceRecord): Promise<void> {
  if (dance.stage === "draft") await env.KV.delete(danceKey(dance.id));
}

/**
 * Posts the card, the private thread with its pinned panel, and the sign-up
 * message. The card is the one thing that must work; the rest is done step by
 * step and saved as it goes, and anything that fails is reported rather than
 * hidden.
 */
export async function publishDance(
  env: Env,
  draft: DanceRecord,
  now = new Date(),
  /** Who pressed Post, so the leader's own sign-up carries their name. */
  poster?: { id: string; name: string },
): Promise<{ dance: DanceRecord; problems: string[]; leaderSignup?: SignupView }> {
  const problems: string[] = [];
  const settings = await getDanceSettings(env);
  // Everything is written once, at the end: KV refuses rapid writes to one key.
  const dance: DanceRecord = { ...draft, stage: "signups", postedAt: now.toISOString() };

  const lineup: LineupView | undefined = dance.diamonds
    ? { lineup: null, adIds: [], set: { cast: null, songs: [], bookingUrl: settings.bookingUrl } }
    : (await isEnabled(env, "dance_lineup"))
      ? { lineup: null, adIds: settings.adIds, when2danceUrl: settings.when2danceUrl ?? null }
      : undefined;
  const card = await postToChannelByName(env, env.GUILD_DANCE_ID, env.CH_DANCE_LEADER_BOT, cardPayload(dance, 0, now, lineup));
  dance.card = { channelId: card.channelId, messageId: card.id };

  const members = [
    // A test dance leaves the AD out, so testing never pulls them in. A Diamonds set has no AD.
    ...new Set([
      dance.leaderId,
      ...dance.coLeaderIds,
      ...(dance.supportingLeaderId ? [dance.supportingLeaderId] : []),
      ...(dance.test || dance.diamonds ? [] : settings.adIds),
    ]),
  ];
  try {
    dance.threadId = await createPrivateThread(env, card.channelId, `${dance.name} · leader thread`);
  } catch (err) {
    problems.push(`Couldn't open the private thread (${String(err)}). The bot may need Create Private Threads in #${env.CH_DANCE_LEADER_BOT}.`);
  }
  if (dance.threadId) {
    const threadId = dance.threadId;
    for (const id of members) {
      try {
        await addThreadMember(env, threadId, id);
      } catch (err) {
        problems.push(`Couldn't add <@${id}> to the thread (${String(err)}).`);
      }
    }

    try {
      const panel = await postMessage(env, threadId, panelPayload(dance, [], now, lineup, { depositEdit: await isEnabled(env, "dance_deposit_edit") }));
      dance.panel = { channelId: threadId, messageId: panel.id };
      try {
        await pinMessage(env, threadId, panel.id);
      } catch (err) {
        problems.push(`Couldn't pin the panel (${String(err)}). The bot may need Pin Messages.`);
      }
      await postMessage(env, threadId, threadWelcome(dance, members));
      await editMessage(env, card.channelId, card.id, cardPayload(dance, 0, now, lineup));
      // The stage it starts at, so the first change is posted (nothing is posted for this one).
      await noteStageChange(env, { ...dance, threadId }, cardStage(dance, 0, now, lineup).stage, "", { fresh: true, now });
    } catch (err) {
      problems.push(`Couldn't post the panel in the thread (${String(err)}).`);
    }
  }

  // A Diamonds set: in the post the director gave, or a new #perf-opportunities post.
  if (dance.diamonds && (dance.diamonds.postChannelId || !dance.test)) {
    try {
      const venmo = (await isEnabled(env, "dance_venmo")) && (await isEnabled(env, "dances"));
      dance.signupPost = await postSetSignup(env, dance, signupPostPayload(dance, settings.when2danceUrl, { venmo }));
    } catch (err) {
      problems.push(`Couldn't post the sign-up message (${String(err)}). Sign up won't show until it's posted: tell a director.`);
    }
    try {
      await putDance(env, dance);
    } catch (err) {
      problems.push(`Everything was posted, but the bot couldn't save it (${String(err)}), so Sign up won't work. Tell a director.`);
    }
    return { dance, problems };
  }

  // The test mark the leader saw in the preview decides, not today's setting.
  const channel = signupChannel(env, { test: dance.test });
  try {
    const venmo = (await isEnabled(env, "dance_venmo")) && (await isEnabled(env, "dances"));
    // Started with a deadline already passed: posted as the morning job would leave it.
    const closed = deadlinePassed(dance, now);
    const post = await postToChannelByName(env, env.GUILD_DANCE_ID, channel, signupPostPayload(dance, settings.when2danceUrl, { venmo, closed }));
    dance.signupPost = { channelId: post.channelId, messageId: post.id };
    // Marked as the morning job would, so a later redraw (the Venmo switch) keeps the passed wording.
    if (closed) await putJobMarks(env, dance.id, { ...(await getJobMarks(env, dance.id)), postClosedAt: now.toISOString() }).catch(() => undefined);
  } catch (err) {
    problems.push(`Couldn't post the sign-up message in #${channel} (${String(err)}).`);
  }
  if (dance.signupPost && !dance.diamonds) {
    try {
      const threadId = await createThreadOnMessage(env, dance.signupPost.channelId, dance.signupPost.messageId, `${dance.name} sign-ups`);
      dance.signupPost.threadId = threadId;
      const reactors = await dumpReactors(env, dance.dumpUrl);
      // Kept for the panel's first redraw, so the reactions aren't read from Discord twice in a row.
      if (dance.dumpUrl) await env.KV.put(`dance-dumpreact:${dance.id}`, JSON.stringify(reactors), { expirationTtl: 600 }).catch(() => {});
      const tag = reactorsPayload(dance, reactors);
      if (tag) for (const part of splitPayload(tag)) await postMessage(env, threadId, part);
    } catch (err) {
      problems.push(`Couldn't start the sign-up thread or tag the dump reactions (${String(err)}).`);
    }
  }

  let saved = false;
  try {
    await putDance(env, dance);
    saved = true;
  } catch (err) {
    problems.push(`Everything was posted, but the bot couldn't save it (${String(err)}), so Sign up won't work. Tell a director.`);
  }
  const leaderSignup = saved && dance.signupPost ? await leadersJoin(env, dance, poster, now, problems) : undefined;
  // Every director joins the leader thread too (Alina, Dec 23; flag dance_thread_directors), quietly: being
  // added pings nobody, and the welcome tagged only the leaders and the AD. Last, after the save, so a slow
  // Discord can't hold up the dance itself. Not test dances; not Diamonds sets, which have no AD either.
  if (dance.threadId && !dance.test && !dance.diamonds && (await isEnabled(env, "dance_thread_directors"))) {
    const threadId = dance.threadId;
    const already = new Set([dance.leaderId, ...dance.coLeaderIds, ...(dance.supportingLeaderId ? [dance.supportingLeaderId] : []), ...settings.adIds]);
    const ids = [...new Set(await getDirectorIds(env))].filter((d) => !already.has(d));
    // A director who isn't in the dance server can't be added; nothing for the leader to do about it.
    const results = await Promise.allSettled(ids.map((id) => addThreadMember(env, threadId, id)));
    results.forEach((r, i) => r.status === "rejected" && console.error("director not added to leader thread", dance.id, ids[i], r.reason));
  }
  return { dance, problems, ...(leaderSignup ? { leaderSignup } : {}) };
}

/**
 * With sign-ups joining the lineup (Alina, Dec 23): the leader and co-leaders
 * dance too, so they're signed up as the post goes up and asked for
 * when2dance and the deposit like everyone. The leader sees it right after
 * Post; co-leaders are tagged in the leader thread with a button for theirs.
 * A supporting leader only joins by pressing Sign up. A leader who isn't
 * dancing is unticked with Pick dancers, or set to $0 at lock.
 */
async function leadersJoin(
  env: Env,
  dance: DanceRecord,
  poster: { id: string; name: string } | undefined,
  now: Date,
  problems: string[],
): Promise<SignupView | undefined> {
  if (dance.diamonds || !(await signupLineupSince(env))) return undefined;
  // A supporting leader joins only by pressing Sign up, even if also listed as a co-leader.
  const ids = [...new Set([dance.leaderId, ...dance.coLeaderIds])].filter((id) => id !== dance.supportingLeaderId);
  const joined: SignupRecord[] = [];
  let leaderView: SignupView | undefined;
  for (const id of ids) {
    try {
      const name = id === poster?.id ? poster.name : ((await memberName(env, env.GUILD_DANCE_ID, id)) ?? id);
      const { view } = await signUp(env, dance, { id, name }, now);
      joined.push(view.signup);
      if (id === dance.leaderId) leaderView = view;
    } catch (err) {
      problems.push(`Couldn't sign <@${id}> up (${String(err)}). They can press **Sign up** on the post.`);
    }
  }
  // Tagged in the thread: co-leaders, and the leader too when someone else (a director) pressed Post.
  const coLeaders = [...(poster?.id !== dance.leaderId ? [dance.leaderId] : []), ...dance.coLeaderIds].filter((id) => joined.some((s) => s.userId === id));
  if (coLeaders.length && dance.threadId) {
    try {
      await postMessage(env, dance.threadId, leadersJoinedPayload(dance, coLeaders));
    } catch (err) {
      problems.push(`Couldn't tag the co-leaders in the thread (${String(err)}). They can press **Sign up** on the post.`);
    }
  }
  if (joined.length) await refreshDance(env, dance, { signups: joined }, now);
  return leaderView;
}

/**
 * Co-leaders Edit dance added after Post: signed up and tagged in the leader
 * thread, as leadersJoin does at Post. Majors only, with sign-ups joining the
 * lineup; a supporting leader joins by pressing Sign up. Returns the new sign-ups.
 */
export async function addedLeadersJoin(env: Env, dance: DanceRecord, ids: string[], now: Date, problems: string[]): Promise<SignupRecord[]> {
  if (dance.diamonds || !ids.length || !(await signupLineupSince(env))) return [];
  const joined: SignupRecord[] = [];
  for (const id of ids.filter((i) => i !== dance.supportingLeaderId)) {
    try {
      const name = (await memberName(env, env.GUILD_DANCE_ID, id)) ?? id;
      const { view, created } = await signUp(env, dance, { id, name }, now);
      if (created) joined.push(view.signup);
    } catch (err) {
      problems.push(`Couldn't sign <@${id}> up (${String(err)}). They can press **Sign up** on the post.`);
    }
  }
  if (joined.length && dance.threadId) {
    try {
      await postMessage(env, dance.threadId, leadersJoinedPayload(dance, joined.map((j) => j.userId)));
    } catch (err) {
      problems.push(`Couldn't tag the new co-leaders in the thread (${String(err)}). They can press **Sign up** on the post.`);
    }
  }
  return joined;
}

/** The #perf-opportunities forum in the dance server, or null if it can't be found. */
export async function findPerfForum(env: Env): Promise<string | null> {
  const forums = (await listGuildChannels(env, env.GUILD_DANCE_ID)).filter((c) => c.type === 15);
  const m = matchChannel(forums, PERF_FORUM);
  return m.ok ? m.id : null;
}

/**
 * A Diamonds set's sign-up message: a reply in the post the director gave
 * (reopened first if it was archived), or else a new #perf-opportunities post.
 */
async function postSetSignup(env: Env, dance: DanceRecord, payload: MessagePayload): Promise<{ channelId: string; messageId: string }> {
  const where = dance.diamonds?.postChannelId;
  if (where) {
    const channel = await getChannel(env, where);
    if (channel.thread_metadata?.locked) throw new Error("that post is locked, so the bot can't reply in it");
    if (channel.thread_metadata?.archived) await unarchiveThread(env, where);
    const msg = await postMessage(env, where, payload);
    return { channelId: where, messageId: msg.id };
  }
  const forum = await findPerfForum(env);
  if (!forum) throw new Error(`couldn't find the #${PERF_FORUM} forum`);
  const post = await createForumPost(env, forum, dance.name, payload);
  // In a forum, the first message's id is the post's own id.
  return { channelId: post.id, messageId: post.id };
}

/**
 * Marks a draft as being posted, so a second press of Post (a double tap, or
 * another device) is refused instead of posting everything twice. KV can't
 * make this airtight, but it closes the realistic window.
 */
export async function claimForPosting(env: Env, draft: DanceRecord): Promise<void> {
  await putDance(env, { ...draft, stage: "posting" });
}

/**
 * The dump post's reactors for the panel, kept 10 minutes: the panel is
 * redrawn on every sign-up, and Discord limits reading reactions.
 */
async function cachedDumpReactors(env: Env, danceId: string, dumpUrl: string): Promise<string[] | null> {
  const key = `dance-dumpreact:${danceId}`;
  const kept = (await env.KV.get(key, "json")) as string[] | null;
  if (kept) return kept;
  const got = await dumpReactorsOrNull(env, dumpUrl);
  if (got) await env.KV.put(key, JSON.stringify(got), { expirationTtl: 600 }).catch(() => {});
  return got;
}

/** Like dumpReactors, but null if any page couldn't be read. */
async function dumpReactorsOrNull(env: Env, dumpUrl: string): Promise<string[] | null> {
  const link = parseMessageLink(dumpUrl);
  if (!link) return null;
  const all = new Set<string>();
  try {
    for (const emoji of ["🔥", "🤍"]) {
      let after: string | undefined;
      for (let page = 0; page < 10; page++) {
        const got = await reactors(env, link.channelId, link.messageId, emoji, after);
        got.forEach((id) => all.add(id));
        if (got.length < 100) break;
        after = got[got.length - 1]!.replace(/^bot:/, "");
      }
    }
  } catch (err) {
    console.error("reading the dump post's reactions failed", err);
    return null;
  }
  return [...all].filter((id) => !id.startsWith("bot:"));
}

/** Where `/dance setup signups_join_lineup` keeps when it was switched on: only sign-ups from then join. */
export const SIGNUP_LINEUP_SINCE = "config:dances.signup_lineup_since";

/** When sign-ups started joining the lineup, or null while that (or picking the lineup) is off. */
export async function signupLineupSince(env: Env, lineupOn?: boolean): Promise<string | null> {
  const [on, lineup, since] = await Promise.all([
    isEnabled(env, "dance_signup_lineup"),
    lineupOn ?? isEnabled(env, "dance_lineup"),
    env.KV.get(SIGNUP_LINEUP_SINCE),
  ]);
  return on && lineup && since ? since : null;
}

/** Everyone who reacted 🔥 (Majors) or 🤍 (trainees) on the dump post, all pages. */
async function dumpReactors(env: Env, dumpUrl: string | undefined): Promise<string[]> {
  const link = dumpUrl ? parseMessageLink(dumpUrl) : null;
  if (!link) return [];
  const all = new Set<string>();
  for (const emoji of ["🔥", "🤍"]) {
    let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const got = await reactors(env, link.channelId, link.messageId, emoji, after).catch(() => [] as string[]);
      got.forEach((id) => all.add(id));
      if (got.length < 100) break;
      after = got[got.length - 1]!.replace(/^bot:/, "");
    }
  }
  return [...all].filter((id) => !id.startsWith("bot:"));
}

/* -------------------------------------------------------------------------- */
/* Sign-ups                                                                    */
/* -------------------------------------------------------------------------- */

/** Opens (or creates) someone's sign-up. */
export async function signUp(
  env: Env,
  dance: DanceRecord,
  user: { id: string; name: string },
  now = new Date(),
): Promise<{ view: SignupView; created: boolean }> {
  const existing = await getSignup(env, dance.id, user.id);
  const receipt = await getReceipt(env, dance.id, user.id);
  if (existing) return { view: { signup: existing, ...(receipt ? { receipt } : {}) }, created: false };
  const signup: SignupRecord = {
    danceId: dance.id,
    userId: user.id,
    name: user.name,
    signedUpAt: now.toISOString(),
  };
  await put(env, `${signupPrefix(dance.id)}${user.id}`, JSON.stringify(signup));
  return { view: { signup, ...(receipt ? { receipt } : {}) }, created: true };
}

export async function markDates(
  env: Env,
  dance: DanceRecord,
  user: { id: string; name: string },
  now = new Date(),
): Promise<SignupView> {
  const { view } = await signUp(env, dance, user, now);
  if (view.signup.datesAt) return view;
  const at = now.toISOString();
  await put(env, datesKey(dance.id, user.id), JSON.stringify({ at }));
  return { ...view, signup: { ...view.signup, datesAt: at } };
}

/**
 * A dancer saying they paid. Posts it to #member-deposits for a director to
 * check, with the screenshot for Zelle. Saying so twice posts twice, which is
 * right for a second Zelle screenshot and harmless otherwise.
 */
export async function markPaid(
  env: Env,
  dance: DanceRecord,
  user: { id: string; name: string },
  method: "zelle" | "venmo",
  screenshot?: { url: string; filename: string },
  now = new Date(),
): Promise<SignupView> {
  const { view } = await signUp(env, dance, user, now);
  if (view.receipt) return view;
  const payload = depositCheckPayload(dance, user.id, method);
  if (method === "zelle" && screenshot) {
    const channelId = await resolveChannelId(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS);
    await postMessageWithFileFrom(env, channelId, payload, screenshot);
  } else {
    await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS, payload);
  }
  const paid = { method, at: now.toISOString() };
  await put(env, paidKey(dance.id, user.id), JSON.stringify(paid));
  return { ...view, signup: { ...view.signup, paid } };
}

/**
 * Step 6: a receipt from a Venmo payment, ticked by the bot or picked by a
 * director in #member-deposits. Keeps an earlier receipt if there is one.
 */
export async function saveVenmoReceipt(
  env: Env,
  danceId: string,
  userId: string,
  by: string,
  venmo: NonNullable<ReceiptRecord["venmo"]>,
  now = new Date(),
  /**
   * Edit dance raised the deposit. shortCents: what this dancer still owes, so a
   * director's pick for someone already received adds the payment only while
   * they're short (otherwise it's the same payment seen twice). stampCents: a new
   * receipt counts for this much (a payment of the old amount), not the deposit.
   */
  opts: { shortCents?: number; stampCents?: number } = {},
): Promise<ReceiptRecord> {
  const existing = await getReceipt(env, danceId, userId);
  if (existing) {
    // A director tying another payment to someone still short after a raised deposit: it's added. Once per payment.
    if (by === "venmo" || !(opts.shortCents && opts.shortCents > 0)) return existing;
    if (existing.venmo?.paymentId === venmo.paymentId || existing.topUps?.some((t) => t.paymentId === venmo.paymentId)) return existing;
    const topped: ReceiptRecord = { ...existing, topUps: [...(existing.topUps ?? []), { paymentId: venmo.paymentId, cents: venmo.cents }] };
    await put(env, `${receiptPrefix(danceId)}${userId}`, JSON.stringify(topped));
    return topped;
  }
  const receipt: ReceiptRecord = { danceId, userId, by, at: now.toISOString(), venmo, ...(opts.stampCents !== undefined ? { depositCents: opts.stampCents } : {}) };
  await put(env, `${receiptPrefix(danceId)}${userId}`, JSON.stringify(receipt));
  return receipt;
}

/** A director confirming a deposit arrived. Directors only; checked here too. */
export async function receive(
  env: Env,
  dance: DanceRecord,
  userId: string,
  by: string,
  now = new Date(),
): Promise<
  | { ok: true; receipt: ReceiptRecord; message: ReturnType<typeof depositReceivedPayload>; signup: SignupRecord | null }
  | { ok: false; reason: string }
> {
  const directorIds = await getDirectorIds(env);
  if (!directorIds.includes(by)) return { ok: false, reason: "Only directors can confirm deposits." };
  const existing = await getReceipt(env, dance.id, userId);
  const signup = await getSignup(env, dance.id, userId);
  const asked = signup?.paid?.depositCents;
  const receipt: ReceiptRecord = existing ?? { danceId: dance.id, userId, by, at: now.toISOString(), ...(asked !== undefined ? { depositCents: asked } : {}) };
  if (!existing) await put(env, `${receiptPrefix(dance.id)}${userId}`, JSON.stringify(receipt));
  return {
    ok: true,
    receipt,
    signup,
    message: depositReceivedPayload(dance, userId, signup?.paid?.method, receipt.by),
  };
}

/**
 * Brings the card and the pinned panel up to date. Best-effort: a stale panel
 * is fixed by the next press, and must never fail a dancer's sign-up.
 */
export async function refreshDance(
  env: Env,
  dance: DanceRecord,
  fresh: {
    signup?: SignupRecord;
    /** Several just-written sign-ups at once (step 5's check ticks a few in one go). */
    signups?: SignupRecord[];
    receipt?: ReceiptRecord;
    lineup?: LineupRecord;
    lineupOn?: boolean;
    cast?: CastRecord;
    lockOn?: boolean;
    bookings?: BookingSnapshot | null;
    /** The message just posted already says the stage (the deadline tag): save it without a stage post. */
    quietStage?: boolean;
    songs?: SongRecord[];
    /** Change deposit's switch, just set (a read-back can be a minute stale). */
    depositEditOn?: boolean;
  } = {},
  now = new Date(),
): Promise<void> {
  try {
    const views = await listSignups(env, dance.id, fresh);
    // The card and panel show the lineup as the leader saved it (Alina, Dec 23): sign-ups start out
    // ticked in Pick dancers (flag dance_signup_lineup), but join only when the leader saves it.
    const freshLineup = fresh.lineup;
    const since = dance.diamonds ? null : await signupLineupSince(env, fresh.lineupOn);
    const lineup = dance.diamonds
      ? await setView(env, dance.id, fresh).then((set): LineupView => ({ lineup: null, adIds: [], set }))
      : await lineupView(env, dance.id, freshLineup, fresh.lineupOn, fresh.cast, fresh.lockOn, fresh.bookings);
    if (lineup && !dance.diamonds) lineup.when2danceUrl = (await getDanceSettings(env)).when2danceUrl ?? null;
    if (since && lineup && !lineup.lineup?.channel) {
      // Who reacted on the dump post, for the panel. Left off if Discord can't be read, rather than showing "Nobody".
      lineup.autoJoin = { interested: dance.dumpUrl ? await cachedDumpReactors(env, dance.id, dance.dumpUrl) : null };
    }
    if (dance.card) await editMessage(env, dance.card.channelId, dance.card.messageId, cardPayload(dance, views.length, now, lineup));
    if (dance.panel) {
      await editMessage(env, dance.panel.channelId, dance.panel.messageId, panelPayload(dance, views, now, lineup, { depositEdit: fresh.depositEditOn ?? (await isEnabled(env, "dance_deposit_edit")) }));
    }
    if (dance.card && dance.threadId) {
      const { stage, next } = cardStage(dance, views.length, now, lineup);
      // A refresh carrying the lineup or cast just written knows the stage; any other read may be up to a minute old.
      await noteStageChange(env, dance, stage, next, { fresh: fresh.lineup !== undefined || fresh.cast !== undefined, now, silent: fresh.quietStage });
    }
  } catch (err) {
    console.error("refreshDance failed", dance.id, err);
  }
}

/** How long after a change made by a press a refresh that read older data is ignored. */
const STAGE_SETTLE_MS = 90_000;

/**
 * When the card moves to another stage, says so in the leader thread (flag
 * dance_stage_posts). The first stage the bot sees for a dance is only remembered,
 * so switching this on posts nothing. Saved before posting, so a refresh right
 * after doesn't post it again.
 *
 * KV reads can be up to a minute old, so a refresh that didn't carry what was just
 * written could see the stage before it. So: a stage going back is posted only when
 * the refresh carried what was just written (Undo, a cancelled lock), and for 90
 * seconds after such a change, refreshes that read older data are ignored. Switching
 * a step's flag off then posts nothing in every thread.
 */
export async function noteStageChange(
  env: Env,
  dance: DanceRecord,
  stage: string,
  next: string,
  /** silent: the stage is saved but not posted, because the message just sent already says it. */
  opts: { fresh: boolean; now?: Date; silent?: boolean },
): Promise<boolean> {
  if (!dance.threadId || !(await isEnabled(env, "dance_stage_posts"))) return false;
  const now = (opts.now ?? new Date()).getTime();
  const key = `dance-stage:${dance.id}`;
  const raw = await env.KV.get(key);
  let was: { stage: string; at: number; fresh: boolean } | null = null;
  try {
    was = raw ? JSON.parse(raw) : null;
  } catch {
    was = null;
  }
  const save = () => env.KV.put(key, JSON.stringify({ stage, at: now, fresh: opts.fresh }));
  if (!was) {
    await save();
    return false;
  }
  if (was.stage === stage) return false;
  if (!opts.fresh && was.fresh && now - was.at < STAGE_SETTLE_MS) return false;
  const order = (s: string) => (dance.diamonds ? (SET_STAGES as readonly string[]) : (STAGES as readonly string[])).indexOf(s);
  if (!opts.fresh && order(stage) < order(was.stage)) return false;
  await save();
  // A dance's Final check and Done always come with their own message in the thread (the final
  // check, Finish, Cancel), which opens with the stage, so they get no second post (Alina, Dec 23).
  if (opts.silent || (!dance.diamonds && (stage === "Final check" || stage === "Done"))) return false;
  await postMessage(env, dance.threadId, stageChangePayload(stage, next));
  return true;
}

/**
 * A Diamonds set's sign-up post link: a post or channel in the dance server
 * the bot can reply in. `orElse` says how to go without one, in the words of
 * wherever it was typed.
 */
export async function checkSignupPost(
  env: Env,
  raw: string,
  orElse: string,
): Promise<{ ok: true; channelId: string } | { ok: false; reason: string }> {
  const link = parseChannelLink(raw);
  if (!link) return { ok: false, reason: "The sign-up post link should be a link to the #perf-opportunities post (long-press or right-click the post → Copy Link)." };
  if (link.guildId !== env.GUILD_DANCE_ID) return { ok: false, reason: "That post isn't in the dance server." };
  try {
    const channel = await getChannel(env, link.channelId);
    if (channel.thread_metadata?.locked) return { ok: false, reason: `That post is locked, so the bot can't reply in it. Unlock it, or ${orElse} for a new post.` };
    if (![0, 5, 10, 11, 12].includes(channel.type)) return { ok: false, reason: "That link isn't a post or a channel the bot can reply in. Link the #perf-opportunities post itself." };
  } catch (err) {
    const why = err instanceof DiscordError && (err.status === 403 || err.status === 404) ? "the bot can't see it" : err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `Couldn't open that post (${why}).` };
  }
  return { ok: true, channelId: link.channelId };
}
