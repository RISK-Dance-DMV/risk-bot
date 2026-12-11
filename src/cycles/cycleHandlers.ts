/**
 * `/cycle` (design doc rank 7).
 *
 * `next` sets the next cycle's dates, `poll` asks the trainees, `schedule`
 * records what was decided, `close` finishes one, and `start` records a cycle
 * that was set up outside the bot.
 */
import { getCoachRoleId, getDirectorIds, isCoach } from "../config/directors";
import { isEnabled } from "../config/flags";
import { getNumber } from "../config/settings";
import { ephemeral, json, modalValue } from "../discord/respond";
import { splitPayload } from "../discord/split";
import {
  editMessage,
  editOriginalResponse,
  followUp,
  postToChannelByName,
  resolveChannelId,
} from "../discord/rest";
import {
  ButtonStyle,
  ComponentType,
  InteractionResponseType,
  MessageFlags,
  MODAL_TEXT_LIMIT,
  TextInputStyle,
  type Interaction,
  type MessagePayload,
} from "../discord/types";
import type { Env } from "../env";
import { bookableSessions, costEstimate, formatMoney } from "./booking";
import { placeOf } from "./announce";
import { parseTickExtra } from "./attendance";
import { confirmAttendance, setTicks } from "./attendanceFlow";
import { parseCloseoutExtra } from "./closeout";
import { closeoutOn, finishCloseout, postCloseout, setCloseoutTicks } from "./closeoutFlow";
import {
  DEFAULT_SESSION_END,
  DEFAULT_SESSION_START,
  formatCycleDate,
  type CycleRecord,
} from "./cycle";
import {
  askAfterClose,
  closeCycle,
  cycleInSetup,
  getNextPlan,
  listOpenCycles,
  notePlace,
  postSchedule,
  scheduleReviewCard,
  upcomingSessions,
  nextDatesGuess,
  nextPlanCard,
  setNextPlan,
  bookingWindowCard,
  closePollAndReport,
  lastBooking,
  markBooked,
  currentCycle,
  draftNextCyclePoll,
  cycleCustomId,
  getCycle,
  parseCycleCustomId,
  PLAN_ID,
  pollDraftCard,
  pollPosting,
  pollResultLines,
  postAvailabilityPoll,
  startFromPoll,
  scheduleSummary,
  setCycleFocus,
  setPollDates,
  setSchedule,
  startCycle,
  type CycleAction,
} from "./cycleFlow";

function option(interaction: Interaction, sub: string, name: string): string {
  const subcommand = (interaction.data?.options ?? []).find(
    (o) => (o as { name?: string }).name === sub,
  ) as { options?: { name?: string; value?: unknown }[] } | undefined;
  const found = (subcommand?.options ?? []).find((o) => o.name === name);
  return found?.value === undefined ? "" : String(found.value);
}

function subcommandName(interaction: Interaction): string {
  return ((interaction.data?.options ?? [])[0] as { name?: string } | undefined)?.name ?? "";
}

/** The optional cycle range on /cycle poll and /cycle schedule. */
function declaredDates(interaction: Interaction, sub: string) {
  const startsOn = option(interaction, sub, "starts");
  const endsOn = option(interaction, sub, "ends");
  return startsOn && endsOn ? { startsOn, endsOn } : undefined;
}

function callerId(interaction: Interaction): string | undefined {
  return interaction.member?.user?.id ?? interaction.user?.id;
}

