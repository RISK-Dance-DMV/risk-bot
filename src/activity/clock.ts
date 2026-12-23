/**
 * The activity clock (dance leader tools step 9), part 9a: watch only.
 *
 * Works out, for everyone on the clock, their last credit as a dancer and as
 * M&M, and how many months it's been. Nothing here DMs, gives a role or
 * removes anyone: that's 9b and 9c. Pure: the reading and writing is in
 * clockFlow.ts.
 *
 * The Member Directory keeps dates by month ("Nov 2026"), so the clock does
 * too: a month is "YYYY-MM", and months-since is whole calendar months, the
 * same as the sheet's own Months Since Last Activity.
 */
import { looseKey, type MemberLike } from "../dances/pastDances";

export type Month = string;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Nov 2026", "November 2026", "11/2026", "2026-11" or a full date → "2026-11". Anything else (blank, "??") → null. */
export function parseSheetMonth(text: string | undefined | null): Month | null {
  const s = (text ?? "").trim().toLowerCase();
  if (!s) return null;
  let m = /^([a-z]{3})[a-z]*\.?\s+(\d{4})$/.exec(s);
  if (m) {
    const i = MONTHS.indexOf(m[1]!);
    return i >= 0 ? `${m[2]}-${String(i + 1).padStart(2, "0")}` : null;
  }
  m = /^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/.exec(s);
  if (m) return validMonth(Number(m[1]), Number(m[2]));
  m = /^(\d{1,2})\/(?:\d{1,2}\/)?(\d{4})$/.exec(s);
  if (m) return validMonth(Number(m[2]), Number(m[1]));
  return null;
}

function validMonth(y: number, mo: number): Month | null {
  return mo >= 1 && mo <= 12 && y >= 2000 && y <= 2100 ? `${y}-${String(mo).padStart(2, "0")}` : null;
}

/** "2026-11" → "Nov 2026", the way the Member Directory writes it. */
export function sheetMonth(month: Month): string {
  const [y, m] = month.split("-");
  return `${SHORT[Number(m) - 1]} ${y}`;
}

/** The month of an ISO date or "YYYY-MM-DD". */
export function monthOf(iso: string): Month {
  return iso.slice(0, 7);
}

/** Whole calendar months from `from` to `to` (Nov → Dec is 1). Never negative. */
export function monthsBetween(from: Month, to: Month): number {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return Math.max(0, (ty! - fy!) * 12 + (tm! - fm!));
}

export function laterMonth(a: Month | null | undefined, b: Month | null | undefined): Month | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return a > b ? a : b;
}

/** Each step of the clock (One process, section 10). 9a only shows them. */
export const DM_ONE_MONTH_LEFT = 5;
export const INACTIVE_AT = 6;
export const LAST_WARNING_AT = 8;
export const REMOVAL_AT = 9;

export type ClockStage = "active" | "warning" | "inactive" | "last-warning" | "removal";

export function stageFor(months: number): ClockStage {
  if (months >= REMOVAL_AT) return "removal";
  if (months >= LAST_WARNING_AT) return "last-warning";
  if (months >= INACTIVE_AT) return "inactive";
  if (months >= DM_ONE_MONTH_LEFT) return "warning";
  return "active";
}

/** A credit the bot can see for itself. */
export interface Credit {
  userId: string;
  month: Month;
  kind: "dancer" | "mm";
  /** "La Vie en Rose", "SEP–OCT 2026 cycle", "holding the Genie role". */
  why: string;
}

/** One row of the Member Directory, as read (only the columns the clock uses). */
export interface DirectoryRow {
  row: number;
  name: string;
  subunit: string;
  status: string;
  lastDancer: string;
  lastMM: string;
  discord: string;
  /** The dance tools' when2dance column (directoryCells.ts); absent when the sheet doesn't have it. */
  when2dance?: string;
}

