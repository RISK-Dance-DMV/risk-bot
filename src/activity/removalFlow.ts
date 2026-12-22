/**
 * The activity clock, part 9c: removal. Runs at the end of the morning clock
 * run, after 9b, behind `activity_removal`. Rules and wording: removal.ts.
 *
 *   cycles    a Club newly at 3+ unexcused misses: a note to directors (Stop), then three days
 *             later the Inactive role and a ping in the pings channel with their removal date
 *   list      three days before a removal date: #directors-bot-confirmation, Stop and Pause each
 *   removal   on the date (and at least three days after the list): a kick from the dance server,
 *             the Directory status, and one summary for directors
 */
import { writeDirectory } from "../appsScript";
import { isEnabled } from "../config/flags";
import { addRole, kickMember, postMessage, postToChannelByName } from "../discord/rest";
import { ButtonStyle, ComponentType } from "../discord/types";
import { splitContent } from "../discord/split";
import type { Env } from "../env";
import type { TraineeRecord } from "../trainees/roster";
import { STATUS_COLUMN, type DirectoryRow, type Links, type Snapshot } from "./clock";
import {
  LIST_DAYS_BEFORE,
  MISSES_TO_REMOVE,
  addDays,
  cyclesFlagText,
  cyclesPingText,
  cyclesRemovalMonth,
  dayOf,
  removalCandidates,
  removalDay,
  removalListText,
  stopHolds,
  type Candidate,
  type CycleFlag,
  type Day,
  type Stop,
} from "./removal";
import { INACTIVE_ROLE_KEY, findInactiveChannel, removalMonths } from "./stepsFlow";
import { addMonths } from "./steps";

export const REMOVED_STATUS = "Inactive (removed from dance server)";
/** Written only by the morning run. */
const STATE_KEY = "activity:removal";
/** One key per person, so two directors pressing Stop at once never overwrite each other. */
const stopKey = (userId: string) => `activity:removal-stop:${userId}`;
const STOP_PREFIX = "activity:removal-stop:";

interface RemovalState {
  flags: Record<string, CycleFlag>;
  /** Per removal month: who was listed, and on which day. */
  lists: Record<string, Record<string, Day>>;
  removed: Record<string, { at: string; why: Candidate["why"] }>;
}

export interface RemovalResult {
  skipped?: string;
  flagged?: number;
  cyclesPinged?: number;
  listed?: number;
  removed?: number;
  failed?: string[];
  error?: string;
}

const nyDay = (d: Date): Day => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });

async function loadStops(env: Env): Promise<Record<string, Stop>> {
  const out: Record<string, Stop> = {};
  for (let cursor: string | undefined; ; ) {
    const page = await env.KV.list({ prefix: STOP_PREFIX, cursor });
    for (const k of page.keys) {
      const s = await env.KV.get<Stop>(k.name, "json");
      if (s) out[k.name.slice(STOP_PREFIX.length)] = s;
    }
    if (page.list_complete) break;
    cursor = (page as { cursor?: string }).cursor;
  }
  return out;
}

/** Unexcused misses per Club still in the program: every miss ever (Alina: no reset). */
export function unexcusedMisses(trainees: TraineeRecord[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of trainees) {
    if (t.status !== "active") continue;
    const n = Math.max(0, (t.cyclesSkipped ?? 0) - (t.excusedSkips ?? 0));
    if (n > 0) out.set(t.discordId, n);
  }
  return out;
}

const buttons = (ids: string[], withPause: boolean) => {
  const items = ids.slice(0, withPause ? 12 : 25).flatMap((id) => [
    { type: ComponentType.BUTTON, style: ButtonStyle.DANGER, label: "Stop", emoji: { name: "✋" }, custom_id: `majors|stop|${id}` },
    ...(withPause ? [{ type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, label: "Pause", emoji: { name: "⏸️" }, custom_id: `majors|pause|${id}` }] : []),
  ]);
  const rows = [];
  for (let i = 0; i < items.length && rows.length < 5; i += 5) rows.push({ type: ComponentType.ACTION_ROW, components: items.slice(i, i + 5) });
  return rows;
};

/** Buttons can't carry names, so the text lists each person once more by number. */
async function postWithButtons(env: Env, text: string, ids: string[], withPause: boolean): Promise<void> {
  const capped = withPause ? 12 : 25;
  const note = ids.length > capped ? `\n-# Buttons for the first ${capped} only (Discord's limit); stop the rest by pressing again tomorrow, or Pause them in the Directory.` : "";
  const order = `\n-# Buttons, in order: ${ids.slice(0, capped).map((id) => `<@${id}>`).join(", ")}`;
  const parts = splitContent(text + note + order);
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1;
    await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_DIRECTORS_CONFIRMATION, {
      content: parts[i]!,
      allowed_mentions: { parse: [] },
      ...(last ? { components: buttons(ids, withPause) } : {}),
    });
  }
}

