/**
 * Dance leader tools, build step 3: scheduling, locking and the dance role.
 * Does things (KV, Discord). Rules and words are in lock.ts; who may press
 * what is checked in danceHandlers.ts.
 *
 * The cast (`dance-cast:<id>`) starts as the approved lineup the first time
 * anything here touches it. Role changes follow Final dancers only once the
 * lineup is locked.
 */
import { isEnabled } from "../config/flags";
import { matchChannel } from "../discord/channelName";
import {
  addRole,
  createRole,
  deleteRole,
  listGuildChannels,
  moveChannel,
  postMessage,
  removeRole,
  resolveChannelId,
} from "../discord/rest";
import { splitPayload } from "../discord/split";
import type { Env } from "../env";
import { firstRehearsal } from "./bookings";
import { danceCustomId, holdsMoney, type DanceRecord } from "./dance";
import {
  clearButtons,
  getBookings,
  getCast,
  getDanceSettings,
  getJobMarks,
  getLineup,
  listSignups,
  putJobMarks,
  refreshDance,
  updateCast,
} from "./danceFlow";
import {
  addDancers,
  castChangeNote,
  castDiff,
  depositsOwedPayload,
  isClosed,
  isLocking,
  castFromLineup,
  dollars as asDollars,
  lockedPostPayload,
  lockMorningActions,
  lockNudgePayload,
  scheduleReminderPayload,
  setFinal,
  type CastRecord,
} from "./lock";

import { askedCents } from "./money";
import { moneyOn, settleAtFinish, settleWholeDeposits } from "./moneyFlow";
import { mergeSignups, startCast } from "./diamondSet";
import { deleteSongRoles, dropFromSongs } from "./diamondSetFlow";

export const CONFIRMED_CATEGORY = "Confirmed Dances";
export const FINISHED_CATEGORY = "Finished Dances";

/** `notice`: it worked, but the presser should hear about a part that didn't. */
type Outcome = { ok: true; message: string; notice?: boolean } | { ok: false; reason: string };

/** The cast as it stands, starting from the approved lineup. Read only. */
export async function currentCast(env: Env, dance: DanceRecord, now = new Date()): Promise<CastRecord | null> {
  const cast = await getCast(env, dance.id);
  // A Diamonds set starts from the sign-ups, and takes in anyone who signed up since.
  if (dance.diamonds) return mergeSignups(cast ?? startCast(dance.id, now), (await listSignups(env, dance.id)).map((v) => v.signup), now);
  if (cast) return cast;
  const lineup = await getLineup(env, dance.id);
  return lineup?.channel ? castFromLineup(lineup, now) : null;
}

const LOCKING = "The lineup is being locked right now. Try again in a minute.";
const FINISHED = "This dance is finished, so its dancers can't change any more.";
const RECONFIRM = " The final check needs confirming again.";

/** Step 7: a change to who dances or pays after the final check was confirmed means confirming again. */
function unconfirm(before: CastRecord, after: CastRecord): CastRecord {
  if (!after.confirmed || !changedWhoOrPays(before, after)) return after;
  const out = { ...after };
  delete out.confirmed;
  return out;
}

function changedWhoOrPays(before: CastRecord, after: CastRecord): boolean {
  const d = castDiff(before.final, after.final);
  return d.added.length > 0 || d.removed.length > 0 || JSON.stringify(before.pays) !== JSON.stringify(after.pays);
}

/** " The final check needs confirming again." when a change undid a confirmation. */
function reconfirmNote(before: CastRecord | null, after: CastRecord): string {
  return before?.confirmed && !after.confirmed ? RECONFIRM : "";
}

/** Puts the role on the added and takes it off the removed. Returns what failed. */
async function followRole(env: Env, roleId: string, diff: { added: string[]; removed: string[] }): Promise<string[]> {
  const failed: string[] = [];
  for (const id of diff.added) await addRole(env, env.GUILD_DANCE_ID, id, roleId).catch(() => failed.push(`couldn't give <@${id}> the role`));
  for (const id of diff.removed) await removeRole(env, env.GUILD_DANCE_ID, id, roleId).catch(() => failed.push(`couldn't take the role off <@${id}>`));
  return failed;
}

