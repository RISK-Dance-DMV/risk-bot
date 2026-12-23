/**
 * The welcome note for new dance leaders (flag `dance_leader_welcome`): the
 * rules, no I/O.
 *
 * Someone who newly holds Dance Leader or Trial Leader gets a DM pointing at
 * the Dance Leader Guidelines and the pinned Start a dance post. Discord only
 * shows "Only you can see this" messages as a reply to a press, so a role
 * being given can't produce one: a DM is the nearest thing, and a tag in
 * #dance-leader-bot covers anyone whose DMs are closed.
 *
 * Each person is welcomed once while they hold a leader role: a Trial Leader
 * who becomes a Dance Leader gets nothing more. Someone who loses both roles
 * is forgotten at the next 15-minute run, so getting one back later welcomes
 * them again (Alina, Dec 23). Switching on notes everyone who already holds
 * either role, so nobody gets it for a role they've had for months.
 */

import { LEADER_RESOURCES_CHANNEL } from "./lock";

/** The "Dance Leader Guidelines" Google Doc (Alina's, Dec 2026). The one place its link is kept. */
export const LEADER_GUIDELINES_URL = "https://docs.google.com/document/d/1jF-HkGJcNMPSDodj_tBoU-9-aV04RdgDdxmQRNH_5ZA/edit";

/** At most this many notes in one 15-minute run: a lost record can't DM the whole server at once. */
export const WELCOME_RUN_MAX = 10;

export interface LeaderMember {
  user?: { id: string; bot?: boolean };
  roles?: string[];
}

export type LeaderKind = "leader" | "trial";

/**
 * Who holds a leader role now, and which. Dance Leader wins when someone has
 * both. Bots are left out. Pure.
 */
export function leaderHolders(
  members: readonly LeaderMember[],
  roles: { leader: string | null; trial: string | null },
): Map<string, LeaderKind> {
  const out = new Map<string, LeaderKind>();
  for (const m of members) {
    if (!m.user || m.user.bot) continue;
    if (roles.leader && m.roles?.includes(roles.leader)) out.set(m.user.id, "leader");
    else if (roles.trial && m.roles?.includes(roles.trial)) out.set(m.user.id, "trial");
  }
  return out;
}

/**
 * Nobody at all holding either role, when more than a few did, looks like a
 * bad read (or a role emptied by mistake), not real removals: nobody is
 * forgotten that run, so nobody is welcomed twice when it comes back. With
 * only a few on the list (a director testing on themselves), it counts.
 * Real removals, even many at once, drop.
 */
export const EMPTY_READ_MIN = 4;
export function looksWrong(holders: number, listed: number): boolean {
  return holders === 0 && listed >= EMPTY_READ_MIN;
}

/**
 * Who to welcome this run, and the list to keep. People not on the list are
 * welcomed, at most WELCOME_RUN_MAX (the rest wait for the next run). People
 * on the list who no longer hold either role are dropped, so they're new
 * again if they get one back, unless nobody at all holds a role where several
 * did, which looks like a bad read (`held`: they're kept). Pure.
 */
