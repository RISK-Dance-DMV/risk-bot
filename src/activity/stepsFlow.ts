/**
 * The activity clock, part 9b: the heads-up, the pings, the Inactive role.
 * Runs at the end of the morning clock run, behind `activity_steps`.
 *
 *   heads-up   first morning of a month with anyone due: #directors-bot-confirmation, a Pause button each
 *   send day   the first morning SEND_AFTER_DAYS later, only for people who were in the heads-up and are
 *              still due (not paused, no new credit): the Inactive role at 6+ months, then the pings in
 *              #inactive-members (6 and 8 months), one post per stage and deadline
 *   role off   once someone is active again
 */
import { readDirectory, writeDirectory } from "../appsScript";
import { isEnabled } from "../config/flags";
import { DiscordError, addRole, getChannel, listGuildChannels, postMessage, postToChannelByName, removeRole } from "../discord/rest";
import { ButtonStyle, ComponentType } from "../discord/types";
import { splitContent } from "../discord/split";
import type { Env } from "../env";
import type { MemberLike } from "../dances/pastDances";
import { matchChannel } from "../discord/channelName";
import { REMOVAL_AT, STATUS_COLUMN, memberForCell, type Snapshot } from "./clock";
import { SEND_AFTER_DAYS, dueSteps, headsUpText, markSent, pingPosts, type Due, type StepsDone } from "./steps";

export const INACTIVE_ROLE_KEY = "config:role.inactive";
export const INACTIVE_CHANNEL_KEY = "config:activity.inactive_channel";
export const REMOVAL_MONTHS_KEY = "config:activity.removal_months";
export const STEPS_DONE_KEY = "activity:steps-done";
/** The latest heads-up. One record (not one per month), so a heads-up posted on the 30th still sends on the 2nd. */
export const HEADS_UP_KEY = "activity:headsup";
/** One key per paused-from-the-heads-up person, so two directors pressing at once never overwrite each other. */
const skipKey = (month: string, userId: string) => `activity:headsup-skip:${month}:${userId}`;

export interface HeadsUp {
  /** The clock month it was posted in. */
  month: string;
  postedAt: string;
  userIds: string[];
  sentAt?: string;
  /** The last pings-channel problem the directors were told about, so it's posted once. */
  channelWarned?: string;
}

export interface StepsResult {
  skipped?: string;
  headsUp?: number;
  pinged?: number;
  rolesGiven?: number;
  rolesTaken?: number;
  roleFailed?: string[];
  channelError?: string;
  pingFailed?: number;
}

