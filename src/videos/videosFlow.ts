/**
 * M&M videos (flag `mm_videos`), the part that does things: the 15-minute
 * check that adds rows to the RISK Content Spreadsheet, the Sunday list for
 * Tessie, the pinned Submit a reel post, and `/dance videos`. Rules and words
 * are in videos.ts.
 *
 * KV, each written by one thing only so nothing has to merge:
 * - `config:videos` the settings (`/dance videos`).
 * - `videos:channels` every channel id already given a row or matched to one (the 15-minute check).
 * - `videos:noted` channels already in Finished at switch-on: no row unless later moved to Promoting.
 * - `videos:noted.fix` set once the one-time catch-up below has run.
 *   Absent means the first run: channels already in Finished Dances are noted, not added.
 *   `/dance videos sheet_link:` with a different sheet clears it, so that sheet starts afresh.
 * - `videos:reminder.last` the day the Sunday list last went out (the 15-minute check).
 * - `videos:friday.last` the day the Friday Submit a reel reminder was last checked (the 15-minute check).
 *
 * A row is written to the sheet before KV notes it, and the sheet skips a row
 * whose link is already in its Notes, so a run that fails halfway never
 * doubles a row.
 */
import { addContent, readContent, type ContentAdd } from "../appsScript";
import { isEnabled } from "../config/flags";
import { getTimeZone } from "../config/settings";
import { ensurePinned, removePinned, type PinnedSpec } from "../discord/pinnedPost";
import { alertDirectors, latestMessage, listGuildChannels, memberName, postMessage } from "../discord/rest";
import { splitContent } from "../discord/split";
import type { Env } from "../env";
import { localToday } from "../dances/bookings";
import { whereIs } from "../dances/finish";
import { getCast, getLineup, listDances } from "../dances/danceFlow";
import { leaderIds } from "../dances/lineup";
import {
  DEFAULT_CONTENT_SHEET,
  DEFAULT_DRIVE_FOLDER,
  REEL_FRIDAY_TEXT,
  REMINDER_HOUR,
  hasReelButton,
  localHour,
  waitingCount,
  REEL_PIN_KEY,
  REEL_PIN_TEXT,
  channelUrl,
  danceRow,
  isPerformance,
  titleFromChannel,
  inSheet,
  pickVideoChannels,
  reelPinComponents,
  reelRow,
  reminderText,
  waitingRows,
  type BotDance,
  type VideoChannel,
  type VideoSettings,
} from "./videos";

export const SETTINGS_KEY = "config:videos";
export const SEEN_KEY = "videos:channels";
export const NOTED_KEY = "videos:noted";
export const NOTED_FIX_KEY = "videos:noted.fix";
export const REMINDER_LAST_KEY = "videos:reminder.last";
export const FRIDAY_LAST_KEY = "videos:friday.last";
/** The first year with its own tab (Alina, Dec 29: "every year, a new tab"). */
export const FIRST_YEAR_TAB = 2027;
/** Friday's Submit a reel reminder: noon, the group's time. */
export const FRIDAY_HOUR = 12;
const REELS_PER_RUN = 20;
/** The day directors were last told the Sunday list or Friday reminder failed, so it's once a day. */
const ALERT_KEY = (what: string) => `videos:alerted.${what}`;
const FLAG_KEY = "config:features.mm_videos";

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function getVideoSettings(env: Env): Promise<VideoSettings> {
  const raw = (await env.KV.get(SETTINGS_KEY, "json")) as Partial<VideoSettings> | null;
  return { ...raw, sheetUrl: raw?.sheetUrl || DEFAULT_CONTENT_SHEET, driveFolderUrl: raw?.driveFolderUrl || DEFAULT_DRIVE_FOLDER };
}

export function videosOn(env: Env): Promise<boolean> {
  return isEnabled(env, "mm_videos");
}

/* -------------------------------------------------------------------------- */
/* The 15-minute check                                                         */
/* -------------------------------------------------------------------------- */