export async function handleCycleCommand(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
): Promise<Response> {
  if (!(await isEnabled(env, "trainee_program"))) {
    return json(ephemeral("The trainee program is switched off."));
  }

  const userId = callerId(interaction);
  if (!userId) return json(ephemeral("Couldn't tell who ran that."));

  const [coachRoleId, directorIds] = await Promise.all([
    getCoachRoleId(env),
    getDirectorIds(env),
  ]);
  if (!isCoach(interaction.member?.roles, coachRoleId, directorIds, userId)) {
    return json(ephemeral("Cycles are set up by coaches and directors."));
  }

  let allowed: string;
  try {
    allowed = await resolveChannelId(env, env.GUILD_DANCE_ID, env.CH_COACHES_CONFIRMATION);
  } catch (err) {
    return json(
      ephemeral(
        `Couldn't find #${env.CH_COACHES_CONFIRMATION}: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }
  if (interaction.channel_id !== allowed) {
    return json(ephemeral(`Use this in #${env.CH_COACHES_CONFIRMATION}.`));
  }

  // A modal has to be the immediate response, before any deferring.
  if (subcommandName(interaction) === "schedule") {
    // The running cycle, else the one being set up, else a new one. Never a
    // closed one: scheduling that used to reopen it.
    const current = await currentCycle(env);
    if (current && current.status !== "closed") return json(scheduleModal(current));
    const setup = await cycleInSetup(env);
    if (setup) return json(scheduleModal(setup));
    const plan = await getNextPlan(env);
    return json(scheduleModal(null, undefined, plan ?? undefined));
  }

  ctx.waitUntil(
    (async () => {
      let payload: MessagePayload;
      try {
        payload = await runSubcommand(env, interaction, subcommandName(interaction), userId);
      } catch (err) {
        payload = {
          content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      await editOriginalResponse(env, interaction.application_id, interaction.token, payload);
    })(),
  );

  return json({
    type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: MessageFlags.EPHEMERAL },
  });
}

async function runSubcommand(
  env: Env,
  interaction: Interaction,
  sub: string,
  userId: string,
): Promise<MessagePayload> {
  if (sub === "start") {
    const result = await startCycle(env, userId, {
      startsOn: option(interaction, "start", "starts"),
      endsOn: option(interaction, "start", "ends"),
      focus: option(interaction, "start", "focus") || undefined,
      coachDiscordId: option(interaction, "start", "coach") || undefined,
      choreo: option(interaction, "start", "choreo") || undefined,
    });
    if (!result.ok) return { content: `❌ ${result.reason}` };

    const { cycle } = result;
    return {
      content:
        `📅 **${cycle.name}** is on record — ${formatCycleDate(cycle.startsOn)} to ${formatCycleDate(cycle.endsOn)}.\n` +
        (cycle.focus ? `Focus: **${cycle.focus}**.\n` : "") +
        "When it closes I'll ask when the next one runs, or set that now with `/cycle next`.",
    };
  }

  if (sub === "booked") {
    const cycle = await currentCycle(env);
    if (!cycle) return { content: "\u274c No cycle on record." };

    const leadDays = await getNumber(env, "booking_lead_days");
    const now = new Date();
    const open = bookableSessions(cycle.sessions ?? [], leadDays, now);
    if (open.length === 0) {
      return {
        content:
          "Nothing to book \u2014 every session inside the 30-day window already has a room, " +
          "or none has crossed it yet.",
      };
    }

    await postToChannelByName(
      env,
      env.GUILD_DANCE_ID,
      env.CH_COACHES_CONFIRMATION,
      bookingWindowCard(cycle, open, leadDays, now),
    );
    return { content: `${open.length} session(s) below.` };
  }

  if (sub === "poll-close") {
    const result = await closePollAndReport(env);
    if (!result.ok) return { content: "❌ " + result.reason };
    // In parts when long: 27 dates with their names can pass Discord's 2000.
    for (const piece of splitPayload(result.card)) {
      await postToChannelByName(env, env.GUILD_DANCE_ID, env.CH_COACHES_CONFIRMATION, piece);
    }
    return { content: "Poll closed — the answers are below." };
  }

  if (sub === "close") {
    const open = await listOpenCycles(env);
    if (open.length === 0) return { content: "❌ No cycle is open." };
    // More than one open — usually the next cycle set up before the last one
    // closed. Guessing which was meant is how the wrong one got closed.
    if (open.length > 1) {
      return {
        content: "More than one cycle is open. Which one should I close?",
        components: [
          {
            type: ComponentType.ACTION_ROW,
            components: open.slice(0, 5).map((c) => ({
              type: ComponentType.BUTTON,
              style: ButtonStyle.DANGER,
              label: `${c.name} (${c.status})`.slice(0, 80),
              custom_id: cycleCustomId("close", c.cycleId),
            })),
          },
        ],
      };
    }
    return closeReply(env, (open[0] as CycleRecord).cycleId);
  }

  if (sub === "place") {
    const cycle = await currentCycle(env);
    if (!cycle || cycle.status !== "active") return { content: "❌ No cycle is running." };
    const upcoming = upcomingSessions(cycle);
    if (upcoming.length === 0) return { content: `❌ **${cycle.name}** has no sessions still to come.` };
    return {
      content: `**${cycle.name}** — pick a session to set or change its place.`,
      components: [
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.STRING_SELECT,
              custom_id: cycleCustomId("book", cycle.cycleId),
              placeholder: "Pick a session…",
              min_values: 1,
              max_values: 1,
              options: upcoming.slice(0, 25).map((s) => ({
                label: `${formatCycleDate(s.date)} · ${s.start}–${s.end}`.slice(0, 100),
                description: (placeOf(s) || "No place yet").slice(0, 100),
                value: s.date,
              })),
            },
          ],
        },
      ],
    };
  }

  if (sub === "next") {
    return saveNextPlan(
      env,
      userId,
      option(interaction, "next", "starts"),
      option(interaction, "next", "ends"),
    );
  }

  if (sub === "poll") {
    const drafted = await draftNextCyclePoll(env, userId, undefined, declaredDates(interaction, "poll"));
    if (!drafted.ok) return { content: `❌ ${drafted.reason}` };
    await postToChannelByName(
      env,
      env.GUILD_DANCE_ID,
      env.CH_COACHES_CONFIRMATION,
      drafted.card,
    );
    return {
      content:
        `Drafted the poll for **${drafted.cycle.name}** below. Nothing has gone to the ` +
        "trainees yet — tweak the dates and focus first, then post it.",
    };
  }

  return { content: "Unhandled subcommand." };
}