/** The columns the bot writes. Nothing else in the sheet is ever touched. */
export const DISCORD_COLUMN = "Discord";
export const LAST_DANCER_COLUMN = "Last Active as Dancer";
export const LAST_MM_COLUMN = "Last Active as M&M";
/** Written only when blank, and only as "Active" (Alina, Dec 22: new form rows start Active). */
export const STATUS_COLUMN = "Current Activity Status";

export interface DirectoryWrite {
  row: number;
  column: typeof DISCORD_COLUMN | typeof LAST_DANCER_COLUMN | typeof LAST_MM_COLUMN | typeof STATUS_COLUMN;
  value: string;
  /** What the cell said when it was read: the write is skipped if someone changed it since. */
  expect: string;
  /** The row's Name when it was read: skipped if the row now holds someone else (sorted, inserted). */
  name: string;
}

export const isFloating = (row: DirectoryRow | undefined) => !!row && /floating/i.test(row.status);
/** "Paused" in Current Activity Status: excused time away, so the clock stops. */
export const isPaused = (row: DirectoryRow | undefined) => !!row && /paus/i.test(row.status);

/**
 * What the bot remembers about pauses, per member: the last month it saw the
 * row Paused, and the month it first saw it not Paused again. That month
 * counts like activity, so time away never counts toward the 6 and 9 months
 * (decided Dec 22: the clock restarts from the month they come back).
 */
export type Pauses = Record<string, { last: Month; back?: Month; /** The month this pause started (absent on records from before 9b). */ since?: Month; /** The dance role they already held when the pause started: it doesn't unpause them. */ hold?: string }>;

const handle = (s: string) => s.trim().replace(/^@/, "").toLowerCase();

/** "@name" for the Discord column: the @username, which anyone can read and which a director can type. */
export function discordCell(m: MemberLike): string {
  return m.user?.username ? `@${m.user.username}` : m.user?.id ?? "";
}

/**
 * Which member a row's Discord cell names: an ID, an @username, or (loosely)
 * a nickname or display name. Null if it names nobody, or several people.
 */
export function memberForCell(cell: string, members: MemberLike[]): string | null {
  const s = cell.trim();
  if (!s) return null;
  const id = /^<?@?!?(\d{15,25})>?$/.exec(s)?.[1];
  if (id) return members.some((m) => m.user?.id === id) ? id : null;
  // Only an @username: a nickname can change, or belong to someone else, and a wrong link puts one person's dates in another's row.
  const byUsername = members.filter((m) => m.user?.username && m.user.username.toLowerCase() === handle(s));
  return byUsername.length === 1 ? byUsername[0]!.user!.id : null;
}

/** The one member whose nickname, display name or @username is exactly this name (loosely). No partial matches. */
export function exactMember(name: string, members: MemberLike[]): string | null {
  const k = looseKey(name);
  if (!k) return null;
  const ids = [...new Set(members.filter((m) => [m.nick, m.user?.global_name, m.user?.username].some((n) => n && looseKey(n) === k)).map((m) => m.user!.id))];
  return ids.length === 1 ? ids[0]! : null;
}

export interface Links {
  /** Discord ID → Directory row. */
  byUser: Map<string, DirectoryRow>;
  /** Blank Discord cells the bot filled with its guess, to be written. */
  filled: DirectoryWrite[];
  /** Rows whose Discord cell is filled but names nobody in the server, or names someone already on another row. */
  unreadable: DirectoryRow[];
}

/**
 * Who each Directory row is. A filled Discord cell is believed; a blank one
 * gets the bot's guess from the row's Name, but only an exact, unique match
 * (not a "starts with" guess) to someone not already on another row.
 */
