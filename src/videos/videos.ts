/**
 * M&M videos (flag `mm_videos`): every video that needs posting gets a row in
 * the RISK Content Spreadsheet's "Project Management" tab, and Tessie gets a
 * Sunday list of what's still waiting. Pure rules and words; videosFlow.ts
 * does things.
 *
 * A row is added for: a reel sent through the Submit a reel Google Form; a
 * dance channel arriving in Promoting Dances (its full video); a ♦
 * performance channel arriving in Finished Dances. One row per channel ever,
 * and none for a name the sheet already has (a row typed by hand).
 *
 * "Posted" is what Tessie already does by hand: Upload Date filled in, or
 * Priority Completed (Dropped means it won't be posted). The bot never
 * changes a row once it's there. Spec: Claude Doc "M&M videos: what's
 * waiting to be posted" (Alina, Dec 26).
 */
import type { ContentAdd, ContentRow } from "../appsScript";
import { looseKey } from "../names";
import { whereIs } from "../dances/finish";

/** The RISK Content Spreadsheet, until a director points the bot somewhere else. */
export const DEFAULT_CONTENT_SHEET = "https://docs.google.com/spreadsheets/d/1XbUcWEXhvfnFa7F3EvUatJrO39Lm888JHe45f8hFEa0/edit";

export interface VideoSettings {
  sheetUrl: string;
  /** The Submit a reel Google Form. */
  formUrl?: string;
  /** Where the Submit a reel button is pinned (dance server). */
  buttonChannelId?: string;
  /** Where the Sunday list goes. */
  reminderChannelId?: string;
  /** Who it tags (Tessie). */
  posterId?: string;
}

/* -------------------------------------------------------------------------- */
/* Posted or waiting                                                           */
/* -------------------------------------------------------------------------- */

const word = (s: string) => s.trim().toLowerCase();

export function isPosted(row: Pick<ContentRow, "uploadDate" | "priority" | "editStatus">): boolean {
  if (row.uploadDate.trim()) return true;
  const priority = word(row.priority);
  return priority === "completed" || priority === "dropped" || word(row.editStatus) === "dropped";
}

export interface Waiting {
  /** Edit Status Completed: only posting is left. */
  ready: ContentRow[];
  /** Everything else not posted yet. */
  making: ContentRow[];
}

export function waitingRows(rows: ContentRow[]): Waiting {
  const out: Waiting = { ready: [], making: [] };
  for (const r of rows) {
    if (!r.name.trim() || isPosted(r)) continue;
    (word(r.editStatus) === "completed" ? out.ready : out.making).push(r);
  }
  return out;
}

function line(r: ContentRow, withStatus: boolean): string {
  const type = r.type.trim() ? ` (${r.type.trim()})` : "";
  const status = withStatus ? ` · ${r.editStatus.trim() || "no status"}` : "";
  return `• ${r.name.trim()}${type}${status}`;
}

/** The Sunday list. Long lists are split by the caller (splitContent). */
export function reminderText(waiting: Waiting, sheetUrl: string, posterId?: string): string {
  const who = posterId ? `<@${posterId}> ` : "";
  const sheet = `[RISK Content Spreadsheet](${sheetUrl})`;
  const total = waiting.ready.length + waiting.making.length;
  if (total === 0) return `🎬 ${who}Nothing is waiting to be posted this week. (${sheet})`;
  const out = [`🎬 ${who}**${total} video${total === 1 ? "" : "s"} not posted yet** (${sheet}).`];
  if (waiting.ready.length) out.push("", `**Edited, ready to post (${waiting.ready.length})**`, ...waiting.ready.map((r) => line(r, false)));
  if (waiting.making.length) out.push("", `**Still being made (${waiting.making.length})**`, ...waiting.making.map((r) => line(r, true)));
  out.push("", "Once one is posted, fill in its Upload Date (or set Priority to Completed) and it drops off this list.");
  return out.join("\n");
}

/* -------------------------------------------------------------------------- */
/* Dance channels                                                              */
/* -------------------------------------------------------------------------- */

export interface ChannelInfo {
  id: string;
  name: string;
  type: number;
  parent_id?: string | null;
}

export type VideoKind = "dance" | "performance";

export interface VideoChannel {
  id: string;
  name: string;
  kind: VideoKind;
}

/** A ♦ in the name marks a performance (Diamonds). */
export function isPerformance(channelName: string): boolean {
  return channelName.includes("\u2666");
}

export function isTestChannel(channelName: string): boolean {
  return looseKey(channelName).startsWith("test");
}

