/**
 * `/dance` and the dance buttons (build step 1). Who may do what:
 *
 *   /dance new       directors, Dance Leaders and Trial Leaders, in #dance-leader-bot
 *   /dance diamonds  directors only, in #dance-leader-bot: a Diamonds set
 *   /dance setup     directors, anywhere, even while the tools are switched off
 *   Post / Discard   the leader who ran /dance new, or a director
 *   Sign up …        anyone (a Diamonds-only set: the Diamond role, or a director)
 *   Received         directors (in the private #member-deposits)
 */
import { previewClear, previewPayload as clearPreviewPayload } from "./clearTestsFlow";
import { getDirectorIds, isDirector } from "../config/directors";
import { isEnabled } from "../config/flags";
import { getTimeZone } from "../config/settings";
import { subcommandOf } from "../commands/options";
import { ephemeral, json } from "../discord/respond";
import { editOriginalResponse, followUp, resolveChannelId } from "../discord/rest";
import {
  InteractionResponseType,
  MessageFlags,
  type Interaction,
  type MessagePayload,
} from "../discord/types";
import type { Env } from "../env";
import {
  checkNewDance,
  title,
  type NewDanceInput,
  danceCustomId,
  depositChoices,
  parseDanceCustomId,
  previewPayload,
  signupViewPayload,
  zelleModal,
  ZELLE_UPLOAD_ID,
  type DanceAction,
  type DanceRecord,
} from "./dance";
import { addPickPayload, canApprove, canCreateChannel, canPick, canTalk, leaderIds, type LineupRole } from "./lineup";
import {
  addPickerPayload,
  adjustModal,
  adjustPickerPayload,
  cancelConfirmPayload,
  lockConfirmPayload,
  parseDollars,
  PAY_INPUT_ID,
  type LockAction,
} from "./lock";
import { addToCast, cancelDance, currentCast, lockLineup, saveFinal, setPays } from "./lockFlow";
import { finishConfirmPayload } from "./finish";
import { confirmFinalCheck, finishDance, finishDiagnosis, finishOn } from "./finishFlow";
import { afterCreditUsed, creditView, moneyOn, useCredit } from "./moneyFlow";
import { depositEditPayload, parseDeposit } from "./depositEdit";
import { changeDeposit, depositEditCheck } from "./depositEditFlow";
import { editChooserPayload, editRefusal } from "./danceEdit";
import { editCheck, editContext, saveEdit, savedReply } from "./danceEditFlow";
import { page1From, page1Modal, page2From, page2Modal } from "./startForm";
import { buildDraft, checkDay, readPage1, readPage2 } from "./startFormFlow";
import { localToday } from "./bookings";
import { readSheet, redrawCosts, updateSnapshots } from "./bookingsFlow";
import { addToLineup, approveLineup, createDanceChannel, loadPastDances, pickerFor, redrawOpenDances, savePicks, saveShownPicks, talkToAd } from "./lineupFlow";
import {
  claimForPosting,
  discardDraft,
  getDance,
  getDanceSettings,
  putCalendarOnAt,
  getLineup,
  markDates,
  markPaid,
  publishDance,
  receive,
  refreshDance,
  saveDanceSettings,
  saveDraft,
  setupChecklist,
  signUp,
  putW2dTab,
  putW2dTabs,
} from "./danceFlow";
import { baselineDance, when2danceView } from "./when2danceFlow";
import { createWhen2danceTab, readVenmo, readWhen2dance } from "../appsScript";
import { SIM_AMOUNT, SIM_NOTE, SIM_PAYER, simulatedPayment, simulateModal, VENMO_DAYS } from "./venmo";
import { checksVenmo, redrawSignupPosts, simulatePayment } from "./venmoFlow";
import { guessTab } from "./when2dance";
import { getDiamondsRoleId } from "../diamonds/config";
import { getRecord } from "../diamonds/flow";
import { HELD_SIGNUP_REFUSAL, heldForSetOnly } from "../diamonds/setHold";
import { songChooserPayload, songModal, songPickerPayload, SONG_INPUT_ID, type SetAction, type SetSetup } from "./diamondSet";
import { addSong, openFinalCheck, removeSong, saveSongDancers, setCast } from "./diamondSetFlow";
import { checkSignupPost, findPerfForum, getCast, getSignup, getSongs, listDances, SIGNUP_LINEUP_SINCE } from "./danceFlow";
import { editPinnedButton } from "../discord/pinnedPost";
import { START_PIN_KEY } from "./startForm";
import { switchStartButton } from "./startFormFlow";
import { switchLeaderWelcome } from "./leaderWelcomeFlow";
import { videosSetup, type VideosSetupInput } from "../videos/videosFlow";

const OFF = "The dance tools are switched off.";

function caller(interaction: Interaction): { id: string; name: string } | null {
  const user = interaction.member?.user ?? interaction.user;
  if (!user) return null;
  return { id: user.id, name: interaction.member?.nick || user.global_name || user.username || user.id };
}

function deferred(): Response {
  return json({
    type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
    data: { flags: MessageFlags.EPHEMERAL },
  });
}

/**
 * A payload for editing a message in place: Discord won't change whether a
 * message is ephemeral after it's sent, so that flag is left off an edit.
 */
function asEdit(payload: MessagePayload): MessagePayload {
  const { flags, ...rest } = payload;
  const kept = (flags ?? 0) & ~MessageFlags.EPHEMERAL;
  return kept ? { ...rest, flags: kept } : rest;
}

function errorText(err: unknown): string {
  return `That didn't go through: ${err instanceof Error ? err.message : String(err)}`;
}

/* -------------------------------------------------------------------------- */
/* /dance                                                                      */
/* -------------------------------------------------------------------------- */

