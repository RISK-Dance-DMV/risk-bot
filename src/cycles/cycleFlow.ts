/**
 * Cycle records and the prompt that starts the next one (design doc rank 7).
 *
 * Records live in KV, same as auditions and application cards. The doc's system
 * of record is the Cycles tab of the RISK Training Program sheet, which doesn't
 * exist yet; when it does, this moves and KV goes back to being markers.
 */
import { clubsButtons } from "../trainees/clubsButtons";
import { withRetry } from "../auditions/send";
import { getNumber } from "../config/settings";
import { getSubunitRoleId } from "../config/directors";
import { isEnabled } from "../config/flags";
import {
  botPollsSince,
  createThreadOnMessage,
  expirePoll,
  getMessage,
  pollAnswerVoters,
  postMessage,
  postToChannelByName,
  resolveChannelId,
} from "../discord/rest";
import { splitPayload } from "../discord/split";
import { ButtonStyle, ComponentType, type MessagePayload } from "../discord/types";
import type { Env } from "../env";
import {
  bookableSessions,
  daysWaiting,
  validateBooking,
  type BookingInput,
  type SessionBooking,
} from "./booking";
import { dueReminders } from "./reminders";
import {
  clubMention,
  clubMentions,
  placeNote,
  placeOf,
  placesThreadName,
  placesThreadStarter,
  scheduleAnnouncementText,
  textDigest,
} from "./announce";
import {
  cycleName,
  datedCycleId,
  guessNextDates,
  auditionWindow,
  cycleRangeFor,
  DEFAULT_SESSION_END,
  DEFAULT_SESSION_START,
  CYCLE_FOCUSES,
  formatCycleDate,
  formatPollOption,
  pollOption,
  readPollLine,
  splitPollOption,
  isCycleFocus,
  isOverdueToClose,
  isDueToAskForNext,
  needsAskAgain,
  needsPlanReminder,
  planReminderOn,
  suggestedFocus,
  validateNextDates,
  type NextCyclePlan,
  parseIsoDate,
  parseSessionLines,
  sessionSpan,
  saturdaysBetween,
  validateCycleDates,
  type CycleRecord,
  type CycleSession,
} from "./cycle";

const RECORD_PREFIX = "cycle:rec:";
const CURRENT_KEY = "cycle:current";
/** The next cycle's dates, until somebody starts planning it. */
const NEXT_KEY = "cycle:next";
/** When coaches were last asked for the next cycle's dates. */
const ASKED_KEY = "cycle:next-asked";
/** Long enough that a finished cycle is still readable a year later. */
const CYCLE_TTL = 400 * 24 * 60 * 60;

const recordKey = (cycleId: string) => `${RECORD_PREFIX}${cycleId}`;

export async function getCycle(env: Env, cycleId: string): Promise<CycleRecord | null> {
  return env.KV.get<CycleRecord>(recordKey(cycleId), "json");
}

export async function putCycle(env: Env, cycle: CycleRecord): Promise<void> {
  await env.KV.put(recordKey(cycle.cycleId), JSON.stringify(cycle), {
    expirationTtl: CYCLE_TTL,
  });
}

/** The cycle everything else is relative to. */
export async function currentCycle(env: Env): Promise<CycleRecord | null> {
  const id = await env.KV.get(CURRENT_KEY);
  return id ? getCycle(env, id) : null;
}

export async function setCurrentCycle(env: Env, cycleId: string): Promise<void> {
  await env.KV.put(CURRENT_KEY, cycleId, { expirationTtl: CYCLE_TTL });
}

export type CycleResult = { ok: true; cycle: CycleRecord } | { ok: false; reason: string };

/**
 * Writes some fields onto the stored record, read fresh, rather than the whole
 * record as it was read earlier — so a reminder stamp and a place set a moment
 * apart don't undo each other. (KV has no compare-and-set; this narrows the
 * window, it doesn't close it.)
 */
export async function patchCycle(
  env: Env,
  cycleId: string,
  patch: (fresh: CycleRecord) => Partial<CycleRecord>,
): Promise<CycleRecord | null> {
  const fresh = await getCycle(env, cycleId);
  if (!fresh) return null;
  const updated = { ...fresh, ...patch(fresh) };
  await putCycle(env, updated);
  return updated;
}

/** Every cycle not yet closed, oldest start first. */
export async function listOpenCycles(env: Env): Promise<CycleRecord[]> {
  const out: CycleRecord[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: RECORD_PREFIX, cursor });
    for (const key of page.keys) {
      const cycle = await env.KV.get<CycleRecord>(key.name, "json");
      if (cycle && cycle.status !== "closed") out.push(cycle);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out.sort((a, b) => a.startsOn.localeCompare(b.startsOn));
}

/** Every closed cycle (for the activity clock's Club credits). */
export async function listClosedCycles(env: Env): Promise<CycleRecord[]> {
  const out: CycleRecord[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: RECORD_PREFIX, cursor });
    for (const key of page.keys) {
      const cycle = await env.KV.get<CycleRecord>(key.name, "json");
      if (cycle && cycle.status === "closed") out.push(cycle);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

// ------------------------------------------------------------- the bootstrap

export interface StartCycleInput {
  startsOn: string;
  endsOn: string;
  focus?: string;
  coachDiscordId?: string;
  choreo?: string;
}

/**
 * `/cycle start` — records a cycle that is already running, for one that was
 * set up outside the bot. Cycles planned through the bot start from
 * `/cycle next` instead.
 */
export async function startCycle(
  env: Env,
  userId: string,
  input: StartCycleInput,
): Promise<CycleResult> {
  const dates = validateCycleDates(input.startsOn, input.endsOn);
  if (!dates.ok) return { ok: false, reason: dates.reason };

  if (input.focus && !isCycleFocus(input.focus)) {
    return { ok: false, reason: `"${input.focus}" isn't one of the five focuses.` };
  }

  const existing = await currentCycle(env);
  if (existing && existing.status !== "closed") {
    return {
      ok: false,
      reason:
        `**${existing.name}** is already running (${formatCycleDate(existing.startsOn)} – ` +
        `${formatCycleDate(existing.endsOn)}). Close it first, or edit its dates.`,
    };
  }

  const cycleId = datedCycleId(dates.startsOn);
  const cycle: CycleRecord = {
    cycleId,
    name: cycleName(dates.startsOn, dates.endsOn),
    startsOn: dates.startsOn,
    endsOn: dates.endsOn,
    status: "active",
    datesDeclared: true,
    ...(input.focus ? { focus: input.focus } : {}),
    ...(input.coachDiscordId ? { coachDiscordId: input.coachDiscordId } : {}),
    ...(input.choreo?.trim() ? { choreo: input.choreo.trim() } : {}),
    createdBy: userId,
    createdAt: new Date().toISOString(),
  };

  await putCycle(env, cycle);
  await setCurrentCycle(env, cycleId);
  return { ok: true, cycle };
}

// ------------------------------------------------- the next cycle's dates

export async function getNextPlan(env: Env): Promise<NextCyclePlan | null> {
  return env.KV.get<NextCyclePlan>(NEXT_KEY, "json");
}

async function putNextPlan(env: Env, plan: NextCyclePlan): Promise<void> {
  await env.KV.put(NEXT_KEY, JSON.stringify(plan), { expirationTtl: CYCLE_TTL });
}

export type PlanResult = { ok: true; plan: NextCyclePlan } | { ok: false; reason: string };

/**
 * `/cycle next`, and the form on the "when does the next one run?" card.
 *
 * Refused once planning has started — a cycle record already in setup has its
 * own dates, and two sets of "the next cycle" would disagree about which one
 * the reminder is for.
 */
export async function setNextPlan(
  env: Env,
  userId: string,
  startsOn: string,
  endsOn: string,
  now = new Date(),
): Promise<PlanResult> {
  const current = await currentCycle(env);
  const running = current && current.status === "active" ? current : null;
  const setup = await cycleInSetup(env);
  if (setup) {
    return {
      ok: false,
      reason:
        `Planning for **${setup.name}** has already started. Its poll dates are on its card, and ` +
        "its start and end can be set with the schedule. `/cycle close` cancels it.",
    };
  }

  const valid = validateNextDates(startsOn, endsOn, now, running);
  if (!valid.ok) return valid;

  // Already inside the reminder window: the card that confirms the dates
  // carries the button, so the morning reminder would only say it twice.
  const promptDays = await getNumber(env, "cycle_prompt_days");
  const remindOn = planReminderOn(valid, promptDays);
  const plan: NextCyclePlan = {
    startsOn: valid.startsOn,
    endsOn: valid.endsOn,
    setBy: userId,
    setAt: now.toISOString(),
    ...(remindOn && remindOn <= now.toISOString().slice(0, 10) ? { remindedAt: now.toISOString() } : {}),
  };
  await putNextPlan(env, plan);
  return { ok: true, plan };
}

/** What coaches see once the next cycle's dates are set. */
export function nextPlanCard(plan: NextCyclePlan, promptDays: number, now = new Date()): MessagePayload {
  const name = cycleName(plan.startsOn, plan.endsOn);
  const remindOn = planReminderOn(plan, promptDays);
  const due = !remindOn || remindOn <= now.toISOString().slice(0, 10);
  return {
    content: [
      `📅 Next cycle: **${name}**, ${formatCycleDate(plan.startsOn)} – ${formatCycleDate(plan.endsOn)}.` +
        ` _Set by <@${plan.setBy}>._`,
      due
        ? `That's less than ${promptDays} days away, so you can start planning it now.`
        : `I'll remind coaches to plan it on **${formatCycleDate(remindOn)}** (${promptDays} days before).`,
      "",
      "_`/cycle next` changes the dates._",
    ].join("\n"),
    allowed_mentions: { parse: [] },
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.BUTTON,
            style: due ? ButtonStyle.SUCCESS : ButtonStyle.SECONDARY,
            label: "Start planning now",
            custom_id: cycleCustomId("begin", datedCycleId(plan.startsOn)),
          },
        ],
      },
    ],
  };
}

