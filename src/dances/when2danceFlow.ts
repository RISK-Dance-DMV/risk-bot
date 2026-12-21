/**
 * Dance leader tools, build step 5: the when2dance check. Does things (Apps
 * Script, KV, Discord). The rules are in when2dance.ts.
 *
 * Entry points:
 * - `baselineDance`, when a dance is posted: notes what every tab looks like
 *   for the dance's dates, so old highlights don't count.
 * - `runWhen2danceTick`, every 15 minutes (the Cloudflare timer): for each
 *   dancer still waiting on their when2dance tick, reads their tab and ticks
 *   it once something in the dance's dates changed.
 * - `when2danceView`, for the sign-up view: their tab, every tab, a guess.
 */
import { readWhen2dance, type When2danceRead } from "../appsScript";
import { isEnabled } from "../config/flags";
import type { Env } from "../env";
import type { DanceRecord } from "./dance";
import {
  getCast,
  getDanceSettings,
  getW2dBaseline,
  getW2dTab,
  getW2dTabs,
  listDances,
  listSignups,
  markDatesByBot,
  putW2dBaseline,
  putW2dTabs,
  refreshDance,
} from "./danceFlow";
import { isClosed } from "./lock";
import { baselineFrom, compare, guessTab, rangeLabels, type When2danceView } from "./when2dance";

/** Whether step 5 runs for this dance: switched on, a sheet link set, and the dance uses when2dance. */
export async function checksWhen2dance(env: Env, dance: Pick<DanceRecord, "noWhen2dance">): Promise<string | null> {
  if (dance.noWhen2dance) return null;
  if (!(await isEnabled(env, "dance_when2dance"))) return null;
  return (await getDanceSettings(env)).when2danceUrl;
}

/** What the sign-up view needs from step 5, or undefined while it's off for this dance. */
export async function when2danceView(
  env: Env,
  dance: DanceRecord,
  who: { id: string; name: string },
  choosing = false,
): Promise<When2danceView | undefined> {
  if (!(await checksWhen2dance(env, dance))) return undefined;
  const [tab, list] = await Promise.all([getW2dTab(env, who.id), getW2dTabs(env)]);
  const tabs = list?.tabs ?? [];
  return { tab, tabs, guess: tab ? null : guessTab(who.name, tabs), ...(choosing ? { choosing } : {}) };
}

/**
 * Notes what every tab looks like for the dance's dates. Best-effort: if the
 * sheet can't be read now, the 15-minute check notes each dancer's tab the
 * first time it reads it.
 */
export async function baselineDance(env: Env, dance: DanceRecord, now = new Date()): Promise<void> {
  const url = await checksWhen2dance(env, dance);
  if (!url) return;
  const labels = rangeLabels(dance.startsOn, dance.endsOn);
  try {
    const read = await readWhen2dance(env, { spreadsheet: url, dates: labels });
    if (read.names.length) await putW2dTabs(env, read.names, now);
    for (const t of read.tabs) {
      if (await getW2dBaseline(env, dance.id, t.tab)) continue;
      await putW2dBaseline(env, dance.id, t.tab, baselineFrom(t, labels, now));
    }
  } catch (err) {
    console.error("when2dance baseline failed", dance.id, err);
  }
}

/** Dances whose sign-ups still need when2dance ticks. */
async function openDances(env: Env, today: string): Promise<DanceRecord[]> {
  const out: DanceRecord[] = [];
  for (const d of await listDances(env)) {
    if (d.stage !== "signups" || d.noWhen2dance || d.endsOn < today) continue;
    if (isClosed(await getCast(env, d.id))) continue;
    out.push(d);
  }
  return out;
}

export interface TickResult {
  skipped?: string;
  dances?: number;
  waiting?: number;
  ticked?: number;
  baselines?: number;
  moved?: number;
  more?: boolean;
}

/**
 * Every 15 minutes. Reads only the tabs of dancers still waiting, in one
 * Apps Script call, and refreshes the list of tab names while it's there.
 */
export async function runWhen2danceTick(env: Env, now = new Date()): Promise<TickResult> {
  if (!(await isEnabled(env, "dances")) || !(await isEnabled(env, "dance_when2dance"))) return { skipped: "switched off" };
  const url = (await getDanceSettings(env)).when2danceUrl;
  if (!url) return { skipped: "no when2dance link" };
  const today = now.toISOString().slice(0, 10);
  const dances = await openDances(env, today);

  // Who's waiting, and on which tab.
  const waiting: { dance: DanceRecord; userId: string; tab: string; labels: string[] }[] = [];
  for (const dance of dances) {
    const labels = rangeLabels(dance.startsOn, dance.endsOn);
    for (const v of await listSignups(env, dance.id)) {
      if (v.signup.datesAt) continue;
      const tab = await getW2dTab(env, v.signup.userId);
      if (tab) waiting.push({ dance, userId: v.signup.userId, tab, labels });
    }
  }

  // No sign-ups open: nothing to read. Otherwise the list of tabs is read even
  // with nobody waiting, so a tab someone just made shows up in their list.
  if (dances.length === 0) return { dances: 0, waiting: 0 };

  const tabs = [...new Set(waiting.map((w) => w.tab))];
  const dates = [...new Set(waiting.flatMap((w) => w.labels))];
  const read: When2danceRead = await readWhen2dance(env, { spreadsheet: url, dates, tabs });
  if (read.names.length) await putW2dTabs(env, read.names, now);
  const byTab = new Map(read.tabs.map((t) => [t.tab, t]));

  const out = { dances: dances.length, waiting: waiting.length, ticked: 0, baselines: 0, moved: 0, more: read.more };
  const touched = new Map<string, DanceRecord>();
  for (const w of waiting) {
    const tab = byTab.get(w.tab);
    if (!tab) continue; // not reached this time, or the tab was renamed
    const base = await getW2dBaseline(env, w.dance.id, w.tab);
    if (!base) {
      // A tab the bot hadn't seen for this dance (new, or the first read failed): changes count from now.
      await putW2dBaseline(env, w.dance.id, w.tab, baselineFrom(tab, w.labels, now));
      out.baselines++;
      continue;
    }
    const result = compare(base, tab, w.labels);
    if (result === "moved") {
      await putW2dBaseline(env, w.dance.id, w.tab, baselineFrom(tab, w.labels, now));
      out.moved++;
    } else if (result === "changed") {
      await markDatesByBot(env, w.dance.id, w.userId, now);
      touched.set(w.dance.id, w.dance);
      out.ticked++;
    }
  }
  for (const dance of touched.values()) await refreshDance(env, dance, {}, now);
  return out;
}
