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
import { createTextChannel, DiscordError, editMessage, listGuildChannels, listGuildMembers, postMessage, reactionUsers } from "../discord/rest";
import { getSubunitRoleId } from "../config/directors";
import { loadPast, monthEnd, PAST_DANCES, type MemberLike, type PastLoaded } from "./pastDances";
import { splitPayload } from "../discord/split";
import type { Env } from "../env";
import { lockMorning } from "./lockFlow";
import { danceCustomId, dayLabel, isReady, lineupCustomId, missing, parseMessageLink, signupPostPayload, type DanceRecord } from "./dance";
import { dancedBy } from "./finish";
import {
  clearButtons,
  getCast,
  getDanceSettings,
  getJobMarks,
  getLineup,
  listDances,
  listSignups,
  putJobMarks,
  signupLineupSince,
  refreshDance,
  signUp,
  updateLineup,
} from "./danceFlow";
import type { SignupRecord } from "./dance";
import {
  absorbSignups,
  addedToLineupPayload,
  applyMenu,
  emptyLineup,
  approvedPayload,
  candidates,
  channelNameFor,
  DANCE_COUNT_DAYS,
  deadlineTagPayload,
  isApproved,
  isSavedByPerson,
  lineupPostPayload,
  morningActions,
  nudgePayload,
  pickerPayload,
  reminderPayload,
  EARLY_REMINDER_DAYS,
  talkPayload,
  type Candidate,
  type LineupRecord,
  groupOf,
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

export async function loadCandidates(env: Env, dance: DanceRecord, lineup: LineupRecord | null, now = new Date()): Promise<Candidate[]> {
  const [views, interested, counts, groups] = await Promise.all([
    listSignups(env, dance.id),
    interestedPeople(env, dance),
    danceCounts(env, dance.id, now),
    memberGroups(env),
  ]);
  const list = candidates(views, (v) => missing(dance, v), interested, lineup);
  return list.map((c) => {
    const group = groups?.get(c.id);
    return { ...c, ...(counts ? { dances: counts.get(c.id) ?? 0 } : {}), ...(group ? { group } : {}) };
  });
}

/**
 * Major or Club for everyone in the dance server, from the Heart, Spade and Club roles
 * (Pick dancers' priority 3, Alina's wording Dec 23). Null if the roles or members can't be read.
 */
async function memberGroups(env: Env): Promise<Map<string, "Major" | "Club"> | null> {
  try {
    const [hearts, spades, clubs] = await Promise.all([getSubunitRoleId(env, "hearts"), getSubunitRoleId(env, "spades"), getSubunitRoleId(env, "clubs")]);
    if (!hearts && !spades && !clubs) return null;
    const members = (await listGuildMembers(env, env.GUILD_DANCE_ID)) as { user?: { id: string }; roles?: string[] }[];
    const out = new Map<string, "Major" | "Club">();
    for (const m of members) {
      const g = m.user?.id ? groupOf(m.roles ?? [], { hearts, spades, clubs }) : undefined;
      if (g) out.set(m.user!.id, g);
    }
    return out;
  } catch (err) {
    console.error("memberGroups failed", err);
    return null;
  }
}

/**
 * How many dances each person was in over the last 6 months: the final dancers of
 * every locked, not-cancelled, non-test dance. Null if it couldn't be worked out.
 */
export async function danceCounts(env: Env, exceptId: string, now: Date): Promise<Map<string, number> | null> {
  try {
    const since = now.getTime() - DANCE_COUNT_DAYS * 24 * 3600e3;
    const dances = (await listDances(env)).filter((d) => !d.test && d.id !== exceptId);
    const casts = await Promise.all(dances.map((d) => getCast(env, d.id)));
    const counts = new Map<string, number>();
    for (const cast of casts) {
      if (!cast?.locked || cast.cancelled || Date.parse(cast.locked.at) < since) continue;
      // Step 7: once the leader confirmed the final check, exactly who danced.
      for (const id of new Set(dancedBy(cast))) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    // Dances from before the bot, once a director loaded them.
    const past = (await env.KV.get(PAST_KEY, "json")) as PastLoaded | null;
    for (const d of past?.dances ?? []) {
      if (monthEnd(d.month) < since) continue;
      for (const id of new Set(d.userIds)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  } catch (err) {
    console.error("danceCounts failed", err);
    return null;
  }
}

/** Where the loaded past dances are kept. */
export const PAST_KEY = "dance-past";

/**
 * /dance setup load_past_dances: matches the past-dance names to dance-server
 * members and saves them for the dance counts. Says which names didn't match.
 */
export async function loadPastDances(env: Env, now = new Date()): Promise<ReturnType<typeof loadPast>> {
  const members = (await listGuildMembers(env, env.GUILD_DANCE_ID)) as MemberLike[];
  const result = loadPast(PAST_DANCES, members, now);
  await env.KV.put(PAST_KEY, JSON.stringify(result.loaded));
  return result;
}

/** The Pick dancers dropdowns, as they stand now. */
export async function pickerFor(env: Env, dance: DanceRecord, lineup?: LineupRecord | null) {
  const saved = lineup !== undefined ? lineup : await getLineup(env, dance.id);
  const current = await withSignups(env, dance, saved);
  const cands = await loadCandidates(env, dance, current);
  // Ticked for them but never saved: offer a button, since leaving the dropdown as it is sends nothing.
  const unsaved = !isSavedByPerson(saved) && (current?.picked.length ?? 0) > 0 && !current?.sentToAdAt;
  const adding = await isEnabled(env, "dance_pick_add");
  return pickerPayload(
    dance,
    cands,
    current,
    (page) => danceCustomId("picksel", dance.id, String(page)),
    unsaved ? danceCustomId("picksave", dance.id) : undefined,
    adding ? danceCustomId("pickadd", dance.id) : undefined,
  );
}

/**
 * Add a dancer who didn't sign up (Alina, Dec 27; flag dance_pick_add): picked
 * for the lineup (so the AD approves them like anyone), and signed up, so the
 * panel, deposits and Venmo matching treat them as everyone else. Whoever had
 * no sign-up is tagged in the sign-up thread with their Sign up button: that's
 * where when2dance and the deposit are asked. Sign-ups shown ticked are saved
 * with it, as with any Pick dancers change.
 */
export async function addToLineup(
  env: Env,
  dance: DanceRecord,
  people: { id: string; name: string }[],
  by: string,
  now = new Date(),
): Promise<{ lineup: LineupRecord | null; added: string[]; problems: string[] }> {
  const problems: string[] = [];
  const since = await signupLineupSince(env);
  const views = await listSignups(env, dance.id);
  const join = (cur: LineupRecord) => (since ? (absorbSignups(cur, views.map((v) => v.signup), since, now) ?? cur) : cur);
  const ids = people.map((p) => p.id);
  const lineup = await updateLineup(env, dance.id, (cur) => {
    if (cur.channel || (cur.creatingAt && now.getTime() - Date.parse(cur.creatingAt) < CREATING_HOLD_MS)) return null;
    const base = join(cur);
    const names = { ...base.names };
    for (const p of people) names[p.id] ??= p.name;
    const out: LineupRecord = {
      ...base,
      picked: [...new Set([...base.picked, ...ids])],
      names,
      ...(base.dropped ? { dropped: base.dropped.filter((id) => !ids.includes(id)) } : {}),
      updatedAt: now.toISOString(),
      updatedBy: by,
    };
    // Someone new after Talk: Talk again, so the AD sees who they're approving.
    if (ids.some((id) => !base.picked.includes(id))) {
      delete out.sentToAdAt;
      delete out.nudgedAt;
    }
    return out;
  });
  if (!lineup) return { lineup: null, added: [], problems: ["The lineup is already posted (or being posted), so Pick dancers can't change it."] };

  // Signed up, so they're asked for when2dance and the deposit like everyone else.
  const joined: SignupRecord[] = [];
  for (const p of people) {
    try {
      const { view, created } = await signUp(env, dance, p, now);
      if (created) joined.push(view.signup);
    } catch (err) {
      problems.push(`Couldn't sign <@${p.id}> up (${err instanceof Error ? err.message : String(err)}). They can press **Sign up** on the post.`);
    }
  }
  const where = dance.signupPost?.threadId ?? dance.signupPost?.channelId;
  if (joined.length) {
    if (!where) problems.push("The dance has no sign-up post to tag them in. Let them know yourself.");
    else {
      try {
        await postMessage(env, where, addedToLineupPayload(dance, joined.map((j) => j.userId), by, danceCustomId("signup", dance.id)));
      } catch (err) {
        problems.push(`Couldn't tag them in the sign-up thread (${err instanceof Error ? err.message : String(err)}). Let them know yourself.`);
      }
    }
  }
  await refreshDance(env, dance, { lineup, ...(joined.length ? { signups: joined } : {}) }, now);
  return { lineup, added: ids, problems };
}

/** Save this lineup: saves everyone Pick dancers shows ticked, as the leader saw them. */
export async function saveShownPicks(env: Env, dance: DanceRecord, by: string, now = new Date()): Promise<LineupRecord | null> {
  const shown = await withSignups(env, dance, await getLineup(env, dance.id), now);
  if (!shown || shown.picked.length === 0) return null;
  const next = await updateLineup(env, dance.id, (cur) => {
    if (cur.channel || cur.sentToAdAt || isSavedByPerson(cur)) return null;
    const picked = [...new Set([...cur.picked, ...shown.picked.filter((id) => !(cur.dropped ?? []).includes(id))])];
    return { ...cur, picked, names: { ...shown.names, ...cur.names }, updatedAt: now.toISOString(), updatedBy: by };
  });
  if (next) await refreshDance(env, dance, { lineup: next }, now);
  return next;
}

/**
 * The lineup with the sign-ups that join it (flag dance_signup_lineup), as
 * shown. Saved only by a leader's or director's own change: see absorbSignups.
 */
export async function withSignups(env: Env, dance: DanceRecord, lineup: LineupRecord | null, now = new Date()): Promise<LineupRecord | null> {
  if (dance.diamonds) return lineup;
  const since = await signupLineupSince(env);
  if (!since) return lineup;
  const views = await listSignups(env, dance.id);
  return absorbSignups(lineup ?? emptyLineup(dance.id), views.map((v) => v.signup), since, now) ?? lineup;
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
  /** Who the dropdown showed ticked: only they can be unticked. */
  shownTicked?: string[],
): Promise<LineupRecord | null> {
  const asCands: Candidate[] = onMenu.map((p) => ({ ...p, signedUp: false, missing: [], interested: false }));
  const since = dance.diamonds ? null : await signupLineupSince(env);
  const views = since ? await listSignups(env, dance.id) : [];
  // The sign-ups that joined are saved with this change, as the leader saw them.
  const join = (cur: LineupRecord) => (since ? (absorbSignups(cur, views.map((v) => v.signup), since, now) ?? cur) : cur);
  const next = await updateLineup(env, dance.id, (cur) => (cur.channel ? null : applyMenu(join(cur), asCands, ticked, by, now, shownTicked)));
  if (next) await refreshDance(env, dance, { lineup: next }, now);
  return next;
}

/** `notice`: the presser should still be told something went partly wrong. */
type Outcome = { ok: true; message: string; notice?: boolean } | { ok: false; reason: string };

/** A link to the dance's pinned control panel (the same as lockFlow's panelUrl). */
function panelLinkUrl(env: Env, dance: DanceRecord): string {
  return dance.panel ? `https://discord.com/channels/${env.GUILD_DANCE_ID}/${dance.panel.channelId}/${dance.panel.messageId}` : "";
}

/** Talk lineup over with the AD: posts the lineup in the thread, tagging the AD. */
export async function talkToAd(env: Env, dance: DanceRecord, by: string, now = new Date()): Promise<Outcome> {
  // Only the lineup the leader saved with Pick dancers (Alina, Dec 23): sign-ups ticked there but never saved aren't sent.
  const lineup = await getLineup(env, dance.id);
  if (!lineup || lineup.picked.length === 0) return { ok: false, reason: "Pick at least one dancer first." };
  if (lineup.channel) return { ok: false, reason: "The lineup has already been posted." };
  if (isApproved(lineup)) return { ok: false, reason: "This lineup is already approved. Press Create channel & post lineup." };
  if (!dance.threadId) return { ok: false, reason: "This dance has no private thread to talk in." };
  const settings = await getDanceSettings(env);
  for (const part of splitPayload(talkPayload(dance, lineup, settings.adIds, by, panelLinkUrl(env, dance)))) {
    await postMessage(env, dance.threadId, part);
  }
  const next = await updateLineup(env, dance.id, (cur) => {
    // Everyone posted to the AD is saved as picked, even if the copy read here was a moment old.
    const picked = [...cur.picked, ...lineup.picked.filter((id) => !cur.picked.includes(id) && !(cur.dropped ?? []).includes(id))];
    const out: LineupRecord = { ...cur, picked, names: { ...lineup.names, ...cur.names }, sentToAdAt: now.toISOString() };
    delete out.nudgedAt;
    return out;
  });
  await refreshDance(env, dance, next ? { lineup: next } : {}, now);
  return { ok: true, message: `Posted the lineup in <#${dance.threadId}>${dance.test ? "" : " and tagged the AD"}.` };
}

/** Approve lineup: records who approved this exact lineup and tags the leaders. */
export async function approveLineup(env: Env, dance: DanceRecord, by: string, now = new Date()): Promise<Outcome> {
  let refusal: string | null = null;
  const next = await updateLineup(env, dance.id, (cur) => {
    if (cur.picked.length === 0) refusal = "There's no lineup to approve yet.";
    // Talk saves the lineup the AD was shown; a copy without it is from before Talk, so wait for the real one.
    else if (!cur.sentToAdAt && !cur.approved) refusal = "The lineup was only just sent to the AD. Give it a minute, then press Approve lineup again.";
    else if (cur.channel) refusal = "The lineup has already been posted.";
    else if (isApproved(cur)) refusal = `<@${cur.approved!.by}> already approved this lineup.`;
    if (refusal) return null;
    // The lineup as it is right now is what gets approved.
    return { ...cur, approved: { by, at: now.toISOString(), picked: [...cur.picked] } };
  });
  if (!next) return { ok: false, reason: refusal ?? "There's no lineup to approve yet." };
  if (dance.threadId) {
    await postMessage(env, dance.threadId, approvedPayload(dance, next, by, panelLinkUrl(env, dance)));
    await refreshDance(env, dance, { lineup: next }, now);
    // Approve buttons on messages posted before Dec 22 come off.
    await clearButtons(env, dance.id, ["approve"]);
  } else {
    await refreshDance(env, dance, { lineup: next }, now);
  }
  return { ok: true, message: `Approved the lineup (${next.picked.length}). The leader was tagged to create the channel.` };
}

/** Long enough for a slow Create channel to finish, short enough to retry after a crash. */
const CREATING_HOLD_MS = 2 * 60_000;

/** Written as the new channel's topic, so the bot can recognise its own channel. */
export function channelMarker(dance: Pick<DanceRecord, "id">): string {
  return `RISK dance ${dance.id}`;
}

/** Create channel & post lineup: a channel in Confirming Dances with the lineup in it. */
export async function createDanceChannel(env: Env, dance: DanceRecord, now = new Date()): Promise<Outcome> {
  const lineup = await getLineup(env, dance.id);
  if (lineup?.channel) return { ok: false, reason: `The channel is already made: <#${lineup.channel.id}>.` };
  if (!isApproved(lineup)) {
    return { ok: false, reason: "The lineup needs approving first (or again, if it changed since)." };
  }
  if (lineup!.creatingAt && now.getTime() - Date.parse(lineup!.creatingAt) < CREATING_HOLD_MS) {
    return { ok: false, reason: "The channel is being made already. Give it a minute." };
  }
  await updateLineup(env, dance.id, (cur) => ({ ...cur, creatingAt: now.toISOString() }));
  const release = () =>
    updateLineup(env, dance.id, (cur) => {
      const out = { ...cur };
      delete out.creatingAt;
      return out;
    }).catch(() => null);

  let channel: { id: string; name: string };
  let categoryName: string;
  try {
    const channels = await listGuildChannels(env, env.GUILD_DANCE_ID);
    // A press that got past the claim (KV has no compare-and-set) finds the
    // first press's channel by its topic, instead of making a "-2".
    const mine = channels.find((c) => c.type === 0 && c.topic === channelMarker(dance));
    const category = matchChannel(
      channels.filter((c) => c.type === 4),
      CONFIRMING_CATEGORY,
    );
    if (mine) {
      channel = { id: mine.id, name: mine.name };
      categoryName = CONFIRMING_CATEGORY;
    } else {
      if (!category.ok) {
        await release();
        return { ok: false, reason: `Couldn't find the ${CONFIRMING_CATEGORY} category: ${category.reason}` };
      }
      categoryName = category.name;
      const name = channelNameFor(dance.name, channels.map((c) => c.name), dance.artist);
      channel = await createTextChannel(env, env.GUILD_DANCE_ID, name, category.id, channelMarker(dance));
    }
  } catch (err) {
    await release();
    throw err;
  }

  // Saved before posting, so a failed post can't lead to a second channel.
  let saved: { id: string } | undefined;
  const done = await updateLineup(env, dance.id, (cur) => {
    saved = cur.channel;
    if (cur.channel) return null;
    const out: LineupRecord = { ...cur, channel: { id: channel.id, name: channel.name, at: now.toISOString() } };
    delete out.creatingAt;
    return out;
  });
  // Whoever saves the channel posts the lineup. KV can't make this airtight
  // for two presses in the same moment, but it covers the realistic ones.
  if (!done) {
    // A plain refresh: this read can be up to a minute old, so it mustn't count as just written.
    await refreshDance(env, dance, {}, now);
    const kept = saved?.id ?? channel.id;
    return {
      ok: false,
      reason: `The channel is already made: <#${kept}>.${kept !== channel.id ? ` <#${channel.id}> was made by mistake at the same moment and is empty; delete it.` : ""}`,
    };
  }
  const problems: string[] = [];
  try {
    for (const part of splitPayload(lineupPostPayload(dance, done.picked))) await postMessage(env, channel.id, part);
  } catch (err) {
    problems.push(` The lineup couldn't be posted there (${err instanceof Error ? err.message : String(err)}); post it by hand.`);
  }
  await refreshDance(env, dance, { lineup: done }, now);
  await clearButtons(env, dance.id, ["pick", "approve", "channel"]);
  return { ok: true, message: `Made <#${channel.id}> in ${categoryName} and posted the lineup.${problems.join("")}`, notice: problems.length > 0 };
}

/** Redraws every open dance's card and panel, after step 2 is switched on or off. */
export async function redrawOpenDances(env: Env, lineupOn: boolean, lockOn?: boolean, now = new Date()): Promise<number> {
  let n = 0;
  for (const dance of await listDances(env)) {
    if (dance.stage !== "signups") continue;
    await refreshDance(env, dance, { lineupOn, ...(lockOn !== undefined ? { lockOn } : {}) }, now);
    n++;
  }
  return n;
}

/**
 * The morning job: the day before the deadline, remind whoever has something
 * left; once the deadline has passed, tag the leaders to pick; a day after
 * Talk with no approval, tag the AD once more.
 */
export async function runDancesDaily(env: Env, now = new Date()): Promise<Record<string, number | string>> {
  if (!(await isEnabled(env, "dances"))) return { skipped: "switched off" };
  const settings = await getDanceSettings(env);
  // The reminder and the "deadline has passed" post are step 1's, so they run with step 2 off too.
  const lineupOn = await isEnabled(env, "dance_lineup");
  const venmoOn = await isEnabled(env, "dance_venmo");
  const lockOn = lineupOn && (await isEnabled(env, "dance_lock"));
  const earlyOn = await isEnabled(env, "dance_early_reminder");
  const counts = { earlyReminders: 0, reminders: 0, postsClosed: 0, deadlineTags: 0, nudges: 0, scheduleReminders: 0, lockNudges: 0 };
  const failed: string[] = [];
  // Step 3's part runs after step 2's, and merges its own marks in.
  const lockPart = async (dance: DanceRecord) => {
    if (!lockOn) return;
    const r = await lockMorning(env, dance, now);
    counts.scheduleReminders += r.reminders;
    counts.lockNudges += r.nudges;
  };
  for (const dance of await listDances(env)) {
    // A Diamonds set has no reminders, deadline tags or nudges: sign-ups just stay open.
    if (dance.stage !== "signups" || dance.diamonds) continue;
    try {
      const [lineup, marks] = await Promise.all([getLineup(env, dance.id), getJobMarks(env, dance.id)]);
      const actions = morningActions(dance, lineup, marks, now, lineupOn, earlyOn);
      if (actions.length === 0) {
        await lockPart(dance);
        continue;
      }
      const nextMarks = { ...marks };
      for (const kind of ["early", "remind"] as const) {
        if (!actions.includes(kind)) continue;
        const views = await listSignups(env, dance.id);
        // Not anyone a leader dropped from the lineup (a leader not dancing in their own dance, say): they aren't owed a nudge.
        const dropped = new Set(lineup?.dropped ?? []);
        const todo = views.filter((v) => !isReady(dance, v) && !dropped.has(v.signup.userId)).map((v) => ({ id: v.signup.userId, missing: missing(dance, v) }));
        const msg = reminderPayload(dance, todo, dayLabel(dance.deadline), kind === "early" ? EARLY_REMINDER_DAYS : 1);
        const where = dance.signupPost?.threadId ?? dance.signupPost?.channelId;
        if (msg && where) {
          for (const part of splitPayload(msg)) await postMessage(env, where, part);
          if (kind === "early") counts.earlyReminders++;
          else counts.reminders++;
        }
        if (kind === "early") nextMarks.earlyRemindedAt = now.toISOString();
        else nextMarks.remindedAt = now.toISOString();
      }
      if (actions.includes("closed")) {
        let done = !dance.signupPost;
        if (dance.signupPost) {
          // A failed edit shouldn't stop the rest of the morning for this dance. A deleted
          // post counts as done; anything else (Discord busy) is tried again tomorrow.
          try {
            await editMessage(env, dance.signupPost.channelId, dance.signupPost.messageId, signupPostPayload(dance, settings.when2danceUrl, { closed: true, venmo: venmoOn }));
            counts.postsClosed++;
            done = true;
          } catch (err) {
            if (err instanceof DiscordError && (err.status === 404 || err.status === 403)) done = true;
            console.error("sign-up post edit failed", dance.id, err);
          }
        }
        if (done) nextMarks.postClosedAt = now.toISOString();
      }
      if (actions.includes("deadline") && dance.threadId) {
        const signedUp = (await listSignups(env, dance.id)).length;
        await postMessage(env, dance.threadId, deadlineTagPayload(dance, signedUp, panelLinkUrl(env, dance), await isEnabled(env, "dance_stage_posts")));
        nextMarks.deadlineTaggedAt = now.toISOString();
        counts.deadlineTags++;
      }
      if (actions.includes("nudge") && lineup && dance.threadId) {
        await postMessage(env, dance.threadId, nudgePayload(dance, lineup, settings.adIds, panelLinkUrl(env, dance)));
        await updateLineup(env, dance.id, (cur) => ({ ...cur, nudgedAt: now.toISOString() }));
        counts.nudges++;
      }
      if (nextMarks.earlyRemindedAt !== marks.earlyRemindedAt || nextMarks.remindedAt !== marks.remindedAt || nextMarks.deadlineTaggedAt !== marks.deadlineTaggedAt || nextMarks.postClosedAt !== marks.postClosedAt) {
        await putJobMarks(env, dance.id, nextMarks);
      }
      if (actions.includes("deadline")) await refreshDance(env, dance, { quietStage: true }, now);
      await lockPart(dance);
    } catch (err) {
      failed.push(`${dance.name}: ${err instanceof Error ? err.message : String(err)}`);
      console.error("dances daily failed", dance.id, err);
    }
  }
  // Thrown so the job runner alerts the directors; what did work still happened.
  if (failed.length) throw new Error(`${JSON.stringify(counts)}; failed for ${failed.join("; ")}`);
  return counts;
}
