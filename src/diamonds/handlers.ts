/**
 * Interaction handling for Diamonds.
 *
 * Every dancer-facing reply is ephemeral and every result is a DM. #diamonds-bot
 * is a shared channel, and in a reveal-on-start round the piece must not be
 * rendered anywhere a second person can read it — an ephemeral reply is the
 * only place a bot can say something to one person in a channel.
 *
 * Gating follows rank 12 rather than commands/gate.ts: this lives in the dance
 * guild, the channel allowlist is #diamonds-bot, and the dancer-facing
 * subcommands are for everyone, so the director check is per-subcommand here.
 */
import { sendForm, SEND_FORM_INPUT } from "../auditions/sendForm";
import { getDirectorIds, getSubunitRoleId, isDirector } from "../config/directors";
import { isEnabled } from "../config/flags";
import { ephemeral, json, modalValue } from "../discord/respond";
import { editOriginalResponse, followUp, resolveChannelId } from "../discord/rest";
import { splitPayload } from "../discord/split";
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
import { editPinnedButton } from "../discord/pinnedPost";
import { REGISTER_PIN_KEY } from "./registerPost";
import { switchRegisterPost } from "./registerPostFlow";
import {
  DIMENSIONS,
  DIMENSION_LABEL,
  activeRound,
  parseScore,
  roundOf,
  runEndsAt,
  windowClosesAt,
  composeFeedback,
  MAX_ASK_DAYS,
  roundToScore,
  documentReady,
  settleRound,
  tally,
  roundZeroDocs,
  roundZeroVerdict,
  auditionFinished,
  isPractice,
  feedbackOnlyRoundZero,
  type Cohort,
  type Scores,
  type DiamondsTimeline,
  type Round,
  type Verdict,
} from "./audition";
import {
  ballotReceipt,
  configReadout,
  diamondsCustomId,
  resultMessage,
  parseDiamondsCustomId,
  parseRound,
  rosterReadout,
  roundPanel,
  statusPanel,
  type DiamondsAction,
  type PanelContext,
} from "./card";
import {
  getDiamondsTimeline,
  getDiamondsPolicy,
  inspectDiamondsConfig,
  setDiamondsTimeline,
  type DiamondsPolicy,
} from "./config";
import {
  addEntry,
  allRecords,
  assignPiece,
  assignToAll,
  fileFeedback,
  getRecord,
  logToThread,
  answerAsk,
  askForDays,
  grantMembership,
  takePractice,
  panelContext,
  noteRound,
  register,
  scoreRound,
  extendRun,
  extendWindow,
  lateWarning,
  readBackDigest,
  setPassAnyway,
  switchToReal,
  undoResult,
  resetRound,
  resetRefusal,
  undoRefusal,
  practiceSwitchRefusal,
  withGroupPiece,
  currentGroupPiece,
  resultDigest,
  setFinalCall,
  feedbackMessage,
  outcomeRead,
  roundZeroDigest,
  roundZeroMessage,
  resendFeedback,
  sendResult,
  startWindow,
  submit,
  withdraw,
  type FlowResult,
  type ScoreInput,
} from "./flow";

export const diamondsComponent = parseDiamondsCustomId;

/**
 * Replaces a deferred response with what the work produced.
 *
 * Two jobs the bare edit didn't do. Content over Discord's 2000-character limit
 * goes out as the edit plus ephemeral follow-ups, with any buttons under the
 * last part, so a result with long feedback can still be read back. And if
 * Discord refuses the reply anyway, the refusal is shown in its place — a
 * failure inside `waitUntil` has nowhere else to go, and left alone it leaves
 * "Risky Bot is thinking…" on screen for good.
 */
async function answer(env: Env, interaction: Interaction, payload: MessagePayload): Promise<void> {
  const [first, ...rest] = splitPayload(payload);
  try {
    await editOriginalResponse(env, interaction.application_id, interaction.token, first!);
    for (const part of rest) {
      await followUp(env, interaction.application_id, interaction.token, {
        ...part,
        flags: MessageFlags.EPHEMERAL,
      });
    }
  } catch (err) {
    console.error("diamonds reply", err);
    const reason = err instanceof Error ? err.message : String(err);
    try {
      await editOriginalResponse(env, interaction.application_id, interaction.token, {
        content: `❌ Discord wouldn't show the reply: ${reason.slice(0, 1500)}`,
        components: [],
      });
    } catch (again) {
      console.error("diamonds reply fallback", again);
    }
  }
}

/**
 * Whether a message is one of the bot's round panels — the only messages a
 * button is allowed to replace. Every panel starts "**Round N · ".
 *
 * Tested this way round, rather than by recognising results, because a result
 * can be anything else: a long one is split, and its button rides on the last
 * part, which starts mid-feedback. Anything that isn't a panel is kept.
 */
export function isPanelMessage(content: string | undefined): boolean {
  return /^\*\*Round [0-2] · /.test(content ?? "");
}

/**
 * Answers a button without touching the message it was on, except to take its
 * buttons off once they've done their job. For buttons that sit under a
 * dancer's result: replacing that message used to erase their written
 * feedback. The answer — the panel, or an error — arrives as a new message.
 */
async function replyBeside(
  env: Env,
  interaction: Interaction,
  payload: MessagePayload,
  done: boolean,
): Promise<void> {
  if (done) {
    try {
      await editOriginalResponse(env, interaction.application_id, interaction.token, {
        components: [],
      });
    } catch (err) {
      console.error("couldn't take the buttons off", err);
    }
  }
  try {
    for (const part of splitPayload(payload)) {
      await followUp(env, interaction.application_id, interaction.token, part);
    }
  } catch (err) {
    console.error("couldn't post the reply beside the message", err);
  }
}

/**
 * A form's custom id can't carry a URL, so a new piece given to `/director
 * diamonds reset` waits here for the form to be submitted — an hour at most.
 */
async function stashPendingPiece(env: Env, dancer: string, piece: { link: string; section: string }): Promise<string> {
  const id = Math.random().toString(36).slice(2, 10);
  await env.KV.put(`dia:pending-piece:${dancer}:${id}`, JSON.stringify(piece), { expirationTtl: 3600 });
  return id;
}

async function takePendingPiece(
  env: Env,
  dancer: string,
  id: string,
): Promise<{ link: string; section?: string } | undefined> {
  if (!/^[a-z0-9]{1,12}$/.test(id)) return undefined;
  const raw = await env.KV.get(`dia:pending-piece:${dancer}:${id}`);
  return raw ? (JSON.parse(raw) as { link: string; section?: string }) : undefined;
}

const STATUS_REASON = "status-reason";
const STATUS_MESSAGE = "status-message";

const DIRECTOR_ONLY = [
  "resend",
  "extend",
  "grant",
  "assign",
  "assign-all",
  "feedback",
  "score",
  "result",
  "roster",
  "status-change",
  "undo-result",
  "reset",
  "add",
  "config",
  "schedule",
];

/**
 * The two that run while the flag is off.
 *
 * Setting the calendar and reading it back are *how you decide* whether to turn
 * the flag on, so gating them behind it would leave the only safe order of
 * operations impossible to follow.
 */
const BEFORE_LAUNCH = ["config", "schedule"];

function option(interaction: Interaction, sub: string, name: string): string {
  const subcommand = (interaction.data?.options ?? []).find(
    (one) => (one as { name?: string }).name === sub,
  ) as { options?: { name?: string; value?: unknown }[] } | undefined;
  const found = (subcommand?.options ?? []).find((one) => one.name === name);
  return found?.value === undefined ? "" : String(found.value);
}

function subcommandName(interaction: Interaction): string {
  const first = (interaction.data?.options ?? [])[0] as { name?: string } | undefined;
  return first?.name ?? "";
}

function callerId(interaction: Interaction): string | undefined {
  return interaction.member?.user?.id ?? interaction.user?.id;
}

function displayNameOf(interaction: Interaction): string {
  const user = interaction.member?.user ?? interaction.user;
  return interaction.member?.nick ?? user?.global_name ?? user?.username ?? "";
}

/**
 * What putting a piece up says back. When the piece is held for a result that
 * hasn't gone out, that's the whole message: "they've been DM'd" followed by
 * "they haven't been told" said both.
 */
function pieceReply(result: FlowResult, dancer: string, round: Round): MessagePayload {
  if (!result.ok) return { content: `❌ ${result.reason}` };
  if (result.warning?.startsWith("Piece saved")) return { content: `🎬 ${result.warning}` };
  if (result.warning?.startsWith("Couldn't DM")) {
    return { content: `🎬 Round ${round} piece is up for <@${dancer}>, but ⚠️ ${result.warning} Tell them yourself.` };
  }
  return said(
    result,
    `🎬 Round ${round} piece is up for <@${dancer}> — they've been DM'd, and can ` +
      `start it themselves whenever they're ready.`,
  );
}

const said = (result: FlowResult, done: string): MessagePayload => ({
  content: result.ok
    ? result.warning
      ? `${done}\n⚠️ ${result.warning}`
      : done
    : `❌ ${result.reason}`,
});

/**
 * Both commands and the button need the same three things, and reading them
 * together is one round trip rather than three.
 */
async function context(env: Env): Promise<{
  timeline: DiamondsTimeline;
  policy: DiamondsPolicy;
  ctx: PanelContext;
}> {
  const [timeline, policy] = await Promise.all([
    getDiamondsTimeline(env),
    getDiamondsPolicy(env),
  ]);
  return { timeline, policy, ctx: panelContext(timeline, policy) };
}

