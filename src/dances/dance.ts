/**
 * Dance leader tools, build step 1: starting a dance and sign-ups. Pure.
 *
 * The spec is the "One process" tab of the Majors doc. In short: a leader runs
 * `/dance new`, checks a preview, and presses Post. The bot posts the dance's
 * card in #dance-leader-bot, opens a private thread for the leader(s) and the
 * AD with a pinned panel, and posts the sign-up message in #dance-coordination.
 * Dancers press Sign up to see what's left: fill in when2dance, and pay the
 * deposit. Zelle and Venmo payments are confirmed by a director in the private
 * #member-deposits channel, in the community server.
 *
 * Until build steps 5 and 6 land, the when2dance and Venmo ticks are the
 * dancer saying so (a button), not the bot checking.
 */
import { creditLine, paidCents } from "./money";
import { readDate } from "../cycles/cycle";
import { ButtonStyle, ComponentType, MessageFlags, type MessagePayload } from "../discord/types";
import { localToday, panelCost, type BookingSnapshot } from "./bookings";
import { DEFAULT_TIME_ZONE } from "../config/settings";
import { castFromLineup, castStage, LEADER_RESOURCES_CHANNEL, schedulingPanel, type CastRecord, type LockAction } from "./lock";
import { tabMenus, TAB_MENUS_MAX, TABS_PER_MENU, type When2danceView } from "./when2dance";
import { interestedLines, leaderIds, lineupButtonRow, lineupButtons, lineupStage, panelLineupLines, pings, type LineupButton, type LineupRecord } from "./lineup";
import { mergeSignups, setCardPayload, setStage, SET_STAGE_EMOJI, setPanelPayload, startCast, SET_ACTIONS, type SetAction, type SetSetup, type SetView } from "./diamondSet";

const TABS_SHOWN = TAB_MENUS_MAX * TABS_PER_MENU;

/** "Yes, Mimi is my tab", carrying the tab when it fits a custom id (else the press guesses again). */
function w2dYesId(danceId: string, tab: string): string {
  const withTab = danceCustomId("w2dyes", danceId, tab);
  return tab.includes("|") || withTab.length > 100 ? danceCustomId("w2dyes", danceId) : withTab;
}

/* -------------------------------------------------------------------------- */
/* Records                                                                     */
/* -------------------------------------------------------------------------- */

/** Venmo and Zelle, as the sign-up message gives them. */
export const VENMO_HANDLE = "@risky-aliners";
export const ZELLE_HANDLE = "571-271-2663";

/** The deposit a leader may ask for, per dancer, in dollars. 0 is "no deposit". */
export const DEPOSIT_MAX = 35;
export const CAST_MAX = 40;

export interface DanceRecord {
  id: string;
  /** As people say it: "Genie". A test dance's name starts with "test-". */
  name: string;
  /** Optional at /dance new: shown beside the name, and put in front of a taken channel name. */
  artist?: string;
  /** Older records only: /dance new no longer asks. */
  subunit?: string;
  test: boolean;
  /** The dance dump post, if the leader gave it: used to tag who reacted. */
  dumpUrl?: string;
  leaderId: string;
  coLeaderIds: string[];
  /** A trial leader's supporting leader. */
  supportingLeaderId?: string;
  trial: boolean;
  /** YYYY-MM-DD. */
  deadline: string;
  startsOn: string;
  endsOn: string;
  /**
   * How many dancers split the studio costs, if the leader said: the lineup's
   * spots (step 2) and the deposit range in the preview.
   */
  castSize?: number;
  /** Dollars per dancer; 0 means free studios only. */
  deposit: number;
  /**
   * Set when the leader isn't using when2dance for this dance: no when2dance
   * step for dancers. Absent (older records too) means when2dance is used.
   */
  noWhen2dance?: boolean;
  createdAt: string;
  /** "draft" until the leader presses Post; "posting" while it's being posted. */
  stage: "draft" | "posting" | "signups";
  postedAt?: string;
  card?: { channelId: string; messageId: string };
  threadId?: string;
  panel?: { channelId: string; messageId: string };
  signupPost?: { channelId: string; messageId: string; threadId?: string };
  /**
   * A form draft's revision, bumped by each Edit details change. The
   * preview's Post carries it, so Post never publishes a copy older than the
   * one on screen (KV reads can lag). Absent: 0.
   */
  rev?: number;
  /**
   * Set once Edit dance has changed the deposit: from then on a short Venmo
   * payment a director ties to someone counts for what it was, not the deposit.
   */
  depositEdited?: boolean;
  /** Names the dance had before Edit dance renamed it: Venmo notes with them still match it. */
  oldNames?: string[];
  /**
   * Edit dance took the deposit to $0 after people had paid: what they paid is
   * still settled at Lock, Cancel and Finish (holdsMoney).
   */
  paidBeforeFree?: boolean;
  /** A Diamonds set (diamondSet.ts): no channel, no AD, the role straight from the sign-ups. Absent for Majors dances. */
  diamonds?: SetSetup;
}

/**
 * One dancer's sign-up. Only the dancer writes this record, so two dancers
 * signing up at once never overwrite each other (KV has no compare-and-set).
 */
export interface SignupRecord {
  danceId: string;
  userId: string;
  name: string;
  signedUpAt: string;
  /** When they said their when2dance is filled in. */
  datesAt?: string;
  /**
   * When they said they paid, and how. depositCents: the deposit they were
   * asked for then, written when a posted dance's deposit changes (Edit dance).
   */
  paid?: { method: "zelle" | "venmo"; at: string; depositCents?: number };
}

/** A director confirming the money arrived. Only directors write this. */
export interface ReceiptRecord {
  danceId: string;
  userId: string;
  /** The director who confirmed it, or "venmo" when step 6 ticked it from a Venmo email. */
  by: string;
  at: string;
  /** Step 6: the Venmo payment it came from. */
  venmo?: { paymentId: string; cents: number; payer: string };
  /**
   * The deposit this receipt was for, in cents. Absent (older records, and
   * every receipt until the dance's deposit is changed): the dance's deposit.
   * Edit dance writes it on every receipt before the deposit changes.
   */
  depositCents?: number;
  /** More Venmo payments a director tied to this dancer after the first: a raised deposit's difference. */
  topUps?: { paymentId: string; cents: number }[];
}

export interface SignupView {
  signup: SignupRecord;
  receipt?: ReceiptRecord;
}

/* -------------------------------------------------------------------------- */
/* /dance new                                                                  */
/* -------------------------------------------------------------------------- */

export interface NewDanceInput {
  name: string;
  dumpUrl?: string;
  deadline: string;
  starts: string;
  ends: string;
  /** How many dancers split studio costs, if the leader said. */
  castSize?: number;
  deposit: number;
  coLeaderIds: string[];
  supportingLeaderId?: string;
  /** false when the leader isn't using when2dance. Default true. */
  usesWhen2dance?: boolean;
}

export type NewDanceCheck =
  | {
      ok: true;
      name: string;
      deadline: string;
      startsOn: string;
      endsOn: string;
    }
  | { ok: false; reason: string };