/** After a change to Final dancers: the role follows (if locked), and a note goes in the thread. */
async function afterCastChange(env: Env, dance: DanceRecord, before: CastRecord, after: CastRecord, by: string, now: Date): Promise<string[]> {
  const diff = castDiff(before.final, after.final);
  const failed = after.locked && after.roleId ? await followRole(env, after.roleId, diff) : [];
  // A Diamonds set: someone no longer dancing leaves every song too.
  if (after.set && diff.removed.length) failed.push(...(await dropFromSongs(env, dance.id, diff.removed)));
  const note = castChangeNote(after.names, diff, by);
  if (note && dance.threadId) await postMessage(env, dance.threadId, note).catch(() => {});
  await refreshDance(env, dance, { cast: after }, now);
  return failed;
}

/** The Final dancers dropdown on the panel. */
export async function saveFinal(env: Env, dance: DanceRecord, ticked: string[], by: string, now = new Date(), shown?: string[]): Promise<Outcome> {
  let before: CastRecord | null = null;
  let refusal = "This dance was cancelled.";
  const after = await updateCast(env, dance.id, (cur) => {
    if (cur.cancelled) return null;
    if (cur.finished) {
      refusal = FINISHED;
      return null;
    }
    if (isLocking(cur, now)) {
      refusal = LOCKING;
      return null;
    }
    before = cur;
    return unconfirm(cur, setFinal(cur, ticked, now, shown));
  }, now);
  if (!after || !before) {
    await refreshDance(env, dance, {}, now); // puts the dropdown back as it was
    return { ok: false, reason: refusal };
  }
  const failed = await afterCastChange(env, dance, before, after, by, now);
  const again = reconfirmNote(before, after);
  return failed.length ? { ok: false, reason: `Saved, but ${failed.join("; ")}.${again}` } : { ok: true, message: `Saved.${again}`, ...(again ? { notice: true } : {}) };
}

/** Add a dancer not on the list. */
export async function addToCast(
  env: Env,
  dance: DanceRecord,
  people: { id: string; name: string }[],
  by: string,
  now = new Date(),
): Promise<Outcome> {
  let before: CastRecord | null = null;
  let refusal = "This dance was cancelled.";
  const after = await updateCast(env, dance.id, (cur) => {
    if (cur.cancelled) return null;
    if (cur.finished) {
      refusal = FINISHED;
      return null;
    }
    if (isLocking(cur, now)) {
      refusal = LOCKING;
      return null;
    }
    before = cur;
    return unconfirm(cur, addDancers(cur, people, now));
  }, now);
  if (!after || !before) return { ok: false, reason: refusal };
  const failed = await afterCastChange(env, dance, before, after, by, now);
  const who = people.map((p) => p.name).join(", ");
  const again = reconfirmNote(before, after);
  return failed.length ? { ok: false, reason: `Added ${who}, but ${failed.join("; ")}.${again}` } : { ok: true, message: `Added ${who} to Final dancers.${again}` };
}

/** Manually adjust payment. */
export async function setPays(env: Env, dance: DanceRecord, userId: string, dollars: number, by: string, now = new Date()): Promise<Outcome> {
  let before: CastRecord | null = null;
  let refusal = "The channel isn't made yet.";
  const after = await updateCast(env, dance.id, (cur) => {
    if (cur.cancelled) refusal = "This dance was cancelled.";
    else if (cur.finished) refusal = FINISHED;
    else if (isLocking(cur, now)) refusal = LOCKING;
    else {
      before = cur;
      return unconfirm(cur, { ...cur, pays: { ...cur.pays, [userId]: dollars }, updatedAt: now.toISOString() });
    }
    return null;
  }, now);
  if (!after) return { ok: false, reason: refusal };
  const name = after.names[userId] ?? `<@${userId}>`;
  if (dance.threadId) {
    await postMessage(env, dance.threadId, { content: `${name} now pays ${asDollars(dollars)} (set by <@${by}>).`, allowed_mentions: { parse: [] } }).catch(() => {});
  }
  await refreshDance(env, dance, { cast: after }, now);
  return { ok: true, message: `${name} pays ${asDollars(dollars)}. Everyone else splits the rest evenly.${reconfirmNote(before, after)}` };
}

/** People whose deposits are owed back: paid or received, and not dancing. */
async function owedDeposits(env: Env, dance: DanceRecord, dancing: string[]) {
  if (!holdsMoney(dance)) return [];
  const views = await listSignups(env, dance.id);
  return views
    .filter((v) => !dancing.includes(v.signup.userId) && (v.receipt || v.signup.paid))
    .map((v) => ({
      id: v.signup.userId,
      name: v.signup.name,
      // What they were asked for: a deposit Edit dance changed since (even to $0) keeps the old amount.
      amount: askedCents(v, dance.deposit * 100) / 100,
      how: v.receipt ? "received" : `they said they paid by ${v.signup.paid!.method === "zelle" ? "Zelle" : "Venmo"} (not confirmed yet)`,
    }));
}