/** The id the "when does the next one run?" buttons carry; there's no cycle yet. */
export const PLAN_ID = "plan";

/**
 * "When does the next cycle run?" — posted from cycle_ask_days before the running
 * cycle ends, when it closes, and again every week until somebody answers.
 */
export function askForNextCard(closed: CycleRecord | null, again = false): MessagePayload {
  const head = closed && !again
    ? (closed.sessions ?? []).length === 0
      ? `✅ **${closed.name}** cancelled.`
      : `✅ **${closed.name}** closed.`
    : closed
      ? `📅 Nothing is planned after **${closed.name}** yet.`
      : "📅 No cycle is planned yet.";
  return {
    content: [
      head,
      "When does the next cycle run? Set the dates and I'll remind coaches to plan it three weeks before it starts.",
      "",
      "_Or use `/cycle next` any time._",
    ].join("\n"),
    allowed_mentions: { parse: [] },
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.BUTTON,
            style: ButtonStyle.PRIMARY,
            label: "Set the dates",
            custom_id: cycleCustomId("next-dates", PLAN_ID),
          },
        ],
      },
    ],
  };
}

/** The form's starting point: the first Saturday after the last cycle, two months long. */
export async function nextDatesGuess(
  env: Env,
  now = new Date(),
): Promise<{ startsOn: string; endsOn: string }> {
  const plan = await getNextPlan(env);
  if (plan) return { startsOn: plan.startsOn, endsOn: plan.endsOn };
  const last = await currentCycle(env);
  return guessNextDates(last?.endsOn, now);
}

/**
 * After `/cycle close`: asks for the next cycle's dates, unless they're set
 * already. Returns a line for the coach who closed it.
 */
export async function askAfterClose(env: Env, closed: CycleRecord): Promise<string> {
  const plan = await getNextPlan(env);
  if (plan) {
    return (
      `Next up: **${cycleName(plan.startsOn, plan.endsOn)}**, from ` +
      `${formatCycleDate(plan.startsOn)}.`
    );
  }

  // The usual case: the next cycle was started from its reminder while this
  // one was still running, so its dates already live on its own record.
  const setup = await cycleInSetup(env);
  if (setup) return `Next up: **${setup.name}**, being set up.`;
  const current = await currentCycle(env);
  if (current && current.status === "active" && current.cycleId !== closed.cycleId) {
    return `Next up: **${current.name}**, already running.`;
  }

  // The close has already been saved, so a failed post mustn't read as a
  // failed close. The weekly ask tries again, since nothing was stamped.
  try {
    await postToChannelByName(env, env.GUILD_DANCE_ID, env.CH_COACHES_CONFIRMATION, askForNextCard(closed));
  } catch (err) {
    console.error("couldn't ask for the next cycle's dates", err);
    return (
      `I couldn't post the question in #${env.CH_COACHES_CONFIRMATION}. ` +
      "Set the next cycle's dates with `/cycle next`."
    );
  }
  await env.KV.put(ASKED_KEY, new Date().toISOString(), { expirationTtl: CYCLE_TTL });
  return "I've asked in the channel when the next one runs.";
}

// ------------------------------------------------------------- the reminder

export interface CyclePromptResult {
  skipped?: "flag_off" | "no_cycle";
  prompted: boolean;
  /** Asked again for the next cycle's dates. */
  asked?: boolean;
  cycle?: string;
}

/**
 * Daily: reminds coaches to plan the next cycle, counted back from its start.
 * With no dates set and nothing in setup, asks for them once a week, from
 * cycle_ask_days before the running cycle ends (or once nothing is running).
 *
 * Posts rather than acts. Everything downstream — the poll, the dates, the
 * schedule — hangs off a coach clicking, which is what keeps a cycle from
 * being created by a cron on a week when nobody wanted one.
 */
export async function runCyclePrompt(env: Env, now = new Date()): Promise<CyclePromptResult> {
  if (!(await isEnabled(env, "trainee_program"))) {
    return { skipped: "flag_off", prompted: false };
  }

  const plan = await getNextPlan(env);
  if (plan) {
    const promptDays = await getNumber(env, "cycle_prompt_days");
    const name = cycleName(plan.startsOn, plan.endsOn);
    if (!needsPlanReminder(plan, promptDays, now)) return { prompted: false, cycle: name };

    await postToChannelByName(
      env,
      env.GUILD_DANCE_ID,
      env.CH_COACHES_CONFIRMATION,
      nextCyclePrompt(plan, await currentCycle(env)),
    );
    await putNextPlan(env, { ...plan, remindedAt: now.toISOString() });
    return { prompted: true, cycle: name };
  }

  // Nothing ever ran: the first cycle is set up by hand with /cycle next.
  const last = await currentCycle(env);
  if (!last) return { skipped: "no_cycle", prompted: false };

  // Something being set up is the next cycle. One running starts asking
  // cycle_ask_days before its end (cycles run nearly back to back, so its close
  // is too late to plan the next), and keeps asking weekly, past its end too.
  if (await cycleInSetup(env)) return { prompted: false, cycle: last.cycleId };
  if (last.status === "active" && !isDueToAskForNext(last, await getNumber(env, "cycle_ask_days"), now)) {
    return { prompted: false, cycle: last.cycleId };
  }

  if (!needsAskAgain(await env.KV.get(ASKED_KEY), now)) {
    return { prompted: false, cycle: last.cycleId };
  }
  await postToChannelByName(
    env,
    env.GUILD_DANCE_ID,
    env.CH_COACHES_CONFIRMATION,
    askForNextCard(last, true),
  );
  await env.KV.put(ASKED_KEY, now.toISOString(), { expirationTtl: CYCLE_TTL });
  return { prompted: false, asked: true, cycle: last.cycleId };
}

/**
 * The reminder, showing what the poll would ask before anyone commits to it.
 *
 * The dates are the cycle's Saturdays, which is the starting point rather than
 * the answer — the next step lets the coach add and remove before it goes up.
 */
export function nextCyclePrompt(
  plan: { startsOn: string; endsOn: string },
  current?: CycleRecord | null,
): MessagePayload {
  const saturdays = saturdaysBetween(plan.startsOn, plan.endsOn);
  const shown = saturdays.slice(0, MAX_POLL_TOTAL);
  const lines = [
    `📅 **${cycleName(plan.startsOn, plan.endsOn)}** starts ${formatCycleDate(plan.startsOn)}` +
      ` and runs to ${formatCycleDate(plan.endsOn)}. Time to plan it.`,
    ...(current && current.status === "active"
      ? [`_${current.name} ends ${formatCycleDate(current.endsOn)}._`]
      : []),
    "",
    `Starting it asks the trainees which of these ${shown.length} Saturdays they can make.`,
    "You get to add and remove dates, and pick the focus, before the poll goes up.",
    "",
    shown.map(formatCycleDate).join(" · "),
    ...(saturdays.length > shown.length
      ? [`_The polls hold ${MAX_POLL_TOTAL} dates, so the last ${saturdays.length - shown.length} Saturday(s) are left off — swap them in if you need them._`]
      : []),
  ];

  const id = datedCycleId(plan.startsOn);
  return {
    content: lines.join("\n"),
    allowed_mentions: { parse: [] },
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.BUTTON,
            style: ButtonStyle.SUCCESS,
            label: "Start the next cycle",
            custom_id: cycleCustomId("begin", id),
          },
          {
            type: ComponentType.BUTTON,
            style: ButtonStyle.SECONDARY,
            label: "Not yet",
            custom_id: cycleCustomId("defer", id),
          },
        ],
      },
    ],
  };
}

// ------------------------------------------------------- the poll, in draft

export const CYCLE_PREFIX = "cyc";

export type CycleAction =
  | "begin"
  | "defer"
  | "dates"
  | "dates-save"
  | "post"
  | "manual-save"
  | "focus"
  | "close-poll"
  | "confirm"
  | "start-from-poll"
  | "book"
  | "book-save"
  | "next-dates"
  | "next-save"
  | "post-schedule"
  | "close"
  | "att"
  | "att-ok"
  | "co"
  | "co-ok";

const CYCLE_ACTIONS: CycleAction[] = [
  "begin",
  "defer",
  "dates",
  "dates-save",
  "post",
  "manual-save",
  "focus",
  "close-poll",
  "confirm",
  "start-from-poll",
  "book",
  "book-save",
  "next-dates",
  "next-save",
  "post-schedule",
  "close",
  "att",
  "att-ok",
  "co",
  "co-ok",
];

export function cycleCustomId(action: CycleAction, cycleId: string): string {
  return `${CYCLE_PREFIX}|${action}|${cycleId}`;
}

/**
 * `cyc|<action>|<cycleId>` plus an optional fourth field.
 *
 * The fourth carries whatever the action needs to remember — a session date,
 * for the booking modal — because a modal submit arrives with no memory of the
 * component that opened it.
 */
export function parseCycleCustomId(
  value: string,
): { action: CycleAction; cycleId: string; extra?: string } | null {
  const [prefix, action, cycleId, extra] = value.split("|");
  if (prefix !== CYCLE_PREFIX || !action || !cycleId) return null;
  if (!CYCLE_ACTIONS.includes(action as CycleAction)) return null;
  if (!/^[0-9a-z-]{4,}$/.test(cycleId)) return null;
  return { action: action as CycleAction, cycleId, ...(extra ? { extra } : {}) };
}

/**
 * A native poll caps at 10 answers, and "none of these" takes one of them.
 * Checked rather than trusted, because a coach adding dates by hand is exactly
 * how you get eleven.
 */