/** A link to a Discord message: guild, channel, message. */
export function parseMessageLink(
  url: string,
): { guildId: string; channelId: string; messageId: string } | null {
  const m = url
    .trim()
    .match(/^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)\/?$/);
  return m ? { guildId: m[1]!, channelId: m[2]!, messageId: m[3]! } : null;
}

/**
 * Checks what a leader typed. Dates are read the way `/cycle` reads them, so
 * "Jan 9" works; with no year, the start and end are taken on or after the
 * deadline.
 */
export function checkNewDance(
  input: NewDanceInput,
  opts: { trial: boolean; test: boolean; leaderId: string },
  today = new Date(),
): NewDanceCheck {
  const bare = input.name.trim().replace(/^test-/i, "");
  if (!bare) return { ok: false, reason: "The dance needs a name." };
  if (bare.length > 60) return { ok: false, reason: "That name is too long; keep it under 60 characters." };
  if (input.dumpUrl && !parseMessageLink(input.dumpUrl)) {
    return {
      ok: false,
      reason:
        "The dance dump link should be a link to the dump post (right-click or long-press the post → Copy Message Link).",
    };
  }
  if (opts.trial && !input.supportingLeaderId) {
    return { ok: false, reason: "Trial leaders need a supporting leader. Add one with `supporting_leader`." };
  }
  if (input.supportingLeaderId === opts.leaderId || input.coLeaderIds.includes(opts.leaderId)) {
    return { ok: false, reason: "You're already the leader, so leave yourself out of the co-leaders." };
  }
  if (input.castSize !== undefined && (!Number.isInteger(input.castSize) || input.castSize < 1 || input.castSize > CAST_MAX)) {
    return { ok: false, reason: `How many dancers split costs should be 1 to ${CAST_MAX}.` };
  }
  if (!Number.isInteger(input.deposit) || input.deposit < 0 || input.deposit > DEPOSIT_MAX) {
    return {
      ok: false,
      reason: `The deposit should be $1 to $${DEPOSIT_MAX} per dancer, or 0 for no deposit (free studios only).`,
    };
  }
  const deadline = readDate(input.deadline, today);
  if (!deadline) return { ok: false, reason: `Couldn't read the deadline "${input.deadline}". Try \`Jan 9\` or \`2027-01-09\`.` };
  const startsOn = readDate(input.starts, today, deadline);
  if (!startsOn) return { ok: false, reason: `Couldn't read the start date "${input.starts}".` };
  const endsOn = readDate(input.ends, today, startsOn);
  if (!endsOn) return { ok: false, reason: `Couldn't read the end date "${input.ends}".` };
  if (endsOn < startsOn) return { ok: false, reason: "The end date is before the start date." };
  // A deadline that has already passed is fine (Alina, Dec 23): the post just says so, and Sign up still works.
  // A dance that has already ended is a typo (often a year read wrong: "Jun 30" typed in December).
  if (endsOn < isoToday(today)) return { ok: false, reason: "The end date has already passed." };
  return { ok: true, name: opts.test ? `test-${bare}` : bare, deadline, startsOn, endsOn };
}

/** A short, readable id: "genie-k3f9". */
export function danceIdFor(name: string, random: string): string {
  const slug =
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30) || "dance";
  return `${slug}-${random.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 4)}`;
}

/* -------------------------------------------------------------------------- */
/* Money                                                                       */
/* -------------------------------------------------------------------------- */

/** A practice is counted as 2.5 hours at $24 to $58.50 an hour. */
export const PRACTICE_LOW = 60;
export const PRACTICE_HIGH = 146;

/**
 * Roughly how many practices the deposits cover, since a dance can mix cheap
 * and dear studios. For 8 dancers: $15 → 1 to 2, $25 → 1 to 3, $35 → 2 to 4.
 */
export function practicesCovered(deposit: number, castSize: number): { low: number; high: number } {
  const total = deposit * castSize;
  const high = Math.floor(total / PRACTICE_LOW);
  const low = Math.min(Math.round(total / PRACTICE_HIGH), high);
  return { low, high };
}

export function practiceRange(low: number, high: number): string {
  if (high === 0) return "less than one studio practice";
  return low === high ? `about ${low} studio practice${low === 1 ? "" : "s"}` : `about ${low} to ${high} studio practices`;
}

/**
 * What the deposit box suggests while the leader types, each with what it
 * covers for their paying dancers: "$25 each · $200 total · about 1 to 3
 * practices". Whatever they've typed comes first.
 */
export function depositChoices(
  castSize: number | undefined,
  typed: string,
): { name: string; value: number }[] {
  const n = castSize && castSize >= 1 && castSize <= CAST_MAX ? castSize : 8;
  const label = (d: number) => {
    if (d === 0) return "$0 · no deposit (free studios only)";
    const { low, high } = practicesCovered(d, n);
    return `$${d} each · $${d * n} total for ${n} dancers · ${practiceRange(low, high)}`;
  };
  const amounts = [0, 5, 10, 15, 20, 25, 30, 35];
  const wanted = Number.parseInt(typed.replace(/[^0-9]/g, ""), 10);
  const first = Number.isInteger(wanted) && wanted >= 0 && wanted <= DEPOSIT_MAX ? [wanted] : [];
  return [...new Set([...first, ...amounts])].map((d) => ({ name: label(d), value: d }));
}

export function depositLine(dance: Pick<DanceRecord, "deposit" | "castSize">): string {
  if (dance.deposit === 0) return "No deposit (free studios only).";
  if (!dance.castSize) {
    // The leader didn't say how many will pay, so show the usual sizes.
    const rough = [6, 8, 10].map((n) => {
      const { low, high } = practicesCovered(dance.deposit, n);
      return `${n} dancers: $${dance.deposit * n}, ${practiceRange(low, high)}`;
    });
    return `$${dance.deposit} per dancer covers roughly (a studio practice is 2.5 hours of studio booking at $24 to $58.50 an hour): ${rough.join("; ")}.`;
  }
  const { low, high } = practicesCovered(dance.deposit, dance.castSize);
  const total = dance.deposit * dance.castSize;
  const range = practiceRange(low, high);
  return `$${dance.deposit} per dancer × ${dance.castSize} = $${total}, which covers ${range} (a studio practice is 2.5 hours of studio booking at $24 to $58.50 an hour).`;
}