/** The saved setting: a channel id (picked in /activity setup), or a name. "<#id>" (a pasted mention) counts as the id. */
export async function inactiveChannelName(env: Env): Promise<string> {
  const raw = (await env.KV.get(INACTIVE_CHANNEL_KEY))?.trim() || "inactive-members";
  return raw.replace(/^<#(\d+)>$/, "$1").replace(/^#/, "");
}

const isId = (v: string) => /^\d{15,25}$/.test(v);

type ChannelFull = { id: string; name: string; type: number; permission_overwrites?: { id: string; type: number; allow: string; deny: string }[] };
export type ChannelFound = { ok: true; channel: ChannelFull } | { ok: false; reason: string };

/**
 * Finds the pings channel in the dance server and says plainly why not:
 * a saved channel that's gone, a name with no match (with near names), or
 * one the bot can't see.
 */
export async function findInactiveChannel(env: Env): Promise<ChannelFound> {
  const setting = await inactiveChannelName(env);
  const channels = (await listGuildChannels(env, env.GUILD_DANCE_ID)) as ChannelFull[];
  let ch: ChannelFull | undefined;
  if (isId(setting)) {
    ch = channels.find((c) => c.id === setting);
    if (!ch) return { ok: false, reason: `The saved pings channel (<#${setting}>) isn't in the dance server any more. Pick it again with \`inactive_channel:\`.` };
  } else {
    const match = matchChannel(channels.filter((c) => c.type === 0 || c.type === 5), setting);
    if (!match.ok) {
      const near = channels.filter((c) => (c.type === 0 || c.type === 5) && /inactive/i.test(c.name)).map((c) => `#${c.name}`);
      return {
        ok: false,
        reason: `No text channel in the dance server is named #${setting}${near.length ? ` (close: ${near.slice(0, 5).join(", ")})` : ""}. Pick the channel with \`inactive_channel:\` in /activity setup; the bot then remembers it by id.`,
      };
    }
    ch = channels.find((c) => c.id === match.id)!;
  }
  // The channel list shows every channel; reading this one shows whether the bot itself can see it.
  try {
    await getChannel(env, ch.id);
  } catch (err) {
    const status = err instanceof DiscordError ? err.status : 0;
    if (status === 403) return { ok: false, reason: `The bot can't see #${ch.name}: give the bot's role View Channel and Send Messages there.` };
    throw err;
  }
  return { ok: true, channel: ch };
}

export async function removalMonths(env: Env): Promise<number> {
  const n = Number((await env.KV.get(REMOVAL_MONTHS_KEY))?.trim());
  return Number.isInteger(n) && n >= 8 && n <= 24 ? n : REMOVAL_AT;
}

/** The New York calendar day ("2026-12-04"): the daily job runs at varying hours, so the send day is a date, not 72 hours. */
const nyDay = (t: number) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
export function isSendDay(postedAt: string, now: Date): boolean {
  return nyDay(now.getTime()) >= nyDay(Date.parse(postedAt) + SEND_AFTER_DAYS * 86_400_000);
}

function sendOnLabel(postedAt: string): string {
  return new Date(Date.parse(postedAt) + SEND_AFTER_DAYS * 86_400_000).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/New_York" });
}

export async function runSteps(env: Env, snap: Snapshot, members: (MemberLike & { roles?: string[] })[], now: Date): Promise<StepsResult> {
  if (!(await isEnabled(env, "activity_steps"))) return { skipped: "switched off" };
  const roleId = (await env.KV.get(INACTIVE_ROLE_KEY))?.trim();
  if (!roleId) return { skipped: "no Inactive role: /activity setup inactive_role:" };
  const out: StepsResult = {};
  const roleHolders = new Set(members.filter((m) => m.roles?.includes(roleId)).map((m) => m.user!.id));
  const done = (await env.KV.get<StepsDone>(STEPS_DONE_KEY, "json")) ?? {};

  // The role comes off quietly (Alina: no message) once someone is active again or paused, but only
  // where the bot gave it: a role a director gave by hand before 9b is left alone.
  const botGave = (id: string) => !!done[id]?.stages.some((st) => st !== "warning");
  const off = new Set([
    ...snap.lines.filter((l) => l.months !== null && l.months < 6).map((l) => l.userId),
    ...(snap.paused ?? []).map((p) => p.userId),
  ]);
  for (const id of off) {
    if (!roleHolders.has(id) || !botGave(id)) continue;
    try {
      await removeRole(env, env.GUILD_DANCE_ID, id, roleId);
      roleHolders.delete(id);
      out.rolesTaken = (out.rolesTaken ?? 0) + 1;
    } catch (err) {
      console.error("activity steps: Inactive role off failed", id, err);
    }
  }

  const due = dueSteps(snap.lines, done, snap.month, await removalMonths(env));
  const heads = await env.KV.get<HeadsUp>(HEADS_UP_KEY, "json");

  if (!heads || heads.sentAt) {
    // A new heads-up for anyone due who wasn't in this month's (someone who became due mid-month gets their own).
    const seen = heads && heads.month === snap.month ? new Set(heads.userIds) : new Set<string>();
    const fresh = due.filter((d) => !seen.has(d.userId));
    if (!fresh.length) return out;
    await env.KV.put(HEADS_UP_KEY, JSON.stringify({ month: snap.month, postedAt: now.toISOString(), userIds: fresh.map((d) => d.userId) } satisfies HeadsUp));
    await postHeadsUp(env, fresh, now);
    out.headsUp = fresh.length;
    return out;
  }
  if (!isSendDay(heads.postedAt, now)) return out;
  // The pings channel first: if it can't be used, nothing happens today (no roles, no claim), the
  // directors are told once, and every morning tries again until it's fixed.
  let found: ChannelFound;
  try {
    found = await findInactiveChannel(env);
  } catch (err) {
    found = { ok: false, reason: `Discord didn't answer when the bot looked for the pings channel (${err instanceof Error ? err.message : String(err)}). It tries again tomorrow.` };
  }
  if (!found.ok) {
    console.error("activity steps: pings channel", found.reason);
    out.channelError = found.reason;
    if (heads.channelWarned !== found.reason) {
      await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_DIRECTORS_CONFIRMATION, {
        content: `⚠️ **Inactive steps are on hold:** today was the day for the Inactive role and the pings, but ${found.reason.charAt(0).toLowerCase()}${found.reason.slice(1)} The bot tries again every morning, and nothing is sent until the channel works.`,
        allowed_mentions: { parse: [] },
      }).catch((err) => console.error("activity steps: channel warning failed", err));
      await env.KV.put(HEADS_UP_KEY, JSON.stringify({ ...heads, channelWarned: found.reason } satisfies HeadsUp));
    }
    return out;
  }
  const pingChannelId = found.channel.id;
  // Claimed before anything is sent, so a second run (run_now, a late daily job) doesn't send twice.
  await env.KV.put(HEADS_UP_KEY, JSON.stringify({ ...heads, sentAt: now.toISOString(), channelWarned: undefined } satisfies HeadsUp));

  // Send day: only people the directors saw, still due, and not paused from the heads-up.
  const send: Due[] = [];
  for (const d of due) {
    if (!heads.userIds.includes(d.userId)) continue;
    if (await env.KV.get(skipKey(heads.month, d.userId))) continue;
    send.push(d);
  }
  // The role first: only the Inactive role can see #inactive-members, so nobody is pinged without it.
  const ready: Due[] = [];
  for (const d of send) {
    if (d.stage === "warning") {
      ready.push(d);
      continue;
    }
    if (!roleHolders.has(d.userId)) {
      try {
        await addRole(env, env.GUILD_DANCE_ID, d.userId, roleId);
        roleHolders.add(d.userId);
        out.rolesGiven = (out.rolesGiven ?? 0) + 1;
      } catch (err) {
        // Not marked as done, so next month tries again; no ping in a channel they can't see.
        console.error("activity steps: Inactive role failed", d.userId, err);
        out.roleFailed = [...(out.roleFailed ?? []), d.userId];
        continue;
      }
    }
    ready.push(d);
  }
  // 5 months and 9+ months have no ping: done once the send day passes (9+ with the role on).
  const sent: Due[] = ready.filter((d) => d.stage === "warning" || d.stage === "past");
  for (const post of pingPosts(ready)) {
    try {
      await postMessage(env, pingChannelId, { content: post.content, allowed_mentions: { parse: [], users: post.userIds } });
      sent.push(...ready.filter((d) => post.userIds.includes(d.userId)));
      out.pinged = (out.pinged ?? 0) + post.userIds.length;
    } catch (err) {
      console.error("activity steps: ping post failed", err);
      out.pingFailed = (out.pingFailed ?? 0) + post.userIds.length;
    }
  }
  await env.KV.put(STEPS_DONE_KEY, JSON.stringify(markSent(done, sent)));
  return out;
}

