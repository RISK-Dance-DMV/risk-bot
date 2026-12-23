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
 */
import type { Env } from "../env";
import { isEnabled } from "../config/flags";
import { alertDirectors, listGuildMembers, postToChannelByName, sendDirectMessage } from "../discord/rest";
import { pinnedWhere } from "../discord/pinnedPost";
import { getDanceSettings } from "./danceFlow";
import { START_PIN_KEY } from "./startForm";
import { leaderHolders, messageUrl, parseWelcomed, pickNewLeaders, welcomeTagText, welcomeText, type LeaderMember } from "./leaderWelcome";

export const WELCOMED_KEY = "dances:leader_welcome.ids";
export const ROLES_KEY = "dances:leader_welcome.roles";
export const ON_AT_KEY = "dances:leader_welcome.on_at";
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
export async function switchLeaderWelcome(env: Env, on: boolean): Promise<{ ok: boolean; line: string }> {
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
  return {
    ok: true,
    line: `The welcome DM for new dance leaders is on. The ${holders.size} people who already have Dance Leader or Trial Leader won't get it; anyone given either role from now on gets it within 15 minutes.`,
  };
}

/** The 15-minute timer. Does nothing while `dances` or `dance_leader_welcome` is off. */
export async function runLeaderWelcomeTick(
  env: Env,
  now = Date.now(),
): Promise<{ welcomed: number; tagged: number; failed: number; baseline?: number; dropped?: number; held?: boolean }> {
  const none = { welcomed: 0, tagged: 0, failed: 0 };
  if (!(await isEnabled(env, "dances")) || !(await isEnabled(env, "dance_leader_welcome"))) return none;
  const onAt = Number(await env.KV.get(ON_AT_KEY));
  if (onAt && now - onAt < SETTLE_MS) return none;
  const read = await readHolders(env);
  if (!read) return none;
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
  const out: { welcomed: number; tagged: number; failed: number; dropped?: number; held?: boolean } = { ...none, ...(dropped.length ? { dropped: dropped.length } : {}), ...(held ? { held } : {}) };
  const missed: string[] = [];
  for (const w of welcome) {
    const dm = await sendDirectMessage(env, w.id, { content: welcomeText(w.kind, url, channel), allowed_mentions: { parse: [] } });
    if (dm) {
      out.welcomed++;
      continue;
    }
    try {
      await postToChannelByName(env, env.GUILD_DANCE_ID, channel, {
        content: welcomeTagText(w.id, w.kind, url, channel),
        allowed_mentions: { parse: [], users: [w.id] },
      });
      out.tagged++;
    } catch (err) {
      console.error("leader welcome: tag failed", w.id, err);
      out.failed++;
      missed.push(w.id);
    }
  }
  if (missed.length) {
    await alertDirectors(
      env,
      `The welcome note for new dance leaders couldn't reach ${missed.map((id) => `<@${id}>`).join(", ")}: their DMs are closed and posting in #${channel} failed. Please send them the Dance Leader Guidelines and point them to the pinned Start a dance post.`,
    ).catch((err) => console.error("leader welcome: alert failed", err));
  }
  return out;
}