export const MAX_POLL_DATES = 9;
/** More dates than one poll holds go across several, up to this many. */
export const MAX_POLL_PARTS = 5;
export const MAX_POLL_TOTAL = MAX_POLL_DATES * MAX_POLL_PARTS;

/** The doc's "none of these" — an answer, so abstaining is visible. */
export const NONE_OF_THESE = "None of these";

/** The dates in order, 9 to a poll. One poll when they fit. */
export function splitPollDates(dates: readonly string[]): string[][] {
  const parts: string[][] = [];
  for (let i = 0; i < dates.length; i += MAX_POLL_DATES) parts.push(dates.slice(i, i + MAX_POLL_DATES));
  return parts;
}

/**
 * The polls a cycle has up, whichever way they were recorded: several parts,
 * or (a single poll, and records from older code) the one message with every date.
 */
export function pollPartsOf(
  cycle: CycleRecord,
): { messageId: string; channelId: string; dates: string[] }[] {
  if (cycle.pollParts?.length) return cycle.pollParts;
  if (cycle.pollMessageId && cycle.pollChannelId) {
    return [{ messageId: cycle.pollMessageId, channelId: cycle.pollChannelId, dates: cycle.pollDates ?? [] }];
  }
  return [];
}

/** Expires every part; a failure on one doesn't stop the rest. Returns the first error. */
async function expireAllPolls(env: Env, cycle: CycleRecord): Promise<unknown> {
  let first: unknown;
  for (const part of pollPartsOf(cycle)) {
    try {
      await expirePoll(env, part.channelId, part.messageId);
    } catch (err) {
      if (!(await pollEnded(env, part))) first ??= err;
    }
  }
  return first;
}

/** Whether a poll has already ended, which is why Discord won't expire it again. */
async function pollEnded(env: Env, part: { channelId: string; messageId: string }): Promise<boolean> {
  try {
    const poll = (await getMessage(env, part.channelId, part.messageId)).poll;
    if (poll?.results?.is_finalized) return true;
    return !!poll?.expiry && new Date(poll.expiry).getTime() <= Date.now();
  } catch {
    return false;
  }
}

/**
 * [Start the next cycle] — drafts the poll without posting it.
 *
 * Nothing reaches the trainees here. The dates are a starting point, and the
 * coach gets to add and remove before anyone is asked, because a poll can't be
 * edited once it's up.
 */
export async function beginNextCycle(
  env: Env,
  cycleId: string | undefined,
  userId: string,
  declared?: DeclaredDates,
): Promise<CycleResult> {
  // A button on a cycle already made goes back to it, or says where it's at.
  if (cycleId && !declared) {
    const asked = await getCycle(env, cycleId);
    if (asked?.status === "draft") return { ok: true, cycle: asked };
    if (asked && asked.status !== "closed") return { ok: false, reason: notADraft(asked) };
  }

  const plan = await getNextPlan(env);
  let dates: { startsOn: string; endsOn: string };
  if (declared) {
    const valid = validateCycleDates(declared.startsOn, declared.endsOn);
    if (!valid.ok) return { ok: false, reason: valid.reason };
    dates = valid;
  } else if (plan) {
    dates = plan;
  } else {
    // No dates waiting: a bare `/cycle poll` means the one already being set
    // up, including a draft older code made under a grid id.
    const setup = await cycleInSetup(env);
    if (setup?.status === "draft") return { ok: true, cycle: setup };
    if (setup) return { ok: false, reason: notADraft(setup) };
    return {
      ok: false,
      reason: "The next cycle has no dates yet. Set them with `/cycle next`, then start it.",
    };
  }

  const id = datedCycleId(dates.startsOn);
  const existing = await getCycle(env, id);

  // A closed cycle that never ran was a setup somebody abandoned, and starting
  // it again is the obvious next thing to want. One that has sessions did run,
  // and re-drafting over it would overwrite what happened.
  const abandoned =
    existing?.status === "closed" && (existing.sessions ?? []).length === 0;

  if (existing && existing.status !== "draft" && !abandoned) {
    return { ok: false, reason: notADraft(existing) };
  }
  if (existing && !abandoned) return { ok: true, cycle: existing };

  // The suggestion follows whatever the last cycle that ran actually trained.
  const last = await currentCycle(env);
  const focus = suggestedFocus(last?.focus);

  const draft: CycleRecord = {
    cycleId: id,
    name: cycleName(dates.startsOn, dates.endsOn),
    startsOn: dates.startsOn,
    endsOn: dates.endsOn,
    proposedStartsOn: dates.startsOn,
    proposedEndsOn: dates.endsOn,
    // A coach set these, so the schedule widens them rather than replacing them.
    datesDeclared: true,
    status: "draft",
    focus,
    focusSuggested: true,
    pollDates: saturdaysBetween(dates.startsOn, dates.endsOn)
      .slice(0, MAX_POLL_TOTAL)
      .map((d) => pollOption(d, DEFAULT_SESSION_START, DEFAULT_SESSION_END)),
    createdBy: userId,
    createdAt: new Date().toISOString(),
  };

  await putCycle(env, draft);
  // The plan has become a cycle; from here its record is where the dates live.
  // Re-read first, so dates another coach changed a moment ago aren't wiped.
  if (plan) {
    const still = await getNextPlan(env);
    if (still && still.setAt === plan.setAt) await env.KV.delete(NEXT_KEY);
  }
  return { ok: true, cycle: draft };
}

/**
 * Pairs each expected name with the Discord account that voted under it for
 * that date, when the poll knew one. Done on every save from the names as they
 * now stand, so a coach removing one name loses only that one, and a name typed
 * by hand stays a name. Older poll results carry no accounts: names only.
 */
function withPollAccounts(
  session: CycleSession,
  results: CycleRecord["pollResults"],
): CycleSession {
  const { expectedPeople: _old, ...rest } = session;
  // Every answer that day, so someone who picked the other time keeps their
  // account if a coach adds them to this one.
  const sameDay = (results ?? []).filter((r) => r.date === session.date && r.ids);
  if (sameDay.length === 0 || !session.attendees?.length) return rest;
  const byName = new Map<string, string>();
  for (const poll of sameDay) {
    poll.names.forEach((name, i) => {
      const id = poll.ids?.[i];
      if (id && !byName.has(name.trim())) byName.set(name.trim(), id);
    });
  }
  return {
    ...rest,
    expectedPeople: session.attendees.map((name) => {
      const id = byName.get(name.trim());
      return id ? { name, id } : { name };
    }),
  };
}

function notADraft(cycle: CycleRecord): string {
  return (
    `**${cycle.name}** is \`${cycle.status}\`, not a draft.` +
    (cycle.status === "polling"
      ? " Its poll is still open — close it from the card, or `/cycle close` to cancel it."
      : " `/cycle schedule` edits it; `/cycle close` finishes it.")
  );
}

export function pollDraftCard(cycle: CycleRecord, partsUp = 0): MessagePayload {
  const dates = cycle.pollDates ?? [];

  // Once the poll is up the dates are fixed — Discord won't edit a poll — so
  // the only thing left to offer is ending it early.
  if (cycle.status === "polling") {
    const closes = cycle.pollClosesAt
      ? `<t:${Math.floor(new Date(cycle.pollClosesAt).getTime() / 1000)}:R>`
      : "soon";
    return {
      content: [
        `🗳️ **${cycle.name} — poll is open**, closing ${closes}.`,
        cycle.focus ? `Focus: **${cycle.focus}**` : "⚠️ No focus picked yet.",
        "",
        "I'll bring the answers back here when it closes.",
      ].join("\n"),
      allowed_mentions: { parse: [] },
      components: [
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.BUTTON,
              style: ButtonStyle.SECONDARY,
              label: "Close the poll now",
              custom_id: cycleCustomId("close-poll", cycle.cycleId),
            },
          ],
        },
      ],
    };
  }
  return {
    content: [
      `🗳️ **${cycle.name} — availability poll, not posted yet**`,
      cycle.focus
        ? `Focus: **${cycle.focus}**` +
          (cycle.focusSuggested ? " _(suggested: next in the order. Change it below.)_" : "")
        : "⚠️ No focus picked yet.",
      "",
      `Asking about ${dates.length} option${dates.length === 1 ? "" : "s"}` +
        (splitPollDates(dates).length > 1
          ? `, across ${splitPollDates(dates).length} polls (Discord fits ${MAX_POLL_DATES} in one):`
          : ":"),
      ...(splitPollDates(dates).length > 1
        ? splitPollDates(dates).flatMap((part, i, all) => [
            `**Part ${i + 1} of ${all.length}:** ${formatCycleDate(splitPollOption(part[0] as string).date)} – ${formatCycleDate(splitPollOption(part.at(-1) as string).date)} (${part.length} option${part.length === 1 ? "" : "s"})` +
              (i === all.length - 1 ? ` · plus "${NONE_OF_THESE}"` : ""),
            ...part.map((d) => `• ${formatPollOption(d)}`),
          ])
        : dates.map((d) => `• ${formatPollOption(d)}`)),
      "",
      partsUp > 0
        ? `⚠️ Only ${partsUp} of ${splitPollDates(dates).length} parts went up. **Post the poll** posts the rest.`
        : "_A poll can't be edited once it's up, so change the dates and times now if you need to._",
    ].join("\n"),
    allowed_mentions: { parse: [] },
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.STRING_SELECT,
            custom_id: cycleCustomId("focus", cycle.cycleId),
            placeholder: cycle.focus ? `Focus: ${cycle.focus}` : "What does this cycle train?",
            min_values: 1,
            max_values: 1,
            options: CYCLE_FOCUSES.map((name) => ({
              label: name,
              value: name,
              ...(cycle.focus === name ? { default: true } : {}),
            })),
          },
        ],
      },
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.BUTTON,
            style: ButtonStyle.SUCCESS,
            label: "Post the poll",
            custom_id: cycleCustomId("post", cycle.cycleId),
          },
          {
            type: ComponentType.BUTTON,
            style: ButtonStyle.SECONDARY,
            label: "Edit dates",
            custom_id: cycleCustomId("dates", cycle.cycleId),
          },
        ],
      },
    ],
  };
}

