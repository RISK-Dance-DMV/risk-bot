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
import { getTimeZone } from "../config/settings";
import type { Env } from "../env";
import { localToday } from "./bookings";
import type { DanceRecord, SignupRecord } from "./dance";
import {
  getCast,
  getDanceSettings,
  getW2dBaseline,
  getW2dPostedNames,
  getW2dTab,
  getW2dTabs,
  listDances,
  listSignups,
  markDatesByBot,
  putW2dBaseline,
  putW2dPostedNames,
  putW2dTabs,
  refreshDance,
} from "./danceFlow";
import { isClosed } from "./lock";
import { directoryTab, getDirCells } from "../activity/directoryCells";
import { anyHighlighted, baselineFrom, compare, guessTab, rangeLabels, withNewDates, type When2danceView } from "./when2dance";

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
  const [own, list, anyHighlight] = await Promise.all([getW2dTab(env, who.id), getW2dTabs(env), isEnabled(env, "dance_w2d_any_highlight")]);
  const tabs = list?.tabs ?? [];
  // None saved by the bot: a tab in the Member Directory's when2dance column counts, if it's on the sheet.
  const fromDirectory = own ? null : await directoryTab(env, who.id);
  const saved = own ?? (fromDirectory && tabs.includes(fromDirectory) ? fromDirectory : null);
  // A saved tab that's gone (renamed or deleted) would never be checked: they pick again.
  const lost = saved && tabs.length && !tabs.includes(saved) ? saved : null;
  const tab = lost ? null : saved;
  return {
    tab,
    tabs,
    guess: tab ? null : guessTab(who.name, tabs),
    ...(choosing ? { choosing } : {}),
    ...(lost ? { lost } : {}),
    ...(anyHighlight ? { anyHighlight } : {}),
  };
}

/** Keeps the list of tab names, writing only when it changed. */
async function saveNames(env: Env, names: string[], now: Date): Promise<void> {
  if (!names.length) return;
  const had = await getW2dTabs(env);
  if (had && had.tabs.length === names.length && had.tabs.every((t, i) => t === names[i])) return;
  await putW2dTabs(env, names, now);
}

/**
 * Notes what every tab looks like for the dance's dates, and which tabs there
 * are, so a tab made later is known to be new. Best-effort: a tab not noted
 * here (the read failed or ran out of time) is noted by the 15-minute check
 * the first time it reads it, and changes count from then.
 *
 * Runs alongside posting, so it's given the dance as it will be posted.
 */