export async function handleDanceCommand(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
): Promise<Response> {
  const who = caller(interaction);
  if (!who) return json(ephemeral("Couldn't tell who ran that."));
  const sub = subcommandOf(interaction);
  const directorIds = await getDirectorIds(env);
  const director = isDirector(directorIds, who.id);

  if (sub?.name === "videos") {
    if (!director) return json(ephemeral("`/dance videos` is for directors."));
    const o = sub.options;
    const bool = (k: string) => (o.has(k) ? o.get(k) === "true" : undefined);
    const input: VideosSetupInput = {
      switchedOn: bool("switched_on"),
      formUrl: o.get("form_link"),
      sheetUrl: o.get("sheet_link"),
      buttonChannelId: o.get("button_channel"),
      reminderChannelId: o.get("reminder_channel"),
      posterId: o.get("tessie"),
      driveFolderUrl: o.get("drive_folder"),
      remindNow: bool("send_list_now"),
    };
    ctx.waitUntil(
      videosSetup(env, input)
        .then((content) => editOriginalResponse(env, interaction.application_id, interaction.token, { content, allowed_mentions: { parse: [] } }))
        .catch(async (err) => {
          console.error("videos setup failed", err);
          await editOriginalResponse(env, interaction.application_id, interaction.token, { content: errorText(err) }).catch(() => {});
        }),
    );
    return json({ type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE, data: { flags: MessageFlags.EPHEMERAL } });
  }

  if (sub?.name === "setup") {
    if (!director) return json(ephemeral("`/dance setup` is for directors."));
    const o = sub.options;
    if (o.get("clear_test_dances") === "true") {
      ctx.waitUntil(
        (async () => {
          const { flags: _f, ...preview } = clearPreviewPayload(await previewClear(env));
          await editOriginalResponse(env, interaction.application_id, interaction.token, preview);
        })().catch(async (err) => {
          console.error("clear test dances preview failed", err);
          await editOriginalResponse(env, interaction.application_id, interaction.token, { content: errorText(err) }).catch(() => {});
        }),
      );
      return json({ type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE, data: { flags: MessageFlags.EPHEMERAL } });
    }
    const adIds = [o.get("artistic_director"), o.get("artistic_director_2")].filter((v): v is string => !!v);
    const link = o.get("when2dance_link");
    if (link && !/^https:\/\//.test(link)) return json(ephemeral("The when2dance link should start with https://."));
    const booking = o.get("booking_sheet_link");
    if (booking && !/^https:\/\//.test(booking)) return json(ephemeral("The booking sheet link should start with https://."));
    ctx.waitUntil(
      (async () => {
        let payload: MessagePayload;
        try {
          await saveDanceSettings(env, {
            ...(o.has("test_mode") ? { test: o.get("test_mode") === "true" } : {}),
            ...(o.get("dance_leader_role") ? { danceLeaderRoleId: o.get("dance_leader_role")! } : {}),
            ...(o.get("trial_leader_role") ? { trialLeaderRoleId: o.get("trial_leader_role")! } : {}),
            ...(adIds.length ? { adIds } : {}),
            ...(link ? { when2danceUrl: link } : {}),
            ...(booking ? { bookingUrl: booking } : {}),
          });
          // The same switch as `config:features.dances` in Cloudflare, so a
          // director can flip it from Discord. Saved last, so a failed save
          // above leaves it as it was.
          if (o.has("switched_on")) {
            await env.KV.put("config:features.dances", o.get("switched_on") === "true" ? "true" : "false");
          }
          if (o.has("lineup_switched_on") || o.has("lock_switched_on")) {
            const lineupOn = o.has("lineup_switched_on") ? o.get("lineup_switched_on") === "true" : await isEnabled(env, "dance_lineup");
            const lockOn = o.has("lock_switched_on") ? o.get("lock_switched_on") === "true" : await isEnabled(env, "dance_lock");
            if (o.has("lineup_switched_on")) await env.KV.put("config:features.dance_lineup", lineupOn ? "true" : "false");
            if (o.has("lock_switched_on")) await env.KV.put("config:features.dance_lock", lockOn ? "true" : "false");
            // Dances already posted get (or lose) the new buttons now, not at
            // their next sign-up.
            await redrawOpenDances(env, lineupOn, lockOn);
          }
          let anyHighlightLine: { ok: boolean; line: string } | null = null;
          if (o.has("when2dance_any_highlight")) {
            const on = o.get("when2dance_any_highlight") === "true";
            await env.KV.put("config:features.dance_w2d_any_highlight", on ? "true" : "false");
            anyHighlightLine = {
              ok: true,
              line: on
                ? "when2dance ticks as soon as a dancer's tab has anything highlighted in the dance's dates, old or new. Sign up no longer has \"My when2dance is already up to date\". Takes effect within about a minute."
                : "when2dance ticks only when a dancer changes their tab, and Sign up has \"My when2dance is already up to date\" again.",
            };
          }
          let joinLine: { ok: boolean; line: string } | null = null;
          if (o.has("signups_join_lineup")) {
            const on = o.get("signups_join_lineup") === "true";
            const wasOn = (await env.KV.get("config:features.dance_signup_lineup")) === "true";
            // Only sign-ups from now on join, so switching it on never pulls in people who signed up before.
            // Kept when switched off and on again, so nobody who joined in between is lost.
            if (on && !wasOn && !(await env.KV.get(SIGNUP_LINEUP_SINCE))) await env.KV.put(SIGNUP_LINEUP_SINCE, new Date().toISOString());
            await env.KV.put("config:features.dance_signup_lineup", on ? "true" : "false");
            joinLine = {
              ok: true,
              line: on
                ? `Sign-ups join the lineup: from now on, whoever presses Sign up starts out ticked in Pick dancers, until the leader first saves the lineup there. A new dance's leader and co-leaders are signed up as its post goes up. The panel lists who reacted on the dump post but hasn't signed up.${(await isEnabled(env, "dance_lineup")) || o.get("lineup_switched_on") === "true" ? "" : " Picking the lineup (step 2) is off, so nothing joins until it's on."}`
                : "Sign-ups no longer start out ticked in Pick dancers. Anyone a leader saved stays in the lineup.",
            };
          }
          let calendarLine: { ok: boolean; line: string } | null = null;
          if (o.has("calendar_switched_on")) {
            const on = o.get("calendar_switched_on") === "true";
            const wasOn = (await env.KV.get("config:features.dance_calendar")) === "true";
            await env.KV.put("config:features.dance_calendar", on ? "true" : "false");
            calendarLine = { ok: true, line: `The booking sheet check (step 4) is ${on ? "on" : "off"}.` };
            if (on) {
              // Only when it actually comes on: running setup again to re-check must not move it.
              if (!wasOn) await putCalendarOnAt(env, new Date());
              // Read the sheet now, so a wrong link or a missing Apps Script
              // update shows up here rather than in tomorrow's morning job.
              try {
                const sheet = await readSheet(env, localToday(new Date(), await getTimeZone(env)));
                // Panels (and any over-budget tag) only while the dance tools are on, and never from an empty read.
                if (sheet.rows.length && (await isEnabled(env, "dances"))) await updateSnapshots(env, sheet, new Date());
                const n = sheet.rows.length;
                calendarLine = {
                  ok: n > 0,
                  line: `The booking sheet check (step 4) is on. Read ${n} booked rehearsal${n === 1 ? "" : "s"} from the booking sheet. The calendar updates every 15 minutes once the Apps Script timer is installed.`,
                };
              } catch (err) {
                calendarLine = { ok: false, line: `The booking sheet check (step 4) is on, but reading the sheet failed: ${err instanceof Error ? err.message : String(err)}` };
              }
            }
            // Panels show (or drop) the running cost now.
            await redrawCosts(env, on);
          }
          let w2dLine: { ok: boolean; line: string } | null = null;
          if (o.has("when2dance_switched_on")) {
            const on = o.get("when2dance_switched_on") === "true";
            await env.KV.put("config:features.dance_when2dance", on ? "true" : "false");
            w2dLine = { ok: true, line: `The automatic when2dance check (step 5) is ${on ? "on" : "off"}.` };
            if (on) {
              // Read the tab names now, so a wrong link or a missing Apps Script
              // update shows up here, and dancers can pick their tab straight away.
              const url = (await getDanceSettings(env)).when2danceUrl;
              if (!url) {
                w2dLine = { ok: false, line: "The automatic when2dance check (step 5) is on, but there's no when2dance link: set when2dance_link." };
              } else {
                try {
                  const read = await readWhen2dance(env, { spreadsheet: url, dates: [], tabs: [] });
                  if (read.names.length) await putW2dTabs(env, read.names);
                  w2dLine = {
                    ok: read.names.length > 0,
                    line: `The automatic when2dance check (step 5) is on. Found ${read.names.length} people's tabs in when2dance. It checks every 15 minutes, for dances posted from now on (and from its first check for dances already open).`,
                  };
                } catch (err) {
                  w2dLine = { ok: false, line: `The automatic when2dance check (step 5) is on, but reading when2dance failed: ${err instanceof Error ? err.message : String(err)}` };
                }
              }
            }
          }
          let pastLines: { ok: boolean; line: string }[] = [];
          if (o.get("load_past_dances") === "true") {
            try {
              const { loaded, unmatched, several, guesses } = await loadPastDances(env);
              const people = new Set(loaded.dances.flatMap((d) => d.userIds)).size;
              const short = (s: string) => (s.length > 600 ? `${s.slice(0, 600)}…` : s);
              pastLines = [
                { ok: true, line: `Loaded ${loaded.dances.length} past dances (${people} people) into the dance counts.` },
                ...(guesses.length ? [{ ok: false, line: short(`Best guesses, please check: ${guesses.map((g) => `${g.name} → <@${g.userId}>`).join(", ")}.`) }] : []),
                ...(unmatched.length ? [{ ok: false, line: short(`Couldn't find: ${unmatched.join(", ")}. Put their @username in the list instead.`) }] : []),
                ...(several.length ? [{ ok: false, line: short(`Fits more than one person, not counted: ${several.map((s) => `${s.name} (${s.userIds.map((id) => `<@${id}>`).join(" or ")})`).join(", ")}.`) }] : []),
              ];
            } catch (err) {
              pastLines = [{ ok: false, line: `Loading past dances failed: ${err instanceof Error ? err.message : String(err)}` }];
            }
          }
          let finishLine: { ok: boolean; line: string } | null = null;
          if (o.has("finish_switched_on")) {
            const on = o.get("finish_switched_on") === "true";
            await env.KV.put("config:features.dance_finish", on ? "true" : "false");
            finishLine = {
              ok: true,
              line: on
                ? "The final check (step 7) is on. Every 15 minutes the bot moves locked dances to Active on their first rehearsal day, posts the final check when a channel reaches Promoting, and finishes a confirmed dance dragged to Finished."
                : "The final check (step 7) is off.",
            };
          }
          if (o.has("money_switched_on")) {
            const on = o.get("money_switched_on") === "true";
            await env.KV.put("config:features.dance_money", on ? "true" : "false");
            finishLine = {
              ok: true,
              line: `${finishLine ? `${finishLine.line}\n` : ""}${
                on
                  ? "Settling money (step 8) is on. Dances finished, locked or cancelled from now on get a table in #member-deposits for a director to read and send to dancers."
                  : "Settling money (step 8) is off."
              }`,
            };
          }
          // The form: a pinned Start a dance button in #dance-leader-bot.
          let formLine: { ok: boolean; line: string } | null = null;
          if (o.has("start_button_switched_on")) {
            const on = o.get("start_button_switched_on") === "true";
            await env.KV.put("config:features.dance_start_form", on ? "true" : "false");
            try {
              formLine = await switchStartButton(env, on);
            } catch (err) {
              formLine = { ok: false, line: `The Start a dance button is ${on ? "on" : "off"}, but ${on ? "posting" : "taking down"} the pinned post failed: ${err instanceof Error ? err.message : String(err)}` };
            }
          }
          // The welcome DM for new Dance Leaders and Trial Leaders.
          let welcomeLine: { ok: boolean; line: string } | null = null;
          if (o.has("welcome_switched_on")) {
            const on = o.get("welcome_switched_on") === "true";
            try {
              welcomeLine = await switchLeaderWelcome(env, on);
            } catch (err) {
              welcomeLine = { ok: false, line: `Switching the welcome DM ${on ? "on" : "off"} failed: ${err instanceof Error ? err.message : String(err)}` };
            }
          }
          // Just given wins: a flag read straight after its write can still be the old one.
          const formOn = o.has("start_button_switched_on") ? o.get("start_button_switched_on") === "true" : await isEnabled(env, "dance_start_form");
          let diamondsLines: { ok: boolean; line: string }[] = [];
          if (o.has("diamonds_switched_on")) {
            const on = o.get("diamonds_switched_on") === "true";
            await env.KV.put("config:features.dance_diamonds", on ? "true" : "false");
            diamondsLines = [{ ok: true, line: `Diamonds sets are ${on ? "on: directors can run `/dance diamonds`" : "off"}.` }];
            if (on) {
              const role = await getDiamondsRoleId(env);
              diamondsLines.push(
                role
                  ? { ok: true, line: `Diamond role: <@&${role}>. Diamonds-only sets check it at Sign up.` }
                  : { ok: false, line: "The Diamond role isn't set, so Diamonds-only sets can't start: set it with `/director diamonds config diamond_role` in #diamonds-bot." },
              );
              const forum = await findPerfForum(env).catch(() => null);
              diamondsLines.push(
                forum
                  ? { ok: true, line: `#perf-opportunities forum found: <#${forum}>.` }
                  : { ok: false, line: "Couldn't find the #perf-opportunities forum. A set started without a post link needs it." },
              );
            }
          }
          // The booking sheet looking after itself (bookingSheetFlow.ts): three switches, each its own flag.
          const sheetLines: { ok: boolean; line: string }[] = [];
          for (const [option, flag, what] of [
            ["season_tabs_switched_on", "booking_sheet_auto", "New season tabs and hiding old paid-up ones"],
            ["paid_column_switched_on", "booking_sheet_paid", "Filling the Paid column (Covered, Short, Settled)"],
            ["dance_loft_checkin_switched_on", "dance_loft_checkin", "The Dance Loft check-in DM to leaders"],
          ] as const) {
            if (!o.has(option)) continue;
            const on = o.get(option) === "true";
            await env.KV.put(`config:features.${flag}`, on ? "true" : "false");
            sheetLines.push({ ok: true, line: `${what} is ${on ? "on. It runs each morning at 13:42 UTC" : "off"}.` });
          }
          if (sheetLines.length && !(await getDanceSettings(env)).bookingUrl) {
            sheetLines.push({ ok: false, line: "There's no booking sheet link, so the booking sheet jobs won't run: set booking_sheet_link." });
          }
          let venmoLine: { ok: boolean; line: string } | null = null;
          if (o.has("venmo_switched_on")) {
            const on = o.get("venmo_switched_on") === "true";
            await env.KV.put("config:features.dance_venmo", on ? "true" : "false");
            venmoLine = { ok: true, line: `The automatic Venmo check (step 6) is ${on ? "on" : "off"}.` };
            // Open sign-up posts say how Venmo is ticked now.
            await redrawSignupPosts(env, on);
            if (on) {
              // Read Gmail now, so a missing Apps Script update or Gmail permission shows up here.
              try {
                const { emails } = await readVenmo(env, { days: VENMO_DAYS });
                venmoLine = {
                  ok: true,
                  line: `The automatic Venmo check (step 6) is on. Found ${emails.length} Venmo payment email${emails.length === 1 ? "" : "s"} from the last ${VENMO_DAYS} days. It checks every 15 minutes. Sign up no longer has Paid by Venmo; test dances get Simulate Venmo payment instead.`,
                };
              } catch (err) {
                venmoLine = { ok: false, line: `The automatic Venmo check (step 6) is on, but reading Gmail failed: ${err instanceof Error ? err.message : String(err)}` };
              }
            }
          }
          // Read straight back from what was just written: the flag read is
          // cached for a minute.
          const flagOn = o.has("switched_on") ? o.get("switched_on") === "true" : await isEnabled(env, "dances");
          const lineupOn = o.has("lineup_switched_on")
            ? o.get("lineup_switched_on") === "true"
            : await isEnabled(env, "dance_lineup");
          const lockOn = o.has("lock_switched_on") ? o.get("lock_switched_on") === "true" : await isEnabled(env, "dance_lock");
          const settings2 = await getDanceSettings(env);
          const justSet = {
            dances: flagOn,
            dance_lineup: lineupOn,
            dance_lock: lockOn,
            ...(o.has("finish_switched_on") ? { dance_finish: o.get("finish_switched_on") === "true" } : {}),
            ...(o.has("calendar_switched_on") ? { dance_calendar: o.get("calendar_switched_on") === "true" } : {}),
          };
          // Where each locked dance stands, last, so the cut below drops these rather than the switches.
          const where = lockOn
            ? await finishDiagnosis(env, new Date(), justSet).catch((err) => [{ ok: false, line: `Couldn't check where dances are: ${errorText(err)}` }])
            : [];
          const lines = [
            ...(await setupChecklist(env, flagOn)),
            ...(lineupOn || o.has("lineup_switched_on") ? [{ ok: true, line: `Picking the lineup (step 2) is ${lineupOn ? "on" : "off"}.` }] : []),
            ...(lockOn || o.has("lock_switched_on") ? [{ ok: true, line: `Locking the lineup (step 3) is ${lockOn ? "on" : "off"}.` }] : []),
            ...(joinLine ? [joinLine] : (await isEnabled(env, "dance_signup_lineup")) ? [(await env.KV.get(SIGNUP_LINEUP_SINCE)) ? { ok: true, line: "Sign-ups start out ticked in Pick dancers (until the leader saves the lineup), and leaders and co-leaders are signed up with the post." } : { ok: false, line: "Sign-ups joining the lineup is on but has no start time, so nobody joins. Run `/dance setup signups_join_lineup: False`, then `True`." }] : []),
            ...(calendarLine ? [calendarLine] : []),
            ...(w2dLine ? [w2dLine] : []),
            ...(anyHighlightLine ? [anyHighlightLine] : []),
            ...pastLines,
            ...(venmoLine ? [venmoLine] : []),
            ...(finishLine ? [finishLine] : []),
            ...diamondsLines,
            ...(formLine ? [formLine] : []),
            ...(welcomeLine ? [welcomeLine] : []),
            ...sheetLines,
            ...(lockOn ? [{ ok: !!settings2.bookingUrl, line: settings2.bookingUrl ? `Booking sheet link: ${settings2.bookingUrl}` : "No booking sheet link yet: set booking_sheet_link so the panel can link it." }] : []),
          ];
          const text = [
            "**Dance tools setup**",
            ...lines.map((l) => `${l.ok ? "✅" : "⚠️"} ${l.line}`),
            ...(where.length ? ["**Where locked dances are**", ...where.map((l) => `${l.ok ? "✅" : "⚠️"} ${l.line}`)] : []),
          ];
          // Discord's 2000-character limit: whole lines are kept, and the rest is marked as cut.
          let content = "";
          for (const [i, l] of text.entries()) {
            const next = content ? `${content}\n${l}` : l;
            if (next.length > 1990) {
              content += `\n…and ${text.length - i} more line${text.length - i === 1 ? "" : "s"}.`;
              break;
            }
            content = next;
          }
          payload = {
            content,
            // Discord won't let anyone edit the bot's pinned post, so its words change through a form.
            ...(formOn ? { components: [{ type: 1, components: [editPinnedButton(START_PIN_KEY, "Edit the Start a dance post")] }] } : {}),
            allowed_mentions: { parse: [] },
          };
        } catch (err) {
          payload = { content: errorText(err) };
        }
        await editOriginalResponse(env, interaction.application_id, interaction.token, payload);
      })(),
    );
    return deferred();
  }

  if (sub?.name === "edit") {
    if (!(await isEnabled(env, "dances"))) return json(ephemeral(OFF));
    return handleEditCommand(env, interaction, ctx, sub.options, who);
  }

  if (sub?.name === "new" || sub?.name === "diamonds") {
    if (!(await isEnabled(env, "dances"))) return json(ephemeral(OFF));
    const settings = await getDanceSettings(env);
    const roles = interaction.member?.roles ?? [];
    const diamonds = sub.name === "diamonds";
    if (diamonds) {
      if (!director) return json(ephemeral("Only directors can start a Diamonds set."));
      if (!(await isEnabled(env, "dance_diamonds"))) return json(ephemeral("Diamonds sets are switched off for now. A director can turn them on with `/dance setup diamonds_switched_on:true`."));
    }
    const leader = !!settings.danceLeaderRoleId && roles.includes(settings.danceLeaderRoleId);
    const trialLeader = !!settings.trialLeaderRoleId && roles.includes(settings.trialLeaderRoleId);
    if (!director && !leader && !trialLeader) {
      return json(ephemeral("Starting a dance is for Dance Leaders, Trial Leaders and directors."));
    }
    let allowed: string;
    try {
      allowed = await resolveChannelId(env, env.GUILD_DANCE_ID, env.CH_DANCE_LEADER_BOT);
    } catch (err) {
      return json(ephemeral(`Couldn't find #${env.CH_DANCE_LEADER_BOT}: ${err instanceof Error ? err.message : String(err)}`));
    }
    if (interaction.channel_id !== allowed) return json(ephemeral(`Use this in #${env.CH_DANCE_LEADER_BOT}.`));

    const o = sub.options;
    const input = {
      name: o.get("name") ?? "",
      ...(o.get("dump_link") ? { dumpUrl: o.get("dump_link")!.trim() } : {}),
      ...(o.has("paying_dancers") ? { castSize: Number(o.get("paying_dancers")) } : {}),
      deadline: o.get("deadline") ?? "",
      starts: o.get("starts") ?? "",
      ends: o.get("ends") ?? "",
      deposit: Number(o.get("deposit")),
      coLeaderIds: [...new Set([o.get("co_leader"), o.get("co_leader_2")].filter((v): v is string => !!v))],
      ...(o.get("supporting_leader") ? { supportingLeaderId: o.get("supporting_leader")! } : {}),
      usesWhen2dance: o.get("uses_when2dance") !== "false",
      artist: (o.get("artist") ?? "").trim(),
    };
    const trial = trialLeader && !leader && !director;
    // A Diamonds set skips the dump post, the paying-dancers estimate and the supporting leader.
    if (diamonds) {
      delete (input as { dumpUrl?: string }).dumpUrl;
      delete (input as { castSize?: number }).castSize;
      delete (input as { supportingLeaderId?: string }).supportingLeaderId;
    }
    // "Today" is the group's day, not UTC's: in the evening a deadline of today is still today.
    const check = checkNewDance(input, { trial, test: settings.test, leaderId: who.id }, localToday(new Date(), await getTimeZone(env)));
    if (!check.ok) return json(ephemeral(check.reason));

    let set: SetSetup | undefined;
    if (diamonds) {
      const openTo = o.get("open_to") === "anyone" ? "anyone" : "diamonds";
      if (openTo === "diamonds" && !(await getDiamondsRoleId(env))) {
        return json(ephemeral("The Diamond role isn't set, so the bot can't tell who's a Diamond. Set it with `/director diamonds config diamond_role` in #diamonds-bot, or use `open_to:anyone`."));
      }
      set = { openTo };
      const raw = o.get("signup_post")?.trim();
      if (raw) {
        const post = await checkSignupPost(env, raw, "leave `signup_post` out");
        if (!post.ok) return json(ephemeral(post.reason));
        set.postChannelId = post.channelId;
      }
    }

    const draft = await saveDraft(env, {
      name: check.name,
      ...(input.artist ? { artist: input.artist } : {}),
      test: settings.test,
      ...(input.dumpUrl ? { dumpUrl: input.dumpUrl } : {}),
      ...(input.castSize !== undefined ? { castSize: input.castSize } : {}),
      leaderId: who.id,
      coLeaderIds: input.coLeaderIds,
      ...(input.supportingLeaderId ? { supportingLeaderId: input.supportingLeaderId } : {}),
      trial,
      deadline: check.deadline,
      startsOn: check.startsOn,
      endsOn: check.endsOn,
      deposit: input.deposit,
      ...(input.usesWhen2dance ? {} : { noWhen2dance: true }),
      ...(set ? { diamonds: set } : {}),
    });
    return json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: previewPayload(draft, settings.when2danceUrl) });
  }

  return json(ephemeral("Unknown /dance subcommand."));
}