export interface VideosTickResult {
  skipped?: string;
  dances?: number;
  reels?: number;
  /** Channels a row was already typed for by hand, or noted on the first run. */
  noted?: number;
  failed?: string[];
  moveFailed?: string[];
}

/** Title, leaders and final dancers for channels the bot ran as a dance. */
async function botDances(env: Env, want: Set<string>): Promise<Map<string, BotDance>> {
  const out = new Map<string, BotDance>();
  const nameOf = (u: string) => memberName(env, env.GUILD_DANCE_ID, u).catch(() => null);
  const named = (ns: (string | null)[]) => ns.filter((n): n is string => !!n);
  for (const dance of await listDances(env)) {
    const lineup = await getLineup(env, dance.id);
    const id = lineup?.channel?.id;
    if (!id || !want.has(id)) continue;
    const names = await Promise.all(leaderIds(dance).map(nameOf));
    // The leader's confirmed dancers if they've confirmed, else Final dancers as they stand.
    const rec = await getCast(env, dance.id);
    const final = rec && !rec.cancelled ? rec.confirmed?.final ?? rec.final : [];
    const cast = named(await Promise.all(final.map(async (u) => (await nameOf(u)) ?? rec?.names[u] ?? null))).join(", ");
    out.set(id, {
      title: dance.artist ? `${dance.name} (${dance.artist})` : dance.name,
      lead: named(names).join("/"),
      ...(cast ? { cast } : {}),
    });
  }
  return out;
}

/**
 * This year's tab: named for the year. 2026's rows are in the first tab
 * ("Project Management"); from 2027 on, the bot makes each year's tab when
 * it's missing. `peek` only looks (setup): it never asks for a tab.
 */
async function yearTab(env: Env, now: Date, peek = false): Promise<{ year: string; newYear: boolean }> {
  const year = Number(localToday(now, await getTimeZone(env)).toISOString().slice(0, 4));
  return { year: String(year), newYear: !peek && year >= FIRST_YEAR_TAB };
}

/** The 15-minute timer: new rows, then the Sunday list and Friday's reminder when it's time. Each on its own, so one failing doesn't stop the others. */
export async function runVideosTimer(env: Env, now = new Date()): Promise<VideosTickResult & { sunday?: unknown; friday?: unknown }> {
  if (!(await videosOn(env))) return { skipped: "switched off" };
  const [rows, sunday, friday] = await Promise.allSettled([runVideosTick(env, now), videosSunday(env, now), videosFriday(env, now)]);
  for (const r of [rows, sunday, friday]) if (r.status === "rejected") console.error("videos timer part failed", r.reason);
  return {
    ...(rows.status === "fulfilled" ? rows.value : { failed: [String(rows.reason)] }),
    sunday: sunday.status === "fulfilled" ? sunday.value : String(sunday.reason),
    friday: friday.status === "fulfilled" ? friday.value : String(friday.reason),
  };
}

