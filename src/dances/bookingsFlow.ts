/**
 * Dance leader tools, build step 4: the booking sheet. Does things (Apps
 * Script, KV, Discord). The rules and words are in bookings.ts.
 *
 * Two entry points:
 * - `runBookingsTick`, every 15 minutes from an Apps Script timer
 *   (/hooks/dance-bookings): reads the sheet, updates each dance's snapshot
 *   (the panel's running cost, the over-budget tag) and the calendar.
 * - `bookingsMorning`, from the morning job: reads the sheet too (so the
 *   panel is right even if the timer isn't set up), then posts rehearsal
 *   changes in each dance channel.
 *
 * Each dance's snapshot (`dance-bookings:<id>`) is written only here, from
 * the sheet, so two runs at once write the same thing. Marks (`dance-jobs:`)
 * are re-read right before writing, so the step 2 and 3 marks survive.
 */
import { slotInstant } from "../applications/interviewSlot";
import { readBookings, syncDanceCalendar, type CalendarSyncResult } from "../appsScript";
import { isEnabled } from "../config/flags";
import { getTimeZone } from "../config/settings";
import { postMessage } from "../discord/rest";
import type { Env } from "../env";
import {
  assignColours,
  changesPayload,
  depositsCover,
  hasChanges,
  isOverBudget,
  ongoingDances,
  overBudgetPayload,
  payersOf,
  readBookingRows,
  rehearsalChanges,
  rehearsalsFor,
  sameRehearsals,
  totalCost,
  wantedEvents,
  windowStart,
  problemsFor,
  type BookingProblem,
  type BookingRow,
  type BookingSnapshot,
} from "./bookings";
import type { DanceRecord } from "./dance";
import {
  getBookings,
  getCalendarColours,
  getCast,
  getDanceSettings,
  getJobMarks,
  getLineup,
  listDances,
  putBookings,
  putCalendarColours,
  putJobMarks,
  refreshDance,
} from "./danceFlow";
import { isClosed } from "./lock";

export const CALENDAR_NAME = "RISK Dances";

/** How far ahead the calendar is kept in step with the sheet. */
const CALENDAR_DAYS_AHEAD = 400;

/** Reads every booking-sheet row. Throws if there's no sheet link, or if Apps Script can't read it. */
export async function readSheet(env: Env, now: Date): Promise<{ rows: BookingRow[]; problems: BookingProblem[] }> {
  const settings = await getDanceSettings(env);
  if (!settings.bookingUrl) throw new Error("No booking sheet link: set booking_sheet_link in /dance setup.");
  const { tabs } = await readBookings(env, settings.bookingUrl);
  if (!tabs.length) throw new Error("The booking sheet has no tab with a Dance and a Date column.");
  return readBookingRows(tabs, now);
}

/**
 * Updates each open dance's snapshot from the rows, redraws its panel if the
 * rehearsals changed, and tags the leaders once when the cost first goes
 * over what the deposits cover.
 */
export async function updateSnapshots(
  env: Env,
  { rows, problems }: { rows: BookingRow[]; problems: BookingProblem[] },
  now: Date,
  dances?: DanceRecord[],
): Promise<{ changed: number; overBudget: number }> {
  const out = { changed: 0, overBudget: 0 };
  for (const dance of dances ?? (await listDances(env))) {
    if (dance.stage !== "signups") continue;
    const rehearsals = rehearsalsFor(dance, rows);
    const unreadable = problemsFor(dance, problems);
    const before = await getBookings(env, dance.id);
    if (!before && rehearsals.length === 0 && unreadable.length === 0) continue;
    let snapshot: BookingSnapshot | null = before;
    if (!before || !sameRehearsals(before.rehearsals, rehearsals) || (before.unreadable ?? []).join() !== unreadable.join()) {
      snapshot = {
        danceId: dance.id,
        rehearsals,
        cost: totalCost(rehearsals),
        readAt: now.toISOString(),
        ...(unreadable.length ? { unreadable } : {}),
      };
      await putBookings(env, snapshot);
      await refreshDance(env, dance, { bookings: snapshot }, now);
      out.changed++;
    }
    if (snapshot && (await tagIfOverBudget(env, dance, snapshot, now))) out.overBudget++;
  }
  return out;
}

async function tagIfOverBudget(env: Env, dance: DanceRecord, snapshot: BookingSnapshot, now: Date): Promise<boolean> {
  if (!dance.threadId || !dance.deposit) return false;
  const [lineup, cast, marks] = await Promise.all([getLineup(env, dance.id), getCast(env, dance.id), getJobMarks(env, dance.id)]);
  if (!lineup?.channel || cast?.cancelled || marks.overBudgetAt) return false;
  const payers = cast ? payersOf(cast) : (lineup.approved?.picked ?? lineup.picked).length;
  const cover = depositsCover(dance, payers);
  if (!isOverBudget(snapshot.cost, cover, dance.deposit)) return false;
  const fresh = await getJobMarks(env, dance.id);
  if (fresh.overBudgetAt) return false;
  await putJobMarks(env, dance.id, { ...fresh, overBudgetAt: now.toISOString() });
  await postMessage(env, dance.threadId, overBudgetPayload(dance, snapshot.cost, cover));
  return true;
}

