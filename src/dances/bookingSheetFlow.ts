/**
 * The booking sheet looking after itself. Does things (Apps Script, KV,
 * Discord); the rules are in bookingSheet.ts.
 *
 * Once a day, from the dances batch, behind `booking_sheet_auto`: makes the
 * next season's tab a week ahead, and hides old season tabs that are all
 * paid, in one Apps Script call (`tidyBookingSheet`). It never writes a cell
 * in an existing tab: the Paid column stays set by hand.
 */
import { readBookings, tidyBookingSheet } from "../appsScript";
import { isEnabled } from "../config/flags";
import { getTimeZone } from "../config/settings";
import { postMessage } from "../discord/rest";
import type { Env } from "../env";
import { localToday } from "./bookings";
import { newTabLine, newTabsWanted, tabsToHide } from "./bookingSheet";
import { getDanceSettings } from "./danceFlow";
import { LEADER_RESOURCES_CHANNEL } from "./lock";

/** Season tabs hidden once already: one shown again by hand stays shown. */
const HIDDEN_KEY = "booking-sheet:hidden";

export interface TidyReport {
  created: string[];
  hidden: string[];
}

export async function runBookingSheetMorning(env: Env, now = new Date()): Promise<TidyReport | { skipped: string }> {
  if (!(await isEnabled(env, "booking_sheet_auto"))) return { skipped: "switched off" };
  const settings = await getDanceSettings(env);
  if (!settings.bookingUrl) return { skipped: "no booking sheet link (booking_sheet_link in /dance setup)" };
  const today = localToday(now, await getTimeZone(env));
  const iso = today.toISOString().slice(0, 10);

  const { tabs } = await readBookings(env, settings.bookingUrl);
  if (!tabs.length) throw new Error("The booking sheet has no tab with a Dance and a Date column, so it wasn't tidied.");
  const done = ((await env.KV.get(HIDDEN_KEY, "json")) as string[] | null) ?? [];
  const newTabs = newTabsWanted(
    tabs.map((t) => t.tab),
    iso,
  );
  const hide = tabsToHide(tabs, iso, done);
  if (!newTabs.length && !hide.length) return { created: [], hidden: [] };

  const res = await tidyBookingSheet(env, { spreadsheet: settings.bookingUrl, newTabs, hide });
  if (res.hidden.length) await env.KV.put(HIDDEN_KEY, JSON.stringify([...new Set([...done, ...res.hidden])]));
  if (res.created.length) await postMessage(env, LEADER_RESOURCES_CHANNEL, { content: newTabLine(res.created, settings.bookingUrl) });
  return { created: res.created, hidden: res.hidden };
}