/* -------------------------------------------------------------------------- */
/* Words                                                                       */
/* -------------------------------------------------------------------------- */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Fri Jan 9". */
export function dayLabel(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** "Jan 10". */
function shortDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function isoToday(today: Date): string {
  return today.toISOString().slice(0, 10);
}

/** Past the deadline by the group's day (New York), not UTC's: at 9 PM on the deadline day it hasn't passed yet. */
export function deadlinePassed(dance: Pick<DanceRecord, "deadline">, now: Date, timeZone = DEFAULT_TIME_ZONE): boolean {
  return isoToday(localToday(now, timeZone)) > dance.deadline;
}

/** Money to settle: a deposit, or one Edit dance took to $0 after people had paid. */
export function holdsMoney(dance: Pick<DanceRecord, "deposit" | "paidBeforeFree">): boolean {
  return dance.deposit > 0 || !!dance.paidBeforeFree;
}

/** The dance as its title reads: "Genie (SNSD)". */
export function title(dance: Pick<DanceRecord, "name" | "artist">): string {
  return dance.artist ? `${dance.name} (${dance.artist})` : dance.name;
}

export type SignupStatus = "ready" | "todo";

/** What's still missing for one dancer, in words, or [] when they're done. */
export function missing(dance: Pick<DanceRecord, "deposit" | "noWhen2dance">, view: SignupView): string[] {
  const out: string[] = [];
  if (!dance.noWhen2dance && !view.signup.datesAt) out.push("when2dance");
  if (dance.deposit > 0 && !view.receipt) {
    out.push(
      view.signup.paid
        ? `deposit (says they paid by ${view.signup.paid.method === "zelle" ? "Zelle" : "Venmo"}, waiting for a director)`
        : "deposit",
    );
  }
  return out;
}

export function isReady(dance: Pick<DanceRecord, "deposit" | "noWhen2dance">, view: SignupView): boolean {
  return missing(dance, view).length === 0;
}

/* -------------------------------------------------------------------------- */
/* Custom ids                                                                  */
/* -------------------------------------------------------------------------- */

export type DanceAction =
  | "post" // leader: publish the draft
  | "discard" // leader: throw the draft away
  | "signup" // dancer: open their sign-up view
  | "dates" // dancer: "I've filled in my dates"
  | "venmo" // dancer: "I paid by Venmo"
  | "zelle" // dancer: opens the screenshot form
  | "zelle-save" // the screenshot form
  | "recv" // director: the money arrived
  | "pick" // step 2: open the Pick dancers dropdowns
  | "picksel" // step 2: one dropdown's ticks (the user slot holds the dropdown's number)
  | "picksave" // step 2: Save this lineup, as Pick dancers shows it
  | "pickadd" // step 2: Add a dancer who didn't sign up (flag dance_pick_add): the person picker
  | "pickaddsel" // step 2: who was picked in it
  | "talk" // step 2: Talk lineup over with the AD
  | "approve" // step 2: Approve lineup (directors)
  | "channel" // step 2: Create channel & post lineup
  | "w2dyes" // step 5, dancer: "Yes, that's my tab" (the bot's guess)
  | "w2dtab" // step 5, dancer: picked their tab from a dropdown (the user slot holds the dropdown's number)
  | "w2dchange" // step 5, dancer: "Not my tab", shows the dropdowns
  | "w2dmake" // step 5, dancer: "Make my tab", copies TEMPLATE
  | "vmsim" // step 6, test dances: opens the Simulate Venmo payment form
  | "vmsimsave" // step 6: that form
  | "usecredit" // step 8, dancer: Use my credit toward the deposit
  | "edit" // leaders and directors: Edit dance on the sign-up panel (flag dance_deposit_edit): asks which part
  | "edbasics" // Edit dance > Dance basics: opens the form
  | "edextras" // Edit dance > Extras: opens the form
  | "ed1" // the Dance basics form, sent
  | "ed2" // the Extras form, sent
  | "depedit" // Edit dance > Deposit (and older panels' Change deposit): the dropdown
  | "depsave" // the deposit picked in that dropdown
  | LockAction // step 3: see lock.ts
  | SetAction; // Diamonds sets: see diamondSet.ts

const ACTIONS: readonly DanceAction[] = [
  "post",
  "discard",
  "signup",
  "dates",
  "venmo",
  "zelle",
  "zelle-save",
  "recv",
  "pick",
  "picksel",
  "picksave",
  "pickadd",
  "pickaddsel",
  "talk",
  "approve",
  "channel",
  "w2dyes",
  "w2dtab",
  "w2dchange",
  "w2dmake",
  "vmsim",
  "vmsimsave",
  "usecredit",
  "edit",
  "edbasics",
  "edextras",
  "ed1",
  "ed2",
  "depedit",
  "depsave",
  "lock",
  "lockyes",
  "final",
  "add",
  "addsel",
  "adjust",
  "adjsel",
  "adjsave",
  "cancel",
  "cancelyes",
  "confirm",
  "finish",
  "finishyes",
  ...SET_ACTIONS,
];

/** The step 2 lineup state a card or panel is drawn with; absent while step 2 is off. */
export interface LineupView {
  lineup: LineupRecord | null;
  adIds: string[];
  /** Step 3, once the channel exists: absent while step 3 is off. */
  lock?: { cast: CastRecord | null; bookingUrl: string | null; bookings?: BookingSnapshot | null };
  /** A Diamonds set's own view: its card and panel are drawn from this alone. */
  set?: SetView;
  /**
   * Sign-ups join the lineup (flag dance_signup_lineup): the panel says so,
   * and lists who reacted on the dump post but hasn't signed up.
   */
  autoJoin?: { interested: string[] | null };
  /** The when2dance sheet, for the panel's "Picking rehearsal times?" line. */
  when2danceUrl?: string | null;
}

const LINEUP_ACTION: Record<LineupButton, DanceAction> = { pick: "pick", talk: "talk", approve: "approve", channel: "channel" };

export function lineupCustomId(dance: Pick<DanceRecord, "id">, b: LineupButton): string {
  return danceCustomId(LINEUP_ACTION[b], dance.id);
}

export function danceCustomId(action: DanceAction, danceId: string, userId?: string): string {
  return ["dance", action, danceId, ...(userId ? [userId] : [])].join("|");
}

export function parseDanceCustomId(
  customId: string,
): { action: DanceAction; danceId: string; userId?: string } | null {
  const [prefix, action, danceId, userId] = customId.split("|");
  if (prefix !== "dance" || !danceId || !ACTIONS.includes(action as DanceAction)) return null;
  return { action: action as DanceAction, danceId, ...(userId ? { userId } : {}) };
}

export const ZELLE_UPLOAD_ID = "screenshot";

/* -------------------------------------------------------------------------- */
/* Messages                                                                    */
/* -------------------------------------------------------------------------- */

const NO_PINGS = { parse: [] as string[] };

function button(label: string, customId: string, style: number = ButtonStyle.SECONDARY, disabled = false) {
  return { type: ComponentType.BUTTON, style, label, custom_id: customId, ...(disabled ? { disabled } : {}) };
}

function row(...components: unknown[]) {
  return { type: ComponentType.ACTION_ROW, components };
}

function leadersLine(dance: DanceRecord): string {
  const parts = [`**Leader:** <@${dance.leaderId}>`];
  if (dance.coLeaderIds.length) parts.push(`**Co-leading:** ${dance.coLeaderIds.map((id) => `<@${id}>`).join(", ")}`);
  if (dance.supportingLeaderId) parts.push(`**Supporting leader:** <@${dance.supportingLeaderId}>`);
  return parts.join(" · ");
}

const PANEL_LIMIT = 1950;

export const STAGES = ["Sign-ups", "Lineup", "Scheduling", "Lock", "Final check", "Done"] as const;

/** Each stage's emoji on the card, so the stages read at a glance. */
export const STAGE_EMOJI: Record<(typeof STAGES)[number], string> = {
  "Sign-ups": "📝",
  Lineup: "👯",
  Scheduling: "📅",
  Lock: "🔒",
  "Final check": "✅",
  Done: "🎬",
};

/**
 * "~~📝 Sign-ups~~ → **👉 👯 Lineup** → 📅 Scheduling …": stages before the
 * current one are struck through, the current one is bold with 👉.
 */
export function progressLine(current: (typeof STAGES)[number]): string {
  const at = STAGES.indexOf(current);
  return STAGES.map((s, i) => {
    const label = `${STAGE_EMOJI[s]} ${s}`;
    if (i < at) return `~~${label}~~`;
    if (i === at) return `**👉 ${label}**`;
    return label;
  }).join("  →  ");
}

/** The card in #dance-leader-bot: where the dance is, and what's next. */
export function cardPayload(dance: DanceRecord, signedUp: number, now: Date, lineup?: LineupView): MessagePayload {
  if (dance.diamonds) return setCardPayload(dance, title(dance), signedUp, lineup?.set);
  const { stage, next } = cardStage(dance, signedUp, now, lineup);
  return {
    content: [
      `## ${title(dance)}${dance.test ? " 🧪 test dance" : ""}`,
      `${dance.subunit ? `${dance.subunit} · ` : ""}${leadersLine(dance)}`,
      "",
      progressLine(stage as (typeof STAGES)[number]),
      "",
      // Every stage words its next step as "Next: …"; the label is made bold here, so it reads at a glance.
      boldNext(next),
      ...(dance.threadId ? [`**Leader thread:** <#${dance.threadId}>`] : []),
    ].join("\n"),
    allowed_mentions: NO_PINGS,
  };
}

const boldNext = (next: string) => next.replace(/(^|\. )Next:/, "$1**Next:**");

/** The stage the card shows, and its Next line: a Diamonds set's own stages, or a dance's. */
export function cardStage(dance: DanceRecord, signedUp: number, now: Date, lineup?: LineupView): { stage: string; next: string } {
  if (dance.diamonds) return setStage(dance, lineup?.set?.cast ?? null, signedUp, lineup?.set?.bookingUrl ?? null);
  const channel = lineup?.lineup?.channel;
  const fromLineup =
    channel && lineup?.lock
      ? castStage(dance, lineup.lock.cast, channel.id, lineup.adIds, lineup.lock.bookingUrl)
      : lineup
        ? lineupStage(dance, lineup.lineup, lineup.adIds)
        : null;
  const stage = fromLineup?.stage ?? (lineup && deadlinePassed(dance, now) ? "Lineup" : "Sign-ups");
  const next =
    fromLineup?.next ??
    (deadlinePassed(dance, now)
      ? lineup
        ? `Next: <@${dance.leaderId}>, pick your dancers in the thread below.`
        : `Next: the deadline has passed (${signedUp} signed up). Picking the lineup comes in the next bot update; for now, pick by hand.`
      : `Next: waiting for sign-ups until ${dayLabel(dance.deadline)} (${signedUp} signed up so far).${lineup ? " You can pick dancers any time." : ""}`);
  return { stage, next };
}

/**
 * Posted in the leader thread when the card moves to another stage (Alina, Dec 23):
 * the same Next line as the card, so the two always match. Nobody is pinged.
 */
export function stageChangePayload(stage: string, next: string): MessagePayload {
  const emoji = ({ ...SET_STAGE_EMOJI, ...STAGE_EMOJI } as Record<string, string>)[stage];
  // The post is in the thread itself, so "in the thread (below)" would point nowhere.
  const here = boldNext(next.replace(/ in the thread below| in the thread(?= |\.|\))/g, ""));
  return {
    content: [
      `📍 **Now: ${emoji ? `${emoji} ` : ""}${stage}**`,
      here,
      ...(stage === "Done" ? [] : ["-# Every step is in the pinned control panel at the top of this thread."]),
    ].join("\n"),
    allowed_mentions: NO_PINGS,
  };
}