/**
 * Suggestions for the deposit box in `/dance new`, each with how many
 * practices it covers for the paying dancers already typed. Answered straight
 * away, with no storage reads: Discord gives autocomplete very little time.
 * `/dance edit`'s dance list is the exception: it reads the dance list once.
 */
export async function handleDanceAutocomplete(interaction: Interaction, env?: Env): Promise<Response> {
  const sub = interaction.data?.options?.[0];
  const options = sub?.options ?? [];
  const focused = options.find((o) => o.focused);
  // /dance edit: the posted dances this person may change.
  if (sub?.name === "edit" && focused?.name === "dance" && env) {
    const choices = (await editableDances(env, caller(interaction)?.id ?? "", String(focused.value ?? ""))).slice(0, 25).map((d) => ({ name: title(d).slice(0, 100), value: d.id }));
    return json({ type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT, data: { choices } });
  }
  if (sub?.name !== "new" || focused?.name !== "deposit") {
    return json({ type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT, data: { choices: [] } });
  }
  const cast = Number(options.find((o) => o.name === "paying_dancers")?.value);
  return json({
    type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT,
    data: { choices: depositChoices(Number.isInteger(cast) ? cast : undefined, String(focused.value ?? "")) },
  });
}

/* -------------------------------------------------------------------------- */
/* Change deposit                                                              */
/* -------------------------------------------------------------------------- */