export function linkRows(rows: DirectoryRow[], members: MemberLike[]): Links {
  const people = members.filter((m) => m.user?.id && !m.user.bot);
  const byUser = new Map<string, DirectoryRow>();
  const unreadable: DirectoryRow[] = [];
  for (const row of rows) {
    if (!row.discord.trim()) continue;
    const id = memberForCell(row.discord, people);
    if (!id || byUser.has(id)) unreadable.push(row);
    else byUser.set(id, row);
  }
  const filled: DirectoryWrite[] = [];
  const guessed = new Map<string, DirectoryRow[]>();
  for (const row of rows) {
    if (row.discord.trim() || !row.name.trim()) continue;
    const hit = exactMember(row.name, people);
    if (!hit || byUser.has(hit)) continue;
    guessed.set(hit, [...(guessed.get(hit) ?? []), row]);
  }
  for (const [userId, rs] of guessed) {
    // Two rows with the same name: neither is guessed.
    if (rs.length !== 1) continue;
    const row = rs[0]!;
    const member = people.find((m) => m.user!.id === userId)!;
    byUser.set(userId, row);
    filled.push({ row: row.row, column: DISCORD_COLUMN, value: discordCell(member), expect: "", name: row.name });
  }
  return { byUser, filled, unreadable };
}

/** Everyone on the clock, as worked out each morning. */
export interface ClockLine {
  userId: string;
  name: string;
  row?: number;
  lastDancer: Month | null;
  lastMM: Month | null;
  /** Months since the later of the two; null when there's no date at all. */
  months: number | null;
  stage: ClockStage | null;
  /** The newest credit the bot saw itself, to say why. */
  why?: string;
  /** Holds a dance role right now: the clock stands still. */
  holding?: string;
  /** Came back from a pause this month: the clock counts from here. */
  back?: Month;
  /** Joined the dance server recently, with nothing later: the clock counts from joining. */
  joined?: Month;
}

export interface Snapshot {
  at: string;
  month: Month;
  lines: ClockLine[];
  /** On the clock but with no Directory row the bot could find. */
  notLinked: { userId: string; name: string }[];
  /** Discord cells that name nobody in the server. */
  unreadable: { row: number; name: string; discord: string }[];
  /** Cells the bot left alone because they couldn't be read as a month ("??"). */
  oddDates: { row: number; name: string; column: string; value: string }[];
  /** Directory rows the bot filled in this morning. */
  wrote: number;
  /** Writes skipped because the cell changed since it was read. */
  skipped: number;
  /** Paused in the Directory: off the clock. Absent on snapshots from before pauses. */
  paused?: { userId: string; name: string }[];
  /** 9b: paused members set back to Active this morning. */
  unpaused?: { userId: string; why: string }[];
  /** 9c: removal. */
  removal?: { skipped?: string; flagged?: number; cyclesPinged?: number; listed?: number; removed?: number; failed?: string[]; blocked?: number; error?: string };
  /** 9b: what this morning's inactive steps did. */
  steps?: { skipped?: string; headsUp?: number; pinged?: number; rolesGiven?: number; rolesTaken?: number; roleFailed?: string[]; pingFailed?: number; channelError?: string; error?: string };
  /** M&M from YouTube crew lines, when that part is on. */
  youtube?: { videos: number; credited: number; nobody: { video: string; videoId?: string; role: string; name: string }[]; asked: number; error?: string };
}

export interface ClockInput {
  /** Members of the dance server who hold Heart, Spade, Club or Diamond. */
  onClock: { member: MemberLike; name: string }[];
  rows: DirectoryRow[];
  links: Links;
  credits: Credit[];
  /** Dance roles held right now: user → the dance. */
  holding: Map<string, string>;
  month: Month;
  /** What the bot remembered about pauses before this run. */
  pauses?: Pauses;
}

/**
 * The clock for everyone on it, and what to write to the Directory: a Last
 * Active date only ever moves forward, and only from a credit the bot saw.
 * A cell it can't read as a month is left alone and listed.
 */