export { LEADER_RESOURCES_CHANNEL };

/**
 * Why a leader logs a dance in the bot (Alina, Dec 22): activity credit for the
 * dancers, and clear money. Said on the panel and in the /dance new preview.
 */
export const WHY_LOG = [
  "**Why log your dance here?**",
  "1️⃣ **Your dancers stay active.** Being in a locked dance keeps them active in RISK.",
  "2️⃣ **Money stays clear.** The bot tracks deposits, payments and studio costs.",
  "Not booking a studio? You only need your list of dancers. Calendar events, reminders, and the channel & role are bonuses.",
];

/** The same two reasons in one paragraph, for the panel, which must fit Discord's limit. */
export const WHY_LOG_SHORT = [
  "**Why are you asked to log it here?**",
  "1️⃣ Deposits, payments and studio costs stay well-managed.",
  "2️⃣ Logging dances here counts towards members' activity.",
].join("\n");

/**
 * The top of the control panel (Alina's wording, Dec 22): what it is, why the
 * bot tracks what it tracks, and how to book a studio. `short` is used when
 * the panel would otherwise be too long for Discord.
 */
export function panelIntro(
  dance: Pick<DanceRecord, "name"> & Partial<Pick<DanceRecord, "noWhen2dance">>,
  bookingUrl: string | null = null,
  short = false,
  booking = true,
  when2danceUrl: string | null = null,
): string[] {
  const sheet = bookingUrl ? `[booking sheet](${bookingUrl})` : "booking sheet";
  const head = `# 🎛️ ${dance.name}: control panel`;
  const picking = booking && !dance.noWhen2dance;
  if (short) return [head, `-# Come back to this pinned message for every next step. Logging here keeps deposits and studio costs well-managed and counts towards members' activity. Book studios with mirrors via <#${LEADER_RESOURCES_CHANNEL}>, then log them in the ${sheet}.`];
  return [
    head,
    "Come back here to do every next step in the bot.",
    "",
    WHY_LOG_SHORT,
    // Always a line under "Why are you asked to log it here?", and one after the booking part when
    // there is one (Alina, Dec 23), so that part sits between two lines.
    "",
    DIVIDER,
    ...(booking
      ? [
          "",
          "🏠 **Figuring out locations?** We encourage you to take advantage of free locations, but you can __book studios with mirrors__ here:",
          `1️⃣ How-tos in <#${LEADER_RESOURCES_CHANNEL}>${picking ? " (when2dance too)" : ""}`,
          `2️⃣ Log any bookings in the ${sheet} with Dance = **${dance.name}** (spelled exactly), so its cost is counted and split fairly.`,
          "-# RISK refunds any extra costs from the deposits.",
          "-# Every rehearsal in the sheet goes on the calendar, so feel free to add them all.",
        ]
      : []),
    // Next to the booking lines (Alina, Dec 23): where to compare everyone's times. Not for a dance without
    // when2dance, and not while scheduling, where the steps below already say it.
    ...(picking
      ? [
          "",
          `📅 **Picking rehearsal times?** See who's free in ${when2danceUrl ? `[when2dance](${when2danceUrl})` : "when2dance"}.`,
        ]
      : []),
    // The line closing that part, so it sits between two lines.
    ...(booking || picking ? ["", DIVIDER] : []),
    "",
  ];
}