export async function runVideosTick(env: Env, now = new Date()): Promise<VideosTickResult> {
  if (!(await videosOn(env))) return { skipped: "switched off" };
  const settings = await getVideoSettings(env);
  const tabs = await yearTab(env, now);
  const seenRaw = (await env.KV.get(SEEN_KEY, "json")) as string[] | null;
  const seen = new Set(seenRaw ?? []);
  const channels = await listGuildChannels(env, env.GUILD_DANCE_ID);
  const notedSet = new Set(((await env.KV.get(NOTED_KEY, "json")) as string[] | null) ?? []);
  const { add, note } = pickVideoChannels(channels, seen, seenRaw === null, notedSet);

  const content = await readContent(env, settings.sheetUrl, tabs);
  // Once: before Dec 29 evening, channels noted at switch-on went into the seen list with
  // the rest, so one later moved to Promoting (Meow) got no row. Give each such channel
  // its row now, unless its link is in Notes or a row of its name exists (even posted).
  const fix = seenRaw !== null && !(await env.KV.get(NOTED_FIX_KEY));
  const moved: string[] = [];
  if (fix) {
    const allNotes = content.rows.map((r) => r.notes).join("\n");
    const catWhere = new Map(channels.filter((c) => c.type === 4).map((c) => [c.id, whereIs(c.name)]));
    for (const c of channels) {
      if ((c.type !== 0 && c.type !== 5) || !seen.has(c.id) || !c.parent_id) continue;
      if (allNotes.includes(channelUrl(env.GUILD_DANCE_ID, c.id))) continue;
      const where = catWhere.get(c.parent_id);
      if (where === "finished") {
        // Still in Finished with no row: noted, so a later move to Promoting gives it one.
        seen.delete(c.id);
        moved.push(c.id);
      } else if (where === "promoting" && !inSheet(titleFromChannel(c.name), content.rows, true)) {
        seen.delete(c.id);
        add.push({ id: c.id, name: c.name, kind: isPerformance(c.name) ? "performance" : "dance" });
      }
    }
  }
  const today = localToday(now, await getTimeZone(env)).toISOString().slice(0, 10);

  const rows: ContentAdd[] = [];
  const handled: string[] = [];
  let noted = note.length;
  let dances = 0;
  const fresh: VideoChannel[] = [];
  for (const ch of add) {
    handled.push(ch.id);
    fresh.push(ch);
  }
  const known = fresh.length ? await botDances(env, new Set(fresh.map((c) => c.id))) : new Map();
  for (const ch of fresh) {
    const found = known.get(ch.id);
    const row = danceRow(ch, env.GUILD_DANCE_ID, today, found);
    // Typed by hand already (under the dance's or the channel's name).
    if (inSheet(row.name, content.rows) || (found && inSheet(ch.name, content.rows))) {
      noted++;
      continue;
    }
    rows.push(row);
    dances++;
  }

  // Every answer, every time: one already copied has its link in a Notes cell.
  // At most REELS_PER_RUN a run, so moving their files stays well inside Apps Script's time.
  let reels = 0;
  const notes = content.rows.map((r) => r.notes).join("\n");
  for (const r of content.responses?.rows ?? []) {
    if (reels >= REELS_PER_RUN) break;
    const row = reelRow(content.responses!.headers, r.values);
    if (!row || notes.includes(row.key)) continue;
    rows.push(row);
    reels++;
  }

  let failed: string[] = [];
  let moveFailed: string[] = [];
  if (rows.length) {
    const done = await addContent(env, settings.sheetUrl, rows, { ...tabs, folder: settings.driveFolderUrl });
    failed = done.failed ?? [];
    moveFailed = done.moveFailed ?? [];
  }
  // Noted first: if the seen list were written and this failed, the next run would add every ♦ in Finished.
  if (note.length || moved.length) await env.KV.put(NOTED_KEY, JSON.stringify([...new Set([...notedSet, ...note, ...moved])]));
  if (handled.length || seenRaw === null || fix) await env.KV.put(SEEN_KEY, JSON.stringify([...new Set([...seen, ...handled])]));
  // A first run keeps noted channels apart already, so it never needs the catch-up.
  if (fix || seenRaw === null) await env.KV.put(NOTED_FIX_KEY, now.toISOString());
  if (failed.length) {
    // Reels are tried again next time; a refused dance row isn't, so directors hear about both.
    await alertDirectors(env, `🎬 The content spreadsheet refused ${failed.length} row(s) the bot tried to add:\n${failed.map((x) => `• ${x}`).join("\n")}\nCheck the dropdowns in Edit Status and Project Type, then add any missing dance by hand.`).catch(() => {});
  }
  if (moveFailed.length) {
    await alertDirectors(env, `🎬 The bot added these reels to the content spreadsheet but couldn't move their uploads into the [M&M Drive folder](${settings.driveFolderUrl}):\n${moveFailed.map((x) => `• ${x}`).join("\n")}\nMove them by hand. The RISK Google account needs to own the form and be able to edit the folder.`).catch(() => {});
  }
  return { dances, reels, noted, ...(failed.length ? { failed } : {}), ...(moveFailed.length ? { moveFailed } : {}) };
}