async function wrongChannel(env: Env, interaction: Interaction): Promise<string | null> {
  if (interaction.guild_id !== env.GUILD_DANCE_ID) {
    return "Diamonds auditions run in the dance server.";
  }
  let allowed: string;
  try {
    allowed = await resolveChannelId(env, env.GUILD_DANCE_ID, env.CH_DIAMONDS_BOT);
  } catch (err) {
    return `Couldn't find #${env.CH_DIAMONDS_BOT}: ${err instanceof Error ? err.message : String(err)}`;
  }
  return interaction.channel_id === allowed ? null : `Use this in #${env.CH_DIAMONDS_BOT}.`;
}

/**
 * Returning or new, read off the clicker's own roles.
 *
 * Off the roles rather than asked, because the answer decides whether Round 0
 * wants a video from them — and someone who gets it wrong about themselves
 * either films something nobody needed or misses the one thing Round 0 asked
 * for. With no Diamonds role configured everyone is new, which is the safe way
 * round: it asks for a video that won't be held against them.
 */
async function cohortOf(env: Env, interaction: Interaction): Promise<Cohort> {
  const roleId = await getSubunitRoleId(env, "Diamonds");
  if (!roleId) return "new";
  return (interaction.member?.roles ?? []).includes(roleId) ? "returning" : "new";
}