/**
 * The intro and a panel body together, shrinking until it fits Discord's
 * limit: full intro, then the short intro, then the body's compact form
 * (counts instead of names), and only then cut, at a whole line.
 */
/** `booking` false: the body has the scheduling steps, so the intro's booking line would repeat them. */
export function withIntro(
  dance: Pick<DanceRecord, "name"> & Partial<Pick<DanceRecord, "noWhen2dance">>,
  bookingUrl: string | null,
  body: (compact: boolean) => string,
  limit = PANEL_LIMIT,
  booking = true,
  when2danceUrl: string | null = null,
  /** The "Picking rehearsal times?" line: until the lineup is locked, once rehearsal times are settled. */
  picking = true,
): string {
  const tries = [
    // A line between the intro and the stage below it at every stage (Alina, Dec 23); the full intro draws its own.
    [...panelIntro(picking ? dance : { ...dance, noWhen2dance: true }, bookingUrl, false, booking, when2danceUrl), body(false)],
    [...panelIntro(dance, bookingUrl, true), "", DIVIDER, "", body(false)],
    [...panelIntro(dance, bookingUrl, true), "", DIVIDER, "", body(true)],
  ].map((l) => l.join("\n"));
  const fit = tries.find((t) => t.length <= limit);
  if (fit) return fit;
  const lines = tries.at(-1)!.split("\n");
  while (lines.length > 1 && lines.join("\n").length > limit - 2) lines.pop();
  return `${lines.join("\n")}\n…`;
}

/**
 * The pinned panel at the top of the private thread. In step 1 it only lists
 * where everyone is; the lineup buttons come with step 2.
 */
export function panelPayload(
  dance: DanceRecord,
  views: SignupView[],
  now: Date,
  lineup?: LineupView,
  /** depositEdit: Edit dance is switched on (flag dance_deposit_edit), shown until the lineup channel. */
  opts: { depositEdit?: boolean } = {},
): MessagePayload {
  if (dance.diamonds) return setPanel(dance, views, now, lineup?.set, !!opts.depositEdit);
  // Step 3: from the channel on, the panel is the scheduling panel.
  const channel = lineup?.lineup?.channel;
  if (channel && lineup?.lock) {
    const cast = lineup.lock.cast ?? castFromLineup(lineup.lineup!, now);
    const cost = panelCost(dance, cast, lineup.lock.bookings);
    // A $0 dance with nothing booked for it has no money to show (a booked studio brings it back).
    const b = lineup.lock.bookings;
    // Rows the bot couldn't read count as booked, so a real cost is never hidden.
    const free = !holdsMoney(dance) && !(b?.cost ?? 0) && !(b?.rehearsals?.length ?? 0) && !(b?.unreadable?.length ?? 0);
    const panel = (compact: boolean) => schedulingPanel(dance, cast, channel.id, lineup.lock!.bookingUrl, (a) => danceCustomId(a, dance.id), cost, compact, free);
    return { ...panel(false), content: withIntro(dance, lineup.lock.bookingUrl, (c) => panel(c).content ?? "", undefined, !!(cast.locked || cast.cancelled), lineup.when2danceUrl ?? null, !(cast.locked || cast.cancelled)) };
  }
  // One list (Alina, Dec 23): anyone with something left says what, then everyone done with a ✅.
  const ready = views.filter((v) => isReady(dance, v));
  const todo = views.filter((v) => !isReady(dance, v));
  const todoLines = todo.map((v) => `• <@${v.signup.userId}>: ${panelMissing(dance, v)}`);
  const readyLines = ready.map((v) => `• <@${v.signup.userId}> ✅`);
  const l = lineup?.lineup;
  const autoHint = !!lineup?.autoJoin && !l?.channel && !l?.approved && !l?.sentToAdAt;
  const build = (shown: string[], compact = false, shortIntro = compact, doneCount = compact) => [
    ...panelIntro(dance, null, shortIntro, true, lineup?.when2danceUrl ?? null),
    // The full intro ends with its own line; the short one needs it here.
    ...(shortIntro ? ["", DIVIDER, ""] : []),
    "## 📝 Sign-up Info",
    totalBudget(dance),
    "",
    `✋ **Signed up (${views.length})**`,
    ...(autoHint ? ["-# Everyone who presses Sign up is listed here and starts out ticked in **Pick dancers**. Untick anyone who isn't in."] : []),
    ...(views.length ? [] : ["Nobody yet."]),
    ...shown,
    ...(shown.length < todoLines.length ? [`• …and ${todoLines.length - shown.length} more with something left`] : []),
    ...(ready.length ? (doneCount ? [`• ${ready.length} done ✅${lineup ? " (see Pick dancers)" : ""}`] : readyLines) : []),
    "",
    ...(lineup?.autoJoin?.interested && dance.dumpUrl ? [...interestedLines(lineup.autoJoin.interested, views.map((v) => v.signup.userId), compact, leaderIds(dance)), ""] : []),
    ...(lineup ? [...panelLineupLines(lineup.lineup).slice(0, compact ? 2 : undefined), ""] : []),
    lineup
      ? "-# This panel updates by itself."
      : "-# This list updates by itself. Picking the lineup with the AD comes in the next bot update.",
  ].join("\n");
  // Discord refuses a message over 2000 characters, and a refused edit would
  // freeze the panel, so the to-do list is cut short to fit.
  // The intro is shortened before any dancer's to-do is dropped.
  let shown = todoLines;
  let content = build(shown);
  if (content.length > PANEL_LIMIT) content = build(shown, false, true);
  // Then everyone done becomes a count, so the to-dos leaders chase show first.
  if (content.length > PANEL_LIMIT) content = build(shown, false, true, true);
  while (content.length > PANEL_LIMIT && shown.length > 0) {
    shown = shown.slice(0, -1);
    content = build(shown, false, true, true);
  }
  // Still too long: a big Done list or lineup. Counts instead of names, so the
  // lineup's status line always shows.
  if (content.length > PANEL_LIMIT) content = build([], true);
  const buttons = lineup ? lineupButtons(lineup.lineup) : [];
  const locked = !!(lineup?.lock?.cast?.locked || lineup?.lock?.cast?.cancelled);
  const depositRow = opts.depositEdit && !l?.channel && !locked ? [row(button("Edit dance", danceCustomId("edit", dance.id)))] : [];
  return {
    content: content.slice(0, 2000),
    // Always sent, even empty: an edit without it keeps old buttons forever.
    components: [...(buttons.length ? [lineupButtonRow(buttons, (b) => lineupCustomId(dance, b))] : []), ...depositRow],
    allowed_mentions: NO_PINGS,
  };
}

/** A line between the intro and Sign-up Info (Alina, Dec 23). Discord markdown has no rule, so it's drawn. */
const DIVIDER = "━━━━━━━━━━━━━━━━━━━━";