/** Closes one cycle and says what comes next. Shared by the command and its buttons. */
async function closeReply(env: Env, cycleId: string): Promise<MessagePayload> {
  // A running cycle closes through its card, where coaches say who completed.
  // One still being set up has nobody to count, and just closes.
  if (await closeoutOn(env)) {
    const cycle = await getCycle(env, cycleId);
    if (cycle?.status === "active") {
      try {
        const posted = await postCloseout(env, cycleId);
        if (!posted.ok) return { content: `❌ ${posted.reason}` };
      } catch (err) {
        console.error("couldn't post the close-out card", cycleId, err);
        return { content: `❌ I couldn't post the close-out card in #${env.CH_COACHES_CONFIRMATION}. Try again in a minute.` };
      }
      return {
        content:
          `🏁 The close-out card for **${cycle.name}** is in #${env.CH_COACHES_CONFIRMATION}. ` +
          "Tick who completed and who is excused, then press **Close cycle**. Nothing is closed until then.",
      };
    }
  }
  const result = await closeCycle(env, cycleId);
  if (!result.ok) return { content: `❌ ${result.reason}` };

  const { cycle } = result;
  const next = await askAfterClose(env, cycle);
  return {
    content: [
      `🔒 **${cycle.name}** closed — ${formatCycleDate(cycle.startsOn)} to ${formatCycleDate(cycle.endsOn)}` +
        (cycle.focus ? `, ${cycle.focus}` : "") +
        `, ${cycle.sessions?.length ?? 0} session(s).`,
      "",
      next,
      "",
      cycle.sessions?.length
        ? "_Nothing was counted on the trainee list. Use `/coach edit` to change anyone's counts._"
        : "_Nothing was counted: it never ran._",
    ].join("\n"),
  };
}

/** The schedule announcement, for a coach to read before it goes out. */
async function postReview(env: Env, cycle: CycleRecord): Promise<string> {
  try {
    await postToChannelByName(
      env,
      env.GUILD_DANCE_ID,
      env.CH_COACHES_CONFIRMATION,
      await scheduleReviewCard(env, cycle),
    );
    return `_Nothing has gone to trainees. The announcement is below for you to check and post._`;
  } catch (err) {
    console.error("couldn't post the schedule for review", cycle.cycleId, err);
    return (
      `⚠️ The schedule is saved, but I couldn't post the announcement for review in ` +
      `#${env.CH_COACHES_CONFIRMATION}. Nothing has gone to trainees.`
    );
  }
}