export async function setCycleFocus(
  env: Env,
  cycleId: string,
  focus: string,
): Promise<CycleResult> {
  const cycle = await getCycle(env, cycleId);
  if (!cycle) return { ok: false, reason: "That cycle is no longer on file." };
  if (!isCycleFocus(focus)) return { ok: false, reason: `"${focus}" isn't one of the five.` };

  const { focusSuggested: _suggested, ...rest } = cycle;
  const updated: CycleRecord = { ...rest, focus };
  await putCycle(env, updated);
  return { ok: true, cycle: updated };
}

/** Replaces the poll's dates with whatever the coach typed, one per line. */
export async function setPollDates(
  env: Env,
  cycleId: string,
  text: string,
  today = new Date(),
): Promise<CycleResult> {
  const cycle = await getCycle(env, cycleId);
  if (!cycle) return { ok: false, reason: "That cycle is no longer on file." };
  if (cycle.status !== "draft") {
    return { ok: false, reason: "The poll is already up — dates can't change now." };
  }
  const posting = await pollPosting(env, cycleId);
  if (posting === "posting") {
    return { ok: false, reason: "The poll is being posted right now, so the dates can't change." };
  }
  if (posting > 0) {
    return {
      ok: false,
      reason: "Part of the poll is already up, so the dates can't change. Press **Post the poll** to post the rest.",
    };
  }

  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  // One option per line: a date, then its time if it isn't the usual. The
  // same day may come twice at different times; the very same option once.
  const dates: string[] = [];
  for (const line of lines) {
    const read = readPollLine(line, today);
    if ("error" in read) return { ok: false, reason: read.error };
    if (!dates.includes(read.option)) dates.push(read.option);
  }

  if (dates.length === 0) return { ok: false, reason: "A poll needs at least one date." };
  if (dates.length > MAX_POLL_TOTAL) {
    return {
      ok: false,
      reason: `Up to ${MAX_POLL_TOTAL} options: ${MAX_POLL_PARTS} polls of ${MAX_POLL_DATES}. You gave ${dates.length}.`,
    };
  }

  dates.sort();
  const updated: CycleRecord = { ...cycle, pollDates: dates };
  await putCycle(env, updated);
  return { ok: true, cycle: updated };
}

/** Each part as it went up, under its own key while the poll is being posted. */
interface PostedPart {
  messageId: string;
  channelId: string;
  dates: string[];
  postedAt: string;
}
const PART_PREFIX = "cycle:poll-part:";
const POSTING_PREFIX = "cycle:poll-posting:";
const partKey = (cycleId: string, i: number) => `${PART_PREFIX}${cycleId}:${i}`;

/** Parts already up for a cycle whose poll isn't fully posted yet, by position. */
export async function postedParts(env: Env, cycleId: string): Promise<(PostedPart | undefined)[]> {
  const out: (PostedPart | undefined)[] = [];
  for (let i = 0; i < MAX_POLL_PARTS; i++) {
    const part = await env.KV.get<PostedPart>(partKey(cycleId, i), "json");
    if (part) out[i] = part;
  }
  return out;
}


export function pollQuestion(cycle: CycleRecord, index: number, of: number): string {
  // Not "which Saturdays": coaches can offer any day.
  return `${cycle.name} — which dates are you free for this cycle?${of > 1 ? ` (${index + 1} of ${of})` : ""}`;
}

/**
 * [Post the poll] — the first thing trainees see.
 *
 * More than 9 dates go out as several polls, one after another, "None of
 * these" on the last only. Trainees must never see a part twice, and KV can't
 * promise that on its own (a read can be a minute old), so before posting a
 * part the bot looks in the channel for that part already up, and uses it if
 * it's there. Each part is saved under its own key as it goes; if one fails
 * part-way, pressing again posts only what's missing. Later parts close when
 * the first does.
 */
export async function postAvailabilityPoll(
  env: Env,
  cycleId: string,
): Promise<CycleResult> {
  const cycle = await getCycle(env, cycleId);
  if (!cycle) return { ok: false, reason: "That cycle is no longer on file." };
  if (cycle.status !== "draft") {
    return { ok: false, reason: `The poll for **${cycle.name}** is already up.` };
  }

  const dates = cycle.pollDates ?? [];
  if (dates.length === 0) return { ok: false, reason: "There are no dates to ask about." };
  const split = splitPollDates(dates);
  if (split.length > MAX_POLL_PARTS) {
    return { ok: false, reason: `Up to ${MAX_POLL_TOTAL} dates: ${MAX_POLL_PARTS} polls of ${MAX_POLL_DATES}.` };
  }

  // Keeps a second press, and a date edit, out while this one posts.
  const lockKey = `${POSTING_PREFIX}${cycleId}`;
  if (await env.KV.get(lockKey)) {
    return { ok: false, reason: "The poll is being posted right now. Give it a minute." };
  }
  await env.KV.put(lockKey, "1", { expirationTtl: 60 });

  try {
    const days = await getNumber(env, "poll_days");
    const channelId = await resolveChannelId(env, env.GUILD_DANCE_ID, env.CH_CLUB_ANNOUNCEMENTS);
    // What trainees can see is the truth: the bot's polls since this draft began.
    const since = cycle.createdAt ? new Date(cycle.createdAt) : new Date(Date.now() - 14 * 86_400_000);
    const visible = await botPollsSince(env, channelId, since);
    const saved = await postedParts(env, cycleId);

    const parts: PostedPart[] = [];
    for (let i = 0; i < split.length; i++) {
      const part = split[i] as string[];
      const question = pollQuestion(cycle, i, split.length);
      const kept = saved[i];
      if (kept && sameDates(kept.dates, part)) {
        parts.push(kept);
        continue;
      }
      const up = visible.find((m) => m.question === question);
      if (up && !sameDates(up.answers.slice(0, part.length), part.map(formatPollOption))) {
        // Up already, but asking about other dates (edited since): posting
        // another "1 of 2" would leave trainees two different ones to answer.
        return {
          ok: false,
          reason:
            `Part ${i + 1} is already up with different dates. Cancel this cycle with \`/cycle close\` ` +
            "(that ends the polls already up) and start it again.",
        };
      }
      if (up) {
        const found: PostedPart = { messageId: up.id, channelId, dates: part, postedAt: up.timestamp || new Date().toISOString() };
        await withRetry(() => env.KV.put(partKey(cycleId, i), JSON.stringify(found), { expirationTtl: CYCLE_TTL }));
        parts.push(found);
        continue;
      }

      // Re-read before each post: a cancel or a date change stops it here.
      const fresh = await getCycle(env, cycleId);
      if (!fresh || fresh.status !== "draft" || !sameDates(fresh.pollDates ?? [], dates)) {
        return {
          ok: false,
          reason: `The cycle changed while the poll was posting, so I stopped after ${parts.length} part(s).`,
        };
      }

      // Every part ends when the first does, however much later it went up.
      const firstAt = parts[0] ? new Date(parts[0].postedAt).getTime() : Date.now();
      const hoursLeft = days * 24 - (Date.now() - firstAt) / 3_600_000;
      const last = i === split.length - 1;
      const posted = await postToChannelByName(env, env.GUILD_DANCE_ID, env.CH_CLUB_ANNOUNCEMENTS, {
        poll: {
          question: { text: question },
          answers: [
            ...part.map((d) => ({ poll_media: { text: formatPollOption(d) } })),
            ...(last ? [{ poll_media: { text: NONE_OF_THESE } }] : []),
          ],
          duration: Math.max(1, Math.round(hoursLeft)),
          allow_multiselect: true,
        },
      });
      const record: PostedPart = { messageId: posted.id, channelId: posted.channelId, dates: part, postedAt: new Date().toISOString() };
      await withRetry(() => env.KV.put(partKey(cycleId, i), JSON.stringify(record), { expirationTtl: CYCLE_TTL }));
      parts.push(record);
    }

    const first = parts[0] as PostedPart;
    const closesAt = new Date(new Date(first.postedAt).getTime() + days * 86_400_000).toISOString();
    let cancelled = false;
    const updated = await withRetry(() =>
      patchCycle(env, cycleId, (fresh) => {
        // Cancelled while posting: leave it closed, and end what went up below.
        if (fresh.status !== "draft") {
          cancelled = fresh.status === "closed";
          return {};
        }
        return {
          status: "polling",
          pollMessageId: first.messageId,
          pollChannelId: first.channelId,
          // One poll is recorded the way older code did, which every reader still understands.
          ...(parts.length > 1
            ? { pollParts: parts.map(({ messageId, channelId, dates }) => ({ messageId, channelId, dates })) }
            : {}),
          pollClosesAt: closesAt,
        };
      }),
    );
    if (cancelled) {
      await expireAllPolls(env, { ...cycle, pollParts: parts });
      return { ok: false, reason: `**${cycle.name}** was cancelled while the poll was posting, so I ended it.` };
    }
    if (!updated || updated.status !== "polling") {
      return { ok: false, reason: `The poll for **${cycle.name}** is already up.` };
    }
    return { ok: true, cycle: updated };
  } finally {
    await env.KV.delete(lockKey);
  }
}

/** Whether a poll is being posted right now, or part of one is already up. */
export async function pollPosting(env: Env, cycleId: string): Promise<number | "posting"> {
  if (await env.KV.get(`${POSTING_PREFIX}${cycleId}`)) return "posting";
  return (await postedParts(env, cycleId)).filter(Boolean).length;
}