export function runClock(input: ClockInput): {
  lines: ClockLine[];
  writes: DirectoryWrite[];
  notLinked: Snapshot["notLinked"];
  oddDates: Snapshot["oddDates"];
  paused: NonNullable<Snapshot["paused"]>;
  pauses: Pauses;
  /** Paused rows with new activity: 9b sets them back to Active (Alina: automatic). */
  unpause: { userId: string; row: number; rowName: string; status: string; why: string }[];
} {
  const pauses: Pauses = { ...(input.pauses ?? {}) };
  const unpause: { userId: string; row: number; rowName: string; status: string; why: string }[] = [];
  const paused: NonNullable<Snapshot["paused"]> = [];
  const best = new Map<string, { dancer?: Credit; mm?: Credit }>();
  for (const c of input.credits) {
    const cur = best.get(c.userId) ?? {};
    const prev = cur[c.kind === "dancer" ? "dancer" : "mm"];
    if (!prev || c.month > prev.month) cur[c.kind === "dancer" ? "dancer" : "mm"] = c;
    best.set(c.userId, cur);
  }
  const lines: ClockLine[] = [];
  const writes: DirectoryWrite[] = [];
  const notLinked: Snapshot["notLinked"] = [];
  const oddDates: Snapshot["oddDates"] = [];
  for (const { member, name } of input.onClock) {
    const userId = member.user!.id;
    const row = input.links.byUser.get(userId);
    if (row && isFloating(row)) continue;
    if (row && isPaused(row)) {
      // Paused again after coming back: the earlier comeback no longer matters.
      const prev = pauses[userId];
      const ongoing = !!prev && !prev.back;
      const since = ongoing ? prev!.since ?? prev!.last : input.month;
      const holdingNow = input.holding.get(userId);
      // A dance they were already in when paused (or when the bot first saw the pause) doesn't count.
      const hold = ongoing && prev!.since ? prev!.hold : holdingNow;
      pauses[userId] = { last: input.month, since, ...(hold ? { hold } : {}) };
      // Unpaused by itself (9b): locked into a new dance, or a credit from a month after the pause started
      // (a credit earlier in the pause's own month may be from before it).
      const mine = best.get(userId);
      const credit = [mine?.dancer, mine?.mm].filter((c): c is Credit => !!c && c.month > since).sort((a, b) => b.month.localeCompare(a.month))[0];
      const holding = holdingNow && holdingNow !== hold ? holdingNow : undefined;
      if (holding || credit) unpause.push({ userId, row: row.row, rowName: row.name, status: row.status, why: holding ? `locked into ${holding}` : credit!.why });
      paused.push({ userId, name });
      continue;
    }
    const pause = pauses[userId];
    // Only a row the bot can read as not Paused ends a pause: a link that broke (a changed @username) doesn't.
    if (row && pause && !pause.back) pauses[userId] = { ...pause, back: input.month };
    const back = pauses[userId]?.back ?? null;
    if (!row) notLinked.push({ userId, name });
    const mine = best.get(userId) ?? {};
    const holding = input.holding.get(userId);
    const botDancer = holding ? input.month : mine.dancer?.month ?? null;
    const botMM = mine.mm?.month ?? null;
    const sheetDancer = row ? parseSheetMonth(row.lastDancer) : null;
    const sheetMM = row ? parseSheetMonth(row.lastMM) : null;
    let lastDancer = laterMonth(sheetDancer, botDancer);
    let lastMM = laterMonth(sheetMM, botMM);
    if (row) {
      for (const [column, cell, sheet, bot] of [
        [LAST_DANCER_COLUMN, row.lastDancer, sheetDancer, botDancer],
        [LAST_MM_COLUMN, row.lastMM, sheetMM, botMM],
      ] as const) {
        if (!bot) continue;
        if (cell.trim() && !sheet) {
          // "??" or a note: someone wrote it on purpose. Left alone, and listed.
          oddDates.push({ row: row.row, name: row.name, column, value: cell });
          continue;
        }
        if (!sheet || bot > sheet) writes.push({ row: row.row, column, value: sheetMonth(bot), expect: cell, name: row.name });
      }
    }
    const activity = laterMonth(lastDancer, lastMM);
    // The month they came back from a pause counts like activity, but only in the bot: the sheet's dates stay real activity.
    const fromPause = !!back && (!activity || back > activity);
    // Joining the server counts like activity, only if it was within the last 6 months: a new member
    // (or someone readmitted) starts fresh, but a long-time member with a blank date isn't made overdue
    // by an old join date. They stay under "No date anywhere" for a director to fill in.
    const joinMonth = member.joined_at ? monthOf(member.joined_at) : null;
    const recentJoin = joinMonth && monthsBetween(joinMonth, input.month) < INACTIVE_AT ? joinMonth : null;
    const before = fromPause ? back : activity;
    const fromJoin = !!recentJoin && (!before || recentJoin > before);
    const last = fromJoin ? recentJoin : before;
    const months = last ? monthsBetween(last, input.month) : null;
    // A new form row has no status yet: it starts Active. Never over a status someone chose, and
    // never for someone the clock says is 6+ months along or has no date for.
    if (row && !row.status.trim() && months !== null && stageFor(months) === "active") {
      writes.push({ row: row.row, column: STATUS_COLUMN, value: "Active", expect: "", name: row.name });
    }
    lines.push({
      userId,
      name,
      ...(row ? { row: row.row } : {}),
      lastDancer,
      lastMM,
      months,
      stage: months === null ? null : stageFor(months),
      ...(holding
        ? { holding, why: `holding the ${holding} role` }
        : fromJoin
          ? { joined: recentJoin!, why: "new to the dance server" }
          : fromPause
            ? { back: back!, why: "back from a pause" }
          : mine.dancer || mine.mm
            ? { why: laterCredit(mine.dancer, mine.mm)!.why }
            : {}),
    });
  }
  lines.sort((a, b) => (b.months ?? 99) - (a.months ?? 99) || a.name.localeCompare(b.name));
  return { lines, writes, notLinked, oddDates, paused, pauses, unpause };
}