async function handleDepositEdit(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  action: "depedit" | "depsave",
  dance: DanceRecord,
  who: { id: string; name: string },
): Promise<Response> {
  if (!(await isEnabled(env, "dance_deposit_edit"))) return json(ephemeral("Editing a posted dance is switched off for now."));
  if (action === "depedit") {
    // The dropdown, or why not, only for whoever pressed.
    ctx.waitUntil(
      (async () => {
        try {
          const { refusal, signedUp } = await depositEditCheck(env, dance, who.id);
          await editOriginalResponse(
            env,
            interaction.application_id,
            interaction.token,
            refusal ? { content: refusal, allowed_mentions: { parse: [] } } : asEdit(depositEditPayload(dance, signedUp)),
          );
        } catch (err) {
          await editOriginalResponse(env, interaction.application_id, interaction.token, { content: errorText(err) }).catch(() => {});
        }
      })(),
    );
    // From Edit dance's own message: in place. From an older panel's Change deposit: a new message.
    return onOwnMessage(interaction) ? json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE }) : deferred();
  }
  const deposit = parseDeposit((interaction.data?.values ?? [])[0]);
  if (deposit === null) return json(ephemeral("Couldn't read that amount. Press **Change deposit** again."));
  ctx.waitUntil(
    (async () => {
      let content: string;
      try {
        content = await changeDeposit(env, dance, deposit, who.id);
      } catch (err) {
        content = `${errorText(err)} Press **Change deposit** again.`;
      }
      await editOriginalResponse(env, interaction.application_id, interaction.token, { content, components: [], allowed_mentions: { parse: [] } }).catch(() => {});
    })(),
  );
  return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
}

/** Posted dances and sets this person leads (any, for a director), whose name has what they typed. */
async function editableDances(env: Env, userId: string, typed: string): Promise<DanceRecord[]> {
  const director = isDirector(await getDirectorIds(env), userId);
  const t = typed.trim().toLowerCase().replace(/^test-/, "");
  return (await listDances(env)).filter((d) => d.stage === "signups" && (director || leaderIds(d).includes(userId)) && d.name.toLowerCase().includes(t));
}

/** Co-leaders as given, without the leader (already leading) or repeats. */
function coLeadersOf(dance: Pick<DanceRecord, "leaderId">, ids: (string | undefined)[]): string[] {
  return [...new Set(ids.filter((v): v is string => !!v && v !== dance.leaderId))];
}

/**
 * `/dance edit`: the same change as Edit dance's forms, typed. Anything left
 * out stays; "none" takes off the artist or the dump post.
 */
async function handleEditCommand(env: Env, interaction: Interaction, ctx: ExecutionContext, o: Map<string, string>, who: { id: string; name: string }): Promise<Response> {
  if (!(await isEnabled(env, "dance_deposit_edit"))) return json(ephemeral("Editing a posted dance is switched off for now."));
  const picked = o.get("dance") ?? "";
  const mine = await editableDances(env, who.id, "");
  const dance = mine.find((d) => d.id === picked) ?? mine.find((d) => d.name.toLowerCase().replace(/^test-/, "") === picked.trim().toLowerCase().replace(/^test-/, ""));
  if (!dance) return json(ephemeral("Couldn't find that dance among the posted dances you lead. Pick it from the list as you type."));
  const set = !!dance.diamonds;
  const notForSets = ["paying_dancers", "artist", "dump_link", "supporting_leader", "no_supporting_leader"].filter((k) => o.has(k));
  if (set && notForSets.length) return json(ephemeral(`A Diamonds set has no ${notForSets.map((k) => `\`${k}\``).join(", ")}. Leave ${notForSets.length === 1 ? "it" : "them"} out.\n-# Nothing was changed.`));
  if (!set && o.has("open_to")) return json(ephemeral("`open_to` is only for Diamonds sets. Leave it out.\n-# Nothing was changed."));
  const truthy = (k: string) => o.has(k) && o.get(k) !== "false";
  if ((o.has("co_leader") || o.has("co_leader_2")) && truthy("no_co_leaders")) return json(ephemeral("Pick co-leaders, or `no_co_leaders`, not both.\n-# Nothing was changed."));
  if (o.has("supporting_leader") && truthy("no_supporting_leader")) return json(ephemeral("Pick a supporting leader, or `no_supporting_leader`, not both.\n-# Nothing was changed."));
  const coLeaderIds = o.has("co_leader") || o.has("co_leader_2") ? coLeadersOf(dance, [o.get("co_leader"), o.get("co_leader_2")]) : truthy("no_co_leaders") ? [] : dance.coLeaderIds;
  const supportingLeaderId = o.has("supporting_leader") ? o.get("supporting_leader") : truthy("no_supporting_leader") ? undefined : dance.supportingLeaderId;
  const none = (v: string | undefined) => !v || v.trim().toLowerCase() === "none";
  const today = localToday(new Date(), await getTimeZone(env));
  const input: NewDanceInput = {
    name: o.get("name") ?? dance.name,
    deadline: o.get("deadline") ?? dance.deadline,
    starts: o.get("starts") ?? dance.startsOn,
    ends: o.get("ends") ?? dance.endsOn,
    deposit: o.has("deposit") ? Number(o.get("deposit")) : dance.deposit,
    coLeaderIds,
    ...(supportingLeaderId ? { supportingLeaderId } : {}),
    ...(o.has("paying_dancers") ? { castSize: Number(o.get("paying_dancers")) } : dance.castSize !== undefined ? { castSize: dance.castSize } : {}),
    usesWhen2dance: o.has("uses_when2dance") ? o.get("uses_when2dance") !== "false" : !dance.noWhen2dance,
    ...(o.has("dump_link") ? (none(o.get("dump_link")) ? {} : { dumpUrl: o.get("dump_link")!.trim() }) : dance.dumpUrl ? { dumpUrl: dance.dumpUrl } : {}),
  };
  if (input.supportingLeaderId === dance.leaderId) return json(ephemeral("The dance's leader can't also be its supporting leader. Pick someone else.\n-# Nothing was changed."));
  // A deadline left as it was is never refused for having passed since.
  const day = o.has("deadline") ? today : checkDay(today, dance, { deadline: dance.deadline } as never);
  const check = checkNewDance(input, { trial: false, test: dance.test, leaderId: dance.leaderId }, day);
  if (!check.ok) return json(ephemeral(`${check.reason}\n-# Nothing was changed.`));
  const artist = o.has("artist") ? (none(o.get("artist")) ? undefined : o.get("artist")!.trim()) : dance.artist;
  const openTo = o.get("open_to") === "anyone" ? "anyone" : o.get("open_to") === "diamonds" ? "diamonds" : (dance.diamonds?.openTo ?? "diamonds");
  const next = withFields(
    dance,
    {
      name: check.name,
      deadline: check.deadline,
      startsOn: check.startsOn,
      endsOn: check.endsOn,
      deposit: input.deposit,
      castSize: input.castSize,
      artist,
      dumpUrl: input.dumpUrl,
      noWhen2dance: input.usesWhen2dance ? undefined : true,
      coLeaderIds: input.coLeaderIds,
      supportingLeaderId: input.supportingLeaderId,
      diamonds: dance.diamonds && openTo ? { ...dance.diamonds, openTo } : undefined,
    },
    ["name", "deadline", "startsOn", "endsOn", "deposit", "castSize", "artist", "dumpUrl", "noWhen2dance", "coLeaderIds", "supportingLeaderId", "diamonds"],
  );
  ctx.waitUntil(
    (async () => {
      let content: string;
      try {
        content = await checkAndSave(env, dance, next, who.id);
      } catch (err) {
        content = errorText(err);
      }
      await editOriginalResponse(env, interaction.application_id, interaction.token, { content, allowed_mentions: { parse: [] }, flags: MessageFlags.SUPPRESS_EMBEDS }).catch(() => {});
    })(),
  );
  return deferred();
}

/**
 * Every rule for an edited dance, then saved: what whoever made it sees.
 * Since Dec 24 (Alina) the name and a $0 deposit can change after people paid.
 */
async function checkAndSave(env: Env, dance: DanceRecord, next: DanceRecord, by: string): Promise<string> {
  const { role, state } = await editContext(env, dance, by);
  const refusal =
    editRefusal(dance, role, state) ??
    (next.name !== dance.name ? await nameTaken(env, next) : null) ??
    (dance.trial && !next.supportingLeaderId ? "This is a trial leader's dance, so it needs a supporting leader. Pick another one instead of taking them off." : null) ??
    (next.diamonds?.openTo === "diamonds" && dance.diamonds?.openTo !== "diamonds" && !(await getDiamondsRoleId(env))
      ? "The Diamond role isn't set, so the bot can't tell who's a Diamond. Set it with `/director diamonds config diamond_role` in #diamonds-bot first."
      : null);
  return refusal ? `${refusal}\n-# Nothing was changed.` : savedReply(next, await saveEdit(env, dance, next, by));
}

/**
 * Another posted dance has this name, now or before a rename: Venmo notes and
 * the booking sheet go by the name. This dance's own old names are fine.
 */