/** A 0–10 score, or undefined when the option wasn't given. */
function scoreOption(
  interaction: Interaction,
  sub: string,
  name: string,
): number | undefined {
  const raw = option(interaction, sub, name).trim();
  if (!raw) return undefined;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * The four, or undefined unless all four are there.
 *
 * All-or-nothing on purpose: three dimensions scored and one left blank is a
 * half-finished ballot, and averaging it against a complete one would weight
 * the missing dimension at whatever the other director happened to say.
 */
function scoresOption(interaction: Interaction, sub: string): Scores | undefined {
  const values = DIMENSIONS.map((one) => scoreOption(interaction, sub, one));
  if (values.some((one) => one === undefined)) return undefined;
  return Object.fromEntries(
    DIMENSIONS.map((one, index) => [one, values[index]!]),
  ) as Scores;
}

/** Round 0's ballot, which is a choice of two rather than a number. */
function verdictOption(interaction: Interaction): Verdict | undefined {
  const raw = option(interaction, "score", "verdict").trim();
  return raw === "pass" || raw === "fail" ? raw : undefined;
}

/** The user id out of a USER option, which arrives as a snowflake string. */
function userOption(interaction: Interaction, sub: string, name: string): string | null {
  const raw = option(interaction, sub, name).trim();
  return /^\d{15,}$/.test(raw) ? raw : null;
}

/* -------------------------------------------------------------------------- */
/* Commands                                                                    */
/* -------------------------------------------------------------------------- */

export async function handleDiamondsCommand(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
): Promise<Response> {
  const userId = callerId(interaction);
  if (!userId) return json(ephemeral("Couldn't tell who ran that."));

  const misplaced = await wrongChannel(env, interaction);
  if (misplaced) return json(ephemeral(misplaced));

  const sub = subcommandName(interaction);
  if (!BEFORE_LAUNCH.includes(sub) && !(await isEnabled(env, "diamonds"))) {
    return json(
      ephemeral(
        "Diamonds auditions are switched off. Directors: `/director diamonds config` to see " +
          "what's set, and what turning it on would commit you to.",
      ),
    );
  }
  if (DIRECTOR_ONLY.includes(sub)) {
    const directorIds = await getDirectorIds(env);
    if (!isDirector(directorIds, userId)) {
      return json(ephemeral(`\`/director diamonds ${sub}\` is directors only.`));
    }
  }

  // Resetting a round: a form with the reason and the message they'll get
  // (with a fresh Start button for Rounds 1 and 2), before anything is done.
  if (sub === "reset") {
    const dancer = userOption(interaction, "reset", "dancer");
    if (!dancer) return json(ephemeral("Pick whose round."));
    const round = parseRound(option(interaction, "reset", "round"));
    if (round === null) return json(ephemeral("Round has to be 0, 1 or 2."));
    const piece = option(interaction, "reset", "piece").trim();
    const section = option(interaction, "reset", "section").trim();
    if (piece && round === 0) return json(ephemeral("Round 0 is their own cover — there's no piece to swap."));
    if (piece && !section) return json(ephemeral("A new piece needs its `section` too — which part to learn."));
    // Round 1's piece goes with a target and a starting score read against
    // it, so swapping it belongs with changing those — not here.
    if (piece && round === 1) {
      return json(ephemeral("A new Round 1 piece comes with a new target and starting score — that's *Change the Round 1 piece*, coming next. Reset without a piece for now."));
    }
    const record = await getRecord(env, dancer);
    const refused = resetRefusal(record, round, await getDiamondsPolicy(env), new Date());
    if (refused) return json(ephemeral(`❌ ${refused}`));
    // The new piece rides in the form's id, so what's confirmed is what's done.
    const pending = piece ? await stashPendingPiece(env, dancer, { link: piece, section }) : "";
    const text =
      round === 0
        ? record!.cohort === "new"
          ? "We've reset your Round 0, so we can look at a new cover. Send it with " +
            "`/diamonds submit link:<url>` whenever you're ready."
          : "We've reset your Round 0 so we can look at it again — nothing for you to do."
        : `We've reset your Round ${round} so you can do it again` +
          (piece ? ", with a new piece" : "") +
          ` — press Start when you're ready. Your clock starts when you do.`;
    return json({
      type: InteractionResponseType.MODAL,
      data: {
        custom_id: diamondsCustomId("reset-save", `${dancer}:${round}${pending ? `:${pending}` : ""}`),
        title: `Reset their Round ${round}`,
        components: [
          {
            type: ComponentType.ACTION_ROW,
            components: [
              {
                type: ComponentType.TEXT_INPUT,
                custom_id: STATUS_REASON,
                style: TextInputStyle.SHORT,
                label: "Why — kept on the record",
                placeholder: "e.g. Their video link was broken",
                max_length: 200,
                required: true,
              },
            ],
          },
          {
            type: ComponentType.ACTION_ROW,
            components: [
              {
                type: ComponentType.TEXT_INPUT,
                custom_id: STATUS_MESSAGE,
                style: TextInputStyle.PARAGRAPH,
                label: "Sent to them as a DM — edit freely",
                max_length: 2000,
                required: true,
                value: text,
              },
            ],
          },
        ],
      },
    });
  }

  // Taking back a sent result: a form with the reason and the message they'll
  // get, and the list of what it changes, before anything is done.
  if (sub === "undo-result") {
    const dancer = userOption(interaction, "undo-result", "dancer");
    if (!dancer) return json(ephemeral("Pick whose result."));
    const round = parseRound(option(interaction, "undo-result", "round"));
    if (round === null) return json(ephemeral("Round has to be 0, 1 or 2."));
    const record = await getRecord(env, dancer);
    const refused = undoRefusal(record, round, (await getDiamondsPolicy(env)).runDays, new Date());
    if (refused) return json(ephemeral(`❌ ${refused}`));
    return json({
      type: InteractionResponseType.MODAL,
      data: {
        custom_id: diamondsCustomId("undo-save", `${dancer}:${round}`),
        title: `Undo their Round ${round} result`,
        components: [
          {
            type: ComponentType.ACTION_ROW,
            components: [
              {
                type: ComponentType.TEXT_INPUT,
                custom_id: STATUS_REASON,
                style: TextInputStyle.SHORT,
                label: "Why — kept on the record",
                placeholder: "e.g. Sent before the feedback was finished",
                max_length: 200,
                required: true,
              },
            ],
          },
          {
            type: ComponentType.ACTION_ROW,
            components: [
              {
                type: ComponentType.TEXT_INPUT,
                custom_id: STATUS_MESSAGE,
                style: TextInputStyle.PARAGRAPH,
                label: "Sent to them as a DM — edit freely",
                max_length: 2000,
                required: true,
                value:
                  `The Round ${round} result you got was sent by mistake — please ` +
                  `disregard it. You'll hear from us again soon.`,
              },
            ],
          },
        ],
      },
    });
  }

  // Changing an audition by hand: a form showing exactly what will happen and
  // the message they'll get, editable, and nothing done until it's submitted.
  if (sub === "status-change") {
    const dancer = userOption(interaction, "status-change", "dancer");
    if (!dancer) return json(ephemeral("Pick whose audition."));
    const action = option(interaction, "status-change", "action");
    if (action !== "practice-to-real") return json(ephemeral("That change isn't built yet."));
    const target = await getRecord(env, dancer);
    const refused = practiceSwitchRefusal(target);
    if (refused) return json(ephemeral(`❌ ${refused}`));
    const judgedOn = target!.cohort === "returning" ? "your season" : "your cover";
    return json({
      type: InteractionResponseType.MODAL,
      data: {
        custom_id: diamondsCustomId("status-save", `${dancer}:practice-to-real`),
        title: "Switch to a real audition",
        components: [
          {
            type: ComponentType.ACTION_ROW,
            components: [
              {
                type: ComponentType.TEXT_INPUT,
                custom_id: STATUS_REASON,
                style: TextInputStyle.SHORT,
                label: "Why — kept on the record",
                placeholder: "e.g. Registered as practice by mistake",
                max_length: 200,
                required: true,
              },
            ],
          },
          {
            type: ComponentType.ACTION_ROW,
            components: [
              {
                type: ComponentType.TEXT_INPUT,
                custom_id: STATUS_MESSAGE,
                style: TextInputStyle.PARAGRAPH,
                label: "Sent to them as a DM — edit freely",
                max_length: 2000,
                required: true,
                value:
                  target!.cohort === "returning"
                    ? "You're now down for a full Diamonds audition rather than practice. " +
                      "Your Round 0 is our feedback on your season, and it arrives with " +
                      "your Round 1 piece. Any questions, just ask."
                    : "You're now down for a full Diamonds audition rather than practice — " +
                      `we'll judge ${judgedOn} as your real Round 0, and you'll hear from us ` +
                      "with your result. Any questions, just ask.",
              },
            ],
          },
        ],
      },
    });
  }

  // The document modal has to be the immediate response — there is no deferring
  // your way into one.
  if (sub === "feedback") {
    const dancer = userOption(interaction, "feedback", "dancer");
    if (!dancer) return json(ephemeral("Pick who the feedback is for."));
    const record = await getRecord(env, dancer);
    if (!record) return json(ephemeral(`<@${dancer}> isn't registered.`));

    const policy = await getDiamondsPolicy(env);
    const round = roundToScore(record, policy.minScores);
    if (round === undefined) {
      return json(ephemeral(`Nothing of <@${dancer}>'s is open for feedback right now.`));
    }
    // Checked before the modal rather than after it, so nobody writes three
    // paragraphs into a form that's going to refuse them.
    if (round === 0 && record.cohort === "new" && !roundOf(record, 0).submittedAt) {
      return json(
        ephemeral(
          `<@${dancer}> hasn't submitted a Round 0 cover yet, so there's nothing ` +
            `to write against. Returning Diamonds skip that step; newcomers don't.`,
        ),
      );
    }
    // Round 0's feedback is the one written document; Rounds 1 and 2 take one
    // note per director, like rank 12.
    return json(
      round === 0
        ? feedbackModal(dancer, record.cohort, roundZeroDocs(record)[userId], policy.windowDays)
        : noteModal(dancer, round, roundOf(record, round).feedback?.[userId]?.text),
    );
  }

  // Everything else DMs somebody or lists the whole cohort, both past the 3s
  // budget.
  ctx.waitUntil(
    (async () => {
      let payload: MessagePayload;
      try {
        payload = await runSubcommand(env, interaction, sub, userId);
      } catch (err) {
        payload = {
          content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      await answer(env, interaction, payload);
    })(),
  );

  return json({
    type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: MessageFlags.EPHEMERAL },
  });
}

/**
 * The round a dancer-facing subcommand acts on.
 *
 * Derived, never asked. Someone who has to know they're in Round 1 to run
 * `/diamonds submit` is someone the process has already failed.
 */
async function liveRound(
  env: Env,
  userId: string,
  now: Date,
): Promise<{ ok: true; round: Round } | { ok: false; reason: string }> {
  const record = await getRecord(env, userId);
  if (!record) {
    return {
      ok: false,
      reason: "You're not registered yet — run `/diamonds register` first.",
    };
  }
  return activeRound(record, now);
}

async function runSubcommand(
  env: Env,
  interaction: Interaction,
  sub: string,
  userId: string,
): Promise<MessagePayload> {
  const now = new Date();
  const { timeline, policy, ctx } = await context(env);

  if (sub === "register") {
    const cohort = await cohortOf(env, interaction);
    const result = await register(
      env,
      userId,
      displayNameOf(interaction),
      cohort,
      option(interaction, "register", "cover") || undefined,
      timeline,
      policy,
      now,
      option(interaction, "register", "practice") === "true",
    );
    if (!result.ok) return { content: `❌ ${result.reason}` };
    // The panel for whichever round is live, not Round 0's: someone registering
    // the day the pieces go up shouldn't be told to film a cover.
    const live = activeRound(result.record, now);
    const panel = roundPanel(result.record, live.ok ? live.round : 0, ctx, now);
    await logToThread(env, userId, panel, "reply", result.record);
    return panel;
  }

  // Asked rather than done. Withdrawing used to be reversible by registering
  // again; now it starts the same wait a failed audition does, which is not
  // something anyone should be able to do with one mistyped command.
  if (sub === "withdraw") {
    return withdrawWarning(policy.retryMonths);
  }

  if (sub === "status" || sub === "start") {
    const live = await liveRound(env, userId, now);
    // Status answers even when there's no round to be in. It used to refuse
    // every finished audition — a passed Diamond, a withdrawal, a run out of
    // time — while the refusals elsewhere sent people to status for their
    // membership or next-audition date. Found in review.
    if (!live.ok && sub === "status") {
      const record = await getRecord(env, userId);
      if (!record) return { content: `❌ ${live.reason}` };
      return statusPanel(record, 0, ctx, now, live.reason);
    }
    if (!live.ok) return { content: `❌ ${live.reason}` };
    const record = (await getRecord(env, userId))!;
    return sub === "status"
      ? statusPanel(record, live.round, ctx, now)
      : roundPanel(record, live.round, ctx, now);
  }

  if (sub === "submit") {
    const live = await liveRound(env, userId, now);
    if (!live.ok) return { content: `❌ ${live.reason}` };
    const result = await submit(
      env,
      userId,
      live.round,
      option(interaction, "submit", "link"),
      timeline,
      policy,
      now,
    );
    return said(
      result,
      live.round === 0
        ? "📼 **Submitted.** You can replace it until a director has called it."
        : "📼 **Submitted.** That's the round done — feedback either way, whether or not you advance.",
    );
  }

  if (sub === "resend") {
    const dancer = userOption(interaction, "resend", "dancer");
    if (!dancer) return { content: "❌ Pick who to send it to." };
    const round = parseRound(option(interaction, "resend", "round") || "0") ?? 0;
    const result = await resendFeedback(env, dancer, round, await getDirectorIds(env));
    return result.ok
      ? { content: `📨 Sent <@${dancer}> their Round ${round} feedback again.` }
      : { content: `❌ ${result.reason}` };
  }

  if (sub === "extend") {
    const dancer = userOption(interaction, "extend", "dancer");
    if (!dancer) return { content: "❌ Pick whose window." };
    const days = Number.parseInt(option(interaction, "extend", "days"), 10);
    if (option(interaction, "extend", "what") === "run") {
      const run = await extendRun(
        env,
        dancer,
        days,
        option(interaction, "extend", "reason"),
        userId,
        policy,
        now,
      );
      if (!run.ok) return { content: `❌ ${run.reason}` };
      const unix = Math.floor(new Date(run.ends!).getTime() / 1000);
      return {
        content:
          `⏳ <@${dancer}>'s audition now runs to <t:${unix}:D> (<t:${unix}:R>). ` +
          (run.warning?.startsWith("Couldn't DM")
            ? `⚠️ Couldn't DM them, so they haven't been told.`
            : `They've been told.` + (run.warning ? `\n⚠️ ${run.warning}` : "")),
      };
    }
    const result = await extendWindow(
      env,
      dancer,
      days,
      option(interaction, "extend", "reason"),
      userId,
      policy,
      now,
    );
    if (!result.ok) return { content: `❌ ${result.reason}` };
    const closes = windowClosesAt(roundOf(result.record, result.round!), policy.windowDays)!;
    const unix = Math.floor(new Date(closes).getTime() / 1000);
    return {
      content:
        `⏳ <@${dancer}>'s Round ${result.round} window now closes <t:${unix}:F> ` +
        `(<t:${unix}:R>). ` +
        (result.warning?.startsWith("Couldn't DM")
          ? `⚠️ Couldn't DM them, so they haven't been told.`
          : `They've been told.` + (result.warning ? `\n⚠️ ${result.warning}` : "")),
    };
  }

  if (sub === "grant") {
    const dancer = userOption(interaction, "grant", "dancer");
    if (!dancer) return { content: "❌ Pick who the membership is for." };

    const raw = option(interaction, "grant", "until").trim();
    if (raw && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      return { content: "❌ Give the date as YYYY-MM-DD, e.g. `2028-07-01`." };
    }

    const result = await grantMembership(
      env,
      dancer,
      undefined,
      // End of that day rather than its first instant, so a date given as the
      // last day they're covered means what it says.
      raw ? `${raw}T23:59:00.000Z` : undefined,
      now,
    );
    if (!result.ok) return { content: `❌ ${result.reason}` };
    return {
      content:
        `💎 **<@${dancer}> is on the books until ` +
        `${result.record.enforcedAt?.slice(0, 10)}.**` +
        (result.warning ? `\n⚠️ ${result.warning}` : "") +
        `\nThey'll get the renewal reminders from ` +
        `${policy.noticeDays[policy.noticeDays.length - 1]} days out. No audition ` +
        `recorded against this, which is the point of it.`,
    };
  }

  if (sub === "assign") {
    const dancer = userOption(interaction, "assign", "dancer");
    if (!dancer) return { content: "❌ Pick who the piece is for." };
    const round = parseRound(option(interaction, "assign", "round") || "1");
    if (round === null) return { content: "❌ Round has to be 0, 1 or 2." };
    const result = await assignPiece(
      env,
      dancer,
      round,
      option(interaction, "assign", "piece"),
      {
        note: option(interaction, "assign", "target"),
        before: scoreOption(interaction, "assign", "starting-score"),
      },
      timeline,
      policy,
      now,
      option(interaction, "assign", "section"),
    );
    return pieceReply(result, dancer, round);
  }

  if (sub === "assign-all") {
    const round = parseRound(option(interaction, "assign-all", "round") || "2");
    if (round === null) return { content: "❌ Round has to be 0, 1 or 2." };
    const piece = option(interaction, "assign-all", "piece").trim();
    if (!piece) return { content: "❌ Give me the piece — a link, or the song." };

    const { assigned, skipped, unreachable, refused, previous } = await assignToAll(
      env,
      round,
      piece,
      timeline,
      policy,
      now,
      option(interaction, "assign-all", "section"),
    );
    if (refused) return { content: `❌ ${refused}` };

    const lines = [
      `🎬 **Round ${round} piece out to ${assigned.length}.** Each of them has it ` +
        `privately and starts their own clock.`,
    ];
    const sectionGiven = option(interaction, "assign-all", "section").trim();
    if (sectionGiven) lines.push(`**Section to learn:** ${sectionGiven}`);
    if (skipped.length > 0) {
      lines.push(
        `Left alone (${skipped.length}): already started, already submitted, or not in this round.`,
      );
    }
    if (unreachable.length > 0) {
      lines.push(`⚠️ Couldn't DM: ${unreachable.map((one) => `<@${one}>`).join(", ")}`);
    }
    // When it went up, and what it replaced — the only record of either.
    const unix = Math.floor(now.getTime() / 1000);
    lines.push(
      `📌 **This is now the group piece**, up since <t:${unix}:F>. Anyone who passes ` +
        `Round 1 from now gets it with their result.`,
    );
    if (previous && previous.link !== piece) {
      lines.push(
        `It replaces ${previous.link}, up since <t:${Math.floor(new Date(previous.at).getTime() / 1000)}:D>.`,
      );
    }
    return { content: lines.join("\n") };
  }

  if (sub === "add") {
    const dancer = userOption(interaction, "add", "dancer");
    if (!dancer) return { content: "❌ Pick who to add." };
    const cohort = option(interaction, "add", "cohort");
    if (cohort !== "new" && cohort !== "returning") {
      return { content: "❌ Cohort has to be `new` or `returning`." };
    }
    const live = activeRound({ discordId: dancer, cohort, rounds: {} }, now);
    const result = await addEntry(
      env,
      dancer,
      cohort,
      live.ok ? live.round : 0,
      timeline,
      policy,
      now,
    );
    if (!result.ok) return { content: `❌ ${result.reason}` };
    return {
      content:
        `✅ <@${dancer}> is on the list as **${cohort}**. ` +
        (result.warning?.startsWith("Added, but couldn't DM")
          ? `⚠️ Couldn't DM them, so they haven't been told.`
          : `They've been DM'd where things stand.` + (result.warning ? `\n⚠️ ${result.warning}` : "")),
    };
  }

  if (sub === "config") {
    // The one switch here, so turning the copies on needs no trip to KV.
    const copy = option(interaction, "config", "copy_messages_switched_on");
    if (copy) await env.KV.put("config:features.diamonds_dm_log", copy === "true" ? "true" : "false");
    // The Diamond role: given on a pass, and read by Diamonds sets and the activity clock too.
    const role = option(interaction, "config", "diamond_role").trim();
    let roleChangedFrom: string | undefined;
    if (/^\d{5,25}$/.test(role)) {
      const before = (await env.KV.get("config:role.diamonds"))?.trim();
      if (before && before !== role) roleChangedFrom = before;
      await env.KV.put("config:role.diamonds", role);
    }
    // Read back from what was just written: KV can lag, so the role shown is the one picked.
    const readout = await inspectDiamondsConfig(env);
    const shown = configReadout(/^\d{5,25}$/.test(role) ? { ...readout, roleConfigured: true, roleId: role, ...(roleChangedFrom ? { roleChangedFrom } : {}) } : readout);
    // The pinned Register post: switched here, and its words editable by directors.
    const buttons = option(interaction, "config", "register_buttons_switched_on");
    if (!buttons) return shown;
    const line = await switchRegisterPost(env, buttons === "true");
    return {
      ...shown,
      content: `${shown.content ?? ""}\n\n${line}`,
      ...(buttons === "true" ? { components: [{ type: ComponentType.ACTION_ROW, components: [editPinnedButton(REGISTER_PIN_KEY, "Edit the Register post")] }] } : {}),
    };
  }

  if (sub === "schedule") {
    const set = await setDiamondsTimeline(env, {
      opensAt: option(interaction, "schedule", "opens"),
    });
    if (!set.ok) return { content: `❌ ${set.reason}` };
    // Read back rather than echoed: the point of setting the date here is to see
    // what the whole setup now says.
    const readout = configReadout(await inspectDiamondsConfig(env));
    return { content: `📅 Set the open date.\n\n${readout.content}` };
  }

  if (sub === "score") {
    const dancer = userOption(interaction, "score", "dancer");
    if (!dancer) return { content: "❌ Pick who you're scoring." };
    const result = await scoreRound(
      env,
      dancer,
      userId,
      {
        verdict: verdictOption(interaction),
        targetScore: scoreOption(interaction, "score", "target-score"),
        scores: scoresOption(interaction, "score"),
      },
      policy,
      now,
    );
    if (!result.ok) return { content: `❌ ${result.reason}` };

    const receipt = ballotReceipt(
      result.record,
      result.round,
      result.tally,
      result.splits,
      result.settled,
      policy,
    );
    return {
      content: result.warning ? `${receipt.content}\n⚠️ ${result.warning}` : receipt.content,
    };
  }

  if (sub === "result") {
    const dancer = userOption(interaction, "result", "dancer");
    if (!dancer) return { content: "❌ Pick who the result is for." };
    return resultPreview(env, dancer, ctx, policy);
  }

  if (sub === "roster") {
    const readout = rosterReadout(await allRecords(env), ctx, now);
    // Whether the Round 2 group piece is up, and since when.
    const group = await currentGroupPiece(env);
    const line = group
      ? `📌 **Round 2 group piece:** ${group.link} · up since <t:${Math.floor(new Date(group.at).getTime() / 1000)}:D>`
      : `📌 **Round 2 group piece:** none up yet — \`/director diamonds assign-all round:2\` puts one up.`;
    return { ...readout, content: `${line}\n\n${readout.content ?? ""}` };
  }

  return { content: "Unhandled subcommand." };
}

/* -------------------------------------------------------------------------- */
/* The button, and the document modal                                          */
/* -------------------------------------------------------------------------- */

export async function handleDiamondsComponent(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  action: DiamondsAction,
  arg: string,
): Promise<Response> {
  // Anything that throws before the first reply used to leave Discord with
  // nothing, which it shows as a generic failure. Now the reason is shown.
  try {
    return await handleDiamondsComponentInner(env, interaction, ctx, action, arg);
  } catch (err) {
    console.error("diamonds button", action, err);
    return json(ephemeral(`❌ That didn't go through: ${err instanceof Error ? err.message : String(err)}`));
  }
}

async function handleDiamondsComponentInner(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  action: DiamondsAction,
  arg: string,
): Promise<Response> {
  const userId = callerId(interaction);
  if (!userId) return json(ephemeral("Couldn't tell who pressed that."));
  // Both reads at once: everything before the first reply has to fit in
  // Discord's 3 seconds, and these used to run one after the other.
  const [enabled, directorIds] = await Promise.all([isEnabled(env, "diamonds"), getDirectorIds(env)]);
  if (!enabled) {
    return json(ephemeral("Diamonds auditions are switched off."));
  }

  // Every button except the dancer's own is a director's, and those hang on a
  // card in a channel rather than arriving in an ephemeral reply only a director
  // could have been handed. So the check is made here instead of being implied
  // by where the message came from.
  //
  // The dancer's buttons are safe for anyone to press because they act on the
  // clicker rather than on a named person — `start` opens your own window and
  // `quit` withdraws you.
  const DANCER_ACTIONS: DiamondsAction[] = [
    "start",
    "quit",
    "submit",
    "submit-save",
    "leave",
    "practice",
    "ask",
    "ask-save",
  ];
  if (!DANCER_ACTIONS.includes(action)) {
    if (!isDirector(directorIds, userId)) {
      return json(ephemeral("That one's for the directors."));
    }
  }

  // Opening a modal has to be the immediate response — there is no deferring
  // your way into one — so these read what they need inline. A KV read inside
  // the three-second window is fine.
  //
  // The round comes off the record rather than out of the custom id, because a
  // button lives as long as its message: a card from last week with a round
  // baked into it would take a Round 1 ballot on a Round 2 video.
  if (action === "score" || action === "doc" || action === "note") {
    const dancer = arg;
    if (!/^\d{15,}$/.test(dancer)) return json(ephemeral("That button has gone stale."));

    const record = await getRecord(env, dancer);
    if (!record) return json(ephemeral(`<@${dancer}> isn't registered.`));

    const policy = await getDiamondsPolicy(env);
    const round = roundToScore(record, policy.minScores);
    if (round === undefined) {
      return json(
        ephemeral(
          `Nothing of <@${dancer}>'s is open right now — either the result has ` +
            `gone out or they haven't submitted. The card above is out of date.`,
        ),
      );
    }

    // Your own feedback only: the other director's stays sealed.
    if (action === "doc") return json(feedbackModal(dancer, record.cohort, roundZeroDocs(record)[userId], policy.windowDays));
    if (action === "note") {
      return round === 0
        ? json(
            ephemeral(
              "Round 0's writing *is* the document — use *Write feedback*. There's " +
                "no second place for it to go, because the verdict travels inside it.",
            ),
          )
        : json(noteModal(dancer, round, roundOf(record, round).feedback?.[userId]?.text));
    }
    return round === 0
      ? json(
          ephemeral(
            "Round 0 is the two buttons — pass or fail, no numbers. What you saw " +
              "goes in the feedback, where they can use it.",
          ),
        )
      : json(scoreModal(dancer, round, record.target));
  }

  // Round 0 passed: the form for their Round 1 piece. The same four things as
  // `/director diamonds assign`, and the same call behind it.
  if (action === "piece") {
    const dancer = arg;
    if (!/^\d{15,}$/.test(dancer)) return json(ephemeral("That button has gone stale."));
    const record = await getRecord(env, dancer);
    if (!record) return json(ephemeral(`<@${dancer}> isn't registered.`));
    if (roundOf(record, 1).assignedPiece) {
      return json(ephemeral(`<@${dancer}>'s Round 1 piece is already up. The card above is out of date.`));
    }
    if (auditionFinished(record)) {
      return json(ephemeral(`<@${dancer}>'s audition has finished, so there's no Round 1 to put a piece up for.`));
    }
    const policy = await getDiamondsPolicy(env);
    if (roundZeroVerdict(record, policy.minScores) !== "pass") {
      return json(ephemeral(`<@${dancer}>'s Round 0 isn't a pass any more. The card above is out of date.`));
    }
    return json(pieceModal(dancer));
  }

  // Round 0's ballot: the whole thing is in the button that was pressed.
  if (action === "verdict") {
    const [dancer, verdict] = arg.split(":");
    if (!dancer || !/^\d{15,}$/.test(dancer) || (verdict !== "pass" && verdict !== "fail")) {
      return json(ephemeral("That button has gone stale."));
    }
    return ballotReply(env, interaction, ctx, dancer, userId, { verdict });
  }

  if (action === "score-save") {
    const dancer = arg;
    if (!/^\d{15,}$/.test(dancer)) return json(ephemeral("That form has gone stale."));

    const target = parseScore(modalValue(interaction, SCORE_TARGET));
    const dimensions = DIMENSIONS.map((one) =>
      parseScore(modalValue(interaction, `${SCORE_PREFIX}${one}`)),
    );
    const scores = dimensions.some((one) => one === undefined)
      ? undefined
      : (Object.fromEntries(
          DIMENSIONS.map((one, index) => [one, dimensions[index]!]),
        ) as Scores);

    // A form is submitted whole, so a box that didn't parse is the only thing
    // worth saying — and it has to be said before anything is recorded.
    if (target === undefined && scores === undefined) {
      return json(
        ephemeral(
          "Scores have to be plain numbers from 0 to 10 — `7` or `7.5`, not `7,5` " +
            "and not words. Nothing was recorded; press *Score* again.",
        ),
      );
    }
    return ballotReply(env, interaction, ctx, dancer, userId, {
      targetScore: target,
      scores,
    });
  }

  // Everyone's Round 0 feedback, once both calls are in — for talking a split
  // through, or checking before Review & send. Private to whoever pressed.
  if (action === "docs") {
    const dancer = arg;
    if (!/^\d{15,}$/.test(dancer)) return json(ephemeral("That button has gone stale."));
    const record = await getRecord(env, dancer);
    if (!record) return json(ephemeral(`<@${dancer}> isn't registered.`));
    const policy = await getDiamondsPolicy(env);
    if (!tally(roundOf(record, 0), policy.minScores).complete && !isPractice(record, 0) && !feedbackOnlyRoundZero(record)) {
      return json(ephemeral("Sealed until both of you have made your call, so neither of you writes to match the other."));
    }
    const docs = Object.entries(roundZeroDocs(record));
    if (docs.length === 0) return json(ephemeral("Nobody has written feedback yet."));
    const text = docs
      .map(
        ([who, doc]) =>
          `**<@${who}>**\n${feedbackMessage(doc.content, doc.strengths, doc.growthAreas)}`,
      )
      .join("\n\n———\n\n");
    // Each director's can run to 4000 characters, so this can be several
    // messages: deferred, then answered in parts rather than cut off.
    ctx.waitUntil(answer(env, interaction, { content: text }));
    return json({
      type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
      data: { flags: MessageFlags.EPHEMERAL },
    });
  }

  if (action === "reset-save") {
    const [dancer, roundText, pending] = arg.split(":");
    const round = parseRound(roundText ?? "");
    if (!dancer || !/^\d{15,}$/.test(dancer) || round === null) {
      return json(ephemeral("That form has gone stale."));
    }
    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          const policy = await getDiamondsPolicy(env);
          const newPiece = pending ? await takePendingPiece(env, dancer, pending) : undefined;
          if (pending && !newPiece) {
            payload = { content: "❌ That form is too old to trust the piece it carried. Run `/director diamonds reset` again." };
          } else {
            const result = await resetRound(
              env,
              dancer,
              round,
              userId,
              modalValue(interaction, STATUS_REASON),
              modalValue(interaction, STATUS_MESSAGE),
              policy,
              new Date(),
              newPiece,
            );
            payload = result.ok
              ? {
                  content:
                    `🔄 **<@${dancer}>'s Round ${round} is reset.** ` +
                    (round === 0 ? "" : "They have a fresh Start button. ") +
                    `Their 60 days are unchanged.` +
                    (result.warning ? `\n⚠️ ${result.warning}` : ""),
                }
              : { content: `❌ ${result.reason}` };
          }
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        await answer(env, interaction, payload);
      })(),
    );
    return json({
      type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
      data: { flags: MessageFlags.EPHEMERAL },
    });
  }

  if (action === "undo-save") {
    const [dancer, roundText] = arg.split(":");
    const round = parseRound(roundText ?? "");
    if (!dancer || !/^\d{15,}$/.test(dancer) || round === null) {
      return json(ephemeral("That form has gone stale."));
    }
    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          const policy = await getDiamondsPolicy(env);
          const result = await undoResult(
            env,
            dancer,
            round,
            userId,
            modalValue(interaction, STATUS_REASON),
            modalValue(interaction, STATUS_MESSAGE),
            policy,
            new Date(),
          );
          payload = result.ok
            ? {
                content:
                  `↩️ **<@${dancer}>'s Round ${round} result is undone.** Their card is ` +
                  `back to decided-not-sent: fix what was wrong, then *Review & send* again.` +
                  (result.warning ? `\n⚠️ ${result.warning}` : ""),
              }
            : { content: `❌ ${result.reason}` };
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        await answer(env, interaction, payload);
      })(),
    );
    return json({
      type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
      data: { flags: MessageFlags.EPHEMERAL },
    });
  }

  if (action === "status-save") {
    const [dancer, what] = arg.split(":");
    if (!dancer || !/^\d{15,}$/.test(dancer) || what !== "practice-to-real") {
      return json(ephemeral("That form has gone stale."));
    }
    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          const policy = await getDiamondsPolicy(env);
          const result = await switchToReal(
            env,
            dancer,
            userId,
            modalValue(interaction, STATUS_REASON),
            modalValue(interaction, STATUS_MESSAGE),
            policy,
            new Date(),
          );
          payload = result.ok
            ? {
                content:
                  `🔁 **<@${dancer}> is now on a real audition.** Round 0 is a normal ` +
                  `Pass/Fail call on their card; anything already submitted or written stays.` +
                  (result.warning ? `\n⚠️ ${result.warning}` : ""),
              }
            : { content: `❌ ${result.reason}` };
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        await answer(env, interaction, payload);
      })(),
    );
    return json({
      type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
      data: { flags: MessageFlags.EPHEMERAL },
    });
  }

  // The call on a split Round 0, after talking it through in the thread.
  if (action === "final") {
    const [dancer, verdict] = arg.split(":");
    if (!dancer || !/^\d{15,}$/.test(dancer) || (verdict !== "pass" && verdict !== "fail")) {
      return json(ephemeral("That button has gone stale."));
    }
    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          const policy = await getDiamondsPolicy(env);
          const result = await setFinalCall(env, dancer, userId, verdict, policy, new Date());
          payload = result.ok
            ? {
                content:
                  `🗣️ **Final call: ${verdict}** for <@${dancer}>, recorded. Nothing has been sent.` +
                  (result.warning ? `\n${result.warning}` : ""),
              }
            : { content: `❌ ${result.reason}` };
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        await answer(env, interaction, payload);
      })(),
    );
    return json({
      type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
      data: { flags: MessageFlags.EPHEMERAL },
    });
  }

  if (action === "anyway") {
    const [dancer, how] = arg.split(":");
    if (!dancer || !/^\d{15,}$/.test(dancer) || (how !== "on" && how !== "off")) {
      return json(ephemeral("That button has gone stale."));
    }
    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          const policy = await getDiamondsPolicy(env);
          const result = await setPassAnyway(env, dancer, userId, how === "on", policy, new Date());
          payload = !result.ok
            ? { content: `❌ ${result.reason}` }
            : how === "on"
              ? {
                  content:
                    `🟡 **Passing <@${dancer}> anyway.** Nothing has been sent. ` +
                    `*Review & send* on the card shows the message — it tells ` +
                    `them they're through and that the standard is still to meet.`,
                }
              : { content: `↩️ **Undone.** <@${dancer}>'s Round 1 reads as a fail again. Nothing has been sent.` };
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        await answer(env, interaction, payload);
      })(),
    );
    return json({
      type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
      data: { flags: MessageFlags.EPHEMERAL },
    });
  }

  // Review & send: the form opens straight away (a form can't be deferred),
  // so the reads it needs happen inside Discord's three seconds.
  if (action === "preview") {
    const dancer = arg;
    if (!/^\d{15,}$/.test(dancer)) return json(ephemeral("That button has gone stale."));
    try {
      const { policy, ctx: panels } = await context(env);
      const form = await resultForm(env, dancer, panels, policy);
      return json(form.ok ? form.modal : ephemeral(`❌ ${form.reason}`));
    } catch (err) {
      return json(ephemeral(`That didn't go through: ${err instanceof Error ? err.message : String(err)}`));
    }
  }

  if (action === "quit") {
    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          const result = await withdraw(env, userId);
          payload = result.ok
            ? {
                content:
                  `You're off the list, and the wait has started. Thanks for ` +
                  `telling us rather than going quiet — and do talk to a ` +
                  `director if something's happened, rather than sitting with ` +
                  `it.`,
                components: [],
              }
            : { content: `❌ ${result.reason}`, components: [] };
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        await answer(env, interaction, payload);
      })(),
    );
    return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
  }

  // The dancer's own buttons. A modal has to be the immediate response, so
  // these read the record inline to work out which round they're in — the same
  // derivation the slash commands do, for the same reason: nobody should have
  // to know they're in Round 1 to submit.
  if (action === "submit") {
    const now = new Date();
    const live = await liveRound(env, userId, now);
    if (!live.ok) return json(ephemeral(`❌ ${live.reason}`));
    return json(submitModal(live.round));
  }

  if (action === "submit-save") {
    // Replaces the panel it was opened from, so the panel always shows what is
    // true now.
    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          const now = new Date();
          const { timeline, policy, ctx: panel } = await context(env);
          const live = await liveRound(env, userId, now);
          if (!live.ok) {
            payload = { content: `❌ ${live.reason}`, components: [] };
          } else {
            const result = await submit(
              env,
              userId,
              live.round,
              modalValue(interaction, SUBMIT_LINK),
              timeline,
              policy,
              now,
            );
            payload = result.ok
              ? roundPanel(result.record, live.round, panel, now)
              : { content: `❌ ${result.reason}` };
          }
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        await answer(env, interaction, payload);
      })(),
    );
    return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
  }

  // Opens the warning rather than withdrawing. The confirm is in there, next to
  // the words that say what it costs.
  if (action === "leave") {
    const policy = await getDiamondsPolicy(env);
    return json({
      type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
      // Private: a dancer's withdrawal is nobody else's business, and from a
      // channel this would otherwise post where everyone can see it.
      data: { ...withdrawWarning(policy.retryMonths), flags: MessageFlags.EPHEMERAL },
    });
  }

  // Asking for days, and the two answers. A modal has to be the immediate
  // response, so the openers do nothing but open.
  if (action === "ask") return json(askModal());
  if (action === "ask-deny") {
    const dancer = arg;
    if (!/^\d{15,}$/.test(dancer)) return json(ephemeral("That button has gone stale."));
    return json(denyModal(dancer));
  }

  if (action === "ask-save") {
    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          const now = new Date();
          const { policy } = await context(env);
          const result = await askForDays(
            env,
            userId,
            Number.parseInt(modalValue(interaction, ASK_DAYS), 10),
            modalValue(interaction, ASK_REASON),
            policy,
            now,
          );
          payload = result.ok
            ? {
                content:
                  `⏳ **Asked.** The directors have it, and they'll answer either ` +
                  `way. **Your deadline is still running** until they do, so keep ` +
                  `working if you can — a granted extension on a submitted round ` +
                  `is a much better problem than the other way round.`,
              }
            : { content: `❌ ${result.reason}` };
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        await answer(env, interaction, payload);
      })(),
    );
    // Private, for the same reason: their ask and their deadline are theirs.
    return json({
      type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
      data: { flags: MessageFlags.EPHEMERAL },
    });
  }

  if (action === "ask-grant" || action === "ask-deny-save") {
    const dancer = arg;
    if (!/^\d{15,}$/.test(dancer)) return json(ephemeral("That button has gone stale."));

    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          const now = new Date();
          const { policy } = await context(env);
          const granted = action === "ask-grant";
          const result = await answerAsk(
            env,
            dancer,
            userId,
            granted,
            granted ? "" : modalValue(interaction, ASK_NOTE),
            policy,
            now,
          );
          payload = result.ok
            ? {
                content: granted
                  ? `✅ Granted — <@${dancer}> has been told their new deadline.`
                  : `🚫 Denied, and <@${dancer}> has been told why.`,
              }
            : { content: `❌ ${result.reason}` };
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        await answer(env, interaction, payload);
      })(),
    );
    // Ephemeral: the ask message in the channel is edited to the outcome by the
    // flow, so this is only the receipt for whoever pressed.
    return json({
      type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
      data: { flags: 64 },
    });
  }

  // Taking the practice offer on a failed round. Replaces the offer with their
  // panel for the next round, so the next thing they see is what they asked for.
  if (action === "practice") {
    // Sits under a fail result, so the result stays put — see `replyBeside`.
    const replaces = isPanelMessage(interaction.message?.content);
    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        let done = false;
        try {
          const now = new Date();
          const { ctx: panel, policy } = await context(env);
          const result = await takePractice(env, userId, policy, now);
          done = result.ok;
          if (!result.ok) {
            payload = { content: `❌ ${result.reason}`, components: [] };
          } else {
            // The panel for whichever round practice starts at, with a line
            // above it. One message rather than two: the panel is the answer to
            // "what happens now", and a confirmation beside it is the same news
            // twice.
            const from = result.record.practiceFrom ?? 1;
            const panelNow = roundPanel(result.record, from, panel, now);
            payload = {
              ...panelNow,
              content:
                `**You're down for ${
                  from === 1 ? "Rounds 1 and 2" : "Round 2"
                } as practice.** The result you've had doesn't change, and ` +
                `nothing from here is judged.\n\n${panelNow.content ?? ""}`,
            };
          }
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        if (replaces) await answer(env, interaction, payload);
        else await replyBeside(env, interaction, payload, done);
        // Their next panel, piece and dates included: copied for the directors.
        if (done) await logToThread(env, userId, payload, "reply");
      })(),
    );
    return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
  }

  if (action === "start") {
    const round = parseRound(arg);
    if (round === null) return json(ephemeral("That button has gone stale."));

    // Replaces the panel rather than replying beside it: the button has been
    // used, and an irreversible one that stays pressable is an invitation to
    // wonder whether it worked.
    //
    // **Only on a panel, though.** Start also sits under the Round 0 result,
    // and replacing *that* message erased the dancer's written feedback. Any
    // message that isn't a panel is kept — buttons off once used, the panel or
    // any refusal posted as a new message. See `replyBeside`.
    const replaces = isPanelMessage(interaction.message?.content);
    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        let done = false;
        try {
          const now = new Date();
          const { timeline, policy, ctx } = await context(env);
          const result = await startWindow(env, userId, round, timeline, policy, now);
          done = result.ok;
          payload = result.ok
            ? roundPanel(result.record, round, ctx, now)
            : { content: `❌ ${result.reason}`, components: [] };
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        if (replaces) await answer(env, interaction, payload);
        else await replyBeside(env, interaction, payload, done);
        // The piece and their deadline, as they saw them: copied for the directors.
        if (done) await logToThread(env, userId, payload, "reply");
      })(),
    );
    return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
  }

  if (action === "send" || action === "send-form") {
    // `dancer:round:digest`. A bare id is a read-back from before Send checked
    // what it was sending, so it is treated as stale rather than trusted.
    // From the form, what's in the box is what goes.
    const edited = action === "send-form" ? modalValue(interaction, SEND_FORM_INPUT) : undefined;
    // An emptied box isn't a message; refused rather than quietly sending the
    // generated one instead.
    if (action === "send-form" && !edited?.trim()) {
      return json(ephemeral("❌ The box was empty, so nothing was sent. Press **Review & send** again."));
    }
    const [dancer, roundText, digest] = arg.split(":");
    const round = parseRound(roundText ?? "");
    if (!dancer || !/^\d{15,}$/.test(dancer) || round === null || !digest) {
      return json(
        ephemeral(
          "⏳ **Out of date — nothing was sent.** Press **Review & send** on " +
            "the card again to read the latest version and send it.",
        ),
      );
    }

    // Replaces the preview, so a result that has gone out can't be sent twice
    // by someone scrolling back to an old ephemeral message.
    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          const now = new Date();
          const { policy, ctx: panels } = await context(env);
          const result = await sendResult(
            env,
            dancer,
            await getDirectorIds(env),
            panels,
            policy,
            now,
            { round, digest },
            edited,
          );
          const said: Record<string, string> = {
            passed: result.round === 2 ? "passed" : "through",
            advanced: "advanced",
            failed: "not through",
            practice: "practice",
          };
          payload = result.ok
            ? {
                content:
                  `📨 **Sent to <@${dancer}>** — Round ${result.round}, ` +
                  `**${said[result.outcome ?? ""] ?? result.outcome}**.` +
                  (result.round === 0
                    ? result.outcome === "passed"
                      ? ` Round 1 is theirs to start.`
                      : ""
                    : ` Recorded against the bar it was judged by, so a later ` +
                      `change to the bar won't rewrite it.`) +
                  (result.outcome === "advanced"
                    ? `\nTheir final piece is the next thing they're waiting on.`
                    : "") +
                  (result.warning ? `\n⚠️ ${result.warning}` : ""),
                components: [],
              }
            : { content: `❌ ${result.reason}`, components: [] };
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        await answer(env, interaction, payload);
      })(),
    );
    // The old preview's Send replaces that preview, so it can't be pressed
    // twice; the form answers privately instead, leaving the card alone.
    return json(
      action === "send-form"
        ? { type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE, data: { flags: MessageFlags.EPHEMERAL } }
        : { type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE },
    );
  }

  // Saving the piece only. Nothing goes to the dancer from here: it waits
  // inside their Round 0 result until someone presses Review & send.
  if (action === "piece-save") {
    const dancer = arg;
    if (!/^\d{15,}$/.test(dancer)) return json(ephemeral("That form has gone stale."));
    const before = parseScore(modalValue(interaction, PIECE_BEFORE));
    if (before === undefined) {
      return json(
        ephemeral(
          "The starting score has to be a plain number from 0 to 10 — `4` or `4.5`. " +
            "Nothing was saved; press *Put Round 1 piece up* again.",
        ),
      );
    }
    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          const { timeline, policy } = await context(env);
          const result = await assignPiece(
            env,
            dancer,
            1,
            modalValue(interaction, PIECE_LINK),
            { note: modalValue(interaction, PIECE_TARGET), before },
            timeline,
            policy,
            new Date(),
            modalValue(interaction, PIECE_SECTION),
          );
          payload = pieceReply(result, dancer, 1);
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        await answer(env, interaction, payload);
      })(),
    );
    return json({
      type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
      data: { flags: MessageFlags.EPHEMERAL },
    });
  }

  if (action === "note-save") {
    const dancer = arg;
    if (!/^\d{15,}$/.test(dancer)) return json(ephemeral("That form has gone stale."));

    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          const now = new Date();
          const { policy } = await context(env);
          const result = await noteRound(
            env,
            dancer,
            userId,
            modalValue(interaction, NOTE_INPUT),
            policy,
            now,
          );
          payload = result.ok
            ? {
                content:
                  `📝 **Noted on Round ${result.round}.** ` +
                  (result.sealed
                    ? `Hidden until the round settles, so it can't nudge anyone — ` +
                      `and it goes out with the result.`
                    : `The round is already settled, so it'll go out with the ` +
                      `result when you send it.`) +
                  `\nRun it again any time to replace what you wrote.`,
              }
            : { content: `❌ ${result.reason}` };
        } catch (err) {
          payload = {
            content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
        await answer(env, interaction, payload);
      })(),
    );

    return json({
      type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
      data: { flags: MessageFlags.EPHEMERAL },
    });
  }

  // doc-save: the dancer's id, and nothing else. What Round 1 targets is set
  // later, with the piece — see `fixTarget`.
  // `<dancer>:keep` when the form opened the text alone (old feedback too long
  // for one box): the lists already saved are kept.
  const [dancer, keep] = arg.split(":");
  if (!dancer || !/^\d{15,}$/.test(dancer)) return json(ephemeral("That form has gone stale."));

  ctx.waitUntil(
    (async () => {
      let payload: MessagePayload;
      try {
        const now = new Date();
        const { timeline, policy } = await context(env);
        const kept = keep === "keep" ? roundZeroDocs((await getRecord(env, dancer)) ?? { discordId: dancer, cohort: "new", rounds: {} })[userId] : undefined;
        const result = await fileFeedback(
          env,
          dancer,
          {
            content: modalValue(interaction, DOC_CONTENT),
            strengths: kept ? kept.strengths : lines(modalValue(interaction, DOC_STRENGTHS)),
            growthAreas: kept ? kept.growthAreas : lines(modalValue(interaction, DOC_GROWTH)),
          },
          userId,
          timeline,
          policy,
          now,
        );
        // Not `said`: a held document must not be announced as sent, and the
        // held case is the normal one when you write before you've both
        // decided. So the two outcomes get two different sentences.
        // Delivered is read off the record, not the warning: a document that
        // went out can still carry one (their 60 days are up).
        
        // Never sent from here any more: saving is all this does, and the
        // card's Review & send is the one way it goes out.

        payload = !result.ok
          ? { content: `❌ ${result.reason}` }
          : {
              content:
                `📄 **Feedback saved for <@${dancer}>. Nothing has been sent.**` +
                (result.warning ? `\n${result.warning}` : ""),
            };
      } catch (err) {
        payload = {
          content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      await answer(env, interaction, payload);
    })(),
  );

  return json({
    type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: MessageFlags.EPHEMERAL },
  });
}

