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
 * Edit Status says whether it's edited: a raw reel starts at Editor Needed,
 * an edited one at Completed (Alina, Dec 29, second round). Done means
 * posted: Upload Date filled in, or Edit Status Dropped. Everything else is
 * on the Sunday list, grouped by its Edit Status, ready-to-post first. Each year gets its
 * own tab ("2027"), made by the bot. The bot never changes a row once it's
 * there. Spec: Claude Docs "M&M videos: what's waiting to be posted" (Dec 26)
 * and "M&M videos: what PR 136 does" with Alina's notes (Dec 29).
 */
import type { ContentAdd, ContentRow } from "../appsScript";
import { looseKey } from "../names";
import { whereIs } from "../dances/finish";

/** The RISK Content Spreadsheet, until a director points the bot somewhere else. */
export const DEFAULT_CONTENT_SHEET = "https://docs.google.com/spreadsheets/d/1XbUcWEXhvfnFa7F3EvUatJrO39Lm888JHe45f8hFEa0/edit";
/** The M&M Drive folder reels are moved into (Alina, Dec 29). */
export const DEFAULT_DRIVE_FOLDER = "https://drive.google.com/drive/folders/1-68WM7MFPmHFwyxxx02KwohcGIpBEO7i";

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
  /** Where reel uploads are moved to. */
  driveFolderUrl: string;
}

/* -------------------------------------------------------------------------- */
/* Posted or waiting                                                           */
/* -------------------------------------------------------------------------- */

const word = (s: string) => s.trim().toLowerCase();

/** Done: posted (Upload Date filled in) or dropped. Completed only means edited. */
export function isPosted(row: Pick<ContentRow, "editStatus" | "uploadDate">): boolean {
  return row.uploadDate.trim() !== "" || word(row.editStatus) === "dropped";
}

/** Ready to post first, then back through the editing steps; any other after them; blank last. */
const STATUS_ORDER = ["completed", "in progress", "not started", "editor needed"];
/** What a status means for Tessie, next to its heading. */
const STATUS_NOTE: Record<string, string> = { completed: "edited, ready to post" };

export interface StatusGroup {
  /** As the sheet writes it ("Editor Needed"), or "No status". */
  status: string;
  rows: ContentRow[];
}

/** Rows not done yet, grouped by Edit Status. */
export function waitingRows(rows: ContentRow[]): StatusGroup[] {
  const groups = new Map<string, StatusGroup>();
  for (const r of rows) {
    if (!r.name.trim() || isPosted(r)) continue;
    const key = word(r.editStatus);
    const g = groups.get(key) ?? { status: r.editStatus.trim() || "No status", rows: [] };
    g.rows.push(r);
    groups.set(key, g);
  }
  const rank = (k: string) => (k === "" ? 1000 : STATUS_ORDER.indexOf(k) === -1 ? 100 : STATUS_ORDER.indexOf(k));
  return [...groups.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)).map(([, g]) => g);
}

export const waitingCount = (groups: StatusGroup[]) => groups.reduce((n, g) => n + g.rows.length, 0);

function line(r: ContentRow): string {
  const type = r.type.trim() ? ` (${r.type.trim()})` : "";
  return `• ${r.name.trim()}${type}`;
}

/** The Sunday list. Long lists are split by the caller (splitContent). */
export function reminderText(groups: StatusGroup[], sheetUrl: string, posterId?: string): string {
  const who = posterId ? `<@${posterId}> ` : "";
  const sheet = `[RISK Content Spreadsheet](${sheetUrl})`;
  const total = waitingCount(groups);
  if (total === 0) return `🎬 ${who}Nothing is waiting to be posted this week. (${sheet})`;
  const out = [`🎬 ${who}**${total} video${total === 1 ? "" : "s"} not posted yet** (${sheet}).`];
  for (const g of groups) {
    const note = STATUS_NOTE[word(g.status)];
    out.push("", `**${g.status}${note ? `: ${note}` : ""} (${g.rows.length})**`, ...g.rows.map(line));
  }
  out.push("", "Once one is posted, fill in its Upload Date and it drops off this list. If it won't be posted, set its Edit Status to Dropped.");
  return out.join("\n");
}

/** The Sunday list goes out at 6 PM, the group's time (Alina, Dec 29). */
export const REMINDER_HOUR = 18;