function sameDates(a: readonly string[], b: readonly string[] | undefined): boolean {
  return !!b && a.length === b.length && a.every((d, i) => d === b[i]);
}

// ------------------------------------------------------- scheduling by hand

/**
 * Writes the sessions, skipping the poll entirely.
 *
 * The doc's flow discovers dates by asking; this one records dates somebody
 * already settled. Both end in the same place — a cycle with a schedule — and
 * the manual path is the one that works when the asking happened in a channel
 * three weeks before any of this existed.
 */
export interface DeclaredDates {
  startsOn: string;
  endsOn: string;
}

export async function setSchedule(
  env: Env,
  cycleId: string | null,
  text: string,
  focus?: string,
  declared?: DeclaredDates,
): Promise<CycleResult> {
  const parsed = parseSessionLines(text);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };

  const span = sessionSpan(parsed.sessions);
  if (!span) return { ok: false, reason: "A schedule needs at least one session." };

  // A stated range that leaves practices outside it is almost always a typo,
  // and the alternative is a cycle whose own dates disown its sessions.
  let stated: DeclaredDates | undefined;
  if (declared) {
    const valid = validateCycleDates(declared.startsOn, declared.endsOn);
    if (!valid.ok) return { ok: false, reason: valid.reason };

    const outside = parsed.sessions.filter(
      (session) => session.date < valid.startsOn || session.date > valid.endsOn,
    );
    if (outside.length > 0) {
      return {
        ok: false,
        reason:
          `That range leaves ${outside.length} session(s) outside it — ` +
          `${outside.map((session) => formatCycleDate(session.date)).join(", ")}.`,
      };
    }
    stated = { startsOn: valid.startsOn, endsOn: valid.endsOn };
  }

  let existing = cycleId ? await getCycle(env, cycleId) : await currentCycle(env);

  // A finished cycle is a record of what happened. Editing it would reopen it,
  // which is never what a coach scheduling "the cycle" means.
  if (existing?.status === "closed") {
    if (cycleId) {
      return { ok: false, reason: `**${existing.name}** is closed. Its schedule can't be changed.` };
    }
    existing = null;
  }

  // Nothing to attach to: the schedule *is* the cycle. Its name and dates come
  // from the sessions, which is the only honest source when nobody declared
  // them separately.
  if (!existing) {
    const created: CycleRecord = {
      cycleId: datedCycleId(stated?.startsOn ?? span.startsOn),
      name: cycleName(stated?.startsOn ?? span.startsOn, stated?.endsOn ?? span.endsOn),
      startsOn: stated?.startsOn ?? span.startsOn,
      endsOn: stated?.endsOn ?? span.endsOn,
      ...(stated ? { datesDeclared: true } : {}),
      status: "active",
      sessions: parsed.sessions,
      ...(focus && isCycleFocus(focus) ? { focus } : {}),
      createdAt: new Date().toISOString(),
    };
    await putCycle(env, created);
    await setCurrentCycle(env, created.cycleId);
    // Scheduled straight away, without a poll: this is the next cycle.
    if (await getNextPlan(env)) await env.KV.delete(NEXT_KEY);
    return { ok: true, cycle: created };
  }

  // A cycle that hasn't started takes its dates from the schedule. One already
  // running keeps what was declared where that still describes the sessions,
  // and follows them where it doesn't — see cycleRangeFor.
  const starting = existing.status !== "active" && existing.status !== "closed";
  // A range stated now wins outright; otherwise the existing one is kept or
  // followed depending on whether anybody ever stated it.
  const range =
    stated ??
    (starting && !existing.datesDeclared
      ? span
      : cycleRangeFor(
          { startsOn: existing.startsOn, endsOn: existing.endsOn },
          span,
          existing.datesDeclared,
        ));

  // The form carries date, time, lead and who's coming. A session kept on the
  // same date keeps everything else it had: its place, and which reminders
  // went out — re-saving used to wipe both.
  const fresh = (await getCycle(env, existing.cycleId)) ?? existing;
  const kept = new Map((fresh.sessions ?? []).map((s) => [s.date, s]));
  const sessions = parsed.sessions.map((s) => {
    const old = kept.get(s.date);
    if (!old) return s;
    return {
      ...s,
      ...(old.booking ? { booking: old.booking } : {}),
      ...(old.remindedSessionAt ? { remindedSessionAt: old.remindedSessionAt } : {}),
      ...(old.remindedVideoAt ? { remindedVideoAt: old.remindedVideoAt } : {}),
    };
  }).map((s) => withPollAccounts(s, fresh.pollResults));

  const updated: CycleRecord = {
    ...fresh,
    sessions,
    status: "active",
    ...(focus && isCycleFocus(focus) ? { focus } : {}),
    ...(stated || existing.datesDeclared ? { datesDeclared: true } : {}),
    startsOn: range.startsOn,
    endsOn: range.endsOn,
    // Named for the months it covers, while it's still being set up. A cycle
    // already running keeps the name coaches and trainees have seen.
    ...(starting ? { name: cycleName(range.startsOn, range.endsOn) } : {}),
  };

  await putCycle(env, updated);
  await setCurrentCycle(env, updated.cycleId);
  return { ok: true, cycle: updated };
}

/** The schedule as a coach reads it back. */
export function scheduleSummary(cycle: CycleRecord): string {
  const sessions = cycle.sessions ?? [];
  if (sessions.length === 0) return "_No sessions yet._";

  // Falls back to the cycle's coach rather than showing nothing: an unmarked
  // session is led by whoever normally leads, and saying so is the point.
  const fallback = cycle.coachDiscordId ? `<@${cycle.coachDiscordId}>` : "";

  return sessions
    .map((s) => {
      const lead = s.lead || fallback;
      const who =
        s.attendees?.length
          ? ` · ${s.attendees.join(", ")}`
          : s.votes !== undefined
            ? ` · ${s.votes} expected`
            : "";
      return `• ${formatCycleDate(s.date)} · ${s.start}–${s.end}${lead ? ` · led by ${lead}` : ""}${who}`;
    })
    .join("\n");
}

/**
 * Drafts the next cycle's poll and returns the card to post.
 *
 * Shared by the planning reminder's button and `/cycle poll`, so the two can't drift
 * — the difference between them is only what made the coach reach for it, not
 * what happens next.
 */
export async function draftNextCyclePoll(
  env: Env,
  userId: string,
  cycleId?: string,
  declared?: DeclaredDates,
): Promise<{ ok: true; cycle: CycleRecord; card: MessagePayload } | { ok: false; reason: string }> {
  const begun = await beginNextCycle(env, cycleId, userId, declared);
  if (!begun.ok) return begun;
  return { ok: true, cycle: begun.cycle, card: pollDraftCard(begun.cycle) };
}

// ------------------------------------------------------------------ closing

/**
 * A cycle being set up — drafted, polling or scheduling — if there is one.
 * Read from every record, because only a running cycle is ever `cycle:current`.
 */
export async function cycleInSetup(env: Env): Promise<CycleRecord | null> {
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: RECORD_PREFIX, cursor });
    for (const key of page.keys) {
      const cycle = await env.KV.get<CycleRecord>(key.name, "json");
      if (cycle && cycle.status !== "active" && cycle.status !== "closed") return cycle;
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return null;
}

/**
 * Finds the cycle a bare `/cycle close` means.
 *
 * The current one if it's still going, otherwise any record that isn't closed —
 * which is how a cycle still being set up gets cancelled. Only `start` and
 * `schedule` set `cycle:current`, so a drafted or polling cycle is never it,
 * and looking only there left those with no way out.
 */
async function openCycle(env: Env): Promise<CycleRecord | null> {
  const current = await currentCycle(env);
  if (current && current.status !== "closed") return current;

  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: RECORD_PREFIX, cursor });
    for (const key of page.keys) {
      const cycle = await env.KV.get<CycleRecord>(key.name, "json");
      if (cycle && cycle.status !== "closed") return cycle;
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  return current;
}

/**
 * `/cycle close` — marks a cycle finished so the next one can start.
 *
 * Just the state change. Counting who completed is the close-out card's job
 * (closeoutFlow.ts), which calls this once everyone is counted; with that
 * switched off, or for a cycle still being set up, this is the whole close.
 */
export async function closeCycle(env: Env, cycleId?: string): Promise<CycleResult> {
  const cycle = cycleId ? await getCycle(env, cycleId) : await openCycle(env);
  if (!cycle) return { ok: false, reason: "No cycle on record to close." };
  if (cycle.status === "closed") {
    return {
      ok: false,
      reason: cycleId
        ? `**${cycle.name}** is already closed.`
        : `**${cycle.name}** is already closed, and nothing else is open.`,
    };
  }

  // A cycle cancelled mid-setup leaves a live poll behind otherwise.
  if (cycle.status === "polling") {
    const err = await expireAllPolls(env, cycle);
    if (err) console.error("couldn't expire the poll while closing", cycle.cycleId, err);
  } else if (cycle.status === "draft") {
    // A draft can have some parts up, from a post that stopped part-way.
    const up = (await postedParts(env, cycle.cycleId)).filter((p): p is PostedPart => !!p);
    if (up.length) {
      const err = await expireAllPolls(env, { ...cycle, pollParts: up });
      if (err) console.error("couldn't expire the poll while closing", cycle.cycleId, err);
    }
  }

  const updated: CycleRecord = { ...cycle, status: "closed", closedAt: new Date().toISOString() };
  await putCycle(env, updated);
  // cycle:current keeps pointing where it did on purpose: the last cycle that
  // actually ran is still the one everything is relative to until a new one
  // replaces it, and startCycle allows a new one once this is closed.
  return { ok: true, cycle: updated };
}