/** Under the deposit step of Sign up: what the deposit is for, and that people not picked get it back. */
export function depositNote(diamonds?: boolean): string {
  return `💸 Your deposit covers studio costs, split evenly between dancers. Anything left over comes back to you when the dance is finished. *Not in the ${diamonds ? "final dancers" : "lineup"}? You get your whole deposit back, as a refund or as credit for your next dance.*`;
}

/** "Total budget: $35 · 1 paying dancer": the deposit times the paying dancers the leader planned. */
export function totalBudget(dance: Pick<DanceRecord, "deposit" | "castSize" | "noWhen2dance">): string {
  const w2d = dance.noWhen2dance ? " · no when2dance" : "";
  if (!dance.deposit) return `**Total budget:** no deposit${w2d}`;
  const n = dance.castSize;
  if (!n) return `**Total budget:** $${dance.deposit} per dancer${w2d}`;
  return `**Total budget:** $${dance.deposit * n} · ${n} paying dancer${n === 1 ? "" : `s ($${dance.deposit} each)`}${w2d}`;
}

/** What a sign-up still has left, for the panel: "when2dance, deposit remaining". */
function panelMissing(dance: Pick<DanceRecord, "deposit" | "noWhen2dance">, v: SignupView): string {
  const left = missing(dance, v);
  return left.at(-1) === "deposit" ? `${left.join(", ")} remaining` : left.join(", ");
}

/** A Diamonds set's pinned panel: the cast as stored, with everyone who signed up since laid on. */
function setPanel(dance: DanceRecord, views: SignupView[], now: Date, view: SetView | undefined, editOn = false): MessagePayload {
  const cast = mergeSignups(view?.cast ?? startCast(dance.id, now), views.map((v) => v.signup), now);
  const b = view?.bookings;
  const free = !holdsMoney(dance) && !(b?.cost ?? 0) && !(b?.rehearsals?.length ?? 0) && !(b?.unreadable?.length ?? 0);
  return setPanelPayload(
    dance,
    cast,
    view?.songs ?? [],
    {
      deadline: dayLabel(dance.deadline),
      deadlinePassed: deadlinePassed(dance, now),
      timeline: `${shortDate(dance.startsOn)} to ${shortDate(dance.endsOn)}`,
      ready: views.filter((v) => isReady(dance, v)).map((v) => `<@${v.signup.userId}>`),
      todo: views.filter((v) => !isReady(dance, v)).map((v) => `• <@${v.signup.userId}>: ${missing(dance, v).join(", ")}`),
      signedUp: views.map((v) => v.signup.userId),
    },
    view?.bookingUrl ?? null,
    (a, extra) => danceCustomId(a, dance.id, extra),
    panelCost(dance, cast, b),
    free,
    b ? { cost: b.cost, count: b.rehearsals.length } : null,
    editOn ? danceCustomId("edit", dance.id) : undefined,
  );
}

/** The first message in the private thread, under the panel. */
export function threadWelcome(dance: DanceRecord, memberIds: string[]): MessagePayload {
  return {
    content: [
      `Optional private thread (DMs are fine too) for **${dance.name}** with ${memberIds.map((id) => `<@${id}>`).join(", ")}. Directors can see it too.`,
      "🎛️ Every next step is on the **control panel** pinned at the top of this thread.",
    ].join("\n"),
    allowed_mentions: pings(dance, memberIds),
  };
}

/**
 * The sign-up message in #dance-coordination: the deadline, who leads it, the
 * dates, and the Sign up button. Alina's wording (2026-12-23): what a dancer
 * still has to do (when2dance, the deposit and its Venmo note, Zelle) is shown
 * by Sign up, so the post itself stays short.
 */
export function signupPostPayload(
  dance: DanceRecord,
  _when2danceUrl?: string | null,
  /** closed: the deadline has passed. venmo is no longer worded here (Sign up words it). */
  opts: { closed?: boolean; venmo?: boolean } = {},
): MessagePayload {
  const range = `${shortDate(dance.startsOn)} to ${shortDate(dance.endsOn)}`;
  // Laid out to read at a glance (Alina, Dec 23): the name as a heading, one fact per line, the ask last.
  const lines = [
    `## ${title(dance)}${dance.test ? " 🧪 (test dance)" : ""}`,
    // Sign-ups never close: after the deadline (the morning job edits the post) it says so, and Sign up still works.
    opts.closed
      ? "This dance has passed the deadline, but you can still sign up here and talk to the leader."
      : `Sign-ups are open until **${dayLabel(dance.deadline)}**!`,
    `${ledBy(dance)}.`,
    ...(dance.diamonds ? [dance.diamonds.openTo === "anyone" ? "💎 A Diamonds set, open to anyone in the server." : "💎 A Diamonds set, open to Diamonds."] : []),
    "",
    `📅 **Projected dance timeline:** ${range}`,
    "",
    "Press the **Sign up** button to show interest.",
  ];
  return {
    content: lines.join("\n"),
    components: [row(button("Sign up", danceCustomId("signup", dance.id), ButtonStyle.PRIMARY))],
    flags: MessageFlags.SUPPRESS_EMBEDS,
    allowed_mentions: pings(dance, [dance.leaderId, ...dance.coLeaderIds, ...(dance.supportingLeaderId ? [dance.supportingLeaderId] : [])]),
  };
}

/** "Led by @Mia and @Jo, with supporting leader @Sam", for the sign-up post. */
export function ledBy(dance: Pick<DanceRecord, "leaderId" | "coLeaderIds" | "supportingLeaderId">): string {
  const leads = [dance.leaderId, ...dance.coLeaderIds].map((id) => `<@${id}>`);
  const names = leads.length > 1 ? `${leads.slice(0, -1).join(", ")} and ${leads[leads.length - 1]}` : leads[0];
  return `Led by ${names}${dance.supportingLeaderId ? `, with supporting leader <@${dance.supportingLeaderId}>` : ""}`;
}

/**
 * Tags the people who reacted to the dump post, in the sign-up thread. A test
 * dance lists them without pinging, so nobody outside the test is notified.
 */
export function reactorsPayload(dance: DanceRecord, ids: string[]): MessagePayload | null {
  if (ids.length === 0) return null;
  const mentions = ids.map((id) => `<@${id}>`).join(" ");
  return {
    content: dance.test
      ? `🧪 Test dance, so nobody is pinged. These people reacted 🔥 or 🤍 on the dump post: ${mentions}`
      : `${mentions}: you reacted to ${dance.name} in the dance dump. Sign-ups are open above!`,
    allowed_mentions: pings(dance, ids),
  };
}

/**
 * Leaders were signed up with the post: tags them in the leader thread with a
 * button for their own sign-up. Co-leaders, and the leader when someone else posted.
 */
export function leadersJoinedPayload(dance: DanceRecord, coLeaderIds: string[]): MessagePayload {
  const asks = [...(dance.noWhen2dance ? [] : ["fill out when2dance"]), ...(dance.deposit ? [`pay the $${dance.deposit} deposit`] : [])];
  return {
    content: [
      `${coLeaderIds.map((id) => `<@${id}>`).join(" ")}: you're leading **${dance.name}**, so you're signed up and start out ticked in **Pick dancers**.`,
      asks.length ? `Press **Show my sign-up** to ${asks.join(" and ")}.` : "There's nothing else to do.",
      "-# Not dancing in it? Untick yourself with **Pick dancers** on the control panel.",
    ].join("\n"),
    components: asks.length ? [row(button("Show my sign-up", danceCustomId("signup", dance.id), ButtonStyle.PRIMARY))] : [],
    allowed_mentions: pings(dance, coLeaderIds),
  };
}

