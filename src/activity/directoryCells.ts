/**
 * The Member Directory's "when2dance" column, kept by the dance tools (Alina,
 * Dec 23), so directors can see and fix which tab is whose. Written when a
 * dancer confirms or makes their tab; read back, so a tab typed in by hand
 * works too (if it's a tab on the sheet).
 *
 * Flag `directory_cells` (`/activity setup w2d_column_switched_on`). Off, the
 * bot keeps tabs to itself as before.
 *
 * Who is on which row comes from the activity clock's morning read (the
 * Discord column, or the clock's guess from the Name), kept in KV as
 * `activity:dircells`, so a button press never waits on the sheet. Rows the
 * clock couldn't link (an empty Discord cell it couldn't guess) are left out:
 * link them with `/activity link`, and they're in from the next morning.
 *
 * Never overwrites what a person typed: a write goes into an empty cell, or
 * replaces only the tab the bot itself had saved for that dancer, and Apps
 * Script skips it if the cell or the row's Name changed since the morning read.
 *
 * (Venmo names were considered and dropped: people pay by handle, Alina, Dec 23.)
 */
import { writeDirectory } from "../appsScript";
import { isEnabled } from "../config/flags";
import type { Env } from "../env";
import type { DirectoryRow, Links } from "./clock";

export const W2D_COLUMN = "when2dance";
export const DIRCELLS_KEY = "activity:dircells";
const DIRECTORY_URL_KEY = "config:activity.directory_url";

export interface DirCell {
  row: number;
  /** The row's Name, so a write can't land in a row that has since moved. */
  name: string;
  w2d: string;
}

export interface DirCells {
  at: string;
  /** Whether the Directory has the column at all (an older Code.gs, or a column not added yet, reads as no). */
  has: { w2d: boolean };
  users: Record<string, DirCell>;
}

/** The cells for everyone the morning read could link. Pure. */
export function dirCellsFrom(rows: DirectoryRow[], links: Pick<Links, "byUser">, now: Date): DirCells {
  const users: Record<string, DirCell> = {};
  for (const [userId, row] of links.byUser) users[userId] = { row: row.row, name: row.name, w2d: (row.when2dance ?? "").trim() };
  return { at: now.toISOString(), has: { w2d: rows.some((r) => r.when2dance !== undefined) }, users };
}

export async function directoryCellsOn(env: Env): Promise<boolean> {
  return isEnabled(env, "directory_cells");
}

/** The kept cells, or null while switched off or before the first morning read. */
export async function getDirCells(env: Env): Promise<DirCells | null> {
  if (!(await directoryCellsOn(env))) return null;
  return (await env.KV.get(DIRCELLS_KEY, "json")) as DirCells | null;
}

export async function saveDirCells(env: Env, cells: DirCells): Promise<void> {
  await env.KV.put(DIRCELLS_KEY, JSON.stringify(cells));
}

/** The Directory's when2dance tab for someone, or null. */
export async function directoryTab(env: Env, userId: string): Promise<string | null> {
  return (await getDirCells(env))?.users[userId]?.w2d || null;
}

/** The tabs the bot saved (w2d-tab:<user>) for linked people whose cell is still empty: written in one go. */
export async function backfillTabs(env: Env, cells: DirCells): Promise<number> {
  const url = await env.KV.get(DIRECTORY_URL_KEY);
  if (!url || !cells.has.w2d) return 0;
  const writes: { row: number; column: string; value: string; expect: string; name: string }[] = [];
  for (const [userId, cell] of Object.entries(cells.users)) {
    if (cell.w2d) continue;
    const saved = (await env.KV.get(`w2d-tab:${userId}`, "json")) as { tab?: string } | null;
    if (saved?.tab) writes.push({ row: cell.row, column: W2D_COLUMN, value: saved.tab, expect: "", name: cell.name });
  }
  if (!writes.length) return 0;
  const res = await writeDirectory(env, url, writes);
  return res.wrote;
}

/**
 * Writes someone's tab, best-effort: into an empty cell, or over `replaces`
 * (the tab the bot itself had saved for them). Never throws: an older Code.gs
 * refuses the column, and the bot then just keeps its own copy as before.
 */
export async function writeDirCell(
  env: Env,
  userId: string,
  column: typeof W2D_COLUMN,
  value: string,
  replaces?: string | null,
): Promise<"wrote" | "skipped" | "off"> {
  try {
    const cells = await getDirCells(env);
    const url = cells ? await env.KV.get(DIRECTORY_URL_KEY) : null;
    const cell = cells?.users[userId];
    if (!cells || !url || !cell || !cells.has.w2d) return "off";
    const now = cell.w2d;
    if (now === value) return "skipped";
    if (now && now !== (replaces ?? "")) return "skipped";
    const res = await writeDirectory(env, url, [{ row: cell.row, column, value, expect: now, name: cell.name }]);
    if (!res.wrote) return "skipped";
    // Keep the copy in step, so the next press reads what's in the sheet now.
    const fresh = ((await env.KV.get(DIRCELLS_KEY, "json")) as DirCells | null) ?? cells;
    if (fresh.users[userId]) fresh.users[userId] = { ...fresh.users[userId]!, w2d: value };
    await saveDirCells(env, fresh);
    return "wrote";
  } catch (err) {
    console.error("directory cell write failed", column, userId, err);
    return "skipped";
  }
}
