/**
 * M&M videos (flag `mm_videos`), the part that does things: the 15-minute
 * check that adds rows to the RISK Content Spreadsheet, the Sunday list for
 * Tessie, the pinned Submit a reel post, and `/dance videos`. Rules and words
 * are in videos.ts.
 *
 * KV, each written by one thing only so nothing has to merge:
 * - `config:videos` the settings (`/dance videos`).
 * - `videos:channels` every channel id already given a row or noted (the 15-minute check).
 *   Absent means the first run: channels already in Finished Dances are noted, not added.
 *   `/dance videos sheet_link:` with a different sheet clears it, so that sheet starts afresh.
 * - `videos:reminder.last` the day the Sunday list last went out (the morning job).
 *
 * A row is written to the sheet before KV notes it, and the sheet skips a row
 * whose link is already in its Notes, so a run that fails halfway never
 * doubles a row.
 */
import { addContent, readContent, type ContentAdd } from "../appsScript";
import { isEnabled } from "../config/flags";
import { getTimeZone } from "../config/settings";
import { ensurePinned, removePinned, type PinnedSpec } from "../discord/pinnedPost";
import { alertDirectors, listGuildChannels, memberName, postMessage } from "../discord/rest";
import { splitContent } from "../discord/split";
import type { Env } from "../env";
import { localToday } from "../dances/bookings";
import { getLineup, listDances } from "../dances/danceFlow";
import { leaderIds } from "../dances/lineup";
import {
  DEFAULT_CONTENT_SHEET,
  REEL_PIN_KEY,
  REEL_PIN_TEXT,
  danceRow,
  inSheet,
  pickVideoChannels,
  reelPinComponents,
  reelRow,
  reminderText,
  waitingRows,
  type VideoChannel,
  type VideoSettings,
} from "./videos";

export const SETTINGS_KEY = "config:videos";
export const SEEN_KEY = "videos:channels";
export const REMINDER_LAST_KEY = "videos:reminder.last";
const FLAG_KEY = "config:features.mm_videos";

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function getVideoSettings(env: Env): Promise<VideoSettings> {
  const raw = (await env.KV.get(SETTINGS_KEY, "json")) as Partial<VideoSettings> | null;
  return { ...raw, sheetUrl: raw?.sheetUrl || DEFAULT_CONTENT_SHEET };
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
}

/** Title and leaders for channels the bot ran as a dance. */
async function botDances(env: Env, want: Set<string>): Promise<Map<string, { title: string; lead: string }>> {
  const out = new Map<string, { title: string; lead: string }>();
  for (const dance of await listDances(env)) {
    const lineup = await getLineup(env, dance.id);
    const id = lineup?.channel?.id;
    if (!id || !want.has(id)) continue;
    const names = await Promise.all(leaderIds(dance).map((u) => memberName(env, env.GUILD_DANCE_ID, u).catch(() => null)));
    out.set(id, {
      title: dance.artist ? `${dance.name} (${dance.artist})` : dance.name,
      lead: names.filter((n): n is string => !!n).join("/"),
    });
  }
  return out;
}

export async function runVideosTick(env: Env, now = new Date()): Promise<VideosTickResult> {
  if (!(await videosOn(env))) return { skipped: "switched off" };
  const settings = await getVideoSettings(env);
  const seenRaw = (await env.KV.get(SEEN_KEY, "json")) as string[] | null;
  const seen = new Set(seenRaw ?? []);
  const channels = await listGuildChannels(env, env.GUILD_DANCE_ID);
  const { add, note } = pickVideoChannels(channels, seen, seenRaw === null);

  const content = await readContent(env, settings.sheetUrl);
  const today = localToday(now, await getTimeZone(env)).toISOString().slice(0, 10);

  const rows: ContentAdd[] = [];
  const handled: string[] = [...note];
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
  let reels = 0;
  const notes = content.rows.map((r) => r.notes).join("\n");
  for (const r of content.responses?.rows ?? []) {
    const row = reelRow(content.responses!.headers, r.values);
    if (!row || notes.includes(row.key)) continue;
    rows.push(row);
    reels++;
  }

  let failed: string[] = [];
  if (rows.length) failed = (await addContent(env, settings.sheetUrl, rows)).failed ?? [];
  if (handled.length || seenRaw === null) await env.KV.put(SEEN_KEY, JSON.stringify([...new Set([...seen, ...handled])]));
  if (failed.length) {
    // Reels are tried again next time; a refused dance row isn't, so directors hear about both.
    await alertDirectors(env, `🎬 The content spreadsheet refused ${failed.length} row(s) the bot tried to add:\n${failed.map((x) => `• ${x}`).join("\n")}\nCheck the dropdowns in Edit Status and Project Type, then add any missing dance by hand.`).catch(() => {});
  }
  return { dances, reels, noted, ...(failed.length ? { failed } : {}) };
}