/**
 * What a result would say, worked out once for the read-back and for Review &
 * send: the whole message as the dancer gets it, the digest that proves what
 * was read, and the warning to show first if their 60 days are already up.
 * Built from the same functions the send uses, so the two can't disagree.
 */
async function resultBody(
  env: Env,
  dancer: string,
  ctx: PanelContext,
  policy: DiamondsPolicy,
): Promise<{ ok: false; reason: string } | { ok: true; round: Round; body: string; digest: string; late?: string }> {
  const record = await getRecord(env, dancer);
  if (!record) return { ok: false, reason: `<@${dancer}> isn't registered.` };

  const round = roundToScore(record, policy.minScores);
  if (round === undefined) return { ok: false, reason: `Nothing of <@${dancer}>'s is waiting on a result.` };
  const ends = runEndsAt(record, policy.runDays, new Date());
  const pastEnd = !!ends && new Date(ends).getTime() <= Date.now();

  if (round === 0) {
    const ready = documentReady(record, policy.minScores);
    if (!ready.ok) return { ok: false, reason: ready.reason };
    const outcome = settleRound(record, 0, policy)?.outcome;
    return {
      ok: true,
      round,
      body: roundZeroMessage(record, policy).content ?? "",
      digest: roundZeroDigest(record, policy),
      late: (outcome === "passed" || outcome === "practice") && pastEnd ? lateWarning(record, 1, ends!, policy) : undefined,
    };
  }

  const settled = settleRound(record, round, policy);
  const counted = tally(roundOf(record, round), policy.minScores);
  if (!settled) {
    return { ok: false, reason: `Round ${round} isn't settled — ${counted.count} of ${policy.minScores} ballots in.` };
  }
  const notes = composeFeedback(roundOf(record, round), await getDirectorIds(env)).trim();
  // Refused rather than shown. The result *is* the feedback, so a message with
  // none is one that can't go out.
  if (!notes) {
    return {
      ok: false,
      reason:
        `**Nothing written for Round ${round} yet.** The result *is* the feedback — ` +
        `the scores don't go to the dancer — so there's nothing to send until one of ` +
        `you has written something. Use the **Note** button on the card.`,
    };
  }
  // The group piece goes with a Round 1 pass if it's up, so the read-back has
  // it too — and its digest says so.
  const group = round === 1 ? await currentGroupPiece(env) : null;
  const shown = withGroupPiece(record, round, settled, group, new Date().toISOString());
  return {
    ok: true,
    round,
    body: resultMessage(shown, round, settled, notes, ctx, new Date()),
    digest: resultDigest(record, round, settled, notes, group),
    late:
      round === 1 && (settled.outcome === "advanced" || settled.outcome === "practice") && pastEnd
        ? lateWarning(record, 2, ends!, policy)
        : undefined,
  };
}