/** `/cycle next` and the "Set the dates" form both land here. */
async function saveNextPlan(
  env: Env,
  userId: string,
  startsOn: string,
  endsOn: string,
): Promise<MessagePayload> {
  const result = await setNextPlan(env, userId, startsOn, endsOn);
  if (!result.ok) return { content: `❌ ${result.reason}` };
  const card = nextPlanCard(result.plan, await getNumber(env, "cycle_prompt_days"));
  // Posted where every coach sees it, not just the one who typed it. The dates
  // are saved either way, so a failed post mustn't read as a failed save.
  try {
    await postToChannelByName(env, env.GUILD_DANCE_ID, env.CH_COACHES_CONFIRMATION, card);
  } catch (err) {
    console.error("couldn't post the next cycle's dates", err);
    return { ...card, content: `${card.content}\n\n_Saved, but I couldn't post this in the channel._` };
  }
  return { content: "Saved — posted below." };
}

// ------------------------------------------------------------ card buttons

const DATES_INPUT = "dates";

/**
 * A `cyc|…` button, select or form, routed with everything its id carries.
 * One function for both kinds, so the fourth field — a form's session date —
 * can't be dropped for one of them again. Null when it isn't a cycle id.
 */
export function routeCycleInteraction(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
): Promise<Response> | null {
  const parsed = parseCycleCustomId(interaction.data?.custom_id ?? "");
  if (!parsed) return null;
  return handleCycleComponent(env, interaction, ctx, parsed.action, parsed.cycleId, parsed.extra);
}

export async function handleCycleComponent(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  action: CycleAction,
  cycleId: string,
  extra?: string,
): Promise<Response> {
  if (!(await isEnabled(env, "trainee_program"))) {
    return json(ephemeral("The trainee program is switched off."));
  }

  const userId = callerId(interaction);
  if (!userId) return json(ephemeral("Couldn't tell who clicked that."));

  const [coachRoleId, directorIds] = await Promise.all([
    getCoachRoleId(env),
    getDirectorIds(env),
  ]);
  if (!isCoach(interaction.member?.roles, coachRoleId, directorIds, userId)) {
    return json(ephemeral("Cycles are set up by coaches and directors."));
  }

  // The checklist answers by redrawing itself, inside Discord's 3 seconds:
  // a tick is a KV read and write, and the coach sees the count change.
  if (action === "att" || action === "att-ok") {
    if (!(await isEnabled(env, "attendance"))) {
      return json(ephemeral("Attendance is switched off."));
    }
    const result =
      action === "att"
        ? await (async () => {
            const parsed = parseTickExtra(extra ?? "");
            if (!parsed) return { ok: false as const, reason: "That checklist is out of date." };
            return setTicks(
              env,
              cycleId,
              parsed.date,
              parsed.chunk,
              interaction.data?.values ?? [],
              userId,
              shownOptions(interaction),
            );
          })()
        : await confirmAttendance(env, cycleId, extra ?? "", userId);
    if (result.ok) {
      return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: result.card });
    }
    // Redrawn from what's stored, so the select doesn't keep showing a choice
    // that wasn't saved.
    if (result.card) return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: result.card });
    return json(ephemeral(`❌ ${result.reason}`));
  }

  // The close-out card answers the same way: redrawn on every tick.
  if (action === "co" || action === "co-ok") {
    if (!(await closeoutOn(env))) return json(ephemeral("Closing with a card is switched off."));
    // Closing counts every trainee, which can outrun Discord's 3 seconds: the
    // card is held, and redrawn when it's done.
    if (action === "co-ok") {
      ctx.waitUntil(
        (async () => {
          try {
            const done = await finishCloseout(env, cycleId, extra ?? "", userId);
            if (done.ok || done.card) {
              await editOriginalResponse(env, interaction.application_id, interaction.token, done.ok ? done.card : (done.card as MessagePayload));
            }
            if (!done.ok) {
              await followUp(env, interaction.application_id, interaction.token, {
                content: `❌ ${done.reason}`,
                flags: MessageFlags.EPHEMERAL,
              } as MessagePayload);
            }
          } catch (err) {
            console.error("close-out failed", cycleId, err);
            await followUp(env, interaction.application_id, interaction.token, {
              content: "❌ That didn't go through. Press **Close cycle** again — nobody is counted twice.",
              flags: MessageFlags.EPHEMERAL,
            } as MessagePayload).catch(() => undefined);
          }
        })(),
      );
      return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
    }
    const result =
      action === "co"
        ? await (async () => {
            const parsed = parseCloseoutExtra(extra ?? "");
            if (!parsed) return { ok: false as const, reason: "That card is out of date." };
            return setCloseoutTicks(
              env,
              cycleId,
              parsed.list,
              parsed.chunk,
              interaction.data?.values ?? [],
              userId,
              shownOptions(interaction),
            );
          })()
        : null;
    if (!result) return json(ephemeral("Unhandled."));
    if (result.ok) return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: result.card });
    if (result.card) return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: result.card });
    return json(ephemeral(`❌ ${result.reason}`));
  }

  // The date comes from the select, and has to survive into the modal — a
  // modal submit carries no memory of the component that opened it.
  if (action === "book") {
    const cycle = await getCycle(env, cycleId);
    if (!cycle) return json(ephemeral("That cycle is no longer on file."));
    const date = (interaction.data?.values ?? [])[0] ?? "";
    if (!date) return json(ephemeral("Pick a session."));
    return json(bookingModal(cycle, date));
  }

  // Modals have to be the immediate response; they can't follow a defer.
  if (action === "next-dates") return json(nextDatesModal(await nextDatesGuess(env)));

  if (action === "dates" || action === "confirm") {
    const cycle = await getCycle(env, cycleId);
    if (!cycle) return json(ephemeral("That cycle is no longer on file."));
    if (action === "dates") return json(datesModal(cycle));

    const results = cycle.pollResults ?? [];
    if (results.every((r) => r.names.length === 0)) {
      return json(ephemeral("Nobody picked a date, so there's nothing to start from."));
    }
    const lines = pollResultLines(results, `${DEFAULT_SESSION_START}-${DEFAULT_SESSION_END}`);
    // Discord refuses a form whose text is past its limit; cutting names off
    // would quietly drop people, so say so instead.
    if (lines.length > MODAL_TEXT_LIMIT) {
      return json(
        ephemeral(
          "There are too many dates and names to fit in the edit form. Press **Start the cycle** " +
            "to take them as they are; times and leads can be changed afterwards.",
        ),
      );
    }
    return json(scheduleModal(cycle, lines));
  }

  const note =
    modalValue(interaction, DATES_INPUT) || modalValue(interaction, SESSIONS_INPUT);

  ctx.waitUntil(
    (async () => {
      let payload: MessagePayload;
      try {
        payload = await runCycleComponent(env, action, cycleId, userId, note, interaction, extra);
      } catch (err) {
        payload = {
          content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      await editOriginalResponse(env, interaction.application_id, interaction.token, payload);
    })(),
  );

  return json({
    type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: MessageFlags.EPHEMERAL },
  });
}