/** The hour of the day in a time zone, 0-23. */
export function localHour(now: Date, timeZone: string): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(now)) % 24;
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
 * Finished Dances: only ♦ performances. Channels already given a row (or
 * matched to one) are in `seen` and skipped. On the first run (`baseline`)
 * channels already in Finished are only noted, so old dances don't flood the
 * sheet; ones in Promoting still get a row. A noted channel (`noted`) is
 * skipped in Finished but still gets a row if it's later moved to Promoting.
 */
export function pickVideoChannels(
  channels: ChannelInfo[],
  seen: ReadonlySet<string>,
  baseline: boolean,
  noted: ReadonlySet<string> = new Set(),
): { add: VideoChannel[]; note: string[] } {
  const catWhere = new Map(channels.filter((c) => c.type === 4).map((c) => [c.id, whereIs(c.name)]));
  const add: VideoChannel[] = [];
  const note: string[] = [];
  for (const c of channels) {
    if (c.type !== 0 && c.type !== 5) continue;
    // Test channels count too (Alina, Dec 29), so a test dance can try it.
    if (seen.has(c.id)) continue;
    const where = c.parent_id ? catWhere.get(c.parent_id) : undefined;
    if (where === "promoting") {
      add.push({ id: c.id, name: c.name, kind: isPerformance(c.name) ? "performance" : "dance" });
    } else if (where !== "finished" || noted.has(c.id)) {
      continue;
    } else if (baseline) {
      // Noted so a later ♦ rename of an old channel doesn't add it either.
      note.push(c.id);
    } else if (isPerformance(c.name)) {
      add.push({ id: c.id, name: c.name, kind: "performance" });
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
export function inSheet(name: string, rows: ContentRow[], evenPosted = false): boolean {
  const bare = (s: string) => looseKey(s.replace(/\s*\([^)]*\)\s*$/, ""));
  const key = looseKey(name);
  if (!key) return false;
  return rows.some((r) => (evenPosted || !isPosted(r)) && (looseKey(r.name) === key || bare(r.name) === key || bare(r.name) === bare(name)));
}

export function channelUrl(guildId: string, channelId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}`;
}

/** What the bot knows about a dance it ran: its title, leaders and final dancers. */
export interface BotDance {
  title: string;
  lead: string;
  /** The final dancers' names, comma separated; blank for a dance cancelled or with no cast yet. */
  cast?: string;
}

/** The row for a dance channel's full video. `found` comes from the bot's dance record when it ran the dance. */
export function danceRow(ch: VideoChannel, guildId: string, today: string, found?: BotDance): ContentAdd {
  const url = channelUrl(guildId, ch.id);
  const why = ch.kind === "performance" ? "Performance (♦)" : "Full dance video";
  return {
    key: url,
    name: found?.title || titleFromChannel(ch.name),
    type: "YT Cover",
    ...(found?.lead ? { lead: found.lead } : {}),
    ...(found?.cast ? { cast: found.cast } : {}),
    editStatus: "Not started",
    notes: `${why}, added by the bot on ${today} · ${url}`,
  };
}

/* -------------------------------------------------------------------------- */
/* The Submit a reel form                                                      */
/* -------------------------------------------------------------------------- */

const DRIVE_LINK = /https:\/\/(drive|docs)\.google\.com\/[^\s,]+/g;

type Field = "name" | "cast" | "lead" | "rawOrEdited" | "filmer" | "editor" | "filmDate" | "notes";

/**
 * Which form question is which, by its words ("Who edited the video?" is the
 * editor). The video itself is found by its answer, a Drive link, not by its
 * question. The submitter's own name and email are never fields.
 */
function fieldOf(header: string): Field | null {
  const h = header.trim().toLowerCase();
  if (!h || h === "timestamp" || h.includes("email") || /\byour name\b/.test(h)) return null;
  if (/\bdate\b|\bwhen\b/.test(h)) return "filmDate";
  // "Who is in this?" before the leader, so "Who is in this (leader too)?" isn't read as the leader.
  if (/\bwho(['’]s| is| are)? in\b|^(the )?(dancers|cast|performers)\b/.test(h)) return "cast";
  if (/\blead|\bled\b/.test(h)) return "lead";
  // "Is this raw or edited?" before the editor, which "edited" would match.
  if (/\braw\b.*\bedit|\bedit.*\braw\b/.test(h) && !/\bwho\b/.test(h)) return "rawOrEdited";
  if (/edit/.test(h)) return "editor";
  if (/film|camera|shot/.test(h)) return "filmer";
  if (/name|title|song|which (reel|dance)|what (reel|dance|song)/.test(h)) return "name";
  if (/note|anything|else|caption|idea/.test(h)) return "notes";
  return null;
}

/** "N/A", "n/a", "NA", "N/A.", "none", "-": the form's way of saying nobody edited it (raw footage). */
export function isNoEditor(answer: string): boolean {
  const a = word(answer).replace(/[.!]+$/, "");
  if (/^(na|no|n\.a|[-–—]+)$/.test(a)) return true;
  // "N/A - raw", "none (raw)", "not applicable": a no-editor word, then nothing or more words. Not "Nathan", "Nora" or "Na Yeon".
  if (/^(n\s*\/\s*a|none|none yet|nope|no one|nobody|no editor|not applicable|raw|raw footage|not edited|unedited|tbd)(?=$|[\s,.;:()\-–—!])/.test(a)) return true;
  return /^(na|no)(?=\s*[,;:(\-–—])/.test(a);
}

/** Sheets reads text starting with = + - @ as a formula, which could hide the bot's link in Notes: drop those from the front. */
export function plain(answer: string): string {
  return answer.replace(/^[\s=+\-@]+/, "").trim();
}

/**
 * Where a reel starts. Raw needs an editor (Editor Needed), edited is done
 * editing (Completed). An "Is this raw or edited?" answer wins if the form has
 * one; otherwise "Who edited it?" decides: N/A means raw, a name means edited.
 * A form with neither starts at Not started.
 */
export function startStatus(rawOrEdited: string | undefined, editor: string | undefined): string {
  const a = word(rawOrEdited ?? "");
  if (/\braw\b|\bnot edited\b|\bunedited\b/.test(a)) return "Editor Needed";
  if (/\bedited\b/.test(a)) return "Completed";
  if (editor === undefined) return "Not started";
  return isNoEditor(editor) ? "Editor Needed" : "Completed";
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
    if (f && v && !got[f]) got[f] = f === "editor" ? v : plain(v);
  });
  const link = links[0];
  const name = got.name ?? "";
  if (!link || !name) return null;
  const extra = links.slice(1);
  // "N/A" in Who edited it? means raw footage: the Editor cell stays blank.
  const editor = got.editor && !isNoEditor(got.editor) ? plain(got.editor) || undefined : undefined;
  return {
    key: link,
    name,
    type: "Reel/Short",
    ...(got.lead ? { lead: got.lead } : {}),
    ...(got.cast ? { cast: got.cast } : {}),
    ...(editor ? { editor } : {}),
    ...(got.filmer ? { filmer: got.filmer } : {}),
    editStatus: startStatus(got.rawOrEdited, got.editor),
    ...(got.filmDate ? { filmDate: got.filmDate } : {}),
    // What the person wrote in the form's Notes question first, then the bot's links (the key it looks for).
    notes: [got.notes ?? "", `Submitted through the form: ${link}`, ...extra].filter(Boolean).join(" · "),
    // Only what the form's upload question writes ("open?id="): a link pasted into a text answer is never moved.
    moveFiles: links.filter((l) => /^https:\/\/drive\.google\.com\/open\?id=/.test(l)),
  };
}

/* -------------------------------------------------------------------------- */
/* The pinned Submit a reel post                                               */
/* -------------------------------------------------------------------------- */

export const REEL_PIN_KEY = "reel-submit";

/** Alina's words (Dec 29). */
export const REEL_PIN_TEXT = [
  "🎬 **Made a reel for RISK?**",
  "Press **Submit a reel** to send it to M&M. The form asks for the upload and additional information, which goes straight into the M&M Drive.",
  // Tessie by name, not a mention: the post goes up again whenever it's deleted.
  "If your project is time-critical, please also DM Tessie directly!",
].join("\n");

/** The Friday reminder in the button's channel (Alina's words, Dec 29). */
export const REEL_FRIDAY_TEXT = "To upload content for shorts/reels/TikTok, please click on this button:";

/** Whether a message carries the Submit a reel button: then Friday's reminder isn't needed. */
export function hasReelButton(message: { components?: unknown[] } | null, formUrl: string): boolean {
  return !!message && JSON.stringify(message.components ?? []).includes(JSON.stringify(formUrl));
}

export function reelPinComponents(formUrl: string): unknown[] {
  return [{ type: 1, components: [{ type: 2, style: 5, label: "Submit a reel", url: formUrl }] }];
}