/** What Sign up shows, only to that dancer. */
export function signupViewPayload(
  dance: DanceRecord,
  view: SignupView,
  /** venmo: step 6 ticks Venmo payments by itself (no Paid by Venmo; test dances get Simulate). */
  opts: { now: Date; when2danceUrl?: string; w2d?: When2danceView; venmo?: boolean; credit?: { balanceCents: number; usedCents: number } },
): MessagePayload {
  const s = view.signup;
  const tick = (done: boolean) => (done ? "✅" : "⬜");
  const lines: string[] = [];
  if (deadlinePassed(dance, opts.now)) {
    lines.push(`${dance.name} has passed the deadline, but you can still sign up here and talk to the leader.`, "");
  }
  const nothingToDo = !!dance.noWhen2dance && !dance.deposit;
  // One step per block, its how-to on the lines under it (Alina, Dec 23: easier to read).
  lines.push(
    `### ${title(dance)}: you're signed up!`,
    nothingToDo ? "That's all!" : isReady(dance, view) ? "You've done everything! 🎉" : "Here's what's left:",
  );
  if (!nothingToDo) lines.push("");
  let step = 0;
  const head = (done: boolean, what: string) => `${tick(done)} **${++step}. ${what}**`;
  // Step 5: the bot checks their tab itself, once it knows which tab is theirs.
  const auto = !dance.noWhen2dance && opts.w2d && opts.w2d.tabs.length ? opts.w2d : null;
  const choosing = !!auto && !s.datesAt && (!auto.tab || !!auto.choosing);
  if (!dance.noWhen2dance) {
    const w2d = opts.when2danceUrl ? `[when2dance](${opts.when2danceUrl})` : "when2dance";
    const range = `${shortDate(dance.startsOn)} to ${shortDate(dance.endsOn)}`;
    const fill = `Fill in ${range} on your ${w2d} tab`;
    if (!auto) {
      lines.push(head(!!s.datesAt, "when2dance"), `${fill}.`);
    } else if (s.datesAt) {
      lines.push(head(true, "when2dance"), `${fill}${auto.tab ? ` (**${auto.tab}**)` : ""}.`);
    } else if (choosing) {
      lines.push(
        head(false, "when2dance"),
        `${fill}.`,
        ...(auto.lost ? [`Your tab **${auto.lost}** isn't on the sheet any more (renamed?).`] : []),
        auto.guess && !auto.choosing
          ? `Is **${auto.guess}** your tab? Press the button below, or pick yours from the list. The bot then ticks this by itself ${auto.anyHighlight ? "once the times you're free are highlighted" : "once you've made your changes"}.`
          : `Which tab is yours? Pick it from the list below, or press **Make my tab** if you don't have one yet. The bot then ticks this by itself ${auto.anyHighlight ? "once the times you're free are highlighted" : "once you've made your changes"}.`,
        ...(auto.tabs.length > TABS_SHOWN ? [`Only the first ${TABS_SHOWN} tabs fit here, A to Z. If yours isn't listed, tell a director.`] : []),
      );
    } else {
      lines.push(
        head(false, "when2dance"),
        `${fill} (**${auto.tab}**).`,
        auto.anyHighlight
          ? "Highlight the times you're free. This ticks by itself within about 15 minutes, and if you've already highlighted them, there's nothing more to do."
          : "This ticks by itself within about 15 minutes of your change. Already right, or filled in before you picked your tab? Press **My when2dance is already up to date**.",
      );
    }
  }
  if (dance.deposit) {
    // The deposit went up after they paid (Edit dance): what's still to pay, by Venmo.
    const short = view.receipt ? dance.deposit * 100 - paidCents(view, dance.deposit * 100, opts.credit?.usedCents ?? 0) : 0;
    const depositState = view.receipt
      ? [
          view.receipt.by === "credit" ? "Paid with your credit ✔" : "Received ✔",
          ...(short > 0 ? [`The deposit went up after you paid. Venmo the other **$${(short / 100).toFixed(2).replace(/\.00$/, "")}** to ${VENMO_HANDLE} with the note **"${dance.name}"**.`] : []),
        ]
      : s.paid
        ? [`You said you paid by ${s.paid.method === "zelle" ? "Zelle" : "Venmo"}; a director will confirm it soon.`]
        : [
            `- Venmo ${VENMO_HANDLE} with the note **"${dance.name}"**${opts.venmo ? " (ticks by itself within about 15 minutes)" : ""}`,
            `- or Zelle ${ZELLE_HANDLE}`,
          ];
    if (step) lines.push("");
    lines.push(head(!!view.receipt, `Pay the $${dance.deposit} deposit`), ...depositState);
    // Step 8: credit from earlier dances.
    const credit = opts.credit && !(view.receipt && !opts.credit.usedCents) ? creditLine(dance.deposit * 100, opts.credit.balanceCents, opts.credit.usedCents) : null;
    // Its own line after the Venmo/Zelle list (a list runs on until a blank line); not again when credit paid it all.
    if (credit && view.receipt?.by !== "credit") lines.push(...(!view.receipt && !s.paid ? [""] : []), credit);
    // What the deposit is for (Alina, Dec 23). Its own paragraph, so it doesn't join the Venmo/Zelle list.
    lines.push("", depositNote(!!dance.diamonds));
  }
  const buttons = dance.noWhen2dance
    ? []
    : !auto
      ? [
          button(
            s.datesAt ? "when2dance filled in ✔" : "I've filled in when2dance",
            danceCustomId("dates", dance.id),
            s.datesAt ? ButtonStyle.SECONDARY : ButtonStyle.PRIMARY,
            !!s.datesAt,
          ),
        ]
      : s.datesAt
        ? [button("when2dance ✔", danceCustomId("dates", dance.id), ButtonStyle.SECONDARY, true)]
        : [
            ...(choosing && auto.guess && !auto.choosing
              ? [button(`Yes, ${auto.guess} is my tab`.slice(0, 80), w2dYesId(dance.id, auto.guess), ButtonStyle.SUCCESS)]
              : []),
            ...(!choosing ? [button("Not my tab", danceCustomId("w2dchange", dance.id), ButtonStyle.SECONDARY)] : []),
            // Not while the bot has found a tab with their name: that's most likely theirs.
            ...(choosing && (!auto.guess || auto.choosing) ? [button("Make my tab", danceCustomId("w2dmake", dance.id), ButtonStyle.SECONDARY)] : []),
            ...(auto.anyHighlight ? [] : [button("My when2dance is already up to date", danceCustomId("dates", dance.id), choosing ? ButtonStyle.SECONDARY : ButtonStyle.PRIMARY)]),
          ];
  if (dance.deposit && !view.receipt && opts.credit && opts.credit.balanceCents > 0 && !opts.credit.usedCents) {
    buttons.push(button("Use my credit", danceCustomId("usecredit", dance.id), ButtonStyle.SUCCESS));
  }
  if (dance.deposit && !view.receipt) {
    if (!opts.venmo) buttons.push(button("Paid by Venmo", danceCustomId("venmo", dance.id), ButtonStyle.SECONDARY, s.paid?.method === "venmo"));
    else if (dance.test) buttons.push(button("Simulate Venmo payment", danceCustomId("vmsim", dance.id), ButtonStyle.SECONDARY));
    // With the Venmo check on there's no Venmo button, so Zelle reads as the other way to pay.
    buttons.push(button(opts.venmo ? "Paid by Zelle instead" : "Paid by Zelle", danceCustomId("zelle", dance.id), ButtonStyle.SECONDARY));
  }
  return {
    content: lines.join("\n"),
    components: [
      ...(buttons.length ? [row(...buttons)] : []),
      ...(choosing && auto ? tabMenus(auto.tabs, (i) => danceCustomId("w2dtab", dance.id, String(i)), auto.tab) : []),
    ],
    flags: MessageFlags.EPHEMERAL | MessageFlags.SUPPRESS_EMBEDS,
    allowed_mentions: NO_PINGS,
  };
}

