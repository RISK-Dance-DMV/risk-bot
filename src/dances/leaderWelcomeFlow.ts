/**
 * The welcome note for new dance leaders (flag `dance_leader_welcome`): reads
 * the dance server's members on the 15-minute timer, DMs anyone newly holding
 * Dance Leader or Trial Leader, and switches on from `/dance setup
 * welcome_switched_on`. The rules are in leaderWelcome.ts.
 *
 * KV `dances:leader_welcome.ids`: everyone already welcomed (or holding a
 * role when it was switched on), comma-separated. Only ever grows.
 */
import type { Env } from "../env";
import { isEnabled } from "../config/flags";
import { listGuildMembers, postToChannelByName, sendDirectMessage } from "../discord/rest";
import { pinnedWhere } from "../discord/pinnedPost";
import { getDanceSettings } from "./danceFlow";
import { START_PIN_KEY } from "./startForm";
import { leaderHolders, messageUrl, parseWelcomed, pickNewLeaders, welcomeTagText, welcomeText, type LeaderMember } from "./leaderWelcome";

export const WELCOMED_KEY = "dances:leader_welcome.ids";

async function readHolders(env: Env) {
  const settings = await getDanceSettings(env);
  const roles = { leader: settings.danceLeaderRoleId, trial: settings.trialLeaderRoleId };
  if (!roles.leader && !roles.trial) return null;
  const members = (await listGuildMembers(env, env.GUILD_DANCE_ID)) as LeaderMember[];
  return leaderHolders(members, roles);
}

/** `/dance setup welcome_switched_on`: on notes everyone who has a role now, so they get nothing. */
export async function switchLeaderWelcome(env: Env, on: boolean): Promise<{ ok: boolean; line: string }> {
  if (!on) {
    await env.KV.put("config:features.dance_leader_welcome", "false");
    return { ok: true, line: "The welcome DM for new dance leaders is off." };
  }
  let holders;
  try {
    holders = await readHolders(env);
  } catch (err) {
    return { ok: false, line: `Not switched on: the bot couldn't read the server's members (${err instanceof Error ? err.message : String(err)}).` };
  }
  if (!holders) return { ok: false, line: "Not switched on: set the Dance Leader and Trial Leader roles here first." };
  const before = parseWelcomed(await env.KV.get(WELCOMED_KEY)) ?? [];
  const keep = [...new Set([...before, ...holders.keys()])].sort();
  await env.KV.put(WELCOMED_KEY, keep.join(","));
  await env.KV.put("config:features.dance_leader_welcome", "true");
  return {
    ok: true,
    line: `The welcome DM for new dance leaders is on. The ${holders.size} people who already have Dance Leader or Trial Leader won't get it; anyone given either role from now on gets it within 15 minutes.`,
  };
}

/** The 15-minute timer. Does nothing while `dances` or `dance_leader_welcome` is off. */
export async function runLeaderWelcomeTick(env: Env): Promise<{ welcomed: number; tagged: number; failed: number; baseline?: number }> {
  const none = { welcomed: 0, tagged: 0, failed: 0 };
  if (!(await isEnabled(env, "dances")) || !(await isEnabled(env, "dance_leader_welcome"))) return none;
  const holders = await readHolders(env);
  if (!holders) return none;
  const welcomed = parseWelcomed(await env.KV.get(WELCOMED_KEY));
  // No record at all (switched on some other way, or lost): note everyone, send nothing.
  if (welcomed === null) {
    await env.KV.put(WELCOMED_KEY, [...holders.keys()].sort().join(","));
    return { ...none, baseline: holders.size };
  }
  const { welcome, keep } = pickNewLeaders(holders, welcomed);
  if (!welcome.length) return none;
  // Noted before sending: a second run can't welcome the same person twice.
  await env.KV.put(WELCOMED_KEY, keep.join(","));
  const pin = await pinnedWhere(env, START_PIN_KEY).catch(() => null);
  const url = pin ? messageUrl(env.GUILD_DANCE_ID, pin.channelId, pin.messageId) : null;
  const channel = env.CH_DANCE_LEADER_BOT;
  const out = { ...none };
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
    }
  }
  return out;
}