/** "♦・hands-up" → "Hands Up": what goes in Project Name for a channel the bot didn't run. */
export function titleFromChannel(channelName: string): string {
  const words = channelName
    .replace(/[^\p{L}\p{N}'’&]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

/**
 * Which channels need a row now. Promoting Dances: every text channel there.
 * Finished Dances: only ♦ performances. Channels already seen are skipped. On
 * the first run (`baseline`) channels already in Finished are only noted, so
 * old dances don't flood the sheet; ones in Promoting still get a row.
 */
export function pickVideoChannels(
  channels: ChannelInfo[],
  seen: ReadonlySet<string>,
  baseline: boolean,
): { add: VideoChannel[]; note: string[] } {
  const catWhere = new Map(channels.filter((c) => c.type === 4).map((c) => [c.id, whereIs(c.name)]));
  const add: VideoChannel[] = [];
  const note: string[] = [];
  for (const c of channels) {
    if (c.type !== 0 && c.type !== 5) continue;
    if (seen.has(c.id) || isTestChannel(c.name)) continue;
    const where = c.parent_id ? catWhere.get(c.parent_id) : undefined;
    if (where === "promoting") {
      add.push({ id: c.id, name: c.name, kind: isPerformance(c.name) ? "performance" : "dance" });
    } else if (where === "finished" && isPerformance(c.name)) {
      if (baseline) note.push(c.id);
      else add.push({ id: c.id, name: c.name, kind: "performance" });
    } else if (where === "finished" && baseline) {
      // Noted so a later ♦ rename of an old channel doesn't add it either.
      note.push(c.id);
    }
  }
  return { add, note };
}

/**
 * Whether a row for this name is already waiting in the sheet (typed by
 * hand): the same Project Name, with or without an " (Artist)" after it
 * ("Hands Up" and "Hands Up (MEOVV)"). Only rows not posted yet count, so a
 * later cover of the same song still gets its own row.
 */
export function inSheet(name: string, rows: ContentRow[]): boolean {
  const bare = (s: string) => looseKey(s.replace(/\s*\([^)]*\)\s*$/, ""));
  const key = looseKey(name);
  if (!key) return false;
  return rows.some((r) => !isPosted(r) && (looseKey(r.name) === key || bare(r.name) === key || bare(r.name) === bare(name)));
}

export function channelUrl(guildId: string, channelId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}`;
}

/** The row for a dance channel's full video. `title` and `lead` come from the bot's dance record when it ran the dance. */
export function danceRow(ch: VideoChannel, guildId: string, today: string, found?: { title: string; lead: string }): ContentAdd {
  const url = channelUrl(guildId, ch.id);
  const why = ch.kind === "performance" ? "Performance (♦)" : "Full dance video";
  return {
    key: url,
    name: found?.title || titleFromChannel(ch.name),
    type: "YT Cover",
    ...(found?.lead ? { lead: found.lead } : {}),
    editStatus: "Not started",
    notes: `${why}, added by the bot on ${today} · ${url}`,
  };
}

/* -------------------------------------------------------------------------- */
/* The Submit a reel form                                                      */
/* -------------------------------------------------------------------------- */

const DRIVE_LINK = /https:\/\/(drive|docs)\.google\.com\/[^\s,]+/g;

type Field = "name" | "lead" | "filmer" | "editor" | "filmDate" | "notes";

/**
 * Which form question is which, by its words ("Who edited the video?" is the
 * editor). The video itself is found by its answer, a Drive link, not by its
 * question. The submitter's own name and email are never fields.
 */
function fieldOf(header: string): Field | null {
  const h = header.trim().toLowerCase();
  if (!h || h === "timestamp" || h.includes("email") || /\byour name\b/.test(h)) return null;
  if (/\bdate\b|\bwhen\b/.test(h)) return "filmDate";
  if (/\blead|\bled\b/.test(h)) return "lead";
  if (/edit/.test(h)) return "editor";
  if (/film|camera|shot/.test(h)) return "filmer";
  if (/name|title|song|which (reel|dance)|what (reel|dance|song)/.test(h)) return "name";
  if (/note|anything|else|caption|idea/.test(h)) return "notes";
  return null;
}

/**
 * A form response as a project row, or null if it has no name or no video.
 * The video's Drive link is the key, and goes first in Notes.
 */
export function reelRow(headers: string[], values: string[]): ContentAdd | null {
  const got: Partial<Record<Field, string>> = {};
  const links: string[] = [];
  headers.forEach((h, i) => {
    const v = (values[i] ?? "").trim();
    const found = v.match(DRIVE_LINK);
    // An upload answer is only links (several if more than one file).
    if (found && v.replace(DRIVE_LINK, "").replace(/[\s,]/g, "") === "") {
      links.push(...found);
      return;
    }
    const f = fieldOf(h);
    if (f && v && !got[f]) got[f] = v;
  });
  const link = links[0];
  const name = got.name ?? "";
  if (!link || !name) return null;
  const extra = links.slice(1);
  return {
    key: link,
    name,
    type: "Reel/Short",
    ...(got.lead ? { lead: got.lead } : {}),
    ...(got.editor ? { editor: got.editor } : {}),
    ...(got.filmer ? { filmer: got.filmer } : {}),
    editStatus: "Completed",
    ...(got.filmDate ? { filmDate: got.filmDate } : {}),
    notes: [`Submitted through the form: ${link}`, ...extra, got.notes ?? ""].filter(Boolean).join(" · "),
  };
}

/* -------------------------------------------------------------------------- */
/* The pinned Submit a reel post                                               */
/* -------------------------------------------------------------------------- */

export const REEL_PIN_KEY = "reel-submit";

export const REEL_PIN_TEXT = [
  "🎬 **Made a reel for RISK?**",
  "Press **Submit a reel** to send it to M&M. The form asks who's in it, who filmed and edited it, and for the video itself, which goes straight into the M&M Drive.",
].join("\n");

export function reelPinComponents(formUrl: string): unknown[] {
  return [{ type: 1, components: [{ type: 2, style: 5, label: "Submit a reel", url: formUrl }] }];
}