/* -------------------------------------------------------------------------- */
/* The Sunday list                                                             */
/* -------------------------------------------------------------------------- */

/** Posts the list of what's not posted yet. */
export async function postReminder(env: Env, settings: VideoSettings): Promise<number> {
  if (!settings.reminderChannelId) throw new Error("No reminder channel is set: `/dance videos reminder_channel:`.");
  const content = await readContent(env, settings.sheetUrl, { skipResponses: true });
  const groups = waitingRows(content.rows);
  const parts = splitContent(reminderText(groups, settings.sheetUrl, settings.posterId));
  for (const [i, part] of parts.entries()) {
    await postMessage(env, settings.reminderChannelId, {
      content: part,
      allowed_mentions: { parse: [], users: i === 0 && settings.posterId ? [settings.posterId] : [] },
    });
  }
  return waitingCount(groups);
}

/** The group's day ("2026-12-27"), weekday (0 = Sunday) and hour. */
async function localNow(env: Env, now: Date): Promise<{ day: string; weekday: number; hour: number }> {
  const tz = await getTimeZone(env);
  const local = localToday(now, tz);
  return { day: local.toISOString().slice(0, 10), weekday: local.getUTCDay(), hour: localHour(now, tz) };
}

/** Tells directors once a day that the Sunday list or Friday reminder failed. */
async function alertOnce(env: Env, what: string, day: string, text: string): Promise<void> {
  if ((await env.KV.get(ALERT_KEY(what))) === day) return;
  await env.KV.put(ALERT_KEY(what), day);
  await alertDirectors(env, text).catch((err) => console.error("videos alert failed", err));
}

/**
 * Sundays from 6 PM (the 15-minute timer): the list. Once a day at most:
 * marked sent before posting, so a long list that fails halfway isn't posted
 * again every 15 minutes; directors are told instead.
 */
export async function videosSunday(env: Env, now = new Date()): Promise<{ skipped?: string; waiting?: number }> {
  if (!(await videosOn(env))) return { skipped: "switched off" };
  const t = await localNow(env, now);
  if (t.weekday !== 0 || t.hour < REMINDER_HOUR) return { skipped: "not Sunday evening" };
  if ((await env.KV.get(REMINDER_LAST_KEY)) === t.day) return { skipped: "already sent today" };
  const settings = await getVideoSettings(env);
  if (!settings.reminderChannelId) return { skipped: "no reminder channel set" };
  await env.KV.put(REMINDER_LAST_KEY, t.day);
  try {
    return { waiting: await postReminder(env, settings) };
  } catch (err) {
    await alertOnce(env, "sunday", t.day, `🎬 The Sunday list of unposted videos didn't go out: ${errText(err)}. \`/dance videos send_list_now:True\` sends it once it's fixed.`);
    throw err;
  }
}

/**
 * Fridays from noon (the 15-minute timer): if the newest message in the
 * button's channel isn't one with the Submit a reel button, post a reminder
 * with it, so the button surfaces again under the chat. The pinned post
 * stays as it is. Once a Friday at most; a failed check is tried again at the
 * next run, and directors are told once.
 */