/** The screenshot form behind Paid by Zelle. */
export function zelleModal(dance: DanceRecord): unknown {
  return {
    type: 9, // MODAL
    data: {
      custom_id: danceCustomId("zelle-save", dance.id),
      title: `Zelle for ${dance.name}`.slice(0, 45),
      components: [
        {
          type: ComponentType.LABEL,
          label: "Screenshot of your Zelle payment",
          description: `The $${dance.deposit} deposit to ${ZELLE_HANDLE}.`,
          component: {
            type: ComponentType.FILE_UPLOAD,
            custom_id: ZELLE_UPLOAD_ID,
            min_values: 1,
            max_values: 1,
            required: true,
          },
        },
      ],
    },
  };
}

/** A payment to check, in #member-deposits. Directors press Received. */
export function depositCheckPayload(
  dance: DanceRecord,
  userId: string,
  method: "zelle" | "venmo",
): MessagePayload {
  const how =
    method === "zelle"
      ? "by Zelle. Their screenshot is attached."
      : `by Venmo. Check ${VENMO_HANDLE} for $${dance.deposit} with the note "${dance.name}".`;
  return {
    content: `${dance.test ? "🧪 Test dance. " : ""}<@${userId}> says they paid the **$${dance.deposit}** deposit for **${dance.name}** ${how}`,
    components: [row(button("Received", danceCustomId("recv", dance.id, userId), ButtonStyle.SUCCESS))],
    allowed_mentions: NO_PINGS,
  };
}

export function depositReceivedPayload(
  dance: DanceRecord,
  userId: string,
  method: "zelle" | "venmo" | undefined,
  by: string,
): MessagePayload {
  return {
    content: `${dance.test ? "🧪 Test dance. " : ""}✅ <@${userId}>'s $${dance.deposit} deposit for **${dance.name}**${method ? ` (${method === "zelle" ? "Zelle" : "Venmo"})` : ""} was received, ${by === "venmo" ? "ticked from Venmo" : `confirmed by <@${by}>`}.`,
    components: [],
    allowed_mentions: NO_PINGS,
  };
}

/** The preview a leader sees before anything is posted. */
export function previewPayload(
  dance: DanceRecord,
  when2danceUrl?: string | null,
  /**
   * Started from the form (startForm.ts): its own last line and buttons. A
   * blocker (a trial leader with no supporting leader) holds Post back.
   */
  form?: { detailsId: string; blocker?: string | null },
  now = new Date(),
): MessagePayload {
  // A deadline already passed shows as it will be posted: "has passed the deadline, but you can still sign up".
  // A Diamonds set's sign-ups simply stay open, so its post never says the deadline passed.
  const post = signupPostPayload(dance, when2danceUrl, { closed: !dance.diamonds && deadlinePassed(dance, now) }).content ?? "";
  const set = dance.diamonds;
  const where = set?.postChannelId
    ? `as a reply in <#${set.postChannelId}>`
    : set && !dance.test
      ? "in a new post in #perf-opportunities"
      : `in #${dance.test ? "test-dance-coordination" : "dance-coordination"}`;
  const press = !form
    ? ["**What would you like to do?**", "✅ **Post** if it looks good", "🗑️ **Discard** to change something, then press **Start a dance** on the pinned post in #dance-leader-bot again"]
    : form.blocker
      ? [`⚠️ ${form.blocker}`]
      : ["**What would you like to do?**", "✅ **Post** if it looks good", "✏️ **Edit details** to change something"];
  // What Sign up will ask for, with this dance's own dates and deposit, so a mistake shows before posting.
  const asks = [
    ...(dance.noWhen2dance ? [] : [`Fill out when2dance for **${shortDate(dance.startsOn)} to ${shortDate(dance.endsOn)}**`]),
    ...(dance.deposit ? [`Pay the **$${dance.deposit}** deposit`] : []),
  ];
  const signupNote = [
    "**What dancers do after they sign up**",
    ...(asks.length === 0 ? ["Nothing else: pressing **Sign up** is all."] : asks.map((a, i) => `${i + 1}. ${a}`)),
    ...(form && !form.blocker && (!dance.noWhen2dance || dance.deposit)
      ? [
          "",
          "**Need to change that?**",
          ...(!dance.noWhen2dance ? ["• No when2dance: **Edit details** > **Extras**"] : []),
          ...(dance.deposit ? ["• No deposit: **Edit details** > **Dance basics** > **$0**"] : []),
        ]
      : []),
  ];
  return {
    content: [
      ...(set
        ? [
            `**${title(dance)}** is a 💎 Diamonds set. **Who can sign up:** ${set.openTo === "anyone" ? "anyone in the dance server" : "Diamonds only"}. **Deposit:** ${dance.deposit ? `$${dance.deposit} per dancer` : "none (free studios only)"}.`,
            "",
          ]
        : []),
      `### 👀 Here is a preview of what will be posted ${where}:`,
      ...post.split("\n").map((l) => `> ${l}`),
      "",
      ...press,
      "",
      ...signupNote,
    ].join("\n"),
    components: [
      form
        ? row(
            ...(form.blocker ? [] : [button("Post", danceCustomId("post", dance.id, `r${dance.rev ?? 0}`), ButtonStyle.SUCCESS)]),
            button("Edit details", form.detailsId, form.blocker ? ButtonStyle.PRIMARY : ButtonStyle.SECONDARY),
            button("Discard", danceCustomId("discard", dance.id), ButtonStyle.DANGER),
          )
        : row(
            button("Post", danceCustomId("post", dance.id), ButtonStyle.SUCCESS),
            button("Discard", danceCustomId("discard", dance.id), ButtonStyle.DANGER),
          ),
    ],
    flags: MessageFlags.EPHEMERAL | MessageFlags.SUPPRESS_EMBEDS,
    allowed_mentions: NO_PINGS,
  };
}