async function nameTaken(env: Env, next: DanceRecord): Promise<string | null> {
  const key = (n: string) => n.trim().toLowerCase();
  const wanted = key(next.name);
  const other = (await listDances(env)).find((d) => d.id !== next.id && d.stage === "signups" && [d.name, ...(d.oldNames ?? [])].some((n) => key(n) === wanted));
  if (other) {
    const now = key(other.name) === wanted;
    return `${now ? `Another dance is already called **${other.name}**` : `**${other.name}** was called that before`}. Venmo notes and the booking sheet go by the name, so pick a different one.`;
  }
  return null;
}

/** Pressed on a message only that person sees (Edit dance's own), so it can change in place. */
function onOwnMessage(interaction: Interaction): boolean {
  return ((interaction.message as { flags?: number } | undefined)?.flags ?? 0) & MessageFlags.EPHEMERAL ? true : false;
}

/** The fields of a posted dance a form changes, with an answer left empty taken off. */
function withFields(dance: DanceRecord, fields: Partial<DanceRecord>, keys: (keyof DanceRecord)[]): DanceRecord {
  const next: DanceRecord = { ...dance };
  for (const k of keys) {
    if (fields[k] === undefined) delete next[k];
    else (next as unknown as Record<string, unknown>)[k] = fields[k];
  }
  return next;
}

async function handleDanceEdit(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  action: "edit" | "edbasics" | "edextras" | "ed1" | "ed2",
  dance: DanceRecord,
  who: { id: string; name: string },
): Promise<Response> {
  if (!(await isEnabled(env, "dance_deposit_edit"))) return json(ephemeral("Editing a posted dance is switched off for now."));
  const today = localToday(new Date(), await getTimeZone(env));
  const kind = dance.diamonds ? "diamonds" : "majors";

  // Which part, or why not, only for whoever pressed.
  if (action === "edit") {
    ctx.waitUntil(
      (async () => {
        try {
          const { refusal, signedUp } = await editCheck(env, dance, who.id);
          await editOriginalResponse(env, interaction.application_id, interaction.token, refusal ? { content: refusal, allowed_mentions: { parse: [] } } : asEdit(editChooserPayload(dance, signedUp)));
        } catch (err) {
          await editOriginalResponse(env, interaction.application_id, interaction.token, { content: errorText(err) }).catch(() => {});
        }
      })(),
    );
    return deferred();
  }

  // A form opens at once (Discord allows no wait), so only who's asking is checked now; the rest on sending.
  if (action === "edbasics" || action === "edextras") {
    const directorIds = await getDirectorIds(env);
    if (!leaderIds(dance).includes(who.id) && !isDirector(directorIds, who.id)) return json(ephemeral("Only this dance's leaders and directors can change it."));
    return json(
      action === "edbasics"
        ? page1Modal(kind, danceCustomId("ed1", dance.id), today, page1From(dance), "Edit dance: basics", true)
        : page2Modal(kind, dance.id, page2From(dance, env.GUILD_DANCE_ID), { customId: danceCustomId("ed2", dance.id) }),
    );
  }

  // A form sent: checked like Start a dance, then against the dance's own rules, then saved.
  const page2Now = page2From(dance, env.GUILD_DANCE_ID);
  // Extras checks only its own answers: a dance started without a number of paying dancers keeps none.
  // A Majors dance's deposit has its own button; a set's is on Dance basics.
  const page1 =
    action === "ed1"
      ? { ...readPage1(interaction, kind), ...(kind === "majors" ? { deposit: String(dance.deposit) } : {}) }
      : { ...(kind === "majors" ? { cast: "1" } : {}), ...page1From(dance) };
  const page2 = action === "ed2" ? readPage2(interaction, kind) : page2Now;
  page2.coLeaderIds = coLeadersOf(dance, page2.coLeaderIds);
  if (page2.supportingLeaderId === dance.leaderId) return json(ephemeral("The dance's leader can't also be its supporting leader. Pick someone else.\n-# Nothing was changed."));
  const built = buildDraft(kind, page1, page2, { test: dance.test, leaderId: dance.leaderId }, dance.diamonds?.postChannelId, checkDay(today, dance, page1));
  if (!built.ok) return json(ephemeral(`${built.reason}\n-# Nothing was changed. Press **Edit dance** on the control panel to try again.`));
  const next =
    action === "ed1"
      ? withFields(dance, built.fields, kind === "majors" ? ["name", "deadline", "startsOn", "endsOn", "castSize"] : ["name", "deadline", "startsOn", "endsOn", "deposit"])
      : kind === "majors"
        ? withFields(dance, built.fields, ["artist", "dumpUrl", "noWhen2dance", "coLeaderIds", "supportingLeaderId"])
        : withFields(dance, { ...built.fields, diamonds: { ...dance.diamonds!, openTo: built.fields.diamonds!.openTo } }, ["noWhen2dance", "coLeaderIds", "diamonds"]);
  ctx.waitUntil(
    (async () => {
      let content: string;
      try {
        content = await checkAndSave(env, dance, next, who.id);
      } catch (err) {
        content = `${errorText(err)} Press **Edit dance** again.`;
      }
      await editOriginalResponse(env, interaction.application_id, interaction.token, { content, components: [], allowed_mentions: { parse: [] }, flags: MessageFlags.SUPPRESS_EMBEDS }).catch(() => {});
    })(),
  );
  // Sent from Edit dance's own message, which shows the result in place.
  return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
}

/* -------------------------------------------------------------------------- */
/* Step 2: the lineup                                                          */
/* -------------------------------------------------------------------------- */

async function handleLineup(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  action: "pick" | "picksel" | "picksave" | "pickadd" | "pickaddsel" | "talk" | "approve" | "channel",
  dance: DanceRecord,
  who: { id: string; name: string },
): Promise<Response> {
  if (dance.diamonds) return json(ephemeral("A Diamonds set doesn't use this: use Final dancers and Create dance role on the panel."));
  if (!(await isEnabled(env, "dance_lineup"))) return json(ephemeral("Picking the lineup is switched off for now."));
  const [directorIds, settings] = await Promise.all([getDirectorIds(env), getDanceSettings(env)]);
  const role: LineupRole = {
    director: isDirector(directorIds, who.id),
    ad: settings.adIds.includes(who.id),
    leader: leaderIds(dance).includes(who.id),
  };

  if (action === "pickadd" || action === "pickaddsel") {
    if (!(await isEnabled(env, "dance_pick_add"))) return json(ephemeral("Adding a dancer who didn't sign up is switched off for now."));
  }
  if (action === "pick" || action === "picksel" || action === "picksave" || action === "pickadd" || action === "pickaddsel") {
    if (!canPick(role)) return json(ephemeral("Only this dance's leaders, the AD and directors can pick dancers."));
    const posted = (await getLineup(env, dance.id))?.channel;
    if (posted) return json(ephemeral(`The lineup is already posted in <#${posted.id}>. To change it now, ask a director.`));
  }
  if (action === "talk" && !canTalk(role)) return json(ephemeral("Only this dance's leaders and directors can send the lineup to the AD."));
  if (action === "approve" && !canApprove(role, dance.test)) {
    return json(
      ephemeral(role.leader ? "A leader can't approve their own lineup. Any other director can." : "Only the AD or a director can approve a lineup."),
    );
  }
  if (action === "channel" && !canCreateChannel(role)) {
    return json(ephemeral("Only this dance's leaders and directors can create the channel."));
  }

  // Open the dropdowns, only for this person.
  if (action === "pick") {
    ctx.waitUntil(
      (async () => {
        try {
          await editOriginalResponse(env, interaction.application_id, interaction.token, asEdit(await pickerFor(env, dance)));
        } catch (err) {
          await editOriginalResponse(env, interaction.application_id, interaction.token, { content: errorText(err) }).catch(() => {});
        }
      })(),
    );
    return deferred();
  }

  // Add a dancer who didn't sign up: the person picker, then they're picked and signed up.
  if (action === "pickadd") return json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: addPickPayload(danceCustomId("pickaddsel", dance.id)) });
  if (action === "pickaddsel") {
    const ids = interaction.data?.values ?? [];
    const users = interaction.data?.resolved?.users ?? {};
    const members = interaction.data?.resolved?.members ?? {};
    const people = ids.filter((id) => !users[id]?.bot).map((id) => ({ id, name: members[id]?.nick || users[id]?.global_name || users[id]?.username || id }));
    if (people.length === 0) return json(ephemeral("Pick a person, not a bot."));
    ctx.waitUntil(
      (async () => {
        try {
          const { lineup, problems } = await addToLineup(env, dance, people, who.id);
          const picker = await pickerFor(env, dance, lineup ?? undefined);
          const done = lineup ? `✅ Added ${people.map((p) => `<@${p.id}>`).join(", ")} to the proposed lineup.` : "";
          const top = [done, ...problems.map((p) => `⚠️ ${p}`)].filter(Boolean).join("\n");
          await editOriginalResponse(env, interaction.application_id, interaction.token, asEdit({ ...picker, content: `${top}\n\n${picker.content ?? ""}`.slice(0, 2000) }));
        } catch (err) {
          await followUp(env, interaction.application_id, interaction.token, { content: `${errorText(err)} Press Pick dancers again.`, flags: MessageFlags.EPHEMERAL }).catch(() => {});
        }
      })(),
    );
    return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
  }

  // Save this lineup: everyone shown ticked, saved as they are.
  if (action === "picksave") {
    ctx.waitUntil(
      (async () => {
        try {
          const lineup = await saveShownPicks(env, dance, who.id);
          await editOriginalResponse(env, interaction.application_id, interaction.token, asEdit(await pickerFor(env, dance, lineup ?? undefined)));
        } catch (err) {
          await followUp(env, interaction.application_id, interaction.token, { content: `${errorText(err)} Press Pick dancers again.`, flags: MessageFlags.EPHEMERAL }).catch(() => {});
        }
      })(),
    );
    return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
  }

  // One dropdown changed: save it and redraw the dropdowns.
  if (action === "picksel") {
    const menu = (interaction.message?.components ?? [])
      .flatMap((r) => r.components ?? [])
      .find((c) => c.custom_id === interaction.data?.custom_id);
    const onMenu = (menu?.options ?? []).map((o) => ({ id: o.value, name: o.label }));
    const shownTicked = (menu?.options ?? []).filter((o) => (o as { default?: boolean }).default).map((o) => o.value);
    if (onMenu.length === 0) return json(ephemeral("Couldn't read that list. Press Pick dancers again."));
    const ticked = interaction.data?.values ?? [];
    ctx.waitUntil(
      (async () => {
        try {
          const lineup = await savePicks(env, dance, onMenu, ticked, who.id, new Date(), shownTicked);
          await editOriginalResponse(env, interaction.application_id, interaction.token, asEdit(await pickerFor(env, dance, lineup ?? undefined)));
        } catch (err) {
          await followUp(env, interaction.application_id, interaction.token, {
            content: `${errorText(err)} Press Pick dancers again.`,
            flags: MessageFlags.EPHEMERAL,
          }).catch(() => {});
        }
      })(),
    );
    return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
  }

  const run = action === "talk" ? talkToAd : action === "approve" ? approveLineup : (e: Env, d: DanceRecord) => createDanceChannel(e, d);
  // Done quietly: the thread post or the panel shows what happened. Only a
  // problem comes back, privately, to whoever pressed.
  ctx.waitUntil(
    (async () => {
      let content: string | null;
      try {
        const res = await run(env, dance, who.id);
        content = res.ok ? (res.notice ? res.message : null) : res.reason;
      } catch (err) {
        content = errorText(err);
      }
      if (content) {
        await followUp(env, interaction.application_id, interaction.token, {
          content,
          flags: MessageFlags.EPHEMERAL,
          allowed_mentions: { parse: [] },
        }).catch(() => {});
      }
    })(),
  );
  return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
}