/**
 * Review & send: the whole message in an editable box — the same form trainee
 * results use (`auditions/sendForm`). Rewrite it into one voice if you like;
 * what's in the box when you submit is what goes.
 */
async function resultForm(
  env: Env,
  dancer: string,
  ctx: PanelContext,
  policy: DiamondsPolicy,
): Promise<{ ok: true; modal: unknown } | { ok: false; reason: string }> {
  const result = await resultBody(env, dancer, ctx, policy);
  if (!result.ok) return result;
  return sendForm(
    diamondsCustomId("send-form", `${dancer}:${result.round}:${result.digest}`),
    result.body,
    // The label is the one place a form can say anything; 45 characters.
    result.late ? "⚠️ Their 60 days are up — extend first?" : undefined,
  );
}

/**
 * `/director diamonds result`: the read-back as text, for a director away from the
 * card, with Review & send under it.
 */
async function resultPreview(
  env: Env,
  dancer: string,
  ctx: PanelContext,
  policy: DiamondsPolicy,
): Promise<MessagePayload> {
  const result = await resultBody(env, dancer, ctx, policy);
  if (!result.ok) return { content: `❌ ${result.reason}` };
  return {
    content:
      (result.late ? `⚠️ ${result.late}\n\n` : "") +
      `**This is what <@${dancer}> will receive. Nothing has been sent yet.**\n\n${result.body}`,
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.BUTTON,
            style: ButtonStyle.SUCCESS,
            label: "Review & send",
            custom_id: diamondsCustomId("preview", dancer),
          },
        ],
      },
    ],
  };
}

