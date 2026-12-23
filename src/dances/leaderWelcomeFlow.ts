/**
 * The welcome note for new dance leaders (flag `dance_leader_welcome`): reads
 * the dance server's members on the 15-minute timer, DMs anyone newly holding
 * Dance Leader or Trial Leader, and switches on from `/dance setup
 * welcome_switched_on`. The rules are in leaderWelcome.ts.
 *
 * KV `dances:leader_welcome.ids`: everyone welcomed (or holding a role when it
 * was switched on) who still holds one, comma-separated. Someone with neither
 * role at a run is taken off, so they're welcomed again if they get one back.
 * `dances:leader_welcome.roles`: the two role ids that list was taken against.
 * If a director points either role somewhere else, the new role's holders are
 * noted, not welcomed. `dances:leader_welcome.on_at`: when it was last
 * switched on; runs wait two minutes after, so a stale read of the list can't
 * welcome the people switching on just noted.
 * `dances:leader_welcome.last`: what the last check did, for `/dance setup`.
 * Written when something happened, or at most hourly when nothing did.
 */
import type { Env } from "../env";
import { isEnabled } from "../config/flags";
import { alertDirectors, listGuildMembers, postToChannelByName, sendDirectMessage } from "../discord/rest";
import { pinnedWhere } from "../discord/pinnedPost";
import { getDanceSettings } from "./danceFlow";
import { START_PIN_KEY } from "./startForm";
import {
  leaderHolders,
  messageUrl,
  parseWelcomed,
  pickNewLeaders,
  previewText,
  welcomeStatus,
  welcomeTagText,
  welcomeText,
  type LeaderMember,
  type WelcomeLast,
} from "./leaderWelcome";

export const WELCOMED_KEY = "dances:leader_welcome.ids";
export const ROLES_KEY = "dances:leader_welcome.roles";
export const ON_AT_KEY = "dances:leader_welcome.on_at";
export const LAST_KEY = "dances:leader_welcome.last";
/** How long a run waits after switching on: longer than KV's ~60s lag. */
const SETTLE_MS = 2 * 60_000;

/** Both roles' holders, and the roles as one string. Null until both roles are set. */
async function readHolders(env: Env) {
  const settings = await getDanceSettings(env);
  const roles = { leader: settings.danceLeaderRoleId, trial: settings.trialLeaderRoleId };
  if (!roles.leader || !roles.trial) return null;
  const members = (await listGuildMembers(env, env.GUILD_DANCE_ID)) as LeaderMember[];
  return { holders: leaderHolders(members, roles), roles: `${roles.leader},${roles.trial}` };
}

/** `/dance setup welcome_switched_on`: on notes everyone who has a role now, so they get nothing. */
export async function switchLeaderWelcome(env: Env, on: boolean, callerId?: string): Promise<{ ok: boolean; line: string }> {
  if (!on) {
    await env.KV.put("config:features.dance_leader_welcome", "false");
    return { ok: true, line: "The welcome DM for new dance leaders is off." };
  }
  let read;
  try {
    read = await readHolders(env);
  } catch (err) {
    return { ok: false, line: `Not switched on: the bot couldn't read the server's members (${err instanceof Error ? err.message : String(err)}).` };
  }
  if (!read) return { ok: false, line: "Not switched on: set both the Dance Leader and Trial Leader roles here first." };
  const { holders, roles } = read;
  const before = parseWelcomed(await env.KV.get(WELCOMED_KEY)) ?? [];
  const keep = [...new Set([...before, ...holders.keys()])].sort();
  await env.KV.put(WELCOMED_KEY, keep.join(","));
  await env.KV.put(ROLES_KEY, roles);
  await env.KV.put(ON_AT_KEY, String(Date.now()));
  await env.KV.put("config:features.dance_leader_welcome", "true");
  // A copy to whoever switched it on: the test that needs no waiting.
  let preview = "";
  if (callerId) {
    const sent = await sendDirectMessage(env, callerId, { content: previewText("leader", await startPostUrl(env), env.CH_DANCE_LEADER_BOT), allowed_mentions: { parse: [] } });
    preview = sent ? " A preview copy is in your DMs." : " The preview copy couldn't be sent to your DMs: check that the server allows DMs from members.";
  }
  return {
    ok: true,
    line: `The welcome DM for new dance leaders is on. The ${holders.size} people who already have Dance Leader or Trial Leader won't get it; anyone given either role from now on gets it within 15 minutes.${preview}`,
  };
}

async function startPostUrl(env: Env): Promise<string | null> {
  const pin = await pinnedWhere(env, START_PIN_KEY).catch(() => null);
  return pin ? messageUrl(env.GUILD_DANCE_ID, pin.channelId, pin.messageId) : null;
}

/** The `/dance setup` line: on or off, what the last check did, and whether the caller is already counted. */
export async function leaderWelcomeStatus(env: Env, callerId: string | null, now = Date.now()): Promise<{ ok: boolean; line: string } | null> {
  const [on, last, list] = await Promise.all([isEnabled(env, "dance_leader_welcome"), env.KV.get(LAST_KEY, "json") as Promise<WelcomeLast | null>, env.KV.get(WELCOMED_KEY)]);
  if (!on) return null;
  const ids = parseWelcomed(list);
  return {
    ok: !on || !last?.error,
    line: welcomeStatus({ on, last, listed: ids?.length ?? null, callerListed: !!callerId && !!ids?.includes(callerId), now }),
  };
}

