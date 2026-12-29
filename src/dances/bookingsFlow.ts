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
import { addDays } from "../days";
import { slotInstant } from "../applications/interviewSlot";
import { readBookings, syncDanceCalendar, type CalendarSyncResult } from "../appsScript";
import { isEnabled } from "../config/flags";
import { getTimeZone } from "../config/settings";
import { postMessage } from "../discord/rest";
import { splitPayload } from "../discord/split";
import type { Env } from "../env";
import {
  assignColours,
  danceKeysInWindow,
  localToday,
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
  getCalendarOnAt,
  getLineup,
  getOverBudgetTag,
  getTold,
  listDances,
  putBookings,
  putCalendarColours,
  putOverBudgetTag,
  putTold,
  refreshDance,
} from "./danceFlow";
import { isClosed } from "./lock";

/** The shared calendar in the RISK Google account (found by name unless DANCE_CALENDAR_ID is set in Apps Script). */
export const CALENDAR_NAME = "RISK Calendar";

/** How far ahead the calendar is kept in step with the sheet. */
const CALENDAR_DAYS_AHEAD = 400;

/** Reads every booking-sheet row. Throws if there's no sheet link, or if Apps Script can't read it. */
export async function readSheet(env: Env, today: Date): Promise<{ rows: BookingRow[]; problems: BookingProblem[] }> {
  const settings = await getDanceSettings(env);
  if (!settings.bookingUrl) throw new Error("No booking sheet link: set booking_sheet_link in /dance setup.");
  const { tabs } = await readBookings(env, settings.bookingUrl);
  if (!tabs.length) throw new Error("The booking sheet has no tab with a Dance and a Date column.");
  const read = readBookingRows(tabs, today);
  if (read.badTabs.length) {
    throw new Error(
      `Couldn't find the Start Time, End Time columns in the booking sheet tab${read.badTabs.length === 1 ? "" : "s"} ${read.badTabs.map((t) => `"${t}"`).join(", ")}. Nothing was changed until the headers are back.`,
    );
  }
  return read;
}

/** Today in the crew's time zone (noon UTC of that date), for the rules in bookings.ts. */
async function todayFor(env: Env, now: Date): Promise<Date> {
  return localToday(now, await getTimeZone(env));
}

/**
 * Updates each open dance's snapshot from the rows, redraws its panel if the
 * rehearsals changed, and tags the leaders once when the cost first goes
 * over what the deposits cover. Never called with a sheet that read as
 * empty: that's a misread far more often than every booking gone.
 */
export async function updateSnapshots(
  env: Env,
  { rows, problems }: { rows: BookingRow[]; problems: BookingProblem[] },
  now: Date,
  dances?: DanceRecord[],
): Promise<{ changed: number; overBudget: number; snapshots: Map<string, BookingSnapshot> }> {
  const out = { changed: 0, overBudget: 0, snapshots: new Map<string, BookingSnapshot>() };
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
    if (snapshot) out.snapshots.set(dance.id, snapshot);
    if (snapshot && (await tagIfOverBudget(env, dance, snapshot, now))) out.overBudget++;
  }
  return out;
}

async function tagIfOverBudget(env: Env, dance: DanceRecord, snapshot: BookingSnapshot, now: Date): Promise<boolean> {
  if (!dance.threadId || !dance.deposit) return false;
  const [lineup, cast, tagged] = await Promise.all([getLineup(env, dance.id), getCast(env, dance.id), getOverBudgetTag(env, dance.id)]);
  if (!lineup?.channel || cast?.cancelled || tagged) return false;
  const payers = cast ? payersOf(cast) : (lineup.approved?.picked ?? lineup.picked).length;
  const cover = depositsCover(dance, payers);
  if (!isOverBudget(snapshot.cost, cover, dance.deposit)) return false;
  // Marked before posting: a tag missed after a failed post is better than two.
  await putOverBudgetTag(env, dance.id, now);
  await postMessage(env, dance.threadId, overBudgetPayload(dance, snapshot.cost, cover));
  return true;
}

/** Makes the RISK Dances calendar match the rows. */
export async function syncCalendar(env: Env, rows: BookingRow[], now: Date, dances?: DanceRecord[]): Promise<CalendarSyncResult> {
  const known = dances ?? (await listDances(env));
  const zone = await getTimeZone(env);
  const today = localToday(now, zone);
  const colours = assignColours(await getCalendarColours(env), ongoingDances(rows, today), danceKeysInWindow(rows, today));
  await putCalendarColours(env, colours);
  const fromDay = windowStart(today);
  const untilDay = addDays(fromDay, CALENDAR_DAYS_AHEAD);
  const events = wantedEvents(rows, colours, known, today, untilDay).map((e) => ({
    key: e.key,
    dance: e.dance,
    title: e.title,
    startsAt: slotInstant(e.date, e.start, zone).toISOString(),
    endsAt: slotInstant(e.date, e.end, zone).toISOString(),
    location: e.location,
    description: e.description,
    colorId: e.colorId,
  }));
  const from = slotInstant(fromDay, "00:00", zone);
  const until = slotInstant(untilDay, "00:00", zone);
  return syncDanceCalendar(env, { calendarName: CALENDAR_NAME, from: from.toISOString(), until: until.toISOString(), events });
}