function laterCredit(a?: Credit, b?: Credit): Credit | undefined {
  if (!a) return b;
  if (!b) return a;
  return b.month > a.month ? b : a;
}

const STAGE_LABEL: Record<ClockStage, string> = {
  active: "Active",
  warning: "5 months: would get the one-month DM",
  inactive: "Inactive (6+ months)",
  "last-warning": "8 months: would get the last DM",
  removal: "9+ months: would be on the removal list",
};

const who = (l: { userId: string }) => `<@${l.userId}>`;

/** `/activity list`: everyone on the clock, the ones furthest along first. Split to fit Discord. */
export function majorsListText(snap: Snapshot): string {
  const out: string[] = [`**Activity clock** (watch only: nobody is messaged, given a role or removed). Worked out ${snap.at.slice(0, 10)}, for ${sheetMonth(snap.month)}.`];
  const groups = new Map<ClockStage | "none", ClockLine[]>();
  for (const l of snap.lines) groups.set(l.stage ?? "none", [...(groups.get(l.stage ?? "none") ?? []), l]);
  for (const stage of ["removal", "last-warning", "inactive", "warning", "active"] as ClockStage[]) {
    const ls = groups.get(stage);
    if (!ls?.length) continue;
    out.push("", `**${STAGE_LABEL[stage]}** (${ls.length})`);
    for (const l of ls) out.push(`${who(l)}: ${l.months} month${l.months === 1 ? "" : "s"} (last ${lastText(l)})${l.why ? `, ${l.why}` : ""}`);
  }
  if (snap.paused?.length) {
    out.push("", `**Paused** (${snap.paused.length}): off the clock while Paused in the Directory. When you change it back, the clock restarts from that month.`);
    out.push(snap.paused.map(who).join(", "));
  }
  const none = groups.get("none");
  if (none?.length) {
    out.push("", `**No date anywhere** (${none.length}): no Last Active date in the Directory, no credit the bot can see, and they joined over ${INACTIVE_AT} months ago. Fill in their Last Active date in the Directory.`);
    out.push(none.map(who).join(", "));
  }
  if (snap.notLinked.length) {
    out.push("", `**Not linked** (${snap.notLinked.length}): on the clock but no Directory row found. Use \`/activity link\`.`);
    out.push(snap.notLinked.map(who).join(", "));
  }
  if (snap.unreadable.length) {
    out.push("", "**Discord cells the bot can't use** (they should be the person's @username, on one row only):");
    for (const u of snap.unreadable) out.push(`Row ${u.row} (${u.name}): "${u.discord}"`);
  }
  if (snap.removal) {
    const r = snap.removal;
    out.push(
      "",
      r.skipped
        ? `**Removal:** ${r.skipped}.`
        : `**Removal** this morning: ${[r.flagged ? `${r.flagged} Clubs at 3+ misses flagged` : "", r.cyclesPinged ? `${r.cyclesPinged} Clubs pinged` : "", r.listed ? `${r.listed} on the 3-day list` : "", r.removed ? `${r.removed} removed` : "", r.failed?.length ? `⚠️ ${r.failed.length} couldn't be removed` : "", r.blocked ? `${r.blocked} never removed until their Directory row is linked and its dates read` : "", r.error ? `⚠️ ${r.error}` : ""].filter(Boolean).join(", ") || "nothing due"}.`,
    );
  }
  if (snap.steps) {
    const st = snap.steps;
    out.push(
      "",
      st.error
        ? `**Inactive steps:** hit a problem: ${st.error}`
        : st.skipped
          ? `**Inactive steps:** ${st.skipped}.`
          : `**Inactive steps** this morning: ${[st.headsUp ? `heads-up for ${st.headsUp}` : "", st.pinged ? `${st.pinged} pinged` : "", st.rolesGiven ? `Inactive role given to ${st.rolesGiven}` : "", st.rolesTaken ? `taken off ${st.rolesTaken}` : "", st.roleFailed?.length ? `⚠️ the role wouldn't go on for ${st.roleFailed.length} (not pinged)` : "", st.pingFailed ? `⚠️ ${st.pingFailed} not pinged: Discord refused the post (can the bot send messages there?)` : "", st.channelError ? `⚠️ on hold: ${st.channelError}` : ""].filter(Boolean).join(", ") || "nothing due"}.`,
    );
  }
  if (snap.unpaused?.length) out.push("", `**Unpaused** (new activity): ${snap.unpaused.map((u) => `<@${u.userId}> (${u.why})`).join(", ")}`);
  if (snap.youtube) {
    const y = snap.youtube;
    out.push(
      "",
      y.error
        ? `**YouTube (M&M):** couldn't read the channel: ${y.error}`
        : `**YouTube (M&M):** read ${y.videos} videos from the last year; ${y.credited} crew credits counted${y.asked ? `, ${y.asked} names waiting on a director in #directors-bot-confirmation` : ""}.`,
    );
    if (y.nobody.length) {
      out.push("Crew names nobody in the Directory fits, waiting on a director in #directors-bot-confirmation (not counted yet):");
      for (const n of y.nobody) out.push(`"${n.name}": ${n.role} on ${n.video}`);
    }
  }
  if (snap.oddDates.length) {
    out.push("", "**Dates the bot couldn't read, left as they are:**");
    for (const o of snap.oddDates) out.push(`Row ${o.row} (${o.name}), ${o.column}: "${o.value}"`);
  }
  return out.join("\n");
}