/* -------------------------------------------------------------------------- */
/* The Sunday list                                                             */
/* -------------------------------------------------------------------------- */

/** Posts the list of what's not posted yet. */
export async function postReminder(env: Env, settings: VideoSettings): Promise<number> {
  if (!settings.reminderChannelId) throw new Error("No reminder channel is set: `/dance videos reminder_channel:`.");
  const content = await readContent(env, settings.sheetUrl, { skipResponses: true });
  const waiting = waitingRows(content.rows);
  const parts = splitContent(reminderText(waiting, settings.sheetUrl, settings.posterId));
  for (const [i, part] of parts.entries()) {
    await postMessage(env, settings.reminderChannelId, {
      content: part,
      allowed_mentions: { parse: [], users: i === 0 && settings.posterId ? [settings.posterId] : [] },
    });
  }
  return waiting.ready.length + waiting.making.length;
}

/** The morning job (dances batch): on Sundays, the list. Once a day at most. */
export async function videosMorning(env: Env, now = new Date()): Promise<{ skipped?: string; waiting?: number }> {
  if (!(await videosOn(env))) return { skipped: "switched off" };
  const local = localToday(now, await getTimeZone(env));
  if (local.getUTCDay() !== 0) return { skipped: "not Sunday" };
  const day = local.toISOString().slice(0, 10);
  if ((await env.KV.get(REMINDER_LAST_KEY)) === day) return { skipped: "already sent today" };
  const settings = await getVideoSettings(env);
  if (!settings.reminderChannelId) return { skipped: "no reminder channel set" };
  const waiting = await postReminder(env, settings);
  await env.KV.put(REMINDER_LAST_KEY, day);
  return { waiting };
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
  remindNow?: boolean;
}

const sheetLink = (url: string) => `[RISK Content Spreadsheet](${url})`;

/** Saves what was given, switches on or off, and says where everything stands. */
export async function videosSetup(env: Env, input: VideosSetupInput): Promise<string> {
  for (const [what, url] of [["form", input.formUrl], ["sheet", input.sheetUrl]] as const) {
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
  };
  await env.KV.put(SETTINGS_KEY, JSON.stringify(settings));
  // A different sheet starts afresh: what's in Promoting now gets a row there
  // too, so trying it on a copy first doesn't leave the real sheet without them.
  const newSheet = before.sheetUrl !== settings.sheetUrl;
  if (newSheet) await env.KV.delete(SEEN_KEY);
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
          : `✅ The Submit a reel button is pinned in <#${spec.channelId}>.`,
      );
    } catch (err) {
      lines.push(`⚠️ Couldn't post the Submit a reel button in <#${spec.channelId}>: ${errText(err)}`);
    }
  } else if (on && !spec) {
    lines.push(`⚠️ No Submit a reel button yet: set ${[!settings.formUrl && "`form_link`", !settings.buttonChannelId && "`button_channel`"].filter(Boolean).join(" and ")}.`);
  }

  // The sheet, read the way the 15-minute check will.
  try {
    const content = await readContent(env, settings.sheetUrl, { skipResponses: true });
    const waiting = waitingRows(content.rows);
    const n = waiting.ready.length + waiting.making.length;
    lines.push(
      `✅ The bot can read the ${sheetLink(settings.sheetUrl)} (tab "${content.tab.trim()}"): ${n} video${n === 1 ? "" : "s"} not posted yet.`,
      content.responses
        ? `✅ The reel form's answers are in tab "${content.responses.tab}".`
        : "⚠️ No form answers tab yet. In the form: Responses, Link to Sheets, pick the RISK Content Spreadsheet.",
    );
  } catch (err) {
    lines.push(`⚠️ The bot can't read the ${sheetLink(settings.sheetUrl)}: ${errText(err)}. Share it with the RISK Apps Script account as an editor, and paste the new Code.gs.`);
  }

  lines.push(
    settings.reminderChannelId
      ? `✅ The Sunday list goes to <#${settings.reminderChannelId}>${settings.posterId ? `, tagging <@${settings.posterId}>` : ", tagging nobody (set `tessie`)"}.`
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
  const seen = await env.KV.get(SEEN_KEY);
  lines.unshift(
    on
      ? `🎬 **M&M videos are on.** Every 15 minutes the bot adds a row for new reels from the form, dances arriving in Promoting Dances, and ♦ performances arriving in Finished Dances.${seen ? "" : " On its first check, dances already in Finished Dances are left out."}`
      : "🎬 **M&M videos are off.** Nothing is added to the sheet and no Sunday list goes out.",
  );
  return lines.join("\n");
}