/* -------------------------------------------------------------------------- */
/* Step 3: scheduling, lock and the dance role                                 */
/* -------------------------------------------------------------------------- */

const LOCK_ACTIONS: readonly LockAction[] = ["lock", "lockyes", "final", "add", "addsel", "adjust", "adjsel", "adjsave", "cancel", "cancelyes", "confirm", "finish", "finishyes"];
/** Step 7's buttons: also need `dance_finish`. */
const FINISH_ACTIONS: readonly LockAction[] = ["confirm", "finish", "finishyes"];

async function handleLock(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  action: LockAction,
  dance: DanceRecord,
  who: { id: string; name: string },
  targetUserId?: string,
): Promise<Response> {
  const set = !!dance.diamonds;
  if (set) {
    // A Diamonds set has its own switch, and no lineup, lock or promoting steps.
    if (!(await isEnabled(env, "dance_diamonds"))) return json(ephemeral("Diamonds sets are switched off for now."));
  } else {
    if (!(await isEnabled(env, "dance_lineup")) || !(await isEnabled(env, "dance_lock"))) {
      return json(ephemeral("Locking the lineup is switched off for now."));
    }
    if (FINISH_ACTIONS.includes(action) && !(await finishOn(env))) {
      return json(ephemeral("The final check is switched off for now."));
    }
  }
  const directorIds = await getDirectorIds(env);
  if (!leaderIds(dance).includes(who.id) && !isDirector(directorIds, who.id)) {
    return json(ephemeral("Only this dance's leaders and directors can use the panel."));
  }
  if (!set) {
    const lineup = await getLineup(env, dance.id);
    if (!lineup?.channel) return json(ephemeral("Create the channel first."));
  }

  /** Runs `work` after a deferred reply, then shows its outcome to the presser. */
  const later = (work: () => Promise<{ ok: boolean; message?: string; reason?: string; notice?: boolean }>, update: boolean) => {
    ctx.waitUntil(
      (async () => {
        let content: string;
        let quiet = false;
        try {
          const res = await work();
          quiet = res.ok && !res.notice;
          content = (res.ok ? res.message : res.reason) ?? "Done.";
        } catch (err) {
          content = errorText(err);
        }
        if (update) {
          // On the pinned panel: it redraws itself, so only a problem is said.
          if (quiet) return;
          await followUp(env, interaction.application_id, interaction.token, {
            content,
            flags: MessageFlags.EPHEMERAL,
            allowed_mentions: { parse: [] },
          }).catch(() => {});
        } else {
          await editOriginalResponse(env, interaction.application_id, interaction.token, {
            content,
            components: [],
            allowed_mentions: { parse: [] },
          }).catch(() => {});
        }
      })(),
    );
  };

  switch (action) {
    case "lock":
      // A Majors dance asks first (a Diamonds set's Create dance role makes the role straight away).
      if (!set) return json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: lockConfirmPayload(dance, danceCustomId("lockyes", dance.id)) });
    // falls through
    case "lockyes":
      // The pressed message's buttons come off at once (a set's panel, or the
      // private confirm); a second Lock is refused by lockLineup either way.
      later(async () => {
        const res = await lockLineup(env, dance, who.id);
        await refreshDance(env, dance);
        return res;
      }, action === "lock"); // a set's panel redraws itself; the confirm message (lockyes) shows the result

      // On a lock nudge (not the panel) the text stays as it was: only the button comes off.
      return json({
        type: InteractionResponseType.UPDATE_MESSAGE,
        data: {
          content: action === "lockyes"
            ? "🔒 Locking…"
            : interaction.message?.id && interaction.message.id !== dance.panel?.messageId
              ? (interaction.message?.content ?? "")
              : `${interaction.message?.content ?? ""}\n\n${set ? "🎭 Making the role…" : "🔒 Locking…"}`.slice(0, 2000),
          components: [],
          allowed_mentions: { parse: [] },
        },
      });
    case "final": {
      // A dropdown on the pinned panel: the panel redraws itself; problems come privately.
      const ticked = interaction.data?.values ?? [];
      // A Diamonds set: only who was on the dropdown changes, so someone who signed up since it was drawn isn't unticked.
      const shown = set
        ? (interaction.message?.components ?? []).flatMap((r) => r.components ?? []).find((c) => c.custom_id === interaction.data?.custom_id)?.options?.map((op) => op.value)
        : undefined;
      ctx.waitUntil(
        (async () => {
          try {
            const res = await saveFinal(env, dance, ticked, who.id, new Date(), shown?.length ? shown : undefined);
            if (!res.ok || res.notice) {
              await followUp(env, interaction.application_id, interaction.token, { content: res.ok ? res.message : res.reason, flags: MessageFlags.EPHEMERAL, allowed_mentions: { parse: [] } });
            }
          } catch (err) {
            await followUp(env, interaction.application_id, interaction.token, { content: errorText(err), flags: MessageFlags.EPHEMERAL }).catch(() => {});
          }
        })(),
      );
      return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
    }
    case "add":
      return json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: addPickerPayload(danceCustomId("addsel", dance.id)) });
    case "addsel": {
      const ids = interaction.data?.values ?? [];
      const users = interaction.data?.resolved?.users ?? {};
      const members = interaction.data?.resolved?.members ?? {};
      const people = ids
        .filter((id) => !users[id]?.bot)
        .map((id) => ({ id, name: members[id]?.nick || users[id]?.global_name || users[id]?.username || id }));
      if (people.length === 0) return json(ephemeral("Pick a person, not a bot."));
      later(() => addToCast(env, dance, people, who.id), false);
      return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
    }
    case "adjust": {
      const cast = await currentCast(env, dance);
      if (!cast) return json(ephemeral("Couldn't read the lineup."));
      return json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: adjustPickerPayload(cast, danceCustomId("adjsel", dance.id)) });
    }
    case "adjsel": {
      const userId = interaction.data?.values?.[0];
      if (!userId) return json(ephemeral("Pick a dancer."));
      const cast = await currentCast(env, dance);
      const name = cast?.names[userId] ?? "this dancer";
      return json(adjustModal(dance, name, danceCustomId("adjsave", dance.id, userId), cast?.pays[userId]));
    }
    case "adjsave": {
      if (!targetUserId) return json(ephemeral("That form is missing who it's for."));
      const raw = (interaction.data?.components ?? [])
        .flatMap((r) => [...(r.components ?? []), ...(r.component ? [r.component] : [])])
        .find((c) => c.custom_id === PAY_INPUT_ID)?.value;
      const dollars = parseDollars(raw ?? "");
      if (dollars === null) return json(ephemeral("Type an amount in dollars, like 0, 10 or 12.50."));
      later(() => setPays(env, dance, targetUserId, dollars, who.id), false);
      return deferred();
    }
    case "cancel": {
      const roleMade = set ? !!(await getCast(env, dance.id))?.locked : false;
      return json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: cancelConfirmPayload(dance, danceCustomId("cancelyes", dance.id, set ? (roleMade ? "made" : "open") : undefined), roleMade) });
    }
    case "cancelyes":
      // A set: what the director read ("made" or "open") must still be true when they confirm.
      later(() => cancelDance(env, dance, who.id, new Date(), targetUserId === "made" ? true : targetUserId === "open" ? false : undefined), false);
      return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
    case "confirm":
      // On the panel (which redraws itself) or the final-check message (whose button comes off).
      later(() => confirmFinalCheck(env, dance, who.id), true);
      return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
    case "finish":
      return json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: finishConfirmPayload(dance, danceCustomId("finishyes", dance.id)) });
    case "finishyes":
      later(() => finishDance(env, dance, who.id), false);
      return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
  }
}

/* -------------------------------------------------------------------------- */
/* Diamonds sets: Final check and songs                                        */
/* -------------------------------------------------------------------------- */

const SET_ACTION_LIST: readonly SetAction[] = ["fcheck", "songadd", "songnew", "songedit", "songpick", "songsel", "songdel"];

/** Why someone can't sign up for a Diamonds-only set, or null if they can. */
async function diamondsOnly(env: Env, interaction: Interaction, dance: DanceRecord, userId: string): Promise<string | null> {
  const roleId = await getDiamondsRoleId(env);
  // No Diamond role set: /dance new refuses Diamonds-only sets then, so this is a set from before; let them in.
  if (!roleId) return null;
  const hasRole = (interaction.member?.roles ?? []).includes(roleId);
  // Keeping the role only for a set they're already in (setHold.ts) isn't a
  // membership: it doesn't open new Diamonds-only sets.
  const heldOnly = hasRole && heldForSetOnly(await getRecord(env, userId), new Date());
  if (hasRole && !heldOnly) return null;
  if (isDirector(await getDirectorIds(env), userId)) return null;
  if (await getSignup(env, dance.id, userId)) return null;
  if (heldOnly) return HELD_SIGNUP_REFUSAL;
  return `**${dance.name}** sign-ups are for Diamonds. If you think you should be in it, ask a director to add you.`;
}