async function postHeadsUp(env: Env, due: Due[], now: Date): Promise<void> {
  const parts = splitContent(headsUpText(due, sendOnLabel(now.toISOString())));
  // Up to 25 Pause buttons (5 rows of 5); anyone past that is paused in the Directory by hand.
  const canPause = due.filter((d) => d.stage !== "past");
  const pausable = canPause.slice(0, 25);
  if (canPause.length > 25) parts[parts.length - 1] += `\nNo button (25 is Discord's limit): ${canPause.slice(25).map((d) => `<@${d.userId}>`).join(" ")}. Pause them in the Directory by hand.`;
  const rows = [];
  for (let i = 0; i < pausable.length; i += 5) {
    rows.push({
      type: ComponentType.ACTION_ROW,
      components: pausable.slice(i, i + 5).map((d) => ({ type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, label: `Pause ${d.name}`.slice(0, 80), emoji: { name: "⏸️" }, custom_id: `majors|pause|${d.userId}` })),
    });
  }
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_DIRECTORS_CONFIRMATION, { content: parts[i]!, allowed_mentions: { parse: [] }, ...(last ? { components: rows } : {}) });
  }
}

export type PauseOutcome = { ok: true; message: string } | { ok: false; reason: string };

/**
 * The heads-up's Pause button: Paused in the Member Directory (only over the
 * status the cell had when read), and off this month's pings straight away.
 */