/** Makes the RISK Dances calendar match the rows. */
export async function syncCalendar(env: Env, rows: BookingRow[], now: Date, dances?: DanceRecord[]): Promise<CalendarSyncResult> {
  const known = dances ?? (await listDances(env));
  const colours = assignColours(await getCalendarColours(env), ongoingDances(rows, now));
  await putCalendarColours(env, colours);
  const zone = await getTimeZone(env);
  const events = wantedEvents(rows, colours, known, now).map((e) => ({
    key: e.key,
    title: e.title,
    startsAt: slotInstant(e.date, e.start, zone).toISOString(),
    endsAt: slotInstant(e.date, e.end, zone).toISOString(),
    location: e.location,
    description: e.description,
    colorId: e.colorId,
  }));
  const from = slotInstant(windowStart(now), "00:00", zone);
  const until = new Date(from.getTime() + CALENDAR_DAYS_AHEAD * 86_400_000);
  return syncDanceCalendar(env, { calendarName: CALENDAR_NAME, from: from.toISOString(), until: until.toISOString(), events });
}

/** Every 15 minutes, from the Apps Script timer. */
export async function runBookingsTick(env: Env, now = new Date()): Promise<Record<string, unknown>> {
  if (!(await isEnabled(env, "dances")) || !(await isEnabled(env, "dance_calendar"))) return { skipped: "switched off" };
  const sheet = await readSheet(env, now);
  const rows = sheet.rows;
  const dances = await listDances(env);
  const snapshots = await updateSnapshots(env, sheet, now, dances);
  // A sheet that reads as empty is far more likely a misread than every
  // booking gone: leave the calendar as it is rather than clear it.
  if (rows.length === 0) return { rows: 0, ...snapshots, calendar: "left as it was: no readable rows" };
  const calendar = await syncCalendar(env, rows, now, dances);
  return { rows: rows.length, ...snapshots, calendar };
}

/**
 * The morning job's part: refresh the snapshots, then for each dance with a
 * channel, post what changed since the dancers were last told. The first
 * morning only notes where things stand, so switching step 4 on doesn't
 * announce every rehearsal already booked.
 */
export async function bookingsMorning(env: Env, now = new Date()): Promise<{ posted: number; baselines: number }> {
  const out = { posted: 0, baselines: 0 };
  if (!(await isEnabled(env, "dances")) || !(await isEnabled(env, "dance_calendar"))) return out;
  const dances = await listDances(env);
  await updateSnapshots(env, await readSheet(env, now), now, dances);
  const failed: string[] = [];
  for (const dance of dances) {
    if (dance.stage !== "signups") continue;
    try {
      const [lineup, cast, snapshot, marks] = await Promise.all([
        getLineup(env, dance.id),
        getCast(env, dance.id),
        getBookings(env, dance.id),
        getJobMarks(env, dance.id),
      ]);
      if (!lineup?.channel || cast?.cancelled || !snapshot) continue;
      if (!marks.toldRehearsals) {
        await putJobMarks(env, dance.id, { ...(await getJobMarks(env, dance.id)), toldRehearsals: snapshot.rehearsals });
        out.baselines++;
        continue;
      }
      const changes = rehearsalChanges(marks.toldRehearsals, snapshot.rehearsals, now);
      if (sameRehearsals(marks.toldRehearsals, snapshot.rehearsals)) continue;
      if (hasChanges(changes)) {
        const final = cast?.final ?? lineup.approved?.picked ?? lineup.picked;
        const who = isClosed(cast) && cast?.roleId ? { roleId: cast.roleId, userIds: [] } : { userIds: final };
        await postMessage(env, lineup.channel.id, changesPayload(dance, changes, who));
        out.posted++;
      }
      // Past rehearsals and price edits aren't posted, but are noted, so they aren't compared again.
      await putJobMarks(env, dance.id, { ...(await getJobMarks(env, dance.id)), toldRehearsals: snapshot.rehearsals });
    } catch (err) {
      failed.push(`${dance.name}: ${err instanceof Error ? err.message : String(err)}`);
      console.error("bookings morning failed", dance.id, err);
    }
  }
  if (failed.length) throw new Error(`rehearsal changes failed for ${failed.join("; ")}`);
  return out;
}

/** After step 4 is switched: every open dance's panel shows (or drops) the running cost. */
export async function redrawCosts(env: Env, on: boolean, now = new Date()): Promise<void> {
  for (const dance of await listDances(env)) {
    if (dance.stage !== "signups") continue;
    await refreshDance(env, dance, { bookings: on ? await getBookings(env, dance.id) : null }, now);
  }
}
