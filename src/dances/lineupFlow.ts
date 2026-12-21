/**
 * Dance leader tools, build step 2: the lineup. Does things (KV, Discord).
 * The rules and words are in lineup.ts; who may press what is checked in
 * danceHandlers.ts.
 *
 * The lineup has its own key (`dance-lineup:<id>`), so sign-ups and payments
 * never overwrite it. Two people changing picks at the same moment is
 * last-write-wins per dropdown, which the leader and AD can see and redo.
 */
import { isEnabled } from "../config/flags";
import { matchChannel } from "../discord/channelName";
import { createTextChannel, listGuildChannels, postMessage, reactionUsers } from "../discord/rest";
import { splitPayload } from "../discord/split";
import type { Env } from "../env";
import { danceCustomId, dayLabel, isReady, lineupCustomId, missing, parseMessageLink, type DanceRecord } from "./dance";
import {
  getDanceSettings,
  getJobMarks,
  getLineup,
  listDances,
  listSignups,
  putJobMarks,
  putLineup,
  refreshDance,
} from "./danceFlow";
import {
  applyMenu,
  approvedPayload,
  candidates,
  channelNameFor,
  deadlineTagPayload,
  emptyLineup,
  isApproved,
  lineupPostPayload,
  morningActions,
  nudgePayload,
  pickerPayload,
  reminderPayload,
  talkPayload,
  type Candidate,
  type LineupRecord,
} from "./lineup";

export const CONFIRMING_CATEGORY = "Confirming Dances";

/** Everyone who reacted 🔥 or 🤍 on the dump post, with names. */
export async function interestedPeople(env: Env, dance: Pick<DanceRecord, "dumpUrl">): Promise<{ id: string; name: string }[]> {
  const link = dance.dumpUrl ? parseMessageLink(dance.dumpUrl) : null;
  if (!link) return [];
  const all = new Map<string, string>();
  for (const emoji of ["🔥", "🤍"]) {
    let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const got = await reactionUsers(env, link.channelId, link.messageId, emoji, after).catch(() => []);
      for (const u of got) if (!u.bot) all.set(u.id, u.name);
      if (got.length < 100) break;
      after = got[got.length - 1]!.id;
    }
  }
  return [...all].map(([id, name]) => ({ id, name }));
}

export async function loadCandidates(env: Env, dance: DanceRecord, lineup: LineupRecord | null): Promise<Candidate[]> {
  const [views, interested] = await Promise.all([listSignups(env, dance.id), interestedPeople(env, dance)]);
  return candidates(views, (v) => missing(dance, v), interested, lineup);
}

/** The Pick dancers dropdowns, as they stand now. */
export async function pickerFor(env: Env, dance: DanceRecord, lineup?: LineupRecord | null) {
  const current = lineup !== undefined ? lineup : await getLineup(env, dance.id);
  const cands = await loadCandidates(env, dance, current);
  return pickerPayload(dance, cands, current, (page) => danceCustomId("picksel", dance.id, String(page)));
}

/**
 * Saves one dropdown's ticks. `onMenu` is who that dropdown offered, read back
 * from the message the person was looking at, so a sign-up arriving in
 * between can't shift who counts as unticked.
 */
export async function savePicks(
  env: Env,
  dance: DanceRecord,
  onMenu: { id: string; name: string }[],
  ticked: string[],
  by: string,
  now = new Date(),
): Promise<LineupRecord> {
  const lineup = (await getLineup(env, dance.id)) ?? emptyLineup(dance.id);
  if (lineup.channel) return lineup;
  const asCands: Candidate[] = onMenu.map((p) => ({ ...p, signedUp: false, missing: [], interested: false }));
  const next = applyMenu(lineup, asCands, ticked, by, now);
  await putLineup(env, next);
  await refreshDance(env, dance, { lineup: next }, now);
  return next;
}

type Outcome = { ok: true; message: string } | { ok: false; reason: string };

/** Talk lineup over with the AD: posts the lineup in the thread, tagging the AD. */
export async function talkToAd(env: Env, dance: DanceRecord, by: string, now = new Date()): Promise<Outcome> {
  const lineup = await getLineup(env, dance.id);
  if (!lineup || lineup.picked.length === 0) return { ok: false, reason: "Pick at least one dancer first." };
  if (lineup.channel) return { ok: false, reason: "The lineup has already been posted." };
  if (!dance.threadId) return { ok: false, reason: "This dance has no private thread to talk in." };
  const settings = await getDanceSettings(env);
  await postMessage(env, dance.threadId, talkPayload(dance, lineup, settings.adIds, by, lineupCustomId(dance, "approve")));
  const next: LineupRecord = { ...lineup, sentToAdAt: now.toISOString() };
  delete next.nudgedAt;
  await putLineup(env, next);
  await refreshDance(env, dance, { lineup: next }, now);
  return { ok: true, message: `Posted the lineup in <#${dance.threadId}> and tagged the AD.` };
}