export function pickNewLeaders(
  holders: ReadonlyMap<string, LeaderKind>,
  welcomed: readonly string[],
): { welcome: { id: string; kind: LeaderKind }[]; keep: string[]; dropped: string[]; held: boolean } {
  const seen = new Set(welcomed);
  const fresh = [...holders.entries()].filter(([id]) => !seen.has(id)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const welcome = fresh.slice(0, WELCOME_RUN_MAX).map(([id, kind]) => ({ id, kind }));
  const gone = welcomed.filter((id) => !holders.has(id));
  const held = looksWrong(holders.size, welcomed.length);
  const dropped = held ? [] : gone;
  const out = new Set(dropped);
  const keep = [...new Set([...welcomed.filter((id) => !out.has(id)), ...welcome.map((w) => w.id)])].sort();
  return { welcome, keep, dropped, held };
}

/** The list as kept in KV: comma-separated ids. A missing record is null, not empty. */
export function parseWelcomed(raw: string | null): string[] | null {
  if (raw === null) return null;
  return raw.split(",").map((s) => s.trim()).filter((s) => /^\d{5,25}$/.test(s));
}

/**
 * The note itself. `startPostUrl` is the pinned Start a dance post, when the
 * bot knows where it is; otherwise the channel is named. Pure.
 */
export function welcomeText(kind: LeaderKind, startPostUrl: string | null, channelName: string): string {
  const role = kind === "trial" ? "Trial Leader" : "Dance Leader";
  const where = startPostUrl ? `on the pinned post in #${channelName}: ${startPostUrl}` : `on the pinned post in #${channelName}.`;
  return [
    `**Welcome, you're now a ${role} in RISK!** 🎉`,
    `Everything about leading a dance (lineups, studios, money, filming) is in the **Dance Leader Guidelines**: ${LEADER_GUIDELINES_URL}`,
    `Information on booking studios can be found here: <#${LEADER_RESOURCES_CHANNEL}>`,
    `When you're ready to start one, press **Start a dance** ${where}`,
    ...(kind === "trial" ? ["As a Trial Leader, you lead with a supporting leader. Make sure to add them in the form when starting a dance."] : []),
    "Questions? Ask the Artistic Director, or any director.",
  ].join("\n");
}

/** The same note as a tag in the channel, for someone whose DMs are closed. Pure. */
export function welcomeTagText(userId: string, kind: LeaderKind, startPostUrl: string | null, channelName: string): string {
  return `<@${userId}> (the bot couldn't DM you, so it's here)\n${welcomeText(kind, startPostUrl, channelName)}`;
}

/** A link to a message. Pure. */
export function messageUrl(guildId: string, channelId: string, messageId: string): string {
  return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}

/** What the last 15-minute check did, as kept for `/dance setup`. */
export interface WelcomeLast {
  /** When the check ran (ms). */
  at: number;
  /** Who it welcomed, by DM or by tag. */
  welcomed?: string[];
  /** Who it couldn't reach at all. */
  missed?: string[];
  dropped?: number;
  baseline?: number;
  held?: boolean;
  /** Why it couldn't run. */
  skipped?: "roles";
  error?: string;
}

function ago(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 1) return "just now";
  if (min < 90) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 36 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/** The readout line under `/dance setup`. Pure. */
export function welcomeStatus(input: { on: boolean; last: WelcomeLast | null; listed: number | null; callerListed: boolean; now: number }): string {
  if (!input.on) return "Welcome DM for new leaders: off. Switch it on with `welcome_switched_on`.";
  const parts = ["Welcome DM for new leaders: on."];
  const l = input.last;
  if (!l) parts.push("No 15-minute check has finished since this readout was added.");
  else if (l.error) parts.push(`Last check (${ago(input.now - l.at)}) failed: ${l.error}`);
  else if (l.skipped === "roles") parts.push(`Last check (${ago(input.now - l.at)}) did nothing: set both the Dance Leader and Trial Leader roles here.`);
  else {
    const bits: string[] = [];
    if (l.welcomed?.length) bits.push(`welcomed ${l.welcomed.map((id) => `<@${id}>`).join(", ")}`);
    if (l.missed?.length) bits.push(`couldn't reach ${l.missed.map((id) => `<@${id}>`).join(", ")}`);
    if (l.dropped) bits.push(`took ${l.dropped} who lost their role off the list`);
    if (l.baseline !== undefined) bits.push(`noted ${l.baseline} current leaders without messaging them`);
    if (l.held) bits.push("saw nobody with either role, so kept the list as it was");
    parts.push(`Last check: ${ago(input.now - l.at)}${bits.length ? `, ${bits.join("; ")}` : ", nobody new"}.`);
  }
  if (input.listed !== null) parts.push(`${input.listed} people already welcomed.`);
  if (input.callerListed) parts.push("You're one of them: you'd get it again only after a check runs while you have neither leader role.");
  return parts.join(" ");
}

/** The copy a director gets when switching on. Pure. */
export function previewText(kind: LeaderKind, startPostUrl: string | null, channelName: string): string {
  return `*Preview: this is what new leaders get. You switched the welcome DM on.*\n\n${welcomeText(kind, startPostUrl, channelName)}`;
}