/**
 * One date per line, ISO. Plain text rather than nine selects because a coach
 * adding a Wednesday needs to type it anyway, and a list you can paste beats a
 * list you have to click.
 */
function datesModal(cycle: CycleRecord): unknown {
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: cycleCustomId("dates-save", cycle.cycleId),
      title: `${cycle.name} — poll dates`,
      components: [
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.TEXT_INPUT,
              custom_id: DATES_INPUT,
              style: TextInputStyle.PARAGRAPH,
              label: "One per line: date, then time if not usual",
              placeholder: "Jan 9\nJan 16 1pm-3pm\nJan 16 13:00-15:00",
              max_length: MODAL_TEXT_LIMIT,
              required: true,
              value: (cycle.pollDates ?? []).join("\n"),
            },
          ],
        },
      ],
    },
  };
}

/**
 * Who the select that was just changed offered, as the coach saw it: read off
 * the message, because the trainee list may have changed since it was drawn.
 */
function shownOptions(interaction: Interaction): string[] | undefined {
  const id = interaction.data?.custom_id;
  const rows = ((interaction as { message?: { components?: unknown[] } }).message?.components ?? []) as {
    components?: { custom_id?: string; options?: { value?: string }[] }[];
  }[];
  for (const row of rows) {
    for (const c of row.components ?? []) {
      if (c.custom_id === id && c.options) {
        return c.options.map((o) => o.value ?? "").filter(Boolean);
      }
    }
  }
  return undefined;
}

