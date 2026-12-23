/**
 * Dance leader tools, build step 7: moving to Active, the final check, and
 * finishing. Does things (KV, Discord). Rules and words are in finish.ts.
 *
 * Off while `dance_finish` is off (and needs `dances`, `dance_lineup` and
 * `dance_lock`, since only locked dances get here). Dances locked before this
 * was switched on: one already in Promoting gets its final check on the first
 * run; one already in Finished is left alone (Finished only counts when a
 * channel arrives there); one in Confirmed past its first rehearsal moves to
 * Active.
 */
import { isEnabled } from "../config/flags";
import { getTimeZone } from "../config/settings";
import { matchChannel } from "../discord/channelName";
import { deleteRole, listGuildChannels, moveChannel, postMessage } from "../discord/rest";
import type { Env } from "../env";
import { firstRehearsal, localToday } from "./bookings";
import { danceCustomId, type DanceRecord } from "./dance";
import {
  clearButtons,
  getBookings,
  getCast,
  getDanceSettings,
  getLineup,
  listDances,
  refreshDance,
  updateCast,
} from "./danceFlow";
import {
  ACTIVE_CATEGORY,
  PROMOTING_CATEGORY,
  confirmedNote,
  finalCheckPayload,
  finishAction,
  finishedNote,
  whereIs,
  type FinishAction,
} from "./finish";
import { FINISHED_CATEGORY, panelUrl } from "./lockFlow";
import { moneyOn, settleAtFinish } from "./moneyFlow";
import { deleteSongRoles } from "./diamondSetFlow";
import type { CastRecord } from "./lock";

type Outcome = { ok: true; message: string; notice?: boolean } | { ok: false; reason: string };