/**
 * One ballot, from a button or a form, answered with the same sealed receipt
 * the command gives.
 *
 * Ephemeral and deferred: scoring touches KV and edits the review card,
 * which is more than the
 * three-second interaction budget should be asked to cover.
 */
async function ballotReply(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  dancer: string,
  by: string,
  input: ScoreInput,
): Promise<Response> {
  ctx.waitUntil(
    (async () => {
      let payload: MessagePayload;
      try {
        const now = new Date();
        const policy = await getDiamondsPolicy(env);
        const result = await scoreRound(env, dancer, by, input, policy, now);
        if (!result.ok) {
          payload = { content: `❌ ${result.reason}` };
        } else {
          const receipt = ballotReceipt(
            result.record,
            result.round,
            result.tally,
            result.splits,
            result.settled,
            policy,
          );
          payload = {
            content: result.warning
              ? `${receipt.content}\n⚠️ ${result.warning}`
              : receipt.content,
          };
        }
      } catch (err) {
        payload = {
          content: `That didn't go through: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      await answer(env, interaction, payload);
    })(),
  );

  return json({
    type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: MessageFlags.EPHEMERAL },
  });
}

const SCORE_TARGET = "score-target";
const SCORE_PREFIX = "score-";

/**
 * The ballot as a form: one box at Round 1, four at Round 2.
 *
 * Round 1's box is labelled with the thing being scored rather than with the
 * word "score", because the number means nothing without it — and the label is
 * the last chance to put the named weakness in front of someone who is about to
 * type a number about it.
 *
 * Five inputs is Discord's limit, which the four dimensions fit inside. If a
 * fifth dimension is ever wanted, this becomes two forms or a select, and that
 * is a reason to think twice rather than a reason to split it.
 */
const SUBMIT_LINK = "submit-link";
const ASK_DAYS = "ask-days";
const ASK_REASON = "ask-reason";
const ASK_NOTE = "ask-note";

/**
 * Two boxes: how many days, and what happened.
 *
 * The reason is required because a director is answering a person rather than
 * a form, and because the denial path makes them write one too — asking for
 * time without saying why would put the whole burden of explanation on the
 * person saying no.
 *
 * No scope question. Which clock is under pressure is derived from the record,
 * and making somebody diagnose their own problem before they can ask for help
 * is the wrong question at the wrong moment.
 */
function askModal(): unknown {
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: diamondsCustomId("ask-save", "me"),
      title: "Ask for more time",
      components: [
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.TEXT_INPUT,
              custom_id: ASK_DAYS,
              style: TextInputStyle.SHORT,
              label: `How many days? (1–${MAX_ASK_DAYS})`,
              placeholder: "Enough to finish properly, not a second window",
              required: true,
              max_length: 2,
            },
          ],
        },
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.TEXT_INPUT,
              custom_id: ASK_REASON,
              style: TextInputStyle.PARAGRAPH,
              label: "What's happened?",
              placeholder: "A sentence is plenty. They're answering a person.",
              required: true,
              max_length: 600,
            },
          ],
        },
      ],
    },
  };
}

/** A denial needs a reason, so the only way to deny is through the box. */
function denyModal(dancer: string): unknown {
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: diamondsCustomId("ask-deny-save", dancer),
      title: "Deny the extension",
      components: [
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.TEXT_INPUT,
              custom_id: ASK_NOTE,
              style: TextInputStyle.PARAGRAPH,
              label: "Why? They'll be told what you write",
              placeholder: "\"No\" with no reason just invites asking again.",
              required: true,
              max_length: 600,
            },
          ],
        },
      ],
    },
  };
}

/**
 * One box, because a submission is one fact.
 *
 * A modal rather than a command option so the label can say what a good answer
 * looks like at the moment someone is typing it — "a link anyone can open" is
 * the whole of what goes wrong here, and it goes wrong silently.
 */
function submitModal(round: Round): unknown {
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: diamondsCustomId("submit-save", "me"),
      title: `Round ${round} — submit`,
      components: [
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.TEXT_INPUT,
              custom_id: SUBMIT_LINK,
              style: TextInputStyle.SHORT,
              label: "Link to your video",
              placeholder: "A link anyone can open — Drive, YouTube, anything",
              required: true,
              max_length: 400,
            },
          ],
        },
      ],
    },
  };
}

/**
 * The one warning, shared by the command and the button.
 *
 * Here rather than duplicated because it is the only place in the process that
 * tells someone a cost before they pay it, and two copies of that drift.
 */
function withdrawWarning(retryMonths: number): MessagePayload {
  return {
    content:
      `⚠️ **Withdrawing starts the ${retryMonths}-month wait.** Dropping ` +
      `out counts the same as an audition that didn't go through — otherwise ` +
      `leaving early would be a way around it — so you wouldn't be able to ` +
      `register again for ${retryMonths} months, and you'd come back ` +
      `owing a Round 0 cover.\n\n` +
      `**If you just need more time, you don't need this.** There's an **Ask ` +
      `for more time** button on your panel while a window is open, and if it's ` +
      `something bigger than that, have a word with a director first. Either is ` +
      `far easier than undoing this.`,
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.BUTTON,
            style: ButtonStyle.DANGER,
            label: "Withdraw anyway",
            custom_id: diamondsCustomId("quit", "me"),
          },
        ],
      },
    ],
  };
}

