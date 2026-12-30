/**
 * The booking sheet looking after itself. Does things (Apps Script, KV,
 * Discord); the rules are in bookingSheet.ts.
 *
 * Once a day, from the dances batch, three parts, each behind its own flag
 * (all off by default), sharing one read of the sheet:
 *
 * - `booking_sheet_auto`: makes the next season's tab a week ahead, and hides
 *   old season tabs that are all Paid, Settled or Free.
 * - `booking_sheet_paid`: fills the Paid column for the bot's own dances with
 *   Covered, Short or Settled, never over a value set by hand.
 * - `dance_loft_checkin`: DMs a dance's leaders the Dance Loft check-in
 *   message three days before its first Dance Loft rehearsal.
 *
 * The sheet changes go in one Apps Script call (`tidyBookingSheet`).
 */
import { readBookings, tidyBookingSheet, type TidyBookingSheetResult } from "../appsScript";
import { isEnabled } from "../config/flags";
import { getTimeZone } from "../config/settings";
import { postMessage, sendDirectMessage } from "../discord/rest";
import type { Env } from "../env";
import { localToday, readBookingRows, type BookingRow } from "./bookings";
import {
  checkinDue,
  checkinText,
  checkinWhen,
  FINISHED_GRACE_DAYS,
  newTabsWanted,
  paidStatus,
  rowsOf,
  statusWrites,
  tabsToHide,
  type DanceSpan,
  type DanceStatus,
  type NewTab,
  type StatusWrite,
} from "./bookingSheet";
import type { DanceRecord } from "./dance";
import { getCast, getDanceSettings, listDances, listSignups } from "./danceFlow";
import type { CastRecord } from "./lock";
import { paidCents, type SettleKind } from "./money";
import { creditUsed, getChoice, getSettlement } from "./moneyFlow";

/** Season tabs hidden once already: one shown again by hand stays shown. */
const HIDDEN_KEY = "booking-sheet:hidden";
/** The check-in DM went out for this dance. Not under "dance:", which listDances reads as dances. */
/** A dance finished more than this long ago isn't looked at again for the Paid column. */
const STALE_MS = 180 * 24 * 60 * 60 * 1000;
const checkinKey = (danceId: string) => `dance-checkin:${danceId}`;

export interface TidyReport {
  created: string[];
  hidden: string[];
  /** Paid cells filled ("Genie row 7: Covered"). */
  statuses: string[];
  /** Dances whose leaders got the Dance Loft check-in. */
  checkins: string[];
}

export async function runBookingSheetMorning(env: Env, now = new Date()): Promise<TidyReport | { skipped: string }> {
  const [auto, paid, checkin] = await Promise.all([
    isEnabled(env, "booking_sheet_auto"),
    isEnabled(env, "booking_sheet_paid"),
    isEnabled(env, "dance_loft_checkin"),
  ]);
  if (!auto && !paid && !checkin) return { skipped: "switched off" };
  const settings = await getDanceSettings(env);
  if (!settings.bookingUrl) return { skipped: "no booking sheet link (booking_sheet_link in /dance setup)" };
  const today = localToday(now, await getTimeZone(env));
  const iso = today.toISOString().slice(0, 10);

  const { tabs } = await readBookings(env, settings.bookingUrl);
  if (!tabs.length) throw new Error("The booking sheet has no tab with a Dance and a Date column, so it wasn't tidied.");
  const report: TidyReport = { created: [], hidden: [], statuses: [], checkins: [] };
  const problems: string[] = [];

  let newTabs: NewTab[] = [];
  let hide: string[] = [];
  const done = ((await env.KV.get(HIDDEN_KEY, "json")) as string[] | null) ?? [];
  if (auto) {
    newTabs = newTabsWanted(
      tabs.map((t) => t.tab),
      iso,
    );
    hide = tabsToHide(tabs, iso, done);
  }

  const dances = paid || checkin ? (await listDances(env)).filter((d) => d.stage === "signups") : [];
  const casts = new Map<string, CastRecord | null>();
  for (const d of dances) casts.set(d.id, await getCast(env, d.id));
  const rows = paid || checkin ? readBookingRows(tabs, today).rows : [];
  // Every dance, for matching rows by name: a row goes to the newest dance of that name.
  const spans = new Map<string, DanceSpan>(dances.map((d) => [d.id, spanOf(d, casts.get(d.id) ?? null)]));
  const allSpans = [...spans.values()];

  // Before the sheet call, so a sheet that refuses doesn't hold up the DMs.
  if (checkin) {
    for (const d of dances) {
      const cast = casts.get(d.id) ?? null;
      if (cast?.cancelled || cast?.finished) continue;
      if (await env.KV.get(checkinKey(d.id))) continue;
      const due = checkinDue(rowsOf(spans.get(d.id)!, allSpans, rows), iso);
      if (!due) continue;
      // Marked first: a DM that half went out is never sent again tomorrow.
      await env.KV.put(checkinKey(d.id), JSON.stringify({ at: now.toISOString(), date: due.date }));
      const failed = await sendCheckin(env, d, checkinWhen(due), !!due.filming).catch((e: unknown) => [e instanceof Error ? e.message : String(e)]);
      problems.push(...failed);
      report.checkins.push(d.name);
    }
  }

  let statuses: StatusWrite[] = [];
  if (paid) {
    const wanted: DanceStatus[] = [];
    for (const d of dances) {
      const cast = casts.get(d.id) ?? null;
      const span = spans.get(d.id)!;
      const mine = rowsOf(span, allSpans, rows);
      const skip = d.test || !d.deposit || cast?.cancelled || !mine.length || (cast?.finished && now.getTime() - Date.parse(cast.finished.at) > STALE_MS);
      wanted.push(skip ? span : { ...span, status: paidStatus(await moneyFacts(env, d, cast, mine)) });
    }
    statuses = statusWrites(tabs, wanted, today);
  }

  if (newTabs.length || hide.length || statuses.length) {
    const res: TidyBookingSheetResult = await tidyBookingSheet(env, { spreadsheet: settings.bookingUrl, newTabs, hide, statuses });
    if (res.hidden.length) await env.KV.put(HIDDEN_KEY, JSON.stringify([...new Set([...done, ...res.hidden])]));
    report.created = res.created;
    report.hidden = res.hidden;
    report.statuses = res.statuses ?? [];
    if (statuses.length && !res.statuses) problems.push("The Paid column wasn't filled: the Apps Script is older than this. Redeploy it.");
    problems.push(...(res.notes ?? []));
  }

  // Reported as a failure, so directors see it (the daily batch posts failures).
  if (problems.length) throw new Error(`The booking sheet was tidied, but: ${problems.join(" ")}`);
  return report;
}