async function postOwed(env: Env, dance: DanceRecord, reason: "locked" | "cancelled", dancing: string[]): Promise<string[]> {
  // Step 8: a table a director reads and sends to the dancers, instead of a list to note down.
  if (await moneyOn(env)) return settleWholeDeposits(env, dance, reason === "locked" ? "unpicked" : "cancelled", dancing);
  const msg = depositsOwedPayload(dance, reason, await owedDeposits(env, dance, dancing));
  if (!msg) return [];
  try {
    const channelId = await resolveChannelId(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS);
    for (const part of splitPayload(msg)) await postMessage(env, channelId, part);
    return [];
  } catch (err) {
    return [`couldn't list the deposits owed back in #${env.CH_MEMBER_DEPOSITS} (${err instanceof Error ? err.message : String(err)})`];
  }
}

async function categoryId(env: Env, name: string): Promise<string | null> {
  const channels = await listGuildChannels(env, env.GUILD_DANCE_ID);
  const m = matchChannel(
    channels.filter((c) => c.type === 4),
    name,
  );
  return m.ok ? m.id : null;
}

/** Lock lineup & create dance role. */
export async function lockLineup(env: Env, dance: DanceRecord, by: string, now = new Date()): Promise<Outcome> {
  const lineup = await getLineup(env, dance.id);
  // A Diamonds set has no channel: Create dance role locks straight from the sign-ups.
  const set = !!dance.diamonds;
  if (!set && !lineup?.channel) return { ok: false, reason: "Create the channel first." };
  const cast = await currentCast(env, dance, now);
  if (!cast) return { ok: false, reason: "Couldn't read the lineup." };
  if (cast.cancelled) return { ok: false, reason: "This dance was cancelled." };
  if (cast.locked) return { ok: false, reason: set ? "The role is already made." : "The lineup is already locked." };
  if (cast.final.length === 0) return { ok: false, reason: "Tick at least one dancer in Final dancers first." };
  if (isLocking(cast, now)) return { ok: false, reason: "The lineup is being locked already. Give it a minute." };
  await updateCast(env, dance.id, (cur) => ({ ...cur, lockingAt: now.toISOString() }), now);
  const release = () =>
    updateCast(env, dance.id, (cur) => {
      const out = { ...cur };
      delete out.lockingAt;
      return out;
    }, now).catch(() => null);

  // The role, saved the moment it exists, so a retry or a second press reuses it.
  let roleId = cast.roleId;
  if (!roleId) {
    let made: string;
    try {
      made = await createRole(env, env.GUILD_DANCE_ID, dance.name);
    } catch (err) {
      await release();
      return { ok: false, reason: `Couldn't make the dance role (${err instanceof Error ? err.message : String(err)}). The bot needs Manage Roles.` };
    }
    let kept = made;
    try {
      await updateCast(env, dance.id, (cur) => {
        kept = cur.roleId ?? made;
        return cur.roleId ? null : { ...cur, roleId: made };
      }, now);
    } catch (err) {
      return {
        ok: false,
        reason: `Made the role <@&${made}> but couldn't save it (${err instanceof Error ? err.message : String(err)}). Tell a director before pressing Lock again.`,
      };
    }
    // Another press made one first: keep theirs, take ours away again.
    if (kept !== made) await deleteRole(env, env.GUILD_DANCE_ID, made).catch(() => {});
    roleId = kept;
  }

  // Locked from here: what follows is reported, not undone. Refused if a
  // second press or a Cancel got there first.
  let refusal: string | null = null;
  const locked = await updateCast(env, dance.id, (cur) => {
    if (cur.locked) refusal = "The lineup is already locked.";
    else if (cur.cancelled) refusal = "This dance was cancelled.";
    if (refusal) return null;
    const out: CastRecord = { ...cur, roleId: roleId!, locked: { by, at: now.toISOString() }, updatedAt: now.toISOString() };
    delete out.lockingAt;
    return out;
  }, now);
  if (!locked) return { ok: false, reason: refusal ?? "Couldn't save the lock." };

  const problems: string[] = [];
  const given = [...locked.final];
  problems.push(...(await followRole(env, roleId!, { added: given, removed: [] })));
  // Final dancers may have changed while the roles went on: match them up.
  const fresh = await getCast(env, dance.id);
  if (fresh) problems.push(...(await followRole(env, roleId!, castDiff(given, fresh.final))));
  const final = fresh ?? locked;
  if (lineup?.channel && !set) {
    try {
      const confirmed = await categoryId(env, CONFIRMED_CATEGORY);
      if (confirmed) await moveChannel(env, lineup.channel.id, confirmed);
      else problems.push(`couldn't find the ${CONFIRMED_CATEGORY} category, so the channel stayed where it was`);
    } catch (err) {
      problems.push(`couldn't move the channel (${err instanceof Error ? err.message : String(err)})`);
    }
    try {
      for (const part of splitPayload(lockedPostPayload(dance, final, roleId!))) await postMessage(env, lineup.channel.id, part);
    } catch (err) {
      problems.push(`couldn't post "Lineup locked" (${err instanceof Error ? err.message : String(err)})`);
    }
  } else if (set && dance.threadId) {
    // No channel and no lineup post: a note in the leader thread says what happened.
    await postMessage(env, dance.threadId, {
      content: `🎭 <@${by}> made the <@&${roleId}> role: ${final.final.length} dancer${final.final.length === 1 ? "" : "s"} have it.`,
      allowed_mentions: { parse: [] },
    }).catch(() => {});
  }
  problems.push(...(await postOwed(env, dance, "locked", final.final)));
  await refreshDance(env, dance, { cast: final }, now);
  await clearButtons(env, dance.id, ["lock"]);
  return {
    ok: true,
    message: `${set ? "Made the role!" : "Locked!"} ${final.final.length} dancers have the <@&${roleId}> role.${problems.length ? ` But: ${problems.join("; ")}.` : ""}`,
    notice: problems.length > 0,
  };
}