function scoreModal(dancer: string, round: Round, target: string | undefined): unknown {
  const row = (custom_id: string, label: string, placeholder: string) => ({
    type: ComponentType.ACTION_ROW,
    components: [
      {
        type: ComponentType.TEXT_INPUT,
        custom_id,
        style: TextInputStyle.SHORT,
        label: label.slice(0, 45),
        placeholder,
        max_length: 5,
        required: true,
      },
    ],
  });

  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: diamondsCustomId("score-save", dancer),
      title: `Round ${round} ballot`,
      components:
        round === 1
          ? [row(SCORE_TARGET, target ?? "The named weakness, now", "0–10, e.g. 7.5")]
          : DIMENSIONS.map((one) =>
              row(`${SCORE_PREFIX}${one}`, DIMENSION_LABEL[one], "0–10, e.g. 7.5"),
            ),
    },
  };
}

const NOTE_INPUT = "note-text";
const PIECE_LINK = "piece-link";
const PIECE_SECTION = "piece-section";
const PIECE_TARGET = "piece-target";
const PIECE_BEFORE = "piece-before";

/** Round 1's piece, from the card: the same four things `/director diamonds assign` asks. */
function pieceModal(dancer: string): unknown {
  const box = (custom_id: string, label: string, placeholder: string, max_length: number) => ({
    type: ComponentType.ACTION_ROW,
    components: [
      {
        type: ComponentType.TEXT_INPUT,
        custom_id,
        style: TextInputStyle.SHORT,
        label,
        placeholder,
        max_length,
        required: true,
      },
    ],
  });
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: diamondsCustomId("piece-save", dancer),
      title: "Put their Round 1 piece up",
      components: [
        box(PIECE_LINK, "Piece — a link, or the song", "https://…", 400),
        box(PIECE_SECTION, "Section to learn", "e.g. 0:30–1:15", 100),
        box(PIECE_TARGET, "Target — can't be changed later", "The one thing it tests, e.g. elbows collapse on extensions", 200),
        box(PIECE_BEFORE, "Starting score 0–10 — can't change later", "Where that one thing is today, e.g. 4", 4),
      ],
    },
  };
}