/** The days a dance's booking rows can fall on: from 30 days before it starts until a week after it finished. */
function spanOf(d: DanceRecord, cast: CastRecord | null): DanceSpan {
  if (!cast?.finished) return { name: d.name, startsOn: d.startsOn };
  const until = new Date(Date.parse(cast.finished.at) + FINISHED_GRACE_DAYS * 86_400_000).toISOString().slice(0, 10);
  return { name: d.name, startsOn: d.startsOn, until };
}

/** What the deposits add up to against the studios booked, and whether the money is all settled. */
async function moneyFacts(env: Env, dance: DanceRecord, cast: CastRecord | null, mine: BookingRow[]) {
  const depositCents = dance.deposit * 100;
  const views = await listSignups(env, dance.id);
  // Once the lineup is locked, only the final dancers' deposits count: the rest go back.
  const counted = cast?.locked ? views.filter((v) => cast.final.includes(v.signup.userId)) : views;
  let inCents = 0;
  // As money.ts counts it: credit used always passed, a confirmed deposit never counts for less.
  for (const v of counted) inCents += paidCents(v, depositCents, await creditUsed(env, dance.id, v.signup.userId));
  const costCents = mine.reduce((sum, r) => sum + Math.round(r.cost * 100), 0);
  return { inCents, costCents, settled: !!cast?.finished && (await moneySettled(env, dance.id)) };
}

/**
 * Settled: the Finish table was sent, nobody's payment is still unconfirmed,
 * nobody owes, and everyone due money chose credit or had their refund sent.
 * The same for the people not picked at Lock, if any.
 */
async function moneySettled(env: Env, danceId: string): Promise<boolean> {
  const final = await getSettlement(env, danceId, "final");
  if (!final) return false;
  for (const kind of ["final", "unpicked"] as SettleKind[]) {
    const s = kind === "final" ? final : await getSettlement(env, danceId, kind);
    if (!s) continue;
    if (!s.sent || s.unconfirmed.length) return false;
    for (const r of s.rows) {
      if (r.leftCents < 0) return false;
      if (r.leftCents === 0) continue;
      const c = await getChoice(env, danceId, kind, r.userId);
      if (!c) return false;
      if (c.choice === "refund" && !c.sent) return false;
    }
  }
  return true;
}

/**
 * DMs the leader and co-leaders; anyone who can't be reached is tagged in the
 * leader thread instead. Returns what went wrong, for directors.
 */
async function sendCheckin(env: Env, dance: DanceRecord, when: string, filming = false): Promise<string[]> {
  const content = checkinText(dance.name, when, filming);
  const failed: string[] = [];
  for (const id of [...new Set([dance.leaderId, ...dance.coLeaderIds])]) {
    const ok = await sendDirectMessage(env, id, { content, allowed_mentions: { parse: [] } }).catch(() => false);
    if (!ok) failed.push(id);
  }
  if (!failed.length) return [];
  const who = failed.map((id) => `<@${id}>`).join(" ");
  if (!dance.threadId) return [`The Dance Loft check-in for ${dance.name} couldn't be DMed to ${who}, and the dance has no leader thread.`];
  await postMessage(env, dance.threadId, { content: `${who} I couldn't DM you this.\n\n${content}`, allowed_mentions: { parse: [], users: failed } });
  return [];
}