// ------------------------------------------------------- the poll, closing

/**
 * Reads a finished poll and lays the answers out for the coach.
 *
 * The voters are fetched per answer, not just the counts — a session needs the
 * list of people, and pre-filling attendance from it is the difference between
 * this saving work and merely reporting.
 */
export async function readPollResults(
  env: Env,
  cycle: CycleRecord,
): Promise<{ date: string; start?: string; end?: string; names: string[]; ids: string[]; unread?: boolean }[] | null> {
  const parts = pollPartsOf(cycle);
  if (parts.length === 0) return null;

  const out: { date: string; start?: string; end?: string; names: string[]; ids: string[]; unread?: boolean }[] = [];
  for (const part of parts) {
    const message = await getMessage(env, part.channelId, part.messageId);
    const answers = message.poll?.answers ?? [];

    // Answers were created in the order of the part's dates, with "None of
    // these" last, so position maps them back. Anything past the dates is that.
    for (const [i, answer] of answers.entries()) {
      const option = part.dates[i];
      if (!option) continue;
      const { date, start, end, timed } = splitPollOption(option);

      let names: string[] = [];
      let ids: string[] = [];
      let unread = false;
      try {
        // Twice: up to 45 reads in a row can meet Discord's rate limit.
        const users = await pollAnswerVoters(env, part.channelId, part.messageId, answer.answer_id).catch(
          async () => {
            await new Promise((r) => setTimeout(r, 1000));
            return pollAnswerVoters(env, part.channelId, part.messageId, answer.answer_id);
          },
        );
        names = users.map((u) => u.global_name ?? u.username ?? u.id);
        // Accounts too: attendance is per trainee, and names don't identify one.
        ids = users.map((u) => u.id);
      } catch (err) {
        // Said on the card, so "couldn't read" never looks like "nobody".
        console.error("couldn't read poll voters", answer.answer_id, err);
        unread = true;
      }
      out.push({ date, ...(timed ? { start, end } : {}), names, ids, ...(unread ? { unread } : {}) });
    }
  }
  return out;
}

type PollResult = NonNullable<CycleRecord["pollResults"]>[number];

/**
 * A schedule has one session a day. Where a day was offered at more than one
 * time, the time more people picked (the earlier on a tie).
 */
export function pickedPerDay(results: readonly PollResult[]): PollResult[] {
  const best = new Map<string, PollResult>();
  for (const r of results) {
    if (r.names.length === 0) continue;
    const held = best.get(r.date);
    if (!held || r.names.length > held.names.length) best.set(r.date, r);
  }
  return [...best.values()];
}

/** Days offered at more than one time, for the card to say which was taken. */
function splitDays(results: readonly PollResult[]): string[] {
  const seen = new Map<string, number>();
  for (const r of results) seen.set(r.date, (seen.get(r.date) ?? 0) + 1);
  return [...seen].filter(([, n]) => n > 1).map(([d]) => d);
}

/** The schedule lines a poll's answers imply, ready for the coach to edit. */
export function pollResultLines(results: readonly PollResult[], times: string): string {
  return pickedPerDay(results)
    .map((r) => `${r.date} ${r.start && r.end ? `${r.start}-${r.end}` : times}${r.names.length ? ` | ${r.names.join(", ")}` : ""}`)
    .join("\n");
}

const resultLabel = (r: PollResult) => formatPollOption(r.start && r.end ? pollOption(r.date, r.start, r.end) : r.date);

export function pollResultsCard(cycle: CycleRecord, results: readonly PollResult[]): MessagePayload {
  const answered = pickedPerDay(results);
  const timed = results.some((r) => r.start);
  const split = splitDays(results);
  return {
    content: [
      `🗳️ **${cycle.name} — the poll is closed.**`,
      cycle.focus ? `Focus: **${cycle.focus}**` : "⚠️ No focus picked yet.",
      "",
      ...results.map((r) =>
        r.unread
          ? `• ${resultLabel(r)} — ⚠️ couldn't read who picked this; check the poll`
          : `• ${resultLabel(r)} — **${r.names.length}**${r.names.length ? ` · ${r.names.join(", ")}` : ""}`,
      ),
      ...split.flatMap((d) => {
        const taken = answered.find((r) => r.date === d);
        if (!taken) return [];
        const tied = results.some((r) => r.date === d && r !== taken && r.names.length === taken.names.length);
        const unread = results.some((r) => r.date === d && r.unread);
        const why = unread
          ? "the busiest time that could be read — check the poll"
          : tied
            ? "the earlier of the times tied for most picks"
            : "which most people picked";
        return [
          `↳ ${formatCycleDate(d)} was offered at more than one time; the schedule takes **${taken.start}–${taken.end}**, ${why}. ` +
            "People who only picked the other time aren't on it — **Edit first** to add them.",
        ];
      }),
      "",
      answered.length > 0
        ? `**Start the cycle** takes these ${answered.length} date(s) at ${timed ? "the times above" : `${DEFAULT_SESSION_START}–${DEFAULT_SESSION_END}`} with those people. **Edit first** opens them so you can change times, drop dates or set who's leading.`
        : "⚠️ Nobody picked a date, so there's nothing to start from.",
    ].join("\n"),
    allowed_mentions: { parse: [] },
    components:
      answered.length === 0
        ? []
        : [
            {
              type: ComponentType.ACTION_ROW,
              components: [
                {
                  type: ComponentType.BUTTON,
                  style: ButtonStyle.SUCCESS,
                  label: "Start the cycle",
                  custom_id: cycleCustomId("start-from-poll", cycle.cycleId),
                },
                {
                  type: ComponentType.BUTTON,
                  style: ButtonStyle.SECONDARY,
                  label: "Edit first",
                  custom_id: cycleCustomId("confirm", cycle.cycleId),
                },
              ],
            },
          ],
  };
}

export interface PollCloseResult {
  skipped?: "flag_off";
  checked: number;
  reported: number;
}

/**
 * Daily: brings a finished poll's answers back to the coaches.
 *
 * Reports rather than acts — the dates it suggests are what people said they
 * could make, which is an input to the coach's decision and not the decision.
 */
export async function runPollClose(env: Env): Promise<PollCloseResult> {
  if (!(await isEnabled(env, "trainee_program"))) {
    return { skipped: "flag_off", checked: 0, reported: 0 };
  }

  const now = Date.now();
  let cursor: string | undefined;
  let checked = 0;
  let reported = 0;

  do {
    const page = await env.KV.list({ prefix: RECORD_PREFIX, cursor });
    for (const key of page.keys) {
      const cycle = await env.KV.get<CycleRecord>(key.name, "json");
      if (!cycle || cycle.status !== "polling" || !cycle.pollClosesAt) continue;
      checked++;
      if (new Date(cycle.pollClosesAt).getTime() > now) continue;

      const results = await readPollResults(env, cycle);
      if (!results) continue;

      // In parts when long: 45 dates with their names can pass Discord's 2000.
      for (const piece of splitPayload(pollResultsCard(cycle, results))) {
        await postToChannelByName(env, env.GUILD_DANCE_ID, env.CH_COACHES_CONFIRMATION, piece);
      }
      // Moved on before the card is answered, so a second day doesn't repost.
      await putCycle(env, { ...cycle, status: "scheduling", pollResults: results });
      reported++;
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  return { checked, reported };
}

/** [Close the poll now] — the "I've seen enough" path. */
export async function closePollEarly(env: Env, cycleId: string): Promise<CycleResult> {
  const cycle = await getCycle(env, cycleId);
  if (!cycle) return { ok: false, reason: "That cycle is no longer on file." };
  if (cycle.status !== "polling" || pollPartsOf(cycle).length === 0) {
    return { ok: false, reason: "There's no open poll on that cycle." };
  }

  // Every part must end. One Discord won't expire because it has already
  // ended is fine; anything else is said, naming the part, and nothing moves on.
  const parts = pollPartsOf(cycle);
  const stillOpen: number[] = [];
  let firstErr: unknown;
  for (const [i, part] of parts.entries()) {
    try {
      await expirePoll(env, part.channelId, part.messageId);
    } catch (err) {
      if (!(await pollEnded(env, part))) {
        stillOpen.push(i + 1);
        firstErr ??= err;
      }
    }
  }
  if (stillOpen.length) {
    const which = parts.length > 1 ? ` (part ${stillOpen.join(", ")} of ${parts.length})` : "";
    return {
      ok: false,
      reason: `Couldn't close the poll${which}: ${firstErr instanceof Error ? firstErr.message : String(firstErr)}`,
    };
  }

  // Backdated so the next sweep picks it up, rather than duplicating the
  // read-and-report logic here.
  const updated: CycleRecord = { ...cycle, pollClosesAt: new Date().toISOString() };
  await putCycle(env, updated);
  return { ok: true, cycle: updated };
}

/** The cycle with a poll up, whether or not it's the current one. */
async function pollingCycle(env: Env): Promise<CycleRecord | null> {
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: RECORD_PREFIX, cursor });
    for (const key of page.keys) {
      const cycle = await env.KV.get<CycleRecord>(key.name, "json");
      if (cycle?.status === "polling") return cycle;
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return null;
}

/**
 * Ends a poll and brings its answers back, in one step.
 *
 * Shared by the card's button and `/cycle poll-close`, so the two can't drift.
 * The command exists because the button is only reachable if you can still find
 * the card, and a week of channel traffic makes that a real if.
 */
export async function closePollAndReport(
  env: Env,
  cycleId?: string,
): Promise<{ ok: true; cycle: CycleRecord; card: MessagePayload } | { ok: false; reason: string }> {
  const target = cycleId ? await getCycle(env, cycleId) : await pollingCycle(env);
  if (!target) return { ok: false, reason: "No cycle has a poll open." };

  const closed = await closePollEarly(env, target.cycleId);
  if (!closed.ok) return closed;

  const results = (await readPollResults(env, closed.cycle)) ?? [];
  const updated: CycleRecord = { ...closed.cycle, status: "scheduling", pollResults: results };
  await putCycle(env, updated);

  return { ok: true, cycle: updated, card: pollResultsCard(updated, results) };
}

/**
 * [Start the cycle] — straight from the poll, no editing step.
 *
 * The card above it already showed every date and every name, so this is the
 * confirmation rather than a shortcut past one. Times fall back to the
 * standard slot; /cycle schedule changes them afterwards.
 */
export async function startFromPoll(env: Env, cycleId: string): Promise<CycleResult> {
  const cycle = await getCycle(env, cycleId);
  if (!cycle) return { ok: false, reason: "That cycle is no longer on file." };

  const results = cycle.pollResults ?? [];
  const lines = pollResultLines(
    results,
    `${DEFAULT_SESSION_START}-${DEFAULT_SESSION_END}`,
  );
  if (!lines) {
    return { ok: false, reason: "Nobody picked a date, so there is nothing to start from." };
  }

  // setSchedule pairs the names with the poll's accounts, in the same write.
  return setSchedule(env, cycleId, lines);
}
// ------------------------------------------------------- rank 9: the window

/**
 * The Thursday list, as a card.
 *
 * Shows the vote count and what each attendee would pay, because the cost is
 * the thing a coach weighs when choosing between a library room and a studio —
 * and "—" where nobody is expected, rather than a number derived from nothing.
 */
export function bookingWindowCard(
  cycle: CycleRecord,
  open: readonly CycleSession[],
  leadDays: number,
  now: Date,
): MessagePayload {
  const lines = open.map((s) => {
    const waited = daysWaiting(s, leadDays, now);
    const age = waited >= 1 ? ` · open ${waited}d` : "";
    const lead = s.lead ? ` · ${s.lead}` : "";
    return `• **${formatCycleDate(s.date)}** ${s.start}–${s.end}${lead} · ${s.votes ?? "—"} expected${age}`;
  });

  return {
    content: [
      `🏫 **${cycle.name} — ${open.length} session(s) can be booked now.**`,
      "",
      ...lines,
      "",
      "The library opens 30 days out, so these are live today. A session that",
      "passes its date unbooked is simply lost.",
    ].join("\n"),
    allowed_mentions: { parse: [] },
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.STRING_SELECT,
            custom_id: cycleCustomId("book", cycle.cycleId),
            placeholder: "Mark one booked…",
            min_values: 1,
            max_values: 1,
            options: open.slice(0, 25).map((s) => ({
              label: `${formatCycleDate(s.date)} · ${s.start}–${s.end}`,
              value: s.date,
            })),
          },
        ],
      },
    ],
  };
}