export async function runRemoval(
  env: Env,
  snap: Snapshot,
  links: Links,
  url: string,
  trainees: TraineeRecord[],
  members: { user?: { id: string }; roles?: string[] }[],
  now: Date,
): Promise<RemovalResult> {
  if (!(await isEnabled(env, "activity_removal"))) return { skipped: "switched off" };
  const out: RemovalResult = {};
  const today = nyDay(now);
  const state: RemovalState = { flags: {}, lists: {}, removed: {}, ...((await env.KV.get<RemovalState>(STATE_KEY, "json")) ?? {}) };
  const stops = await loadStops(env);
  const save = () => env.KV.put(STATE_KEY, JSON.stringify(state));
  const onClock = new Map(snap.lines.map((l) => [l.userId, l]));

  // 1. Clubs newly at 3+ misses (or a miss past a Stop): flagged, directors told first.
  const misses = unexcusedMisses(trainees);
  const fresh: { userId: string; misses: number; on: string }[] = [];
  for (const [userId, n] of misses) {
    const line = onClock.get(userId);
    if (!line || line.holding || n < MISSES_TO_REMOVE) continue;
    const flag = state.flags[userId];
    if (flag && flag.misses >= n) continue;
    if (stopHolds(stops[userId], { why: "cycles", on: "", misses: n })) continue;
    state.flags[userId] = { misses: n, on: cyclesRemovalMonth(today), flaggedAt: now.toISOString() };
    fresh.push({ userId, misses: n, on: state.flags[userId]!.on });
  }
  // Flags for anyone no longer a Club in the program (graduated, quit, excused on review) are dropped.
  for (const id of Object.keys(state.flags)) if ((misses.get(id) ?? 0) < MISSES_TO_REMOVE) delete state.flags[id];
  if (fresh.length) {
    await save();
    await postWithButtons(env, cyclesFlagText(fresh, addDays(today, LIST_DAYS_BEFORE)), fresh.map((f) => f.userId), false);
    out.flagged = fresh.length;
  }

  // 2. Three days after the note: the Inactive role, then the ping (the channel is checked first).
  const toPing = Object.entries(state.flags).filter(
    ([id, f]) => !f.pingedAt && addDays(nyDay(new Date(f.flaggedAt)), LIST_DAYS_BEFORE) <= today && !stopHolds(stops[id], { why: "cycles", on: f.on, misses: f.misses }),
  );
  if (toPing.length) {
    const roleId = (await env.KV.get(INACTIVE_ROLE_KEY))?.trim();
    const found = await findInactiveChannel(env).catch((err) => ({ ok: false as const, reason: String(err) }));
    if (roleId && found.ok) {
      const byOn = new Map<string, string[]>();
      for (const [id, f] of toPing) {
        const has = members.find((m) => m.user?.id === id)?.roles?.includes(roleId);
        if (!has) {
          try {
            await addRole(env, env.GUILD_DANCE_ID, id, roleId);
          } catch (err) {
            console.error("removal: Inactive role failed", id, err);
            continue;
          }
        }
        byOn.set(f.on, [...(byOn.get(f.on) ?? []), id]);
      }
      for (const [on, ids] of byOn) {
        for (let i = 0; i < ids.length; i += 50) {
          const part = ids.slice(i, i + 50);
          try {
            await postMessage(env, found.channel.id, { content: cyclesPingText(on, part.map((id) => `<@${id}>`).join(" ")), allowed_mentions: { parse: [], users: part } });
            for (const id of part) state.flags[id]!.pingedAt = now.toISOString();
            out.cyclesPinged = (out.cyclesPinged ?? 0) + part.length;
          } catch (err) {
            console.error("removal: cycles ping failed", err);
          }
        }
      }
      await save();
    } else {
      out.error = roleId ? (found.ok ? undefined : found.reason) : "no Inactive role set";
    }
  }

  // 3. The list, three days before each date (anyone newly due is listed in a post of their own).
  const candidates = removalCandidates(snap.lines, snap.month, await removalMonths(env), stops, state.flags);
  const toList = candidates.filter((c) => addDays(dayOf(c.on), -LIST_DAYS_BEFORE) <= today && !state.lists[c.on]?.[c.userId]);
  if (toList.length) {
    for (const c of toList) state.lists[c.on] = { ...(state.lists[c.on] ?? {}), [c.userId]: today };
    await save();
    await postWithButtons(env, removalListText(toList, today), toList.map((c) => c.userId), true);
    out.listed = toList.length;
  }

  // 4. Removal: listed for this date, the day has come, and not stopped since (stops are read fresh).
  const due = candidates.filter((c) => {
    const listedOn = state.lists[c.on]?.[c.userId];
    return !!listedOn && removalDay(c.on, listedOn) <= today;
  });
  const removed: Candidate[] = [];
  const writes: { row: number; column: string; value: string; expect: string; name: string }[] = [];
  for (const c of due) {
    const stop = await env.KV.get<Stop>(stopKey(c.userId), "json");
    if (stop && stopHolds(stop, { why: c.why, last: addMonths(snap.month, -(c.months ?? 0)), on: c.on, misses: c.misses })) continue;
    try {
      await kickMember(env, env.GUILD_DANCE_ID, c.userId, c.why === "cycles" ? `${c.misses} unexcused missed trainee cycles` : `${c.months} months without activity`);
    } catch (err) {
      console.error("removal: kick failed", c.userId, err);
      out.failed = [...(out.failed ?? []), c.userId];
      continue;
    }
    removed.push(c);
    state.removed[c.userId] = { at: now.toISOString(), why: c.why };
    delete state.flags[c.userId];
    const row: DirectoryRow | undefined = links.byUser.get(c.userId);
    if (row && row.discord.trim()) writes.push({ row: row.row, column: STATUS_COLUMN, value: REMOVED_STATUS, expect: row.status, name: row.name });
  }
  if (removed.length) {
    await save();
    let wrote = 0;
    try {
      wrote = writes.length ? (await writeDirectory(env, url, writes)).wrote : 0;
    } catch (err) {
      console.error("removal: Directory write failed", err);
    }
    const missed = removed.length - wrote;
    await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_DIRECTORS_CONFIRMATION, {
      content: [
        `**Removed from the dance server today** (${removed.length}): ${removed.map((c) => `<@${c.userId}>`).join(", ")}.`,
        missed > 0
          ? `⚠️ ${missed} of their Directory rows weren't updated (not linked, or changed since the bot read them): set Current Activity Status to "${REMOVED_STATUS}" by hand.`
          : `Their Member Directory status now says "${REMOVED_STATUS}".`,
        "-# To bring someone back, send them an invite.",
      ].join("\n"),
      allowed_mentions: { parse: [] },
    }).catch((err) => console.error("removal: summary failed", err));
    out.removed = removed.length;
  }
  if (out.failed?.length) {
    await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_DIRECTORS_CONFIRMATION, {
      content: `⚠️ The bot couldn't remove ${out.failed.map((id) => `<@${id}>`).join(", ")} today: it needs the Kick Members permission, and its role must sit above theirs. It tries again tomorrow.`,
      allowed_mentions: { parse: [] },
    }).catch(() => {});
  }
  return out;
}