export async function finishOn(env: Env): Promise<boolean> {
  for (const flag of ["dances", "dance_lineup", "dance_lock", "dance_finish"] as const) {
    if (!(await isEnabled(env, flag))) return false;
  }
  return true;
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The dance categories' ids, by name, from one read of the server's channels. */
function categoryIds(channels: { id: string; name: string; type: number }[]): Record<string, string | undefined> {
  const cats = channels.filter((c) => c.type === 4);
  const out: Record<string, string | undefined> = {};
  for (const name of [ACTIVE_CATEGORY, PROMOTING_CATEGORY, FINISHED_CATEGORY]) {
    const m = matchChannel(cats, name);
    out[name] = m.ok ? m.id : undefined;
  }
  return out;
}

/** Posts the final check in the leader thread; it points to the confirm button on the control panel. */
async function postFinalCheck(env: Env, dance: DanceRecord, cast: CastRecord, again: boolean): Promise<string | undefined> {
  if (!dance.threadId) return undefined;
  const [settings, bookings] = await Promise.all([
    getDanceSettings(env),
    isEnabled(env, "dance_calendar").then((on) => (on ? getBookings(env, dance.id) : null)),
  ]);
  const msg = await postMessage(
    env,
    dance.threadId,
    finalCheckPayload(dance, cast, bookings?.rehearsals ?? null, settings.bookingUrl, panelUrl(env, dance), again, await isEnabled(env, "dance_stage_posts")),
  );
  return msg.id;
}

export interface FinishTickResult {
  skipped?: string;
  activated?: number;
  checks?: number;
  finished?: number;
  bounced?: number;
  failed?: string[];
}

/**
 * Every 15 minutes: where each locked, unfinished dance's channel is, and
 * what that means. One read of the server's channels, and only when there's
 * such a dance.
 */
export async function runFinishTick(env: Env, now = new Date()): Promise<FinishTickResult> {
  if (!(await finishOn(env))) return { skipped: "switched off" };
  let result: FinishTickResult;
  try {
    result = await finishTick(env, now);
  } catch (err) {
    await saveLastTick(env, now, { failed: [errText(err)] });
    throw err;
  }
  await saveLastTick(env, now, result);
  return result;
}

const LAST_TICK_KEY = "dance-finish:last";

/**
 * Kept for /dance setup, so a failure isn't only in the Worker's logs.
 * Written only when the result changes or the last one is half an hour old,
 * so a quiet check doesn't use a KV write every 15 minutes.
 */
async function saveLastTick(env: Env, now: Date, result: FinishTickResult): Promise<void> {
  try {
    const body = { ...result, failed: result.failed ?? [] };
    const last = (await env.KV.get(LAST_TICK_KEY, "json")) as (FinishTickResult & { at: string }) | null;
    const same = last && JSON.stringify({ ...last, at: undefined, failed: last.failed ?? [] }) === JSON.stringify({ ...body, at: undefined });
    if (same && now.getTime() - Date.parse(last.at) < 30 * 60_000) return;
    await env.KV.put(LAST_TICK_KEY, JSON.stringify({ ...body, at: now.toISOString() }));
  } catch {
    // Only for setup's report; never stops the check.
  }
}

async function finishTick(env: Env, now: Date): Promise<FinishTickResult> {
  const open: { dance: DanceRecord; channelId: string; cast: CastRecord }[] = [];
  for (const dance of await listDances(env)) {
    if (dance.stage !== "signups") continue;
    const [lineup, cast] = await Promise.all([getLineup(env, dance.id), getCast(env, dance.id)]);
    if (lineup?.channel && cast?.locked && !cast.cancelled && !cast.finished) open.push({ dance, channelId: lineup.channel.id, cast });
  }
  if (open.length === 0) return { activated: 0, checks: 0, finished: 0, bounced: 0 };

  const channels = await listGuildChannels(env, env.GUILD_DANCE_ID);
  const cats = categoryIds(channels);
  const catName = new Map(channels.filter((c) => c.type === 4).map((c) => [c.id, c.name]));
  const today = localToday(now, await getTimeZone(env)).toISOString().slice(0, 10);
  const calendarOn = await isEnabled(env, "dance_calendar");
  const out = { activated: 0, checks: 0, finished: 0, bounced: 0, failed: [] as string[] };

  for (const { dance, channelId, cast } of open) {
    const channel = channels.find((c) => c.id === channelId);
    if (!channel) continue; // deleted: nothing to follow
    const where = whereIs(channel.parent_id ? catName.get(channel.parent_id) : undefined);
    const first = calendarOn && (where === "confirming" || where === "confirmed") ? firstRehearsal(await getBookings(env, dance.id)) : undefined;
    const action: FinishAction | null = finishAction(cast, where, today, first);
    try {
      // Where it is now, so Finished only counts on arriving there.
      if (cast.seenIn !== where) await updateCast(env, dance.id, (cur) => (cur.seenIn === where ? null : { ...cur, seenIn: where }), now);
      if (!action) continue;
      if (action === "activate") {
        const to = cats[ACTIVE_CATEGORY];
        if (!to) throw new Error(`couldn't find the ${ACTIVE_CATEGORY} category`);
        await moveChannel(env, channelId, to);
        const saved = await updateCast(env, dance.id, (cur) => ({ ...cur, activeAt: now.toISOString() }), now);
        // The card names the channel's category, so it's redrawn.
        if (saved) await refreshDance(env, dance, { cast: saved }, now);
        out.activated++;
      } else if (action === "final-check") {
        // Marked first, so a slow post can't be posted twice by the next tick.
        const marked = await updateCast(env, dance.id, (cur) => ((cur.finalCheck && !cur.finalCheck.failed) || cur.finished ? null : { ...cur, finalCheck: { at: now.toISOString() } }), now);
        if (!marked) continue;
        let messageId: string | undefined;
        try {
          messageId = await postFinalCheck(env, dance, marked, false);
        } catch (err) {
          // Not posted: marked failed, so the next check tries again.
          await updateCast(env, dance.id, (cur) => ({ ...cur, finalCheck: { at: now.toISOString(), failed: true } }), now).catch(() => null);
          throw err;
        }
        const saved = await updateCast(env, dance.id, (cur) => ({ ...cur, finalCheck: { at: cur.finalCheck?.at ?? now.toISOString(), ...(messageId ? { messageId } : {}) } }), now);
        await refreshDance(env, dance, { cast: saved ?? marked }, now);
        out.checks++;
      } else if (action === "finish") {
        await finishDance(env, dance, "channel", now, { alreadyMoved: true });
        out.finished++;
      } else {
        // Dragged to Finished before the final check was confirmed: back to Promoting.
        const to = cats[PROMOTING_CATEGORY];
        const problems: string[] = [];
        if (to) await moveChannel(env, channelId, to).catch((err) => problems.push(`couldn't move it back (${errText(err)})`));
        else problems.push(`couldn't find the ${PROMOTING_CATEGORY} category`);
        const saved = await updateCast(
          env,
          dance.id,
          (cur) => ({ ...cur, ...(to && !problems.length ? { seenIn: "promoting" } : {}), finalCheck: cur.finalCheck ?? { at: now.toISOString() } }),
          now,
        );
        // The old button comes off; the new message carries it.
        await clearButtons(env, dance.id, ["confirm"]);
        await postFinalCheck(env, dance, saved ?? cast, true);
        if (problems.length && dance.threadId) await postMessage(env, dance.threadId, { content: `⚠️ ${problems.join("; ")}.`, allowed_mentions: { parse: [] } }).catch(() => {});
        await refreshDance(env, dance, saved ? { cast: saved } : {}, now);
        out.bounced++;
      }
    } catch (err) {
      out.failed.push(`${dance.name}: ${errText(err)}`);
      console.error("finish tick failed", dance.id, action, err);
    }
  }
  return out.failed.length ? out : { activated: out.activated, checks: out.checks, finished: out.finished, bounced: out.bounced };
}


/** I confirm the dancers and booked studios are accurate. */
export async function confirmFinalCheck(env: Env, dance: DanceRecord, by: string, now = new Date()): Promise<Outcome> {
  let refusal = "Couldn't read the lineup.";
  const after = await updateCast(env, dance.id, (cur) => {
    if (cur.cancelled) refusal = "This dance was cancelled.";
    else if (cur.finished) refusal = "This dance is already finished.";
    else if (!cur.locked) refusal = "Lock the lineup first.";
    else if (!cur.finalCheck) refusal = dance.diamonds ? "Press Final check first." : "The final check opens once the channel is moved to Promoting Dances.";
    else if (cur.confirmed) refusal = `Already confirmed by <@${cur.confirmed.by}>.`;
    else return { ...cur, confirmed: { by, at: now.toISOString(), final: [...cur.final] }, updatedAt: now.toISOString() };
    return null;
  }, now);
  if (!after) return { ok: false, reason: refusal };
  const bookings = (await isEnabled(env, "dance_calendar")) ? await getBookings(env, dance.id) : null;
  // A Diamonds set: no promoting; Finish dance is right there on the panel.
  const next = dance.diamonds ? "Confirmed. Press Finish dance when you're ready." : "Confirmed. Press Finish dance once promoting is done.";
  if (dance.threadId) await postMessage(env, dance.threadId, confirmedNote(after, by, bookings ? bookings.cost : null)).catch(() => {});
  await clearButtons(env, dance.id, ["confirm"]);
  await refreshDance(env, dance, { cast: after }, now);
  return { ok: true, message: next };
}

/**
 * Finish dance (the panel button, or the channel dragged to Finished once
 * confirmed): the role is deleted and the channel moved to Finished Dances.
 * Settling the money is step 8.
 */
export async function finishDance(
  env: Env,
  dance: DanceRecord,
  by: string,
  now = new Date(),
  opts: { alreadyMoved?: boolean } = {},
): Promise<Outcome> {
  let refusal = "Couldn't read the lineup.";
  const after = await updateCast(env, dance.id, (cur) => {
    if (cur.cancelled) refusal = "This dance was cancelled.";
    else if (cur.finished) refusal = "This dance is already finished.";
    else if (!cur.confirmed) refusal = "Confirm the final dancers and booked studios first.";
    else return { ...cur, finished: { by, at: now.toISOString() }, updatedAt: now.toISOString() };
    return null;
  }, now);
  if (!after) return { ok: false, reason: refusal };
  const problems: string[] = [];
  if (after.roleId) {
    await deleteRole(env, env.GUILD_DANCE_ID, after.roleId).catch((err) => problems.push(`couldn't delete the dance role <@&${after.roleId}> (${errText(err)}); a director can delete it by hand`));
  }
  if (dance.diamonds) problems.push(...(await deleteSongRoles(env, dance.id)));
  if (!opts.alreadyMoved) {
    const lineup = await getLineup(env, dance.id);
    if (lineup?.channel) {
      try {
        const cats = categoryIds(await listGuildChannels(env, env.GUILD_DANCE_ID));
        const to = cats[FINISHED_CATEGORY];
        if (to) await moveChannel(env, lineup.channel.id, to);
        else problems.push(`couldn't find the ${FINISHED_CATEGORY} category, so the channel stayed where it was`);
      } catch (err) {
        problems.push(`couldn't move the channel (${errText(err)})`);
      }
    }
  }
  // Step 8: the money table for a director to read and send.
  const money = await settleAtFinish(env, dance, now);
  if (money) problems.push(money);
  const settling = await moneyOn(env);
  if (dance.threadId) await postMessage(env, dance.threadId, finishedNote(dance, by, problems, settling, await isEnabled(env, "dance_stage_posts"))).catch(() => {});
  await clearButtons(env, dance.id, ["confirm"]);
  await refreshDance(env, dance, { cast: after }, now);
  return problems.length
    ? { ok: true, message: `Finished, but: ${problems.join("; ")}.`, notice: true }
    : { ok: true, message: dance.diamonds ? "Finished! The set and song roles are deleted." : "Finished! The dance role is deleted." };
}

/**
 * For `/dance setup`: one line per locked, unfinished dance saying where its
 * channel is and what the 15-minute check will do with it, or why it won't.
 */
export async function finishDiagnosis(
  env: Env,
  now = new Date(),
  justSet: Partial<Record<"dances" | "dance_lineup" | "dance_lock" | "dance_finish" | "dance_calendar", boolean>> = {},
): Promise<{ ok: boolean; line: string }[]> {
  // Flags just switched by this same command win over the minute-cached read.
  const flag = async (f: keyof typeof justSet) => justSet[f] ?? (await isEnabled(env, f));
  const offNeeded = [];
  for (const [f, opt] of [["dances", "switched_on"], ["dance_lineup", "lineup_switched_on"], ["dance_lock", "lock_switched_on"], ["dance_finish", "finish_switched_on"]] as const) {
    if (!(await flag(f))) offNeeded.push(`\`${opt}:true\``);
  }
  const finish = offNeeded.length === 0;
  const calendar = await flag("dance_calendar");
  const out: { ok: boolean; line: string }[] = [];
  const open: { dance: DanceRecord; channelId?: string; cast: CastRecord }[] = [];
  for (const dance of await listDances(env)) {
    // A Diamonds set has no channel to follow: its final check is a button on the panel.
    if (dance.stage !== "signups" || dance.diamonds) continue;
    const [lineup, cast] = await Promise.all([getLineup(env, dance.id), getCast(env, dance.id)]);
    if (cast?.locked && !cast.cancelled && !cast.finished) open.push({ dance, channelId: lineup?.channel?.id, cast });
  }
  if (!open.length) return out;
  const last = (await env.KV.get(LAST_TICK_KEY, "json")) as (FinishTickResult & { at: string }) | null;
  // Not right after the switch was flipped: an old result would only confuse.
  if (finish && justSet.dance_finish === undefined) {
    const mins = last ? Math.round((now.getTime() - Date.parse(last.at)) / 60000) : null;
    out.push(
      !last
        ? { ok: false, line: "The 15-minute check hasn't run since this update. Give it 15 minutes and run setup again." }
        : last.failed?.length
          ? { ok: false, line: `The last 15-minute check (${mins} min ago) hit a problem: ${last.failed.slice(0, 3).join("; ").slice(0, 600)}` }
          : { ok: mins! <= 50, line: `The last 15-minute check ran ${mins} min ago${mins! > 50 ? ", which is longer than it should be" : ""}.` },
    );
  }
  let channels: Awaited<ReturnType<typeof listGuildChannels>> = [];
  try {
    channels = await listGuildChannels(env, env.GUILD_DANCE_ID);
  } catch (err) {
    return [{ ok: false, line: `Couldn't read the dance server's channels: ${errText(err)}` }];
  }
  const catName = new Map(channels.filter((c) => c.type === 4).map((c) => [c.id, c.name]));
  const hasActive = !!categoryIds(channels)[ACTIVE_CATEGORY];
  const today = localToday(now, await getTimeZone(env)).toISOString().slice(0, 10);
  for (const { dance, channelId, cast } of open) {
    const say = (ok: boolean, why: string) => out.push({ ok, line: `**${dance.name}**: ${why}` });
    if (!channelId) { say(false, "locked, but the bot has no channel saved for it."); continue; }
    const channel = channels.find((c) => c.id === channelId);
    if (!channel) { say(true, `its channel isn't in the server anymore, so the bot ignores it. Nothing to do.`); continue; }
    const cat = channel.parent_id ? catName.get(channel.parent_id) : undefined;
    const where = whereIs(cat);
    const place = cat ? `in ${cat}` : "not in a category";
    if (!finish) { say(false, `${place}. Moving to Active is off: run \`/dance setup\` with ${offNeeded.join(", ")}.`); continue; }
    if (where === "confirming" || where === "confirmed") {
      if (cast.finalCheck) { say(false, `${place}, but it already reached Promoting once (its final check was posted), so the bot won't move it to Active. Drag it back to Promoting.`); continue; }
      if (cast.activeAt) { say(false, `${place}, but the bot already moved it to Active once (${cast.activeAt.slice(0, 10)}), so it won't move it again. Drag it by hand.`); continue; }
      if (!calendar) { say(false, `${place}. It moves on the first rehearsal day, which comes from the booking sheet, and the calendar (step 4) is off: run \`/dance setup calendar_switched_on:true\`.`); continue; }
      const bookings = await getBookings(env, dance.id);
      const first = firstRehearsal(bookings);
      if (!bookings) { say(false, `${place}. The bot hasn't read any booking sheet rows for it yet. The Apps Script timer sends the sheet every 15 minutes; check that it's running and that the Dance column says "${dance.name}".`); continue; }
      if (!first) { say(false, `${place}. The booking sheet has no rows the bot could read for it${bookings.unreadable?.length ? ` (couldn't read: ${bookings.unreadable.slice(0, 3).join(", ")}${bookings.unreadable.length > 3 ? ` and ${bookings.unreadable.length - 3} more` : ""})` : ""}. Last read ${bookings.readAt.slice(0, 16).replace("T", " ")} UTC.`); continue; }
      if (today < first) { say(true, `${place}. Moves to Active on its first rehearsal day, ${first} (today is ${today}).`); continue; }
      if (!hasActive) { say(false, `${place}. First rehearsal was ${first}, but the bot can't find the ${ACTIVE_CATEGORY} category to move it into.`); continue; }
      say(true, `${place}. First rehearsal was ${first}, so it moves to Active at the next 15-minute check.`);
    } else if (where === "active") say(true, `${place}. Waiting to be dragged to Promoting.`);
    else if (where === "promoting") say(true, `${place}. ${cast.confirmed ? "Final check confirmed; press Finish dance when promoting is done." : cast.finalCheck && !cast.finalCheck.failed ? "Final check posted, waiting for the leader." : "Final check posts at the next 15-minute check."}`);
    else if (where === "finished")
      say(
        !(!cast.seenIn || cast.seenIn === "finished"),
        !cast.seenIn || cast.seenIn === "finished"
          ? `${place}, but the bot only acts when a channel arrives there, so it's leaving this one alone. Drag it to Promoting, then press Finish dance once the final check is confirmed.`
          : `${place}. Finishes at the next check if confirmed, otherwise goes back to Promoting.`,
      );
    else say(false, `${place}, which isn't one of the five dance categories, so the bot leaves it alone.`);
  }
  return out;
}