function lastText(l: ClockLine): string {
  const parts = [
    l.lastDancer ? `dancer ${sheetMonth(l.lastDancer)}` : null,
    l.lastMM ? `M&M ${sheetMonth(l.lastMM)}` : null,
    l.back ? `back ${sheetMonth(l.back)}` : null,
    l.joined ? `joined ${sheetMonth(l.joined)}` : null,
  ].filter(Boolean);
  return parts.join(", ");
}

/** `/status`: one member's own line. */
export function statusText(line: ClockLine | undefined, snapAt: string | undefined, paused = false): string {
  if (paused) return "You're paused, so your activity clock is stopped. When a director takes the pause off, it starts again from that month.";
  if (!line) return "You're not on the activity clock (it covers Hearts, Spades, Clubs and Diamonds, not directors or coaches), or the bot hasn't worked it out yet.";
  const when = snapAt ? ` (as of ${snapAt.slice(0, 10)})` : "";
  if (line.holding) return `You're active${when}: you're in ${line.holding}, so your clock is standing still.`;
  if (line.months === null) return `The bot has no activity date for you yet${when}. A director can check your row in the Member Directory.`;
  const left = INACTIVE_AT - line.months;
  return [
    `Your last activity: ${lastText(line)}${line.why ? ` (${line.why})` : ""}${when}.`,
    left > 0
      ? `That's ${line.months} month${line.months === 1 ? "" : "s"} ago. You'll count as inactive after ${INACTIVE_AT} months, so you have ${left} month${left === 1 ? "" : "s"} to be in a dance or a reel, do M&M work, or (for Clubs) complete a trainee cycle.`
      : `That's ${line.months} months ago, so you count as inactive. Being in a dance or a reel, M&M work, or (for Clubs) a completed trainee cycle makes you active again.`,
  ].join("\n");
}