/** Records the room, on the session itself. */
export async function markBooked(
  env: Env,
  cycleId: string,
  date: string,
  userId: string,
  input: BookingInput,
): Promise<CycleResult> {
  const cycle = await getCycle(env, cycleId);
  if (!cycle) return { ok: false, reason: "That cycle is no longer on file." };
  if (cycle.status === "closed") return { ok: false, reason: `**${cycle.name}** is closed.` };

  const sessions = cycle.sessions ?? [];
  const target = sessions.find((s) => s.date === date);
  if (!target) return { ok: false, reason: `No session on ${formatCycleDate(date)}.` };

  const validated = validateBooking(input);
  if (!validated.ok) return { ok: false, reason: validated.reason };

  const booking: SessionBooking = {
    ...validated.booking,
    bookedBy: userId,
    bookedAt: new Date().toISOString(),
  };

  // Only this session's place, onto the record as it is now — not the whole
  // record as read, which could undo a schedule post a moment earlier.
  const updated = await patchCycle(env, cycleId, (fresh) => ({
    sessions: (fresh.sessions ?? []).map((s) => (s.date === date ? { ...s, booking } : s)),
  }));
  if (!updated) return { ok: false, reason: "That cycle is no longer on file." };
  return { ok: true, cycle: updated };
}

// ------------------------------------------- the schedule, for trainees

/** What a coach reads before the schedule goes out, and the digest it carries. */
export async function scheduleAnnouncement(
  env: Env,
  cycle: CycleRecord,
): Promise<{ text: string; digest: string; clubRoleId: string | null }> {
  const clubRoleId = await getSubunitRoleId(env, "clubs");
  const places = env.CH_SESSION_PLACES_ID || null;
  const text = scheduleAnnouncementText(cycle, clubRoleId, places);
  // The digest is of what the schedule *says*, not of its heading: "updated"
  // flips on the first post, and that alone isn't a change worth re-posting.
  const { schedulePostedAt: _posted, ...unposted } = cycle;
  const digest = textDigest(scheduleAnnouncementText(unposted, clubRoleId, places));
  return { text, digest, clubRoleId };
}

/**
 * The review card in #coaches-bot-confirmation: the exact message, and the
 * button that posts it. Nothing pings from here — mentions are off.
 */
export async function scheduleReviewCard(env: Env, cycle: CycleRecord): Promise<MessagePayload> {
  const { text, digest } = await scheduleAnnouncement(env, cycle);
  if (cycle.schedulePostedDigest === digest) {
    return {
      content: `📅 **${cycle.name}** — nothing has changed since the schedule last went to #${env.CH_CLUB_ANNOUNCEMENTS}, so there's nothing to post.`,
      allowed_mentions: { parse: [] },
    };
  }
  return {
    content: [
      `👀 **Before it goes to #${env.CH_CLUB_ANNOUNCEMENTS}** — this is exactly what trainees will see:`,
      "",
      text,
    ].join("\n"),
    allowed_mentions: { parse: [] },
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.BUTTON,
            style: ButtonStyle.SUCCESS,
            label: `Post to #${env.CH_CLUB_ANNOUNCEMENTS}`.slice(0, 80),
            custom_id: `${cycleCustomId("post-schedule", cycle.cycleId)}|${digest}`,
          },
        ],
      },
    ],
  };
}

export type PostScheduleResult =
  | { ok: true; cycle: CycleRecord; threadNote?: string }
  | { ok: false; reason: string; changed?: CycleRecord };

/**
 * [Post to #club-announcements]. Refused if the message has changed since the
 * coach read it — the caller shows them the new version instead.
 */