export async function baselineDance(env: Env, dance: DanceRecord, now = new Date()): Promise<void> {
  try {
    const url = await checksWhen2dance(env, dance);
    if (!url) return;
    const labels = rangeLabels(dance.startsOn, dance.endsOn);
    let read = await readWhen2dance(env, { spreadsheet: url, dates: labels });
    await putW2dPostedNames(env, dance.id, read.names);
    await saveNames(env, read.names, now);
    const done = new Set<string>();
    for (let round = 0; ; round++) {
      await Promise.all(
        read.tabs.map(async (t) => {
          done.add(t.tab);
          if (await getW2dBaseline(env, dance.id, t.tab)) return;
          await putW2dBaseline(env, dance.id, t.tab, baselineFrom(t, labels, now));
        }),
      );
      const left = read.names.filter((n) => !done.has(n));
      if (!read.more || !left.length || round >= 1) break;
      read = await readWhen2dance(env, { spreadsheet: url, dates: labels, tabs: left });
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
  const today = localToday(now, await getTimeZone(env)).toISOString().slice(0, 10);
  const dances = await openDances(env, today);
  // No sign-ups open: nothing to read.
  if (dances.length === 0) return { dances: 0, waiting: 0 };

  // Who's waiting, and on which tab.
  const waiting: { dance: DanceRecord; signup: SignupRecord; tab: string; labels: string[] }[] = [];
  // A tab typed into the Member Directory counts when the bot has none saved, if it's a tab on the sheet.
  const [cells, known] = await Promise.all([getDirCells(env), getW2dTabs(env)]);
  const dirTab = (userId: string) => {
    const t = cells?.users[userId]?.w2d;
    return t && known?.tabs.includes(t) ? t : null;
  };
  for (const dance of dances) {
    const labels = rangeLabels(dance.startsOn, dance.endsOn);
    for (const v of await listSignups(env, dance.id)) {
      if (v.signup.datesAt) continue;
      const tab = (await getW2dTab(env, v.signup.userId)) ?? dirTab(v.signup.userId);
      if (tab) waiting.push({ dance, signup: v.signup, tab, labels });
    }
  }

  // The list of tabs is read even with nobody waiting, so a tab someone just
  // made shows up in their list.
  const tabs = [...new Set(waiting.map((w) => w.tab))];
  const dates = [...new Set(waiting.flatMap((w) => w.labels))];
  const read: When2danceRead = await readWhen2dance(env, { spreadsheet: url, dates, tabs });
  await saveNames(env, read.names, now);
  const byTab = new Map(read.tabs.map((t) => [t.tab, t]));

  const out = { dances: dances.length, waiting: waiting.length, ticked: 0, baselines: 0, moved: 0, more: read.more };
  const anyHighlight = await isEnabled(env, "dance_w2d_any_highlight");
  const ticked = new Map<string, { dance: DanceRecord; signups: SignupRecord[] }>();
  const postedNames = new Map<string, string[] | null>();
  for (const w of waiting) {
    const tab = byTab.get(w.tab);
    if (!tab) continue; // not reached this time, or the tab was renamed (their view asks them to pick again)
    // Anything highlighted in the dance's dates counts, old or new: no baseline needed.
    if (anyHighlight && anyHighlighted(tab, w.labels)) {
      await markDatesByBot(env, w.dance.id, w.signup.userId, now);
      const entry = ticked.get(w.dance.id) ?? { dance: w.dance, signups: [] };
      entry.signups.push({ ...w.signup, datesAt: now.toISOString() });
      ticked.set(w.dance.id, entry);
      out.ticked++;
      continue;
    }
    let base = await getW2dBaseline(env, w.dance.id, w.tab);
    if (!base) {
      if (!postedNames.has(w.dance.id)) postedNames.set(w.dance.id, await getW2dPostedNames(env, w.dance.id));
      const names = postedNames.get(w.dance.id);
      if (names && !names.includes(w.tab)) {
        // Made after the dance was posted: no old highlights, so what's coloured in counts.
        base = { at: now.toISOString(), days: {}, blank: true };
        await putW2dBaseline(env, w.dance.id, w.tab, base);
      } else {
        // There when the dance was posted but not noted then: changes count from now.
        await putW2dBaseline(env, w.dance.id, w.tab, baselineFrom(tab, w.labels, now));
        out.baselines++;
        continue;
      }
    }
    const result = compare(base, tab, w.labels);
    if (result === "moved") {
      await putW2dBaseline(env, w.dance.id, w.tab, baselineFrom(tab, w.labels, now));
      out.moved++;
    } else if (result === "grew") {
      await putW2dBaseline(env, w.dance.id, w.tab, withNewDates(base, tab, w.labels));
    } else if (result === "changed") {
      await markDatesByBot(env, w.dance.id, w.signup.userId, now);
      const entry = ticked.get(w.dance.id) ?? { dance: w.dance, signups: [] };
      entry.signups.push({ ...w.signup, datesAt: now.toISOString() });
      ticked.set(w.dance.id, entry);
      out.ticked++;
    }
  }
  // The card and panel are drawn with the new ticks given, not re-read: KV may still say "not done" for a minute.
  for (const { dance, signups } of ticked.values()) await refreshDance(env, dance, { signups }, now);
  return out;
}