/** Every 15 minutes, from the Apps Script timer. */
export async function runBookingsTick(env: Env, now = new Date()): Promise<Record<string, unknown>> {
  if (!(await isEnabled(env, "dances")) || !(await isEnabled(env, "dance_calendar"))) return { skipped: "switched off" };
  const sheet = await readSheet(env, await todayFor(env, now));
  // A sheet that reads as empty is far more likely a misread than every
  // booking gone: leave the panels and the calendar as they are.
  if (sheet.rows.length === 0) return { rows: 0, skipped: "no readable rows: panels and calendar left as they were" };
  const dances = await listDances(env);
  const { changed, overBudget } = await updateSnapshots(env, sheet, now, dances);
  const calendar = await syncCalendar(env, sheet.rows, now, dances);
  return { rows: sheet.rows.length, changed, overBudget, calendar };
}

/**
 * The morning job's part: refresh the snapshots, then for each dance with a
 * channel, post what changed since the dancers were last told (only with
 * `dance_schedule_posts` on; off, the new state is just noted).
 *
 * The first time a dance is seen: if its channel was made after step 4 was
 * switched on, the dancers have been told nothing, so its rehearsals so far
 * are posted as new. A dance that was already scheduling when step 4 came on
 * only has where it stands noted, so nothing already booked is announced.
 *
 * While some of a dance's rows can't be read, its post waits (the panel says
 * which rows): a misread row would otherwise be posted as cancelled.
 */
/** How old a booking-sheet edit must be before the morning job posts it. */
// 8 hours, not 12: the morning job runs about 8:40am Eastern, so an edit by
// about 12:40am still goes out that morning.
export const CHANGE_SETTLE_MS = 8 * 60 * 60 * 1000;

export async function bookingsMorning(env: Env, now = new Date()): Promise<{ posted: number; baselines: number; waiting: number }> {
  const out = { posted: 0, baselines: 0, waiting: 0 };
  if (!(await isEnabled(env, "dances")) || !(await isEnabled(env, "dance_calendar"))) return out;
  const today = await todayFor(env, now);
  const sheet = await readSheet(env, today);
  if (sheet.rows.length === 0) throw new Error("The booking sheet read as empty, so nothing was posted. Check the sheet's tabs and headers.");
  const dances = await listDances(env);
  // Used straight from here: a read right after the write could be stale.
  const { snapshots } = await updateSnapshots(env, sheet, now, dances);
  const onAt = await getCalendarOnAt(env);
  const postsOn = await isEnabled(env, "dance_schedule_posts");
  const failed: string[] = [];
  for (const dance of dances) {
    if (dance.stage !== "signups") continue;
    try {
      const [lineup, cast, told] = await Promise.all([getLineup(env, dance.id), getCast(env, dance.id), getTold(env, dance.id)]);
      const snapshot = snapshots.get(dance.id) ?? null;
      if (!lineup?.channel || cast?.cancelled || cast?.finished) continue;
      const current = snapshot?.rehearsals ?? [];
      let before = told?.rehearsals;
      if (!before) {
        const madeAfterSwitchOn = !!onAt && lineup.channel.at >= onAt;
        if (!madeAfterSwitchOn) {
          await putTold(env, dance.id, current, now);
          out.baselines++;
          continue;
        }
        before = [];
      }
      if (sameRehearsals(before, current)) continue;
      if (snapshot?.unreadable?.length) {
        out.waiting++;
        continue;
      }
      // Posts off (the default): only note where things stand, so switching them on later
      // posts nothing old. Not while a row can't be read (just above), or that row would be
      // posted as added once it reads again.
      if (!postsOn) {
        await putTold(env, dance.id, current, now);
        continue;
      }
      // Overnight, as the spec says: an edit from the last 8 hours waits for tomorrow's
      // run, so a leader still fixing the sheet isn't posted half-way (and an undo never is).
      if (snapshot && now.getTime() - Date.parse(snapshot.readAt) < CHANGE_SETTLE_MS) {
        out.waiting++;
        continue;
      }
      const changes = rehearsalChanges(before, current, today);
      if (hasChanges(changes)) {
        const final = cast?.final ?? lineup.approved?.picked ?? lineup.picked;
        const who = isClosed(cast) && cast?.roleId ? { roleId: cast.roleId, userIds: [] } : { userIds: final };
        for (const part of splitPayload(changesPayload(dance, changes, who))) await postMessage(env, lineup.channel.id, part);
        out.posted++;
      }
      // Past rehearsals and price edits aren't posted, but are noted, so they aren't compared again.
      await putTold(env, dance.id, current, now);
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