/** How long after the set role is made before Cancel works: Lock's own follow-up steps run first. */
const CANCEL_AFTER_ROLE_MS = 90_000;

/** Cancel dance: before Lock only, except a Diamonds set (until it's finished). */
export async function cancelDance(env: Env, dance: DanceRecord, by: string, now = new Date(), readRoleMade?: boolean): Promise<Outcome> {
  const lineup = await getLineup(env, dance.id);
  let refusal: string | null = null;
  const set = !!dance.diamonds;
  const cancelled = await updateCast(env, dance.id, (cur) => {
    if (cur.locked && !set) refusal = "The lineup is locked, so the dance can't be cancelled from the bot. Ask a director.";
    else if (cur.cancelled) refusal = "This dance is already cancelled.";
    else if (cur.finished) refusal = "This set is already finished.";
    else if (set && readRoleMade !== undefined && readRoleMade !== !!cur.locked) refusal = "The set role was made since you opened this, so cancelling works differently now. Press Cancel dance again to read what happens.";
    // Lock hands out the role and lists unpicked deposits after it saves: let it finish first.
    else if (set && cur.locked && now.getTime() - Date.parse(cur.locked.at) < CANCEL_AFTER_ROLE_MS) refusal = "The set role was only just made. Try again in a minute.";
    else if (isLocking(cur, now)) refusal = LOCKING;
    if (refusal) return null;
    return { ...cur, cancelled: { by, at: now.toISOString() }, updatedAt: now.toISOString() };
  }, now);
  if (!cancelled) return { ok: false, reason: refusal ?? "Create the channel first." };
  if (set && cancelled.locked) return cancelMadeSet(env, dance, cancelled, by, now);
  const problems: string[] = [];
  if (lineup?.channel) {
    try {
      const finished = await categoryId(env, FINISHED_CATEGORY);
      if (finished) await moveChannel(env, lineup.channel.id, finished);
      else problems.push(`couldn't find the ${FINISHED_CATEGORY} category`);
    } catch (err) {
      problems.push(`couldn't move the channel (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  if (dance.threadId) {
    await postMessage(env, dance.threadId, {
      // A dance's Done stage post is this note when stage posts are on (Alina, Dec 23). A set keeps its own stage post.
      content: `${!set && (await isEnabled(env, "dance_stage_posts")) ? "📍 **Now: 🎬 Done**\n" : ""}**${dance.name}** was cancelled by <@${by}>.`, allowed_mentions: { parse: [] } }).catch(() => {});
  }
  problems.push(...(await postOwed(env, dance, "cancelled", [])));
  await refreshDance(env, dance, { cast: cancelled }, now);
  await clearButtons(env, dance.id, ["lock"]);
  return { ok: true, message: `Cancelled.${problems.length ? ` But: ${problems.join("; ")}.` : ""}` };
}

/**
 * A Diamonds set cancelled after its role was made: the roles go, and the
 * money is worked out like Finish (studios already booked split evenly among
 * the final dancers, the rest goes back). No activity credit: a cancelled
 * cast never counts.
 */
async function cancelMadeSet(env: Env, dance: DanceRecord, cast: CastRecord, by: string, now: Date): Promise<Outcome> {
  const problems: string[] = [];
  if (cast.roleId) {
    await deleteRole(env, env.GUILD_DANCE_ID, cast.roleId).catch((err) =>
      problems.push(`couldn't delete the set role <@&${cast.roleId}> (${err instanceof Error ? err.message : String(err)}); a director can delete it by hand`),
    );
  }
  problems.push(...(await deleteSongRoles(env, dance.id)));
  const settling = holdsMoney(dance) && (await moneyOn(env));
  const moneyProblem = await settleAtFinish(env, dance, now, cast);
  if (moneyProblem) problems.push(moneyProblem);
  if (dance.threadId) {
    await postMessage(env, dance.threadId, {
      content: [
        `❌ **${dance.name}** was cancelled by <@${by}>. The set and song roles are deleted.`,
        ...(!holdsMoney(dance)
          ? []
          : [settling
              ? "-# Studios already booked are shared by the final dancers; the deposits are worked out in #member-deposits, where a director checks them before each dancer is asked: refund or credit."
              : "-# Settling deposits isn't switched on, so a director settles them by hand."]),
        ...(problems.length ? [`⚠️ But: ${problems.join("; ")}.`] : []),
      ].join("\n"),
      allowed_mentions: { parse: [] },
    }).catch(() => {});
  }
  await refreshDance(env, dance, { cast }, now);
  await clearButtons(env, dance.id, ["lock", "confirm"]);
  return problems.length
    ? { ok: true, message: `Cancelled, but: ${problems.join("; ")}.`, notice: true }
    : { ok: true, message: "Cancelled. The set and song roles are deleted." };
}

/** A link straight to the pinned panel. */
export function panelUrl(env: Env, dance: DanceRecord): string {
  return dance.panel ? `https://discord.com/channels/${env.GUILD_DANCE_ID}/${dance.panel.channelId}/${dance.panel.messageId}` : "";
}

/**
 * Step 3's part of the morning job: the 2-day schedule reminder and the lock
 * nudges. Called from runDancesDaily for each open dance.
 */
export async function lockMorning(env: Env, dance: DanceRecord, now: Date): Promise<{ reminders: number; nudges: number }> {
  const out = { reminders: 0, nudges: 0 };
  // A Diamonds set has no schedule reminder or lock nudges.
  if (!dance.threadId || dance.diamonds) return out;
  const [lineup, cast, marks, settings] = await Promise.all([
    getLineup(env, dance.id),
    getCast(env, dance.id),
    getJobMarks(env, dance.id),
    getDanceSettings(env),
  ]);
  if (isClosed(cast)) return out;
  // Step 4: the first rehearsal in the booking sheet, once it's read.
  const first = (await isEnabled(env, "dance_calendar")) ? firstRehearsal(await getBookings(env, dance.id)) : undefined;
  const actions = lockMorningActions(dance, lineup, cast, marks, now, first);
  if (actions.length === 0) return out;
  const next = { ...marks };
  if (actions.includes("schedule-reminder") && lineup?.channel) {
    await postMessage(env, dance.threadId, scheduleReminderPayload(dance, lineup.channel.id, panelUrl(env, dance), settings.bookingUrl));
    next.scheduleReminderAt = now.toISOString();
    out.reminders++;
  }
  const nudge = actions.find((a) => a === "lock-nudge" || a === "lock-nudge-ad");
  if (nudge) {
    // Links back to the control panel, where the Lock button is (Alina, Dec 22: no buttons on tagging messages).
    await postMessage(env, dance.threadId, lockNudgePayload(dance, nudge === "lock-nudge-ad", settings.adIds, panelUrl(env, dance)));
    next.lockNudgeDay = now.toISOString().slice(0, 10);
    out.nudges++;
  }
  // Re-read before writing, so the lineup job's marks written today survive.
  const fresh = await getJobMarks(env, dance.id);
  await putJobMarks(env, dance.id, {
    ...fresh,
    ...(next.scheduleReminderAt ? { scheduleReminderAt: next.scheduleReminderAt } : {}),
    ...(next.lockNudgeDay ? { lockNudgeDay: next.lockNudgeDay } : {}),
  });
  return out;
}