const DOC_CONTENT = "doc-content";
const DOC_STRENGTHS = "doc-strengths";
const DOC_GROWTH = "doc-growth";

/** One per line, blanks dropped — a trailing newline isn't a fourth strength. */
function lines(value: string): string[] {
  return value
    .split("\n")
    .map((one) => one.trim())
    .filter((one) => one.length > 0);
}

/**
 * One director's note on a round that ends in a result.
 *
 * Deliberately one free-text box rather than the Round 0 document's structure.
 * Round 0's job is to produce something the dancer can work from; this is a
 * director saying what they saw, in their own words, and a form would flatten
 * that into the same four paragraphs every time.
 */
/**
 * A director's own note, opened with what they last wrote. Notes are per
 * director, so this only ever shows the person their own words back.
 */
function noteModal(dancer: string, round: Round, current?: string): unknown {
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: diamondsCustomId("note-save", dancer),
      title: `Round ${round} feedback`,
      components: [
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.TEXT_INPUT,
              custom_id: NOTE_INPUT,
              style: TextInputStyle.PARAGRAPH,
              label: "They read this as written, with their result",
              placeholder:
                round === 1
                  ? "What you saw of the thing you asked them to work on."
                  : "What stood out, and what didn't. Specific beats general.",
              max_length: MODAL_TEXT_LIMIT,
              required: true,
              ...(current ? { value: current.slice(0, MODAL_TEXT_LIMIT) } : {}),
            },
          ],
        },
      ],
    },
  };
}

/**
 * Round 0's one shared document. **Opened with what's already there**, because
 * there is only one: "Rewrite" used to open an empty form, so adding a line
 * meant retyping all of it, and saving silently replaced the other director's
 * text. Now either of you edits the same words.
 */
export function feedbackModal(
  dancer: string,
  cohort: "new" | "returning",
  current?: { content: string; strengths: string[]; growthAreas: string[] },
  windowDays = 3,
): unknown {
  const against =
    cohort === "returning" ? "this season" : "the cover they sent";
  // Feedback written the old way opens with its lists folded into the box, so
  // saving it again keeps every word.
  const folded = current ? feedbackMessage(current.content, current.strengths, current.growthAreas) : undefined;
  // Too long to fold into one box without cutting the end off: open the text
  // alone, and the save keeps the lists exactly as they are.
  const keepLists = !!folded && folded.length > MODAL_TEXT_LIMIT;
  const existing = keepLists ? current!.content : folded;
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: diamondsCustomId("doc-save", keepLists ? `${dancer}:keep` : dancer),
      title: current ? "Round 0 feedback — editing" : "Round 0 feedback",
      components: [
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.TEXT_INPUT,
              custom_id: DOC_CONTENT,
              style: TextInputStyle.PARAGRAPH,
              label: keepLists ? "Feedback — your lists are kept as they are" : "Feedback — they read this as written",
              placeholder: `What you saw in ${against}: strengths, and what to grow. Specific beats general.`,
              max_length: MODAL_TEXT_LIMIT,
              required: true,
              ...(existing ? { value: existing.slice(0, MODAL_TEXT_LIMIT) } : {}),
            },
          ],
        },
      ],
    },
  };
}