/**
 * Stop, from a list or a Clubs note. Keeps them this time: months until next
 * month's list, cycles until another miss. Saved per person.
 */
export async function stopRemoval(env: Env, userId: string, by: string, snap: Snapshot | null, trainees: TraineeRecord[], now = new Date()): Promise<string> {
  const line = snap?.lines.find((l) => l.userId === userId);
  const misses = unexcusedMisses(trainees).get(userId);
  const state = (await env.KV.get<RemovalState>(STATE_KEY, "json")) ?? { flags: {}, lists: {}, removed: {} };
  const stop: Stop = { by, at: now.toISOString() };
  if (misses !== undefined && misses >= MISSES_TO_REMOVE) stop.misses = misses;
  if (line && line.months !== null && snap) {
    const last = addMonths(snap.month, -line.months);
    // The month they'd have been removed in: a date that already passed was moved to three days after its
    // list, so the stop covers that month, and they're back on next month's list.
    const listed = Object.entries(state.lists)
      .filter(([, who]) => who[userId])
      .map(([on, who]) => removalDay(on, who[userId]!).slice(0, 7))
      .sort();
    stop.last = last;
    stop.on = listed.at(-1) ?? addMonths(last, await removalMonths(env));
  }
  await env.KV.put(stopKey(userId), JSON.stringify(stop), { expirationTtl: 400 * 86_400 });
  const bits = [
    stop.on ? `kept until next month's list` : "",
    stop.misses !== undefined ? `kept unless they miss another cycle (${stop.misses} unexcused so far)` : "",
  ].filter(Boolean);
  return `<@${userId}> won't be removed this time: ${bits.join("; ") || "kept for now"}.`;
}