/** Prefilled with the guess, or with the dates already set. */
function nextDatesModal(guess: { startsOn: string; endsOn: string }): unknown {
  const field = (id: string, label: string, value: string) => ({
    type: ComponentType.ACTION_ROW,
    components: [
      {
        type: ComponentType.TEXT_INPUT,
        custom_id: id,
        style: TextInputStyle.SHORT,
        label,
        value,
        placeholder: "Jan 16, or 2027-01-16",
        min_length: 10,
        max_length: 10,
        required: true,
      },
    ],
  });
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: cycleCustomId("next-save", PLAN_ID),
      title: "Next cycle — dates",
      components: [
        field(STARTS_INPUT, "First day (YYYY-MM-DD)", guess.startsOn),
        field(ENDS_INPUT, "Last day (YYYY-MM-DD)", guess.endsOn),
      ],
    },
  };
}

/** Stands in for a cycle id when the schedule is about to create one. */
const NEW_CYCLE = "new";

const SESSIONS_INPUT = "sessions";
const STARTS_INPUT = "starts";
const ENDS_INPUT = "ends";

/**
 * One session per line. A textarea rather than a date picker per session,
 * because seven sessions is seven pickers and one paste.
 */
function scheduleModal(
  cycle: CycleRecord | null,
  prefill?: string,
  plan?: { startsOn: string; endsOn: string },
): unknown {
  const existing = prefill ?? (cycle?.sessions ?? [])
    .map((s) => {
      const tail = s.attendees?.length
        ? ` | ${s.attendees.join(", ")}`
        : s.votes !== undefined
          ? ` | ${s.votes}`
          : "";
      return `${s.date} ${s.start}-${s.end}${s.lead ? ` ${s.lead}` : ""}${tail}`;
    })
    .join("\n");

  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: cycleCustomId("manual-save", cycle?.cycleId ?? NEW_CYCLE),
      title: `${cycle?.name ?? "New cycle"} — sessions`.slice(0, 45),
      components: [
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.TEXT_INPUT,
              custom_id: SESSIONS_INPUT,
              style: TextInputStyle.PARAGRAPH,
              label: "date times lead | who's coming",
              placeholder:
                "2026-09-06 11:00-13:00 Ashna | Mimi, Tay\n2026-09-12 11:00-13:00 Alina | 9",
              max_length: MODAL_TEXT_LIMIT,
              required: true,
              value: existing,
            },
          ],
        },
        // Separate from the sessions because they answer a different question:
        // when the cycle runs, which is usually wider than when it practises.
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.TEXT_INPUT,
              custom_id: STARTS_INPUT,
              style: TextInputStyle.SHORT,
              label: "Cycle starts (blank = first session)",
              value: cycle?.datesDeclared ? cycle.startsOn : (plan?.startsOn ?? ""),
              placeholder: "2026-08-29",
              required: false,
            },
          ],
        },
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.TEXT_INPUT,
              custom_id: ENDS_INPUT,
              style: TextInputStyle.SHORT,
              label: "Cycle ends (blank = last session)",
              value: cycle?.datesDeclared ? cycle.endsOn : (plan?.endsOn ?? ""),
              placeholder: "2026-10-11",
              required: false,
            },
          ],
        },
      ],
    },
  };
}

const BOOK_INPUTS = {
  venue: "venue",
  room: "room",
  type: "venue_type",
  cost: "cost",
} as const;

/**
 * Venue and room prefill from the last booking, per the doc: RISK books the
 * same handful of rooms, and retyping "DL Studio 2" eight times a cycle is
 * eight chances to type it differently.
 */
function bookingModal(cycle: CycleRecord, date: string): unknown {
  // Changing a place starts from that place; a new one from the last used.
  const own = (cycle.sessions ?? []).find((s) => s.date === date)?.booking;
  const last = own ?? lastBooking(cycle);
  const text = (
    id: string,
    label: string,
    value: string,
    placeholder: string,
    required = true,
  ) => ({
    type: ComponentType.ACTION_ROW,
    components: [
      {
        type: ComponentType.TEXT_INPUT,
        custom_id: id,
        style: TextInputStyle.SHORT,
        label,
        value,
        placeholder,
        required,
      },
    ],
  });

  return {
    type: InteractionResponseType.MODAL,
    data: {
      // The date rides in the custom_id: a modal submit carries no memory of
      // the select that opened it.
      custom_id: `${cycleCustomId("book-save", cycle.cycleId)}|${date}`,
      title: `Place — ${formatCycleDate(date)}`.slice(0, 45),
      components: [
        text(BOOK_INPUTS.venue, "Venue", last?.venue ?? "", "DL"),
        text(BOOK_INPUTS.room, "Room", last?.room ?? "", "Studio 2", false),
        text(
          BOOK_INPUTS.type,
          "library / studio / free (no booking)",
          last?.venueType ?? "library",
          "library",
        ),
        text(BOOK_INPUTS.cost, "Cost", last ? String(last.cost) : "", "100 — or 0 if free", false),
      ],
    },
  };
}