/**
 * The 15-minute timer's entry: runs the check and keeps what it did for
 * `/dance setup`. A new error is posted to directors once, not every run.
 */
export async function runLeaderWelcomeTickRecorded(env: Env, now = Date.now()): Promise<TickResult & { error?: string }> {
  const prev = (await env.KV.get(LAST_KEY, "json").catch(() => null)) as WelcomeLast | null;
  let rec: WelcomeLast;
  let result: TickResult & { error?: string };
  try {
    result = await runLeaderWelcomeTick(env, now);
    if (result.off) return result;
    rec = {
      at: now,
      ...(result.ids?.length ? { welcomed: result.ids } : {}),
      ...(result.missedIds?.length ? { missed: result.missedIds } : {}),
      ...(result.dropped ? { dropped: result.dropped } : {}),
      ...(result.baseline !== undefined ? { baseline: result.baseline } : {}),
      ...(result.held ? { held: true } : {}),
      ...(result.skipped ? { skipped: result.skipped } : {}),
    };
  } catch (err) {
    const error = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    result = { welcomed: 0, tagged: 0, failed: 0, error };
    rec = { at: now, error };
    if (prev?.error !== error) await alertDirectors(env, `The welcome DM for new dance leaders couldn't run its check: ${error}. It tries again every 15 minutes; \`/dance setup\` shows the latest.`);
  }
  const eventful = Object.keys(rec).length > 1;
  const prevEventful = !!prev && Object.keys(prev).length > 1;
  if (eventful || prevEventful || !prev || now - prev.at >= 60 * 60_000) await env.KV.put(LAST_KEY, JSON.stringify(rec)).catch(() => {});
  return result;
}

export interface TickResult {
  welcomed: number;
  tagged: number;
  failed: number;
  baseline?: number;
  dropped?: number;
  held?: boolean;
  /** Switched off, or within two minutes of switching on: no check ran. */
  off?: boolean;
  /** Both roles aren't set, so nothing could be checked. */
  skipped?: "roles";
  /** Who was welcomed (DM or tag), and who couldn't be reached. */
  ids?: string[];
  missedIds?: string[];
}

/** The 15-minute timer. Does nothing while `dances` or `dance_leader_welcome` is off. */
export async function runLeaderWelcomeTick(
  env: Env,
  now = Date.now(),
): Promise<TickResult> {
  const none = { welcomed: 0, tagged: 0, failed: 0 };
  // Off, or just switched on: not a check, so nothing is recorded.
  if (!(await isEnabled(env, "dances")) || !(await isEnabled(env, "dance_leader_welcome"))) return { ...none, off: true };
  const onAt = Number(await env.KV.get(ON_AT_KEY));
  if (onAt && now - onAt < SETTLE_MS) return { ...none, off: true };
  const read = await readHolders(env);
  if (!read) return { ...none, skipped: "roles" };
  const { holders, roles } = read;
  const welcomed = parseWelcomed(await env.KV.get(WELCOMED_KEY));
  // No record at all (switched on some other way, or lost), or a role pointed
  // somewhere new: note everyone holding a role now, send nothing.
  if (welcomed === null || (await env.KV.get(ROLES_KEY)) !== roles) {
    await env.KV.put(WELCOMED_KEY, [...new Set([...(welcomed ?? []), ...holders.keys()])].sort().join(","));
    await env.KV.put(ROLES_KEY, roles);
    return { ...none, baseline: holders.size };
  }
  const { welcome, keep, dropped, held } = pickNewLeaders(holders, welcomed);
  if (held) console.error("leader welcome: nobody holds either leader role, so nobody is taken off the list this run", welcomed.length);
  if (!welcome.length && !dropped.length) return held ? { ...none, held } : none;
  // Noted before sending: a second run can't welcome the same person twice.
  await env.KV.put(WELCOMED_KEY, keep.join(","));
  if (!welcome.length) return { ...none, dropped: dropped.length, ...(held ? { held } : {}) };
  const pin = await pinnedWhere(env, START_PIN_KEY).catch(() => null);
  const url = pin ? messageUrl(env.GUILD_DANCE_ID, pin.channelId, pin.messageId) : null;
  const channel = env.CH_DANCE_LEADER_BOT;
  const out: TickResult = { ...none, ids: [] as string[], ...(dropped.length ? { dropped: dropped.length } : {}), ...(held ? { held } : {}) };
  const missed: string[] = [];
  for (const w of welcome) {
    const dm = await sendDirectMessage(env, w.id, { content: welcomeText(w.kind, url, channel), allowed_mentions: { parse: [] } });
    if (dm) {
      out.welcomed++;
      out.ids!.push(w.id);
      continue;
    }
    try {
      await postToChannelByName(env, env.GUILD_DANCE_ID, channel, {
        content: welcomeTagText(w.id, w.kind, url, channel),
        allowed_mentions: { parse: [], users: [w.id] },
      });
      out.tagged++;
      out.ids!.push(w.id);
    } catch (err) {
      console.error("leader welcome: tag failed", w.id, err);
      out.failed++;
      missed.push(w.id);
    }
  }
  if (missed.length) {
    out.missedIds = missed;
    await alertDirectors(
      env,
      `The welcome note for new dance leaders couldn't reach ${missed.map((id) => `<@${id}>`).join(", ")}: their DMs are closed and posting in #${channel} failed. Please send them the Dance Leader Guidelines and point them to the pinned Start a dance post.`,
    ).catch((err) => console.error("leader welcome: alert failed", err));
  }
  return out;
}