/** Days after joining before a directors' post: the role comes first, the form after (Alina, Dec 22). */
export const LINK_WAIT_DAYS = 2;
/** Only people who joined this recently get a post; anyone longer unlinked is in /activity list. */
export const NEW_MEMBER_DAYS = 90;
/** Rows offered per post: the newest unmatched ones. */
export const ROWS_OFFERED = 3;

export interface LinkSuggestion {
  userId: string;
  name: string;
  joinedAt: string;
  /** The newest unmatched Directory rows, newest first; a director picks. */
  rows: { row: number; name: string }[];
}

/**
 * New members the morning's name match missed, each with the newest
 * unmatched form rows to pick from (Alina, Dec 22: new rows go with new
 * joiners). A director presses the right one: the bot never pairs them by
 * itself, because people joining the same week could be swapped. A row is
 * unmatched when its Discord cell and both Last Active cells are blank and it
 * isn't Floating or Paused; "newest" is the highest row number, since the
 * form adds rows at the bottom.
 */
export function suggestLinks(rows: DirectoryRow[], links: Links, onClock: { member: MemberLike; name: string }[], now: Date): LinkSuggestion[] {
  const day = 24 * 3600e3;
  const taken = new Set([...links.byUser.values()].map((r) => r.row));
  const free = rows
    .filter((r) => r.name.trim() && !r.discord.trim() && !taken.has(r.row) && !r.lastDancer.trim() && !r.lastMM.trim() && !isFloating(r) && !isPaused(r))
    .sort((a, b) => b.row - a.row)
    .slice(0, ROWS_OFFERED)
    .map((r) => ({ row: r.row, name: r.name }));
  return onClock
    .filter(({ member }) => {
      if (!member.joined_at || links.byUser.has(member.user!.id)) return false;
      const age = now.getTime() - Date.parse(member.joined_at);
      return age >= LINK_WAIT_DAYS * day && age <= NEW_MEMBER_DAYS * day;
    })
    .sort((a, b) => Date.parse(b.member.joined_at!) - Date.parse(a.member.joined_at!))
    .map(({ member, name }) => ({ userId: member.user!.id, name, joinedAt: member.joined_at!, rows: free }));
}

/** The post in #directors-bot-confirmation for one new member. */
export function linkSuggestionText(s: LinkSuggestion): string {
  const joined = new Date(s.joinedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return [
    `🔗 **New member to link:** <@${s.userId}> joined the dance server on ${joined}, but the bot couldn't match them to a Member Directory row by name.`,
    s.rows.length
      ? `The newest form rows not matched to anyone are below. Press theirs, or use \`/activity link\` for another row.`
      : "Every form row is matched already. Ask them to fill in the Member Directory form, then use `/activity link`.",
  ].join("\n");
}