/** Approve lineup: records who approved this exact lineup and tags the leaders. */
export async function approveLineup(env: Env, dance: DanceRecord, by: string, now = new Date()): Promise<Outcome> {
  const lineup = await getLineup(env, dance.id);
  if (!lineup || lineup.picked.length === 0) return { ok: false, reason: "There's no lineup to approve yet." };
  if (lineup.channel) return { ok: false, reason: "The lineup has already been posted." };
  if (isApproved(lineup)) return { ok: false, reason: `<@${lineup.approved!.by}> already approved this lineup.` };
  const next: LineupRecord = { ...lineup, approved: { by, at: now.toISOString(), picked: [...lineup.picked] } };
  await putLineup(env, next);
  if (dance.threadId) await postMessage(env, dance.threadId, approvedPayload(dance, next, by, lineupCustomId(dance, "channel")));
  await refreshDance(env, dance, { lineup: next }, now);
  return { ok: true, message: `Approved the lineup (${next.picked.length}). The leader was tagged to create the channel.` };
}

/** Long enough for a slow Create channel to finish, short enough to retry after a crash. */
const CREATING_HOLD_MS = 2 * 60_000;

/** Create channel & post lineup: a channel in Confirming Dances with the lineup in it. */
export async function createDanceChannel(env: Env, dance: DanceRecord, now = new Date()): Promise<Outcome> {
  const lineup = await getLineup(env, dance.id);
  if (lineup?.channel) return { ok: false, reason: `The channel is already made: <#${lineup.channel.id}>.` };
  if (!isApproved(lineup)) {
    return { ok: false, reason: "The lineup needs a director's approval first (or again, if it changed since)." };
  }
  if (lineup!.creatingAt && now.getTime() - Date.parse(lineup!.creatingAt) < CREATING_HOLD_MS) {
    return { ok: false, reason: "The channel is being made already. Give it a minute." };
  }
  const claimed: LineupRecord = { ...lineup!, creatingAt: now.toISOString() };
  await putLineup(env, claimed);

  const channels = await listGuildChannels(env, env.GUILD_DANCE_ID);
  const category = matchChannel(
    channels.filter((c) => c.type === 4),
    CONFIRMING_CATEGORY,
  );
  if (!category.ok) {
    await putLineup(env, { ...claimed, creatingAt: "" });
    return { ok: false, reason: `Couldn't find the ${CONFIRMING_CATEGORY} category: ${category.reason}` };
  }
  const name = channelNameFor(dance.name, channels.map((c) => c.name));
  const channel = await createTextChannel(env, env.GUILD_DANCE_ID, name, category.id);
  const done: LineupRecord = { ...claimed, channel: { id: channel.id, name: channel.name, at: now.toISOString() } };
  delete done.creatingAt;
  // Saved before posting, so a failed post can't lead to a second channel.
  await putLineup(env, done);
  const problems: string[] = [];
  try {
    for (const part of splitPayload(lineupPostPayload(dance, done.picked))) await postMessage(env, channel.id, part);
  } catch (err) {
    problems.push(` The lineup couldn't be posted there (${err instanceof Error ? err.message : String(err)}); post it by hand.`);
  }
  await refreshDance(env, dance, { lineup: done }, now);
  return { ok: true, message: `Made <#${channel.id}> in ${category.name} and posted the lineup.${problems.join("")}` };
}

/**
 * The morning job: the day before the deadline, remind whoever has something
 * left; once the deadline has passed, tag the leaders to pick; a day after
 * Talk with no approval, tag the AD once more.
 */
export async function runDancesDaily(env: Env, now = new Date()): Promise<Record<string, number | string>> {
  if (!(await isEnabled(env, "dances")) || !(await isEnabled(env, "dance_lineup"))) return { skipped: "switched off" };
  const settings = await getDanceSettings(env);
  const counts = { reminders: 0, deadlineTags: 0, nudges: 0, failed: 0 };
  for (const dance of await listDances(env)) {
    if (dance.stage !== "signups") continue;
    try {
      const [lineup, marks] = await Promise.all([getLineup(env, dance.id), getJobMarks(env, dance.id)]);
      const actions = morningActions(dance, lineup, marks, now);
      if (actions.length === 0) continue;
      const nextMarks = { ...marks };
      if (actions.includes("remind")) {
        const views = await listSignups(env, dance.id);
        const todo = views.filter((v) => !isReady(dance, v)).map((v) => ({ id: v.signup.userId, missing: missing(dance, v) }));
        const msg = reminderPayload(dance, todo, dayLabel(dance.deadline));
        const where = dance.signupPost?.threadId ?? dance.signupPost?.channelId;
        if (msg && where) {
          for (const part of splitPayload(msg)) await postMessage(env, where, part);
          counts.reminders++;
        }
        nextMarks.remindedAt = now.toISOString();
      }
      if (actions.includes("deadline") && dance.threadId) {
        const signedUp = (await listSignups(env, dance.id)).length;
        await postMessage(env, dance.threadId, deadlineTagPayload(dance, signedUp, lineupCustomId(dance, "pick")));
        nextMarks.deadlineTaggedAt = now.toISOString();
        counts.deadlineTags++;
      }
      if (actions.includes("nudge") && lineup && dance.threadId) {
        await postMessage(env, dance.threadId, nudgePayload(dance, lineup, settings.adIds, lineupCustomId(dance, "approve")));
        await putLineup(env, { ...lineup, nudgedAt: now.toISOString() });
        counts.nudges++;
      }
      if (nextMarks.remindedAt !== marks.remindedAt || nextMarks.deadlineTaggedAt !== marks.deadlineTaggedAt) {
        await putJobMarks(env, dance.id, nextMarks);
      }
      if (actions.includes("deadline")) await refreshDance(env, dance, {}, now);
    } catch (err) {
      counts.failed++;
      console.error("dances daily failed", dance.id, err);
    }
  }
  return counts;
}