export async function videosFriday(env: Env, now = new Date()): Promise<{ skipped?: string; posted?: boolean }> {
  if (!(await videosOn(env))) return { skipped: "switched off" };
  const t = await localNow(env, now);
  if (t.weekday !== 5 || t.hour < FRIDAY_HOUR) return { skipped: "not Friday" };
  if ((await env.KV.get(FRIDAY_LAST_KEY)) === t.day) return { skipped: "already checked today" };
  const settings = await getVideoSettings(env);
  if (!settings.formUrl || !settings.buttonChannelId) return { skipped: "no button set up" };
  try {
    if (hasReelButton(await latestMessage(env, settings.buttonChannelId), settings.formUrl)) {
      await env.KV.put(FRIDAY_LAST_KEY, t.day);
      return { posted: false };
    }
    // Noted before posting: a second run can't post it twice.
    await env.KV.put(FRIDAY_LAST_KEY, t.day);
    await postMessage(env, settings.buttonChannelId, { content: REEL_FRIDAY_TEXT, components: reelPinComponents(settings.formUrl), allowed_mentions: { parse: [] } });
    return { posted: true };
  } catch (err) {
    await alertOnce(env, "friday", t.day, `🎬 The Friday Submit a reel reminder in <#${settings.buttonChannelId}> failed: ${errText(err)}. The bot needs to see the channel, read its history and post there.`);
    throw err;
  }
}

/* -------------------------------------------------------------------------- */
/* The pinned Submit a reel post                                               */
/* -------------------------------------------------------------------------- */

export function reelPinSpec(env: Env, settings: VideoSettings): PinnedSpec | null {
  if (!settings.formUrl || !settings.buttonChannelId) return null;
  return {
    key: REEL_PIN_KEY,
    guildId: env.GUILD_DANCE_ID,
    channelName: "",
    channelId: settings.buttonChannelId,
    defaultText: REEL_PIN_TEXT,
    components: reelPinComponents(settings.formUrl),
    // A link button has no custom id; its link marks it among the pins.
    marker: settings.formUrl,
    syncText: true,
  };
}

/** The 15-minute timer: puts the post back if someone deleted it. */
export async function keepReelPin(env: Env): Promise<void> {
  if (!(await videosOn(env))) return;
  const spec = reelPinSpec(env, await getVideoSettings(env));
  if (spec) await ensurePinned(env, spec, { repostOnly: true });
}

/* -------------------------------------------------------------------------- */
/* /dance videos                                                               */
/* -------------------------------------------------------------------------- */

export interface VideosSetupInput {
  switchedOn?: boolean;
  formUrl?: string;
  sheetUrl?: string;
  buttonChannelId?: string;
  reminderChannelId?: string;
  posterId?: string;
  driveFolderUrl?: string;
  remindNow?: boolean;
}

const sheetLink = (url: string) => `[RISK Content Spreadsheet](${url})`;