export async function pauseFromHeadsUp(env: Env, userId: string, url: string, members: (MemberLike & { roles?: string[] })[]): Promise<PauseOutcome> {
  const heads = await env.KV.get<HeadsUp>(HEADS_UP_KEY, "json");
  // First, before the slow sheet read, so a send day running right now is likelier to see it.
  if (heads && !heads.sentAt) await env.KV.put(skipKey(heads.month, userId), "1", { expirationTtl: 60 * 86_400 });
  const roleId = (await env.KV.get(INACTIVE_ROLE_KEY))?.trim();
  if (roleId && members.find((m) => m.user?.id === userId)?.roles?.includes(roleId)) {
    await removeRole(env, env.GUILD_DANCE_ID, userId, roleId).catch((err) => console.error("pause: Inactive role off failed", err));
  }
  const dir = await readDirectory(env, url);
  const row = dir.rows.find((r) => r.discord.trim() && memberForCell(r.discord, members) === userId);
  if (!row) return { ok: true, message: `<@${userId}> is off the pings, but has no linked Directory row, so set them to Paused there by hand.` };
  if (/paus/i.test(row.status)) return { ok: true, message: `<@${userId}> (row ${row.row}) is already Paused.` };
  const res = await writeDirectory(env, url, [{ row: row.row, column: STATUS_COLUMN, value: "Paused", expect: row.status, name: row.name }]);
  if (!res.wrote) return { ok: true, message: `<@${userId}> is off the pings, but row ${row.row} changed while the bot was writing: set it to Paused by hand.` };
  return { ok: true, message: `<@${userId}> is paused (row ${row.row}, ${row.name}). Their clock stops and they get no pings.` };
}

/** For `/activity setup`: whether people at 5 months, who don't have the Inactive role yet, can see #inactive-members. */
export async function inactiveChannelCheck(env: Env, _clockRoleIds: string[], inactiveRoleId: string | null): Promise<string> {
  const found = await findInactiveChannel(env);
  if (!found.ok) return `⚠️ ${found.reason}`;
  const ch = found.channel;
  const VIEW = 1n << 10n;
  const ow = ch.permission_overwrites ?? [];
  const everyoneHidden = ow.some((o) => o.id === env.GUILD_DANCE_ID && (BigInt(o.deny) & VIEW) !== 0n);
  const inactiveSees = !!inactiveRoleId && ow.some((o) => o.id === inactiveRoleId && (BigInt(o.allow) & VIEW) !== 0n);
  if (!everyoneHidden) return `✅ Pings go to <#${ch.id}>: everyone in the dance server can see it.`;
  if (inactiveSees) return `✅ Pings go to <#${ch.id}>: only the Inactive role sees it, and the bot gives the role before pinging.`;
  return `⚠️ Pings go to <#${ch.id}>, but it's hidden from @everyone and the Inactive role isn't let in, so pinged people won't see it.`;
}