async function runCycleComponent(
  env: Env,
  action: CycleAction,
  cycleId: string,
  userId: string,
  note: string,
  interaction: Interaction,
  extra?: string,
): Promise<MessagePayload> {
  switch (action) {
    case "begin": {
      const drafted = await draftNextCyclePoll(env, userId, cycleId);
      if (!drafted.ok) return { content: `❌ ${drafted.reason}` };
      await postToChannelByName(
        env,
        env.GUILD_DANCE_ID,
        env.CH_COACHES_CONFIRMATION,
        drafted.card,
      );
      return { content: "Drafted the poll below — nothing has gone to the trainees yet." };
    }

    case "defer":
      return {
        content:
          "Left it for now. I won't remind you again about this one — use `/cycle poll` " +
          "when you're ready to ask the trainees.",
      };

    case "next-save":
      return saveNextPlan(
        env,
        userId,
        modalValue(interaction, STARTS_INPUT).trim(),
        modalValue(interaction, ENDS_INPUT).trim(),
      );

    case "dates-save": {
      const result = await setPollDates(env, cycleId, note);
      if (!result.ok) return { content: `❌ ${result.reason}` };
      await postToChannelByName(
        env,
        env.GUILD_DANCE_ID,
        env.CH_COACHES_CONFIRMATION,
        pollDraftCard(result.cycle),
      );
      return { content: `Saved ${result.cycle.pollDates?.length} option(s) — redrafted below.` };
    }

    case "focus": {
      const chosen = (interaction.data?.values ?? [])[0] ?? "";
      const result = await setCycleFocus(env, cycleId, chosen);
      if (!result.ok) return { content: `❌ ${result.reason}` };
      await postToChannelByName(
        env,
        env.GUILD_DANCE_ID,
        env.CH_COACHES_CONFIRMATION,
        pollDraftCard(result.cycle),
      );
      return { content: `Focus set to **${chosen}** — redrafted below.` };
    }

    case "post-schedule": {
      const result = await postSchedule(env, cycleId, extra ?? "");
      if (!result.ok) {
        if (result.changed) {
          await postToChannelByName(
            env,
            env.GUILD_DANCE_ID,
            env.CH_COACHES_CONFIRMATION,
            await scheduleReviewCard(env, result.changed),
          );
        }
        return { content: `❌ ${result.reason}` };
      }
      // The card loses its button, so nobody posts it again from there.
      const card = interaction.message as { id?: string; content?: string } | undefined;
      if (card?.id && interaction.channel_id) {
        try {
          await editMessage(env, interaction.channel_id, card.id, {
            content: `${card.content ?? ""}\n\n✅ _Posted by <@${userId}>._`.slice(0, 2000),
            allowed_mentions: { parse: [] },
            components: [],
          });
        } catch (err) {
          console.error("couldn't take the button off the review card", err);
        }
      }
      return {
        content:
          `📣 Posted the **${result.cycle.name}** schedule to #${env.CH_CLUB_ANNOUNCEMENTS}.` +
          (result.threadNote ? `\n\n⚠️ ${result.threadNote}` : ""),
      };
    }

    case "close":
      return closeReply(env, cycleId);

    case "manual-save": {
      const result = await setSchedule(
        env,
        cycleId === NEW_CYCLE ? null : cycleId,
        note,
        option(interaction, "schedule", "focus") || undefined,
        (() => {
          const startsOn = modalValue(interaction, STARTS_INPUT).trim();
          const endsOn = modalValue(interaction, ENDS_INPUT).trim();
          return startsOn && endsOn ? { startsOn, endsOn } : undefined;
        })(),
      );
      if (!result.ok) return { content: `❌ ${result.reason}` };
      const { cycle } = result;
      const review = await postReview(env, cycle);
      return {
        content: [
          `📅 **${cycle.name}** — ${cycle.sessions?.length} session(s), ${formatCycleDate(cycle.startsOn)} to ${formatCycleDate(cycle.endsOn)}.`,
          "",
          scheduleSummary(cycle),
          "",
          review,
        ].join("\n"),
      };
    }

    case "close-poll": {
      const result = await closePollAndReport(env, cycleId);
      if (!result.ok) return { content: "\u274c " + result.reason };
      // In parts when long: 27 dates with their names can pass Discord's 2000.
      for (const piece of splitPayload(result.card)) {
        await postToChannelByName(env, env.GUILD_DANCE_ID, env.CH_COACHES_CONFIRMATION, piece);
      }
      return { content: "Poll closed — the answers are below." };
    }

    case "start-from-poll": {
      const result = await startFromPoll(env, cycleId);
      if (!result.ok) return { content: "\u274c " + result.reason };
      const { cycle } = result;
      const review = await postReview(env, cycle);
      return {
        content: [
          review,
          "",
          `\ud83d\udcc5 **${cycle.name}** started — ${cycle.sessions?.length} session(s), ` +
            `${formatCycleDate(cycle.startsOn)} to ${formatCycleDate(cycle.endsOn)}.`,
          "",
          scheduleSummary(cycle),
          "",
          "_`/cycle schedule` changes the times, leads or who's coming._",
        ].join("\n"),
      };
    }

    case "book-save": {
      const date = extra ?? "";
      const before = await getCycle(env, cycleId);
      const previous = placeOf(
        (before?.sessions ?? []).find((s) => s.date === date) ?? { date, start: "", end: "" },
      );
      const result = await markBooked(env, cycleId, date, userId, {
        venue: modalValue(interaction, BOOK_INPUTS.venue),
        room: modalValue(interaction, BOOK_INPUTS.room),
        venueType: modalValue(interaction, BOOK_INPUTS.type),
        cost: modalValue(interaction, BOOK_INPUTS.cost),
      });
      if (!result.ok) return { content: "\u274c " + result.reason };

      const session = (result.cycle.sessions ?? []).find((s) => s.date === date);
      const booking = session?.booking;
      const each = booking ? costEstimate(booking.cost, session?.votes) : null;
      const threadProblem = await notePlace(env, result.cycle, date, previous || undefined);
      return {
        content:
          `\ud83c\udfeb **${formatCycleDate(date)}** \u2014 ${booking?.venue}` +
          (booking?.room ? ` ${booking.room}` : "") +
          `, ${formatMoney(booking?.cost ?? 0)}` +
          (each === null ? "." : ` \u00b7 ${formatMoney(each)} each.`) +
          (result.cycle.placesThreadId && !threadProblem ? " Added to the places thread." : "") +
          (threadProblem ? `\n\n⚠️ ${threadProblem}` : ""),
      };
    }

    case "post": {
      let result: Awaited<ReturnType<typeof postAvailabilityPoll>>;
      try {
        result = await postAvailabilityPoll(env, cycleId);
      } catch (err) {
        result = { ok: false, reason: `That didn't go through: ${err instanceof Error ? err.message : String(err)}` };
      }
      if (!result.ok) {
        // Says how far it got, so a coach knows pressing again posts only the rest.
        const cycle = await getCycle(env, cycleId);
        const up = await pollPosting(env, cycleId);
        if (cycle?.status === "draft" && typeof up === "number" && up > 0) {
          const card = pollDraftCard(cycle, up);
          return { ...card, content: `❌ ${result.reason}\n\n${card.content}` };
        }
        return { content: `❌ ${result.reason}` };
      }
      const closes = result.cycle.pollClosesAt
        ? `<t:${Math.floor(new Date(result.cycle.pollClosesAt).getTime() / 1000)}:R>`
        : "soon";
      const count = result.cycle.pollParts?.length ?? 1;
      return {
        content:
          `🗳️ Posted ${count > 1 ? `${count} polls` : "the poll"} to #${env.CH_CLUB_ANNOUNCEMENTS}. ` +
          `${count > 1 ? "They close" : "It closes"} ${closes}, and I'll bring the results back here.`,
      };
    }

    default:
      return { content: "Unhandled action." };
  }
}