export async function postSchedule(
  env: Env,
  cycleId: string,
  digest: string,
): Promise<PostScheduleResult> {
  const cycle = await getCycle(env, cycleId);
  if (!cycle) return { ok: false, reason: "That cycle is no longer on file." };
  if (cycle.status === "closed") return { ok: false, reason: `**${cycle.name}** is closed.` };
  if ((cycle.sessions ?? []).length === 0) {
    return { ok: false, reason: `**${cycle.name}** has no sessions yet.` };
  }

  const { text, digest: now, clubRoleId } = await scheduleAnnouncement(env, cycle);
  if (cycle.schedulePostedDigest === digest) {
    return { ok: false, reason: "This version of the schedule has already gone out." };
  }
  if (now !== digest) {
    return {
      ok: false,
      reason: "The schedule changed since you read it. Here's the current one.",
      changed: cycle,
    };
  }

  // A double-click, or two coaches at once, would otherwise both pass the
  // check above. KV has no compare-and-set, so this narrows it rather than
  // closing it; the card also loses its button once posted.
  const lockKey = `cycle:posting:${cycleId}`;
  if ((await env.KV.get(lockKey)) === digest) {
    return { ok: false, reason: "This version of the schedule has already gone out." };
  }
  await env.KV.put(lockKey, digest, { expirationTtl: 120 });

  const quiet = await isEnabled(env, "quiet_pings");
  await postToChannelByName(env, env.GUILD_DANCE_ID, env.CH_CLUB_ANNOUNCEMENTS, {
    content: text,
    allowed_mentions: clubMentions(clubRoleId, quiet),
  });
  let updated =
    (await patchCycle(env, cycleId, () => ({
      schedulePostedAt: new Date().toISOString(),
      schedulePostedDigest: digest,
    }))) ?? cycle;

  // The thread comes with the first post. Best-effort: the schedule is out
  // either way, and a missing thread is worth a line, not a failure.
  let threadNote: string | undefined;
  if (!updated.placesThreadId && env.CH_SESSION_PLACES_ID) {
    try {
      const starter = await postMessage(env, env.CH_SESSION_PLACES_ID, {
        content: placesThreadStarter(updated),
        allowed_mentions: { parse: [] },
      });
      const threadId = await createThreadOnMessage(
        env,
        env.CH_SESSION_PLACES_ID,
        starter.id,
        placesThreadName(updated),
      );
      updated = (await patchCycle(env, cycleId, () => ({ placesThreadId: threadId }))) ?? updated;
      for (const session of (updated.sessions ?? []).filter((s) => s.booking)) {
        await postMessage(env, threadId, { content: placeNote(session), allowed_mentions: { parse: [] } });
      }
    } catch (err) {
      console.error("couldn't start the places thread", cycleId, err);
      threadNote = `I couldn't start the places thread in <#${env.CH_SESSION_PLACES_ID}>: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  return { ok: true, cycle: updated, ...(threadNote ? { threadNote } : {}) };
}

/**
 * After a place is set: a line in the cycle's thread, if it has one yet. The
 * coach just typed the place, so it goes straight out. Returns a note for the
 * coach when it couldn't.
 */
export async function notePlace(
  env: Env,
  cycle: CycleRecord,
  date: string,
  previous?: string,
): Promise<string | null> {
  const session = (cycle.sessions ?? []).find((s) => s.date === date);
  if (!session || !cycle.placesThreadId) return null;
  // Saved again unchanged (a cost corrected, say): nothing new for trainees.
  if (previous && previous === placeOf(session)) return null;
  try {
    await postMessage(env, cycle.placesThreadId, {
      content: placeNote(session, previous),
      allowed_mentions: { parse: [] },
    });
    return null;
  } catch (err) {
    console.error("couldn't note the place in the thread", cycle.cycleId, err);
    return "I couldn't add it to the places thread.";
  }
}

/** Sessions from today on — the ones a place can still matter for. */
export function upcomingSessions(cycle: CycleRecord, now = new Date()): CycleSession[] {
  const from = now.toISOString().slice(0, 10);
  return (cycle.sessions ?? [])
    .filter((s) => s.date >= from)
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** The last room booked, to prefill the next one. Venues repeat. */
export function lastBooking(cycle: CycleRecord): SessionBooking | null {
  const booked = (cycle.sessions ?? [])
    .filter((s) => s.booking)
    .sort((a, b) => (a.booking?.bookedAt ?? "").localeCompare(b.booking?.bookedAt ?? ""));
  return booked.at(-1)?.booking ?? null;
}

export interface BookingWindowResult {
  skipped?: "flag_off" | "no_cycle";
  open: number;
  posted: boolean;
}

/**
 * Posts the list of sessions whose window is open and which have no room yet.
 *
 * Quiet when there's nothing to say, and quiet again for booking_repost_days
 * after it has said it — the doc's "still unbooked after 3 days → repost",
 * expressed as a cooldown so a daily run doesn't nag daily.
 */
export async function runBookingWindow(env: Env): Promise<BookingWindowResult> {
  if (!(await isEnabled(env, "bookings"))) {
    return { skipped: "flag_off", open: 0, posted: false };
  }

  const cycle = await currentCycle(env);
  if (!cycle || cycle.status !== "active") {
    return { skipped: "no_cycle", open: 0, posted: false };
  }

  const [leadDays, repostDays] = await Promise.all([
    getNumber(env, "booking_lead_days"),
    getNumber(env, "booking_repost_days"),
  ]);
  const now = new Date();
  const open = bookableSessions(cycle.sessions ?? [], leadDays, now);
  if (open.length === 0) return { open: 0, posted: false };

  const since = cycle.bookingPostedAt
    ? (now.getTime() - new Date(cycle.bookingPostedAt).getTime()) / (24 * 60 * 60 * 1000)
    : Infinity;
  if (since < repostDays) return { open: open.length, posted: false };

  await postToChannelByName(
    env,
    env.GUILD_DANCE_ID,
    env.CH_COACHES_CONFIRMATION,
    bookingWindowCard(cycle, open, leadDays, now),
  );
  await putCycle(env, { ...cycle, bookingPostedAt: now.toISOString() });
  return { open: open.length, posted: true };
}

// ---------------------------------------------------- session reminders

export function sessionReminderCard(
  cycle: CycleRecord,
  session: CycleSession,
  clubRoleId: string | null = null,
  quiet = false,
): MessagePayload {
  const where = placeOf(session) || "place to be confirmed";
  const who = session.attendees?.length
    ? `**Expected:** ${session.attendees.join(", ")}`
    : "";
  const mention = clubMention(clubRoleId);

  return {
    content: [
      `📣 **Training in 2 days — ${formatCycleDate(session.date)}**${mention ? ` ${mention}` : ""}`,
      `${session.start}–${session.end} · ${where}`,
      session.lead ? `Led by ${session.lead}` : "",
      cycle.focus ? `Focus: **${cycle.focus}**` : "",
      who,
    ]
      .filter(Boolean)
      .join("\n"),
    allowed_mentions: clubMentions(clubRoleId, quiet),
  };
}

export function videoReminderCard(session: CycleSession, forms = false): MessagePayload {
  const to = session.lead ? `**${session.lead}**` : "the coach leading it";
  return {
    content: [
      `🎥 **Training is tomorrow — ${formatCycleDate(session.date)}.**`,
      "",
      `Send your videos to ${to} for feedback today, so they can watch them before the session.`,
      "",
      forms ? "Auditioning this cycle? Press **Submit my video** if yours is ready." : "Auditioning this cycle? `/clubs submit` if yours is ready.",
    ].join("\n"),
    ...(forms ? { components: clubsButtons("submit") } : {}),
    allowed_mentions: { parse: [] },
  };
}

export interface ReminderResult {
  skipped?: "flag_off" | "no_cycle";
  sessionReminders: number;
  videoReminders: number;
}

/**
 * Daily: the two nudges before a session.
 *
 * Into #club-announcements, where the rest of the cycle's news goes — a
 * reminder nobody sees is the same as no reminder, and #trainee-bot is where
 * trainees run commands rather than where they read. The two-day one pings
 * @Club; the video one doesn't, so it's one ping per session.
 */
export async function runSessionReminders(env: Env): Promise<ReminderResult> {
  if (!(await isEnabled(env, "trainee_program"))) {
    return { skipped: "flag_off", sessionReminders: 0, videoReminders: 0 };
  }

  const cycle = await currentCycle(env);
  if (!cycle || cycle.status !== "active") {
    return { skipped: "no_cycle", sessionReminders: 0, videoReminders: 0 };
  }

  const [sessionDays, videoDays] = await Promise.all([
    getNumber(env, "session_reminder_days"),
    getNumber(env, "video_reminder_days"),
  ]);
  const now = new Date();
  const stamp = now.toISOString();
  const [clubRoleId, quiet] = await Promise.all([
    getSubunitRoleId(env, "clubs"),
    isEnabled(env, "quiet_pings"),
  ]);

  let sessions = cycle.sessions ?? [];
  const stamped: { date: string; field: "remindedSessionAt" | "remindedVideoAt" }[] = [];
  let sessionReminders = 0;
  let videoReminders = 0;

  for (const session of dueReminders(sessions, "session", sessionDays, now)) {
    await postToChannelByName(
      env,
      env.GUILD_DANCE_ID,
      env.CH_CLUB_ANNOUNCEMENTS,
      sessionReminderCard(cycle, session, clubRoleId, quiet),
    );
    sessions = sessions.map((s) =>
      s.date === session.date ? { ...s, remindedSessionAt: stamp } : s,
    );
    stamped.push({ date: session.date, field: "remindedSessionAt" });
    sessionReminders++;
  }

  for (const session of dueReminders(sessions, "video", videoDays, now)) {
    await postToChannelByName(
      env,
      env.GUILD_DANCE_ID,
      env.CH_CLUB_ANNOUNCEMENTS,
      videoReminderCard(session, await isEnabled(env, "clubs_forms")),
    );
    sessions = sessions.map((s) =>
      s.date === session.date ? { ...s, remindedVideoAt: stamp } : s,
    );
    stamped.push({ date: session.date, field: "remindedVideoAt" });
    videoReminders++;
  }

  // Only the stamps, onto the record as it is now: a place a coach set while
  // this ran stays set.
  if (stamped.length > 0) {
    await patchCycle(env, cycle.cycleId, (fresh) => ({
      sessions: (fresh.sessions ?? []).map((s) => {
        const marks = stamped.filter((m) => m.date === s.date);
        return marks.reduce((acc, m) => ({ ...acc, [m.field]: stamp }), s);
      }),
    }));
  }
  return { sessionReminders, videoReminders };
}

// ------------------------------------------------- rank 12: auditions open

export function auditionsOpenCard(
  cycle: CycleRecord,
  window: { opensOn: string; closesOn: string },
  traineeChannel: string,
  forms = false,
): MessagePayload {
  const closes = Math.floor(new Date(`${window.closesOn}T23:59:00Z`).getTime() / 1000);
  return {
    content: [
      `🎤 **Auditions are open for ${cycle.name}.**`,
      "",
      "Auditioning for Hearts or Spades? Put a song forward and a coach will",
      `approve it or suggest another. Proposals close <t:${closes}:D> (<t:${closes}:R>).`,
      "",
      forms ? "Press **Propose my audition** below." : `\`/clubs propose\` in #${traineeChannel}`,
    ].join("\n"),
    ...(forms ? { components: clubsButtons("propose") } : {}),
    allowed_mentions: { parse: [] },
  };
}

export interface AuditionsOpenResult {
  skipped?: "flag_off" | "no_cycle";
  announced: boolean;
}

/**
 * Daily: announces the audition window the day it opens.
 *
 * Announces only. Nothing here stops a proposal outside the window — that's a
 * separate decision about whether the window is a rule or a guide, and saying
 * it's open is useful either way.
 */
export async function runAuditionsOpen(env: Env): Promise<AuditionsOpenResult> {
  if (!(await isEnabled(env, "auditions"))) {
    return { skipped: "flag_off", announced: false };
  }

  const cycle = await currentCycle(env);
  if (!cycle || cycle.status !== "active" || cycle.auditionsAnnouncedAt) {
    return { skipped: cycle ? undefined : "no_cycle", announced: false };
  }

  const [openDays, closeDays] = await Promise.all([
    getNumber(env, "audition_open_days"),
    getNumber(env, "audition_close_days"),
  ]);
  const window = auditionWindow(cycle, openDays, closeDays);
  if (!window) return { announced: false };

  const today = new Date().toISOString().slice(0, 10);
  // On or after the open date, so a cycle created inside its own window still
  // gets announced rather than missing it by having been set up late.
  if (today < window.opensOn || today > window.closesOn) return { announced: false };

  await postToChannelByName(
    env,
    env.GUILD_DANCE_ID,
    env.CH_CLUB_ANNOUNCEMENTS,
    auditionsOpenCard(cycle, window, env.CH_TRAINEE_BOT, await isEnabled(env, "clubs_forms")),
  );
  await putCycle(env, { ...cycle, auditionsAnnouncedAt: new Date().toISOString() });
  return { announced: true };
}