/** Saves what was given, switches on or off, and says where everything stands. */
export async function videosSetup(env: Env, input: VideosSetupInput): Promise<string> {
  for (const [what, url] of [["form", input.formUrl], ["sheet", input.sheetUrl], ["Drive folder", input.driveFolderUrl]] as const) {
    if (url !== undefined && !/^https:\/\//.test(url.trim())) return `The ${what} link should start with https://. Nothing was changed.`;
  }
  const before = await getVideoSettings(env);
  const settings: VideoSettings = {
    ...before,
    ...(input.formUrl ? { formUrl: input.formUrl.trim() } : {}),
    ...(input.sheetUrl ? { sheetUrl: input.sheetUrl.trim() } : {}),
    ...(input.buttonChannelId ? { buttonChannelId: input.buttonChannelId } : {}),
    ...(input.reminderChannelId ? { reminderChannelId: input.reminderChannelId } : {}),
    ...(input.posterId ? { posterId: input.posterId } : {}),
    ...(input.driveFolderUrl ? { driveFolderUrl: input.driveFolderUrl.trim() } : {}),
  };
  await env.KV.put(SETTINGS_KEY, JSON.stringify(settings));
  // A different sheet starts afresh: what's in Promoting now gets a row there
  // too, so trying it on a copy first doesn't leave the real sheet without them.
  const newSheet = before.sheetUrl !== settings.sheetUrl;
  if (newSheet) {
    await env.KV.delete(SEEN_KEY);
    await env.KV.delete(NOTED_KEY);
  }
  if (input.switchedOn !== undefined) await env.KV.put(FLAG_KEY, input.switchedOn ? "true" : "false");
  const on = input.switchedOn ?? (await videosOn(env));
  const lines: string[] = [];
  if (newSheet) lines.push("🔁 The sheet changed, so the bot starts afresh with it: dances in Promoting now get a row in the new sheet too.");

  // The pinned post: moved or re-linked means the old one goes first.
  const pinChanged = before.formUrl !== settings.formUrl || before.buttonChannelId !== settings.buttonChannelId;
  let oldPinStuck = false;
  if (!on || pinChanged) {
    try {
      await removePinned(env, REEL_PIN_KEY);
    } catch (err) {
      oldPinStuck = true;
      lines.push(`⚠️ Couldn't take down the old Submit a reel post (${errText(err)}). Delete it by hand, then run \`/dance videos\` again.`);
    }
  }
  const spec = reelPinSpec(env, settings);
  if (on && spec && !oldPinStuck) {
    try {
      const r = await ensurePinned(env, spec);
      lines.push(
        r.state === "posted" && !r.pinned
          ? `⚠️ The Submit a reel button is posted in <#${spec.channelId}>, but pinning it failed (${r.pinError}). Give the bot Pin Messages there, or pin it by hand.`
          : `✅ The Submit a reel button is pinned in <#${spec.channelId}>. On Fridays at noon, if the newest message there isn't the button, the bot posts it again.`,
      );
    } catch (err) {
      lines.push(`⚠️ Couldn't post the Submit a reel button in <#${spec.channelId}>: ${errText(err)}`);
    }
  } else if (on && !spec) {
    lines.push(`⚠️ No Submit a reel button yet: set ${[!settings.formUrl && "`form_link`", !settings.buttonChannelId && "`button_channel`"].filter(Boolean).join(" and ")}.`);
  }

  // The sheet, read the way the 15-minute check will.
  try {
    const content = await readContent(env, settings.sheetUrl, { ...(await yearTab(env, new Date(), true)) });
    const n = waitingCount(waitingRows(content.rows));
    lines.push(
      `✅ The bot can read the ${sheetLink(settings.sheetUrl)}: new rows go in tab "${content.tab.trim()}", and ${n === 1 ? "1 video isn't" : `${n} videos aren't`} posted (no Upload Date) or Dropped yet.`,
      content.responses
        ? `✅ The reel form's answers are in tab "${content.responses.tab}".`
        : "⚠️ No form answers tab yet. In the form: Responses, Link to Sheets, pick the RISK Content Spreadsheet.",
    );
  } catch (err) {
    lines.push(`⚠️ The bot can't read the ${sheetLink(settings.sheetUrl)}: ${errText(err)}. Share it with the RISK Apps Script account as an editor, and paste the new Code.gs.`);
  }

  lines.push(
    settings.reminderChannelId
      ? `✅ The list goes to <#${settings.reminderChannelId}> on Sundays at 6 PM${settings.posterId ? `, tagging <@${settings.posterId}>` : ", tagging nobody (set `tessie`)"}.`
      : "⚠️ No Sunday list until `reminder_channel` is set.",
  );
  if (input.remindNow) {
    try {
      const n = await postReminder(env, settings);
      lines.push(`✅ Sent the list now (${n} waiting).`);
    } catch (err) {
      lines.push(`⚠️ Couldn't send the list: ${errText(err)}`);
    }
  }
  lines.push(`📁 Reel uploads are moved into [this Drive folder](${settings.driveFolderUrl}).`);
  const seen = await env.KV.get(SEEN_KEY);
  lines.unshift(
    on
      ? `🎬 **M&M videos are on.** Every 15 minutes the bot adds a row for new reels from the form, dances arriving in Promoting Dances, and ♦ performances arriving in Finished Dances.${seen ? "" : " On its first check, dances already in Finished Dances are left out."}`
      : "🎬 **M&M videos are off.** Nothing is added to the sheet and no Sunday list goes out.",
  );
  return lines.join("\n");
}