async function handleSet(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  action: SetAction,
  dance: DanceRecord,
  who: { id: string; name: string },
  slot?: string,
): Promise<Response> {
  // A song's second dropdown carries "~2" after the song's id.
  const songId = slot?.split("~")[0];
  if (!dance.diamonds) return json(ephemeral("That's only for Diamonds sets."));
  if (!(await isEnabled(env, "dance_diamonds"))) return json(ephemeral("Diamonds sets are switched off for now."));
  if (!leaderIds(dance).includes(who.id) && !isDirector(await getDirectorIds(env), who.id)) {
    return json(ephemeral("Only this set's leaders and directors can use the panel."));
  }
  const picker = (cast: Awaited<ReturnType<typeof setCast>>, song: Parameters<typeof songPickerPayload>[2]) =>
    songPickerPayload(dance, cast, song, { select: danceCustomId("songsel", dance.id, song.id), remove: danceCustomId("songdel", dance.id, song.id) });
  const problem = (content: string) =>
    followUp(env, interaction.application_id, interaction.token, { content, flags: MessageFlags.EPHEMERAL, allowed_mentions: { parse: [] } }).catch(() => {});

  switch (action) {
    case "fcheck":
      // On the pinned panel, which redraws itself: only a problem is said.
      ctx.waitUntil(
        (async () => {
          try {
            const res = await openFinalCheck(env, dance);
            if (!res.ok) await problem(res.reason);
          } catch (err) {
            await problem(errorText(err));
          }
        })(),
      );
      return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
    case "songadd":
      return json(songModal(dance, danceCustomId("songnew", dance.id)));
    case "songnew": {
      const raw =
        (interaction.data?.components ?? [])
          .flatMap((r) => [...(r.components ?? []), ...(r.component ? [r.component] : [])])
          .find((c) => c.custom_id === SONG_INPUT_ID)?.value ?? "";
      ctx.waitUntil(
        (async () => {
          let payload: MessagePayload;
          try {
            const res = await addSong(env, dance, raw, who.id);
            payload = res.ok ? asEdit(picker(await setCast(env, dance), res.song)) : { content: res.reason, components: [], allowed_mentions: { parse: [] } };
          } catch (err) {
            payload = { content: errorText(err), components: [] };
          }
          await editOriginalResponse(env, interaction.application_id, interaction.token, payload).catch(() => {});
        })(),
      );
      return deferred();
    }
    case "songedit":
      return json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: songChooserPayload(await getSongs(env, dance.id), danceCustomId("songpick", dance.id)) });
    case "songpick": {
      const id = interaction.data?.values?.[0];
      const song = (await getSongs(env, dance.id)).find((x) => x.id === id);
      if (!song) return json(ephemeral("That song was removed. Press Edit a song again."));
      // Read quickly (this answers at once): after the role is made, sign-ups never change who's ticked.
      const cast = await getCast(env, dance.id);
      if (!cast) return json(ephemeral("Couldn't read the dancers."));
      return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: asEdit(picker(cast, song)) });
    }
    case "songsel": {
      if (!songId) return json(ephemeral("That list is missing which song it's for."));
      const menu = (interaction.message?.components ?? []).flatMap((r) => r.components ?? []).find((c) => c.custom_id === interaction.data?.custom_id);
      const shown = (menu?.options ?? []).map((op) => op.value);
      const ticked = interaction.data?.values ?? [];
      ctx.waitUntil(
        (async () => {
          try {
            const res = await saveSongDancers(env, dance, songId, shown, ticked);
            if (!res.ok) {
              await editOriginalResponse(env, interaction.application_id, interaction.token, { content: res.reason, components: [], allowed_mentions: { parse: [] } }).catch(() => {});
              return;
            }
            await editOriginalResponse(env, interaction.application_id, interaction.token, asEdit(picker(await setCast(env, dance), res.song)));
            if (res.problems.length) await problem(`Saved, but ${res.problems.join("; ")}.`);
          } catch (err) {
            await problem(`${errorText(err)} Press Edit a song and try again.`);
          }
        })(),
      );
      return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
    }
    case "songdel": {
      if (!songId) return json(ephemeral("That button is missing which song it's for."));
      ctx.waitUntil(
        (async () => {
          let content: string;
          try {
            const res = await removeSong(env, dance, songId);
            content = res.ok ? res.message : res.reason;
          } catch (err) {
            content = errorText(err);
          }
          await editOriginalResponse(env, interaction.application_id, interaction.token, { content, components: [], allowed_mentions: { parse: [] } }).catch(() => {});
        })(),
      );
      return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Buttons and forms                                                           */
/* -------------------------------------------------------------------------- */

/** Handles a `dance|…` button or form, or returns null if it isn't one. */
export function routeDanceInteraction(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
): Promise<Response> | null {
  const parsed = parseDanceCustomId(interaction.data?.custom_id ?? "");
  if (!parsed) return null;
  return handle(env, interaction, ctx, parsed.action, parsed.danceId, parsed.userId);
}

async function handle(
  env: Env,
  interaction: Interaction,
  ctx: ExecutionContext,
  action: DanceAction,
  danceId: string,
  targetUserId?: string,
): Promise<Response> {
  if (!(await isEnabled(env, "dances"))) return json(ephemeral(OFF));
  const who = caller(interaction);
  if (!who) return json(ephemeral("Couldn't tell who pressed that."));
  const dance = await getDance(env, danceId);
  if (!dance) {
    return json(ephemeral(action === "post" ? "This preview has expired: drafts last a day. Start the dance again." : "Couldn't find that dance."));
  }

  // Leader: publish or throw away the draft.
  if (action === "post" || action === "discard") {
    const directorIds = await getDirectorIds(env);
    if (who.id !== dance.leaderId && !isDirector(directorIds, who.id)) {
      return json(ephemeral("Only the leader who started this can post it."));
    }
    if (dance.stage !== "draft") {
      return json(ephemeral(dance.stage === "posting" ? "This dance is being posted already." : "This dance has already been posted."));
    }
    // The form lets a trial leader get as far as a preview without one (it's on page 2).
    if (action === "post" && dance.trial && !dance.supportingLeaderId) {
      return json(ephemeral("Trial leaders need a supporting leader. Press **Edit details**, then **Extras**, and pick one."));
    }
    // A form preview's Post carries the draft's revision: an older read means the last change hasn't landed yet.
    const wantRev = targetUserId?.startsWith("r") ? Number(targetUserId.slice(1)) : 0;
    if (action === "post" && wantRev > (dance.rev ?? 0)) {
      return json(ephemeral("Still saving your last change. Press **Post** again in a few seconds."));
    }
    if (action === "post" && dance.diamonds?.openTo === "diamonds" && !(await getDiamondsRoleId(env))) {
      return json(ephemeral("The Diamond role isn't set, so nobody could sign up to a Diamonds-only set. Set it with `/director diamonds config diamond_role` in #diamonds-bot, or make the set open to anyone."));
    }
    if (action === "discard") {
      await discardDraft(env, dance);
      return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: { content: "Discarded. Nothing was posted.", components: [] } });
    }
    // Mark it and take the buttons away first, so a second press can't post twice.
    await claimForPosting(env, dance);
    ctx.waitUntil(
      (async () => {
        // Step 5: what every when2dance tab looks like now, so old highlights
        // don't count. Read alongside posting (it never throws), to keep the
        // whole press inside the time Cloudflare allows.
        const baseline = baselineDance(env, { ...dance, stage: "signups" });
        let content: string;
        let leaderView: (() => Promise<void>) | null = null;
        try {
          const { dance: posted, problems, leaderSignup } = await publishDance(env, dance, undefined, who);
          // The leader was signed up with the post: what Sign up would show them, right away, only for them.
          if (leaderSignup && who.id === posted.leaderId) {
            leaderView = async () => {
              const settings = await getDanceSettings(env);
              const [w2d, credit, venmo] = await Promise.all([when2danceView(env, posted, who), creditView(env, posted, who.id), checksVenmo(env)]);
              const view = signupViewPayload(posted, leaderSignup, {
                now: new Date(),
                venmo,
                ...(settings.when2danceUrl ? { when2danceUrl: settings.when2danceUrl } : {}),
                ...(w2d ? { w2d } : {}),
                ...(credit ? { credit } : {}),
              });
              await followUp(env, interaction.application_id, interaction.token, {
                ...view,
                content: `You're leading **${posted.name}**, so you're signed up and start out ticked in **Pick dancers** too. Not dancing in it? Untick yourself with **Pick dancers**.\n\n${view.content ?? ""}`,
              });
            };
          }
          content = [
            `Posted **${posted.name}**!${posted.threadId ? ` Your private thread is <#${posted.threadId}>.` : ""}${
              posted.signupPost ? ` Sign-ups are open in <#${posted.signupPost.channelId}>.` : ""
            }`,
            ...problems.map((p) => `⚠️ ${p}`),
          ].join("\n");
        } catch (err) {
          content = errorText(err);
        }
        await editOriginalResponse(env, interaction.application_id, interaction.token, {
          content,
          components: [],
          allowed_mentions: { parse: [] },
        });
        await baseline;
        // After the baseline, so their tab's old highlights read the same way as everyone's.
        if (leaderView) await leaderView().catch((err) => console.error("leader sign-up view failed", dance.id, err));
      })(),
    );
    return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: { content: "Posting…", components: [] } });
  }

  if (dance.stage !== "signups") return json(ephemeral("This dance hasn't been posted yet."));

  // Leaders and directors: Edit dance on the sign-up panel (the deposit until anyone pays).
  if (action === "depedit" || action === "depsave") return handleDepositEdit(env, interaction, ctx, action, dance, who);
  if (action === "edit" || action === "edbasics" || action === "edextras" || action === "ed1" || action === "ed2") return handleDanceEdit(env, interaction, ctx, action, dance, who);

  if (action === "pick" || action === "picksel" || action === "picksave" || action === "pickadd" || action === "pickaddsel" || action === "talk" || action === "approve" || action === "channel") {
    return handleLineup(env, interaction, ctx, action, dance, who);
  }
  if (LOCK_ACTIONS.includes(action as LockAction)) {
    return handleLock(env, interaction, ctx, action as LockAction, dance, who, targetUserId);
  }
  if (SET_ACTION_LIST.includes(action as SetAction)) {
    return handleSet(env, interaction, ctx, action as SetAction, dance, who, targetUserId);
  }
  // A Diamonds-only set: someone without the Diamond role can't sign up (anyone already signed up carries on).
  if (dance.diamonds?.openTo === "diamonds" && action !== "recv" && action !== "vmsim" && action !== "vmsimsave") {
    const refusal = await diamondsOnly(env, interaction, dance, who.id);
    if (refusal) return json(ephemeral(refusal));
  }
  const settings = await getDanceSettings(env);
  const venmoOn = await checksVenmo(env);
  const baseOpts = { now: new Date(), venmo: venmoOn, ...(settings.when2danceUrl ? { when2danceUrl: settings.when2danceUrl } : {}) };
  // Step 5's part of the view (their tab, the list, a guess), or nothing while it's off.
  const optsFor = async (choosing = false) => {
    const [w2d, credit] = await Promise.all([when2danceView(env, dance, who, choosing), creditView(env, dance, who.id)]);
    return { ...baseOpts, ...(w2d ? { w2d } : {}), ...(credit ? { credit } : {}) };
  };

  // Step 8, dancer: Use my credit toward the deposit. Updates their view in place.
  if (action === "usecredit") {
    if (!(await moneyOn(env))) return json(ephemeral("Credit is switched off for now."));
    const res = await useCredit(env, dance, who.id);
    if (!res.ok) return json(ephemeral(res.reason));
    const { view } = await signUp(env, dance, who);
    const shown = res.receipt ? { ...view, receipt: res.receipt } : view;
    ctx.waitUntil(afterCreditUsed(env, dance, res.receipt));
    return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: asEdit(signupViewPayload(dance, shown, await optsFor())) });
  }

  // Dancer: open their view. A new message, only for them.
  if (action === "signup") {
    const { view, created } = await signUp(env, dance, who);
    if (created) ctx.waitUntil(refreshDance(env, dance, { signup: view.signup }));
    return json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: signupViewPayload(dance, view, await optsFor()) });
  }

  // Dancer: tick when2dance ("I've filled in", or with step 5 "already up to date"). Updates their view in place.
  if (action === "dates") {
    if (dance.noWhen2dance) return json(ephemeral("This dance doesn't use when2dance."));
    const view = await markDates(env, dance, who);
    ctx.waitUntil(refreshDance(env, dance, { signup: view.signup }));
    return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: asEdit(signupViewPayload(dance, view, await optsFor())) });
  }

  // Step 5, dancer: which when2dance tab is theirs. Saved for every dance.
  if (action === "w2dyes" || action === "w2dtab" || action === "w2dchange" || action === "w2dmake") {
    if (dance.noWhen2dance) return json(ephemeral("This dance doesn't use when2dance."));
    const w2d = await when2danceView(env, dance, who);
    if (!w2d || !w2d.tabs.length) return json(ephemeral("The when2dance check is switched off for now. Use the other button instead."));
    const { view } = await signUp(env, dance, who);
    if (action === "w2dmake") {
      // Their first name, or their whole server name if that's taken (Apps Script decides, under its lock).
      const clean = (n: string) => n.replace(/[^\p{L}\p{N} .-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 40);
      const names = [...new Set([clean(who.name.trim().split(/\s+/)[0] ?? ""), clean(who.name)].filter((n) => n))];
      if (!names.length) return json(ephemeral("Your server name can't be used as a tab name. Ask a director to make your when2dance tab."));
      ctx.waitUntil(
        (async () => {
          let made: Awaited<ReturnType<typeof createWhen2danceTab>>;
          try {
            made = await createWhen2danceTab(env, { spreadsheet: settings.when2danceUrl!, names, userId: who.id });
            if (made.names.length) await putW2dTabs(env, made.names);
            if (!made.tab) {
              await followUp(env, interaction.application_id, interaction.token, {
                content: `There are already tabs called ${names.map((n) => `**${n}**`).join(" and ")}. Pick yours from the list if one is yours, or ask a director to make yours.`,
                flags: MessageFlags.EPHEMERAL,
                allowed_mentions: { parse: [] },
              });
              return;
            }
            await putW2dTab(env, who.id, made.tab);
          } catch (err) {
            await followUp(env, interaction.application_id, interaction.token, {
              content: `Couldn't make your tab: ${err instanceof Error ? err.message : String(err)}`,
              flags: MessageFlags.EPHEMERAL,
            }).catch(() => {});
            return;
          }
          // Made and saved: the rest only shows it.
          try {
            const tabs = made.names.length ? made.names : [...w2d.tabs, made.tab];
            const { lost: _l, ...rest } = w2d;
            await editOriginalResponse(
              env,
              interaction.application_id,
              interaction.token,
              asEdit(signupViewPayload(dance, view, { ...baseOpts, w2d: { ...rest, tabs, tab: made.tab, guess: null } })),
            );
            const link = `${settings.when2danceUrl!.replace(/#.*$/, "")}#gid=${made.gid}`;
            await followUp(env, interaction.application_id, interaction.token, {
              content: `${made.made ? "Made your when2dance tab" : "Found the tab made for you"}, **${made.tab}**: [open it](${link}) and colour in the times you're free. Your sign-up ticks itself within about 15 minutes.`,
              flags: MessageFlags.EPHEMERAL | MessageFlags.SUPPRESS_EMBEDS,
              allowed_mentions: { parse: [] },
            });
          } catch (err) {
            console.error("when2dance make-tab view failed", err);
          }
        })(),
      );
      return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
    }
    if (action === "w2dchange") {
      return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: asEdit(signupViewPayload(dance, view, await optsFor(true))) });
    }
    // "Yes" carries the tab its button named, so a list that changed since can't save another one.
    const tab = action === "w2dyes" ? (targetUserId ?? guessTab(who.name, w2d.tabs)) : (interaction.data?.values ?? [])[0];
    if (!tab || !w2d.tabs.includes(tab)) return json(ephemeral("Couldn't find that tab. Press Sign up again and pick it from the list."));
    await putW2dTab(env, who.id, tab);
    const { lost: _lost, ...rest } = w2d;
    return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: asEdit(signupViewPayload(dance, view, { ...baseOpts, w2d: { ...rest, tab, guess: null } })) });
  }

  if (action === "zelle") return json(zelleModal(dance));

  // Step 6, test dances: a made-up Venmo payment, run through the same matching as a real email.
  if (action === "vmsim") {
    if (!dance.test || !venmoOn) return json(ephemeral("Simulate Venmo payment is only for test dances, with the Venmo check on."));
    return json(simulateModal(dance, who.name, danceCustomId("vmsimsave", dance.id)));
  }
  if (action === "vmsimsave") {
    if (!dance.test || !venmoOn) return json(ephemeral("Simulate Venmo payment is only for test dances, with the Venmo check on."));
    const fields = Object.fromEntries(
      (interaction.data?.components ?? [])
        .flatMap((r) => [...(r.components ?? []), ...(r.component ? [r.component] : [])])
        .map((c) => [c.custom_id ?? "", c.value ?? ""]),
    );
    const sim = simulatedPayment(
      { payer: fields[SIM_PAYER], amount: fields[SIM_AMOUNT], note: fields[SIM_NOTE] },
      `sim-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      new Date(),
    );
    if (!sim.ok) return json(ephemeral(sim.reason));
    ctx.waitUntil(
      (async () => {
        let content: string;
        try {
          const outcome = await simulatePayment(env, sim.payment);
          content =
            outcome.kind === "ticked"
              ? `🧪 Simulated: the bot matched it and ticked <@${outcome.userId}>'s deposit. It's noted in #member-deposits.`
              : `🧪 Simulated: the bot couldn't tick it (${outcome.reason}), so it asked the directors in #member-deposits.`;
        } catch (err) {
          content = errorText(err);
        }
        await editOriginalResponse(env, interaction.application_id, interaction.token, { content, allowed_mentions: { parse: [] } });
      })(),
    );
    return deferred();
  }

  if (action === "venmo" || action === "zelle-save") {
    let screenshot: { url: string; filename: string } | undefined;
    if (action === "zelle-save") {
      const ids = (interaction.data?.components ?? []).flatMap((c) =>
        c.component?.custom_id === ZELLE_UPLOAD_ID ? (c.component.values ?? []) : [],
      );
      const file = ids.length ? interaction.data?.resolved?.attachments?.[ids[0]!] : undefined;
      if (!file) return json(ephemeral("The screenshot didn't come through. Press Paid by Zelle and try again."));
      screenshot = { url: file.url, filename: file.filename || "zelle.png" };
    }
    ctx.waitUntil(
      (async () => {
        try {
          const view = await markPaid(env, dance, who, action === "venmo" ? "venmo" : "zelle", screenshot);
          await editOriginalResponse(env, interaction.application_id, interaction.token, asEdit(signupViewPayload(dance, view, await optsFor())));
          await refreshDance(env, dance, { signup: view.signup });
        } catch (err) {
          // Their sign-up message keeps its buttons; the error comes separately.
          await followUp(env, interaction.application_id, interaction.token, {
            content: `${errorText(err)} Please try again, and tell your leader if it keeps happening.`,
            flags: MessageFlags.EPHEMERAL,
          }).catch(() => {});
        }
      })(),
    );
    return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
  }

  // Director: the money arrived. Updates the #member-deposits message.
  if (action === "recv") {
    if (!targetUserId) return json(ephemeral("That button is missing who paid."));
    const directorIds = await getDirectorIds(env);
    if (!isDirector(directorIds, who.id)) return json(ephemeral("Only directors can confirm deposits."));
    ctx.waitUntil(
      (async () => {
        try {
          const res = await receive(env, dance, targetUserId, who.id);
          if (!res.ok) return;
          await editOriginalResponse(env, interaction.application_id, interaction.token, res.message);
          await refreshDance(env, dance, {
            receipt: res.receipt,
            ...(res.signup ? { signup: res.signup } : {}),
          });
        } catch (err) {
          console.error("dance receive failed", dance.id, targetUserId, err);
        }
      })(),
    );
    return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
  }

  return json(ephemeral("Unknown dance button."));
}

