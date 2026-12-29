/**
 * Worker -> Apps Script.
 *
 * Response sheets are read through Apps Script, never through a service account:
 * the triggers have to be Apps Script anyway, applications carry email and
 * personal data, and this keeps a second Google auth path (and the Node-only
 * googleapis SDK, which does not run on Workers) out of the Worker.
 */
import type { Env } from "./env";

export class AppsScriptError extends Error {}

/**
 * Apps Script reads take a couple of seconds. Anything past this is hung, not
 * slow - usually a deployment that needs re-authorising, which answers by never
 * answering. Failing here beats waiting out Cloudflare's 100-second 524, which
 * says nothing about the cause.
 */
const APPS_SCRIPT_TIMEOUT_MS = 25_000;

async function call<T>(
  env: Env,
  action: string,
  params: object = {},
): Promise<T> {
  if (!env.APPS_SCRIPT_URL) {
    throw new AppsScriptError(`${action}: APPS_SCRIPT_URL secret is not set`);
  }

  let res: Response;
  try {
    res = await fetch(env.APPS_SCRIPT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Apps Script web apps 302 to googleusercontent; fetch follows it.
      redirect: "follow",
      body: JSON.stringify({ secret: env.APPS_SCRIPT_SECRET, action, params }),
      signal: AbortSignal.timeout(APPS_SCRIPT_TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    throw new AppsScriptError(
      timedOut
        ? `${action}: Apps Script didn't answer within ${APPS_SCRIPT_TIMEOUT_MS / 1000}s. Usually the web app needs re-authorising after a code change — open the editor, run any function once, accept the prompts, then redeploy the same deployment.`
        : `${action}: couldn't reach Apps Script: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const text = await res.text();
  if (res.status === 524 || res.status === 504) {
    throw new AppsScriptError(
      `${action}: Apps Script timed out (HTTP ${res.status}). Usually the web app needs re-authorising after a code change, or it's pointed at a deployment that no longer works.`,
    );
  }
  if (!res.ok) throw new AppsScriptError(`${action}: HTTP ${res.status}: ${text.slice(0, 500)}`);

  let parsed: { ok?: boolean; error?: string; data?: T };
  try {
    parsed = JSON.parse(text);
  } catch {
    // An HTML body here almost always means the deployment is not "Anyone" access.
    throw new AppsScriptError(`${action}: non-JSON response: ${text.slice(0, 200)}`);
  }
  if (!parsed.ok) throw new AppsScriptError(parsed.error ?? "unknown error");
  return parsed.data as T;
}

export interface SheetRow {
  row: number;
  values: string[];
}

export interface SheetPage {
  headers: string[];
  rows: SheetRow[];
}

export interface ReadParams {
  rows?: number[];
  fromRow?: number;
  limit?: number;
}

export function readApplications(env: Env, params: ReadParams): Promise<SheetPage> {
  return call<SheetPage>(env, "readApplications", params);
}

export function readAuditions(env: Env, params: ReadParams): Promise<SheetPage> {
  return call<SheetPage>(env, "readAuditions", params);
}

// ------------------------------------------------------ rank 21: registration

export interface FormConfig {
  formId: string;
  formTitle: string;
  formUrl: string;
  destinationId: string;
  sheetName: string;
  registeredAt: string;
  /** Audition forms only: the column submissions are matched on. */
  emailColumn?: string;
}

/** Read-only. Nothing is written or installed, so the caller can still refuse. */
export interface FormInspection {
  formId: string;
  formTitle: string;
  formUrl: string;
  destinationId: string;
  spreadsheetName: string;
  sheetName: string;
  headers: string[];
  responseCount: number;
}

export function inspectForm(env: Env, url: string): Promise<FormInspection> {
  return call<FormInspection>(env, "inspectForm", { url });
}

export interface CommitFormParams {
  type: string;
  formId: string;
  formTitle: string;
  formUrl: string;
  destinationId: string;
  sheetName: string;
  emailColumn?: string;
}

export function commitForm(
  env: Env,
  params: CommitFormParams,
): Promise<{ config: FormConfig; previous: FormConfig | null }> {
  return call(env, "commitForm", params);
}

export function getForms(
  env: Env,
): Promise<{ application: FormConfig | null; audition: FormConfig | null }> {
  return call(env, "getForms", {});
}

// ------------------------------------------------------------ rank 27: email

export function readTemplates(env: Env): Promise<SheetPage> {
  return call<SheetPage>(env, "readTemplates", {});
}

export interface SendEmailResult {
  to: string;
  /** Consumer Gmail allows 100 recipients/day. */
  remainingQuota: number;
}

export function sendEmail(
  env: Env,
  params: { to: string; subject: string; body: string },
): Promise<SendEmailResult> {
  return call<SendEmailResult>(env, "sendEmail", params);
}

// -------------------------------------------------------- rank 24: interviews

export interface InterviewEvent {
  eventId: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  guests?: string[];
}

export function createInterviewEvent(
  env: Env,
  params: {
    /** Absolute instant, resolved against config:timezone by the caller. */
    startsAt: string;
    date: string;
    time: string;
    durationMinutes: number;
    guestEmail: string;
    /** Directors and the RISK account, alongside the applicant. */
    guests: string[];
    title: string;
    description: string;
  },
): Promise<InterviewEvent> {
  return call<InterviewEvent>(env, "createInterviewEvent", params);
}

// ------------------------------------------- dance leader tools, step 4

export interface BookingTabData {
  tab: string;
  rows: string[][];
}

/** Every tab of the studio booking sheet that has a Dance and a Date column, as display text. */
export function readBookings(env: Env, spreadsheet: string): Promise<{ tabs: BookingTabData[] }> {
  return call<{ tabs: BookingTabData[] }>(env, "readBookings", { spreadsheet });
}

export interface CalendarEventData {
  key: string;
  /** The dance's name: a hand-made event with it in the title, at an overlapping time, stands in for this one. */
  dance?: string;
  title: string;
  /** Absolute instants, resolved against config:timezone by the caller. */
  startsAt: string;
  endsAt: string;
  location: string;
  description: string;
  colorId: string;
}

export interface CalendarSyncResult {
  created: number;
  updated: number;
  deleted: number;
  /** True when it stopped early to stay inside the time limit (or another run was going); the next run carries on. */
  busy?: boolean;
  more: boolean;
  /** Rehearsals left off because someone already put them on the calendar by hand. */
  handmade?: number;
}

/**
 * Makes the bot's events on the RISK Calendar match `events`, from `from`
 * on. Only events the bot made (tagged with their key) are touched. A
 * rehearsal someone already put on by hand (the dance's name in the title, at
 * an overlapping time) isn't added again, and the bot's own copy of it goes.
 */
export function syncDanceCalendar(
  env: Env,
  params: { calendarName: string; from: string; until: string; events: CalendarEventData[] },
): Promise<CalendarSyncResult> {
  return call<CalendarSyncResult>(env, "syncDanceCalendar", params);
}

export interface TidyBookingSheetResult {
  /** New season tabs made (one that already existed isn't listed). */
  created: string[];
  /** Tabs now hidden, including any that already were. */
  hidden: string[];
  /** Paid cells filled, as "Genie (Studio Bookings - Winter 2027 row 7): Covered". Absent from an older script. */
  statuses?: string[];
  /** Things that didn't go as planned, for directors. Absent from an older script. */
  notes?: string[];
}

/**
 * The booking sheet looking after itself (bookingSheetFlow.ts): makes each
 * new season tab as a copy of `copyFrom` with every typed value cleared
 * (formulas, dropdowns and colours kept), hides the tabs in `hide`, and fills
 * Paid cells in `statuses`. A Paid cell is written only if its row still has
 * that Dance and Date text, and the cell is empty or still holds what the bot
 * wrote there (its note says so). Never deletes a tab.
 */
export function tidyBookingSheet(
  env: Env,
  params: {
    spreadsheet: string;
    newTabs: { name: string; copyFrom: string }[];
    hide: string[];
    statuses?: { tab: string; row: number; dance: string; date: string; status: string }[];
  },
): Promise<TidyBookingSheetResult> {
  return call<TidyBookingSheetResult>(env, "tidyBookingSheet", params);
}

// ------------------------------------------- dance leader tools, step 5

export interface When2danceRead {
  /** Every person's tab (not READ ME, TEMPLATE or the compare tabs). */
  names: string[];
  tabs: { tab: string; days: Record<string, { c: number; r: string }> }[];
  /** True when it stopped early to stay inside the time limit: the tabs not reached are left out. */
  more: boolean;
}

/**
 * The when2dance sheet: for each tab asked for (all of them if `tabs` is
 * left out, none if it's []), each of `dates` ("M/D") found on it, with its
 * column and which rows are coloured in. Only reads.
 */
export function readWhen2dance(
  env: Env,
  params: { spreadsheet: string; dates: string[]; tabs?: string[] },
): Promise<When2danceRead> {
  return call<When2danceRead>(env, "readWhen2dance", params);
}

/**
 * Step 6: Venmo "paid you" emails in RISK's Gmail from the last `days` days,
 * as plain text. verified: Gmail checked Venmo's signature (DKIM) on it.
 */
export function readVenmo(
  env: Env,
  params: { days: number },
): Promise<{ emails: { id: string; date: string; subject: string; body: string; verified?: boolean }[] }> {
  return call(env, "readVenmo", params);
}

/**
 * Makes a dancer's when2dance tab from TEMPLATE, named with the first of
 * `names` that's free, and marked as theirs. If an earlier press already made
 * them one, gives that back (made: false). tab is null when every name is
 * taken. names: every person's tab, after.
 */
export function createWhen2danceTab(
  env: Env,
  params: { spreadsheet: string; names: string[]; userId: string },
): Promise<{ tab: string | null; gid: number; made: boolean; names: string[] }> {
  return call(env, "createWhen2danceTab", params);
}

/** The Member Directory's columns the activity clock uses (step 9), and nothing else from the sheet. */
export interface DirectoryData {
  tab: string;
  rows: { row: number; name: string; subunit: string; status: string; lastDancer: string; lastMM: string; discord: string }[];
}

/** RISK's YouTube uploads from the last `days` days: title, date, description (for the M&M crew lines). */
export function readYouTube(env: Env, channel: string | null, days = 400): Promise<{ videos: { id: string; title: string; publishedAt: string; description: string }[] }> {
  return call(env, "readYouTube", { channel: channel ?? "", days });
}

export function readDirectory(env: Env, spreadsheet: string): Promise<DirectoryData> {
  return call<DirectoryData>(env, "readDirectory", { spreadsheet });
}

/** Writes Discord / Last Active cells; each is skipped if the cell changed since it was read. */
export function writeDirectory(
  env: Env,
  spreadsheet: string,
  writes: { row: number; column: string; value: string; expect: string; name: string }[],
): Promise<{ wrote: number; skipped: number }> {
  return call<{ wrote: number; skipped: number }>(env, "writeDirectory", { spreadsheet, writes });
}

/* M&M videos (src/videos/): the RISK Content Spreadsheet. */

/** One row of the "Project Management" tab, as the sheet shows it. */
export interface ContentRow {
  row: number;
  name: string;
  type: string;
  priority: string;
  lead: string;
  /** "Who Is In This": the dancers. Blank from a sheet or script without the column. */
  cast?: string;
  editor: string;
  filmer: string;
  editStatus: string;
  filmDate: string;
  uploadDate: string;
  notes: string;
  /** "Additional Notes": what the person wrote on the form. Absent from an older script. */
  extraNotes?: string;
  /** "Raw or Edited": whether the upload is raw footage or already edited. Absent from an older script. */
  rawOrEdited?: string;
  /** Which project tab it's in ("2027", "Project Management"). Absent from an older script. */
  tab?: string;
}

export interface ContentRead {
  /** The tab new rows go in. */
  tab: string;
  /** Every project tab, newest first. Absent from an older script. */
  tabs?: string[];
  /** True when this read made this year's tab. */
  created?: boolean;
  /** Rows with a Project Name, from every project tab. */
  rows: ContentRow[];
  /** The Submit a reel form's responses tab ("Timestamp" in A1), its newest 1000 rows; null if there's none yet (or skipped). */
  responses: { tab: string; headers: string[]; rows: { row: number; values: string[] }[] } | null;
}

/**
 * `skipResponses`: only the project rows (the Sunday list, setup). `year`:
 * new rows go in the tab of that name; `newYear` makes it if it's missing.
 */
export interface ContentTabs {
  year?: string;
  newYear?: boolean;
}

export function readContent(env: Env, spreadsheet: string, opts: { skipResponses?: boolean } & ContentTabs = {}): Promise<ContentRead> {
  return call<ContentRead>(env, "readContent", { spreadsheet, ...opts });
}

/** A row to add. `key` is a link that is also in `notes`: a row whose key is already in the sheet is skipped. */
export type ContentAdd = { key: string; name: string; notes: string; /** Drive files to move into the M&M folder once the row is in. */ moveFiles?: string[] } & Partial<Omit<ContentRow, "row" | "name" | "notes" | "tab">>;

export interface ContentAdded {
  added: number;
  skipped: number;
  /** Rows the sheet refused ("name: why"), e.g. a value its dropdown doesn't allow. */
  failed?: string[];
  /** Uploads that couldn't be moved into the M&M folder ("name: why"). */
  moveFailed?: string[];
  tab?: string;
}

/** `folder`: the M&M Drive folder each row's `moveFiles` go into. */
export function addContent(env: Env, spreadsheet: string, rows: ContentAdd[], opts: ContentTabs & { folder?: string } = {}): Promise<ContentAdded> {
  return call<ContentAdded>(env, "addContent", { spreadsheet, rows, ...opts });
}
