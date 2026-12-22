/**
 * The activity clock, part 9c: removal. Runs at the end of the morning clock
 * run, after 9b, behind `activity_removal`. Rules and wording: removal.ts.
 *
 *   cycles    a Club newly at 3+ unexcused misses: a note to directors (Stop), then three days
 *             later the Inactive role and a ping with their removal date (worked out that day)
 *   list      three days before a removal date: #directors-bot-confirmation, a named Stop and
 *             Pause per person, five people a post
 *   removal   on the date (and at least three days after the list): a kick from the dance server,
 *             the Directory status, and one summary for directors
 *
 * Never removed: anyone not on the clock or holding a dance role (9a), anyone
 * the bot can't tie to a Directory row or whose Directory dates it can't read,
 * and anyone who rejoined after a removal until a full new round has passed.
 */
import { writeDirectory } from "../appsScript";
import { isEnabled } from "../config/flags";
import { addRole, kickMember, postMessage, postToChannelByName, removeRole } from "../discord/rest";
import { ButtonStyle, ComponentType } from "../discord/types";
import { splitContent } from "../discord/split";
import type { Env } from "../env";
import type { TraineeRecord } from "../trainees/roster";
import { STATUS_COLUMN, parseSheetMonth, type ClockLine, type Links, type Month, type Snapshot } from "./clock";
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
import { addMonths } from "./steps";
import { INACTIVE_ROLE_KEY, findInactiveChannel, removalMonths } from "./stepsFlow";

export const REMOVED_STATUS = "Inactive (removed from dance server)";
/** Written only by the morning run, once, at the end. */
const STATE_KEY = "activity:removal";
/** One key per person, so two directors pressing Stop at once never overwrite each other. */
const stopKey = (userId: string) => `activity:removal-stop:${userId}`;
const STOP_PREFIX = "activity:removal-stop:";
/** Written straight after each kick, on its own key, so a failure later in the run can't lose it. */
const removedKey = (userId: string) => `activity:removed:${userId}`;
const REMOVED_PREFIX = "activity:removed:";
/** Once a day: a second run (run_now, a late daily job) does nothing. */
const ranKey = (day: Day) => `activity:removal-ran:${day}`;
/** People per list post: one row each, with their name on Stop and Pause. */
const PEOPLE_PER_POST = 5;

interface RemovalState {
  flags: Record<string, CycleFlag>;
  /** Per removal month: who was listed, and on which day. */
  lists: Record<string, Record<string, Day>>;
  /** The last problem directors were told about for Clubs' pings, so it's posted once. */
  pingWarned?: string;
}

interface Removed {
  at: string;
  why: Candidate["why"];
  /** Clubs: their unexcused count when removed; only a further miss counts again. */
  misses?: number;
}

export interface RemovalResult {
  skipped?: string;
  flagged?: number;
  cyclesPinged?: number;
  listed?: number;
  removed?: number;
  failed?: string[];
  blocked?: number;
  error?: string;
}

type Member = { user?: { id: string }; roles?: string[]; joined_at?: string };

const nyDay = (d: Date): Day => d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const monthsBetween = (a: Month, b: Month) => {
  const [ay, am] = a.split("-").map(Number);
  const [by, bm] = b.split("-").map(Number);
  return (by! - ay!) * 12 + (bm! - am!);
};

async function loadByPrefix<T>(env: Env, prefix: string): Promise<Record<string, T>> {
  const out: Record<string, T> = {};
  for (let cursor: string | undefined; ; ) {
    const page = await env.KV.list({ prefix, cursor });
    for (const k of page.keys) {
      const v = await env.KV.get<T>(k.name, "json");
      if (v) out[k.name.slice(prefix.length)] = v;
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

const toDirectors = (env: Env, content: string) =>
  postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_DIRECTORS_CONFIRMATION, { content, allowed_mentions: { parse: [] } });

/** The text, then the buttons five people a post: one row per person, Stop (and Pause) with their name. */
async function postWithButtons(env: Env, text: string, people: { userId: string; name: string }[], withPause: boolean): Promise<void> {
  for (const part of splitContent(text)) await toDirectors(env, part);
  for (let i = 0; i < people.length; i += PEOPLE_PER_POST) {
    const batch = people.slice(i, i + PEOPLE_PER_POST);
    await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_DIRECTORS_CONFIRMATION, {
      content: `-# Buttons for ${batch.map((p) => `<@${p.userId}>`).join(", ")}`,
      allowed_mentions: { parse: [] },
      components: batch.map((p) => ({
        type: ComponentType.ACTION_ROW,
        components: [
          { type: ComponentType.BUTTON, style: ButtonStyle.DANGER, label: `Stop ${p.name}`.slice(0, 80), emoji: { name: "✋" }, custom_id: `majors|stop|${p.userId}` },
          ...(withPause
            ? [{ type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, label: `Pause ${p.name}`.slice(0, 80), emoji: { name: "⏸️" }, custom_id: `majors|pause|${p.userId}` }]
            : []),
        ],
      })),
    });
  }
}

/**
 * The lines removal may act on. Left out (and counted as blocked): people the
 * bot can't tie to a Directory row, or whose Directory dates it can't read, so
 * it never removes on its own credits alone. Someone who rejoined after a
 * removal counts from the month they rejoined.
 */
export function removableLines(snap: Snapshot, links: Links, members: Member[], removed: Record<string, Removed>): { lines: ClockLine[]; blocked: number } {
  const unreadable = (cell: string) => !!cell.trim() && !parseSheetMonth(cell);
  const lines: ClockLine[] = [];
  let blocked = 0;
  for (const l of snap.lines) {
    const row = links.byUser.get(l.userId);
    if (!row || !row.discord.trim() || unreadable(row.lastDancer) || unreadable(row.lastMM)) {
      if (!l.holding) blocked++;
      continue;
    }
    const gone = removed[l.userId];
    const joined = members.find((m) => m.user?.id === l.userId)?.joined_at;
    if (gone && joined && joined > gone.at && l.months !== null) {
      const since = Math.max(0, monthsBetween(joined.slice(0, 7), snap.month));
      if (since < l.months) {
        lines.push({ ...l, months: since });
        continue;
      }
    }
    lines.push(l);
  }
  return { lines, blocked };
}

export async function runRemoval(
  env: Env,
  snap: Snapshot,
  links: Links,
  url: string,
  trainees: TraineeRecord[],
  members: Member[],
  now: Date,
): Promise<RemovalResult> {
  if (!(await isEnabled(env, "activity_removal"))) return { skipped: "switched off" };
  const today = nyDay(now);
  if (await env.KV.get(ranKey(today))) return { skipped: "already ran today" };
  await env.KV.put(ranKey(today), now.toISOString(), { expirationTtl: 3 * 86_400 });

  const out: RemovalResult = {};
  const stored = await env.KV.get<RemovalState>(STATE_KEY, "json");
  const state: RemovalState = { flags: stored?.flags ?? {}, lists: stored?.lists ?? {}, pingWarned: stored?.pingWarned };
  const stops = await loadByPrefix<Stop>(env, STOP_PREFIX);
  const removed = await loadByPrefix<Removed>(env, REMOVED_PREFIX);
  const { lines, blocked } = removableLines(snap, links, members, removed);
  if (blocked) out.blocked = blocked;
  const byId = new Map(lines.map((l) => [l.userId, l]));
  const roleId = (await env.KV.get(INACTIVE_ROLE_KEY))?.trim() || null;
  const hasRole = (id: string) => !!roleId && !!members.find((m) => m.user?.id === id)?.roles?.includes(roleId);

  try {
    // 1. Clubs at 3+ misses. A Club removed before counts again only after a further miss.
    const misses = unexcusedMisses(trainees);
    const fresh: { userId: string; misses: number }[] = [];
    for (const [userId, n] of misses) {
      const line = byId.get(userId);
      if (!line || line.holding || n < MISSES_TO_REMOVE) continue;
      const before = removed[userId]?.misses;
      if (before !== undefined && n <= before) continue;
      const stop = stops[userId];
      if (stopHolds(stop, { why: "cycles", on: "", misses: n })) continue;
      const flag = state.flags[userId];
      if (flag && flag.misses >= n) continue;
      // Already pinged and not stopped since: keep their date, just the new count.
      if (flag?.pingedAt) {
        flag.misses = n;
        continue;
      }
      state.flags[userId] = { misses: n, flaggedAt: now.toISOString() };
      fresh.push({ userId, misses: n });
    }
    // A flag ends when the count drops below 3 (excused on review, graduated, quit) or a Stop holds it.
    // The Inactive role the bot gave comes off unless they're inactive by months anyway.
    for (const [id, f] of Object.entries(state.flags)) {
      const n = misses.get(id) ?? 0;
      if (n >= MISSES_TO_REMOVE && !stopHolds(stops[id], { why: "cycles", on: f.on ?? "", misses: n })) continue;
      const line = snap.lines.find((l) => l.userId === id);
      if (f.roleGiven && hasRole(id) && line && line.months !== null && line.months < 6) {
        await removeRole(env, env.GUILD_DANCE_ID, id, roleId!).catch((err) => console.error("removal: role off failed", id, err));
      }
      delete state.flags[id];
    }
    if (fresh.length) {
      await postWithButtons(env, cyclesFlagText(fresh, addDays(today, LIST_DAYS_BEFORE)), fresh.map((f) => ({ userId: f.userId, name: byId.get(f.userId)!.name })), false);
      out.flagged = fresh.length;
    }

    // 2. Three days after the note: the Inactive role, then the ping with the date worked out today.
    const toPing = Object.entries(state.flags).filter(([id, f]) => {
      const line = byId.get(id);
      return !f.pingedAt && !!line && !line.holding && addDays(nyDay(new Date(f.flaggedAt)), LIST_DAYS_BEFORE) <= today;
    });
    if (toPing.length) {
      let found: Awaited<ReturnType<typeof findInactiveChannel>>;
      try {
        found = await findInactiveChannel(env);
      } catch (err) {
        found = { ok: false, reason: `Discord didn't answer (${err instanceof Error ? err.message : String(err)})` };
      }
      const problem = !roleId ? "the Inactive role isn't set (`/activity setup inactive_role:`)." : found.ok ? null : found.reason;
      if (problem || !found.ok) {
        out.error = problem ?? "channel not found";
        if (state.pingWarned !== out.error) {
          await toDirectors(env, `⚠️ **Clubs' removal pings are on hold:** ${out.error} Nobody is pinged or removed for missed cycles until it's fixed; the bot tries every morning.`).catch((err) =>
            console.error("removal: warning failed", err),
          );
          state.pingWarned = out.error;
        }
      } else {
        state.pingWarned = undefined;
        const on = cyclesRemovalMonth(today);
        const ready = new Map<number, string[]>();
        for (const [id, f] of toPing) {
          if (!hasRole(id)) {
            try {
              await addRole(env, env.GUILD_DANCE_ID, id, roleId!);
              f.roleGiven = true;
            } catch (err) {
              console.error("removal: Inactive role failed", id, err);
              continue;
            }
          }
          ready.set(f.misses, [...(ready.get(f.misses) ?? []), id]);
        }
        for (const [n, ids] of ready) {
          for (let i = 0; i < ids.length; i += 50) {
            const part = ids.slice(i, i + 50);
            try {
              await postMessage(env, found.channel.id, { content: cyclesPingText(on, part.map((id) => `<@${id}>`).join(" "), n), allowed_mentions: { parse: [], users: part } });
              for (const id of part) Object.assign(state.flags[id]!, { pingedAt: now.toISOString(), on });
              out.cyclesPinged = (out.cyclesPinged ?? 0) + part.length;
            } catch (err) {
              console.error("removal: cycles ping failed", err);
            }
          }
        }
      }
    }

    // 3. The list, three days before each date. Saved after posting: nobody is removed without a list.
    const candidates = removalCandidates(lines, snap.month, await removalMonths(env), stops, state.flags);
    const toList = candidates.filter((c) => addDays(dayOf(c.on), -LIST_DAYS_BEFORE) <= today && !state.lists[c.on]?.[c.userId]);
    if (toList.length) {
      await postWithButtons(env, removalListText(toList, today), toList.map((c) => ({ userId: c.userId, name: c.name })), true);
      for (const c of toList) state.lists[c.on] = { ...(state.lists[c.on] ?? {}), [c.userId]: today };
      out.listed = toList.length;
    }

    // 4. Removal: listed for this date, the day has come, and not stopped since (stops read fresh).
    const due = candidates.filter((c) => {
      const listedOn = state.lists[c.on]?.[c.userId];
      return !!listedOn && removalDay(c.on, listedOn) <= today;
    });
    const gone: Candidate[] = [];
    const writes: { row: number; column: string; value: string; expect: string; name: string }[] = [];
    try {
      for (const c of due) {
        const stop = await env.KV.get<Stop>(stopKey(c.userId), "json");
        const last = c.months !== null && c.months !== undefined ? addMonths(snap.month, -c.months) : undefined;
        if (stop && stopHolds(stop, { why: c.why, last, on: c.on, misses: c.misses })) continue;
        let result: "kicked" | "gone";
        try {
          result = await kickMember(env, env.GUILD_DANCE_ID, c.userId, c.why === "cycles" ? `${c.misses} unexcused missed trainee cycles` : `${c.months} months without activity`);
        } catch (err) {
          console.error("removal: kick failed", c.userId, err);
          out.failed = [...(out.failed ?? []), c.userId];
          continue;
        }
        const record: Removed = { at: now.toISOString(), why: c.why, ...(c.misses !== undefined ? { misses: c.misses } : {}) };
        await env.KV.put(removedKey(c.userId), JSON.stringify(record)).catch((err) => console.error("removal: record failed", c.userId, err));
        delete state.flags[c.userId];
        if (result === "gone") continue;
        gone.push(c);
        const row = links.byUser.get(c.userId);
        if (row && row.discord.trim()) writes.push({ row: row.row, column: STATUS_COLUMN, value: REMOVED_STATUS, expect: row.status, name: row.name });
      }
    } finally {
      if (gone.length) {
        let wrote = 0;
        let writeError: string | null = null;
        try {
          wrote = writes.length ? (await writeDirectory(env, url, writes)).wrote : 0;
        } catch (err) {
          writeError = err instanceof Error ? err.message : String(err);
        }
        const missed = gone.length - wrote;
        await toDirectors(
          env,
          [
            `**Removed from the dance server today** (${gone.length}): ${gone.map((c) => `<@${c.userId}>`).join(", ")}.`,
            writeError
              ? `⚠️ The Member Directory couldn't be updated (${writeError}): set their Current Activity Status to "${REMOVED_STATUS}" by hand.`
              : missed > 0
                ? `⚠️ ${missed} of their Directory rows weren't updated (changed since the bot read them): set Current Activity Status to "${REMOVED_STATUS}" by hand.`
                : `Their Member Directory status now says "${REMOVED_STATUS}".`,
            "-# To bring someone back, send them an invite.",
          ].join("\n"),
        ).catch((err) => console.error("removal: summary failed", err));
        out.removed = gone.length;
      }
      if (out.failed?.length) {
        await toDirectors(
          env,
          `⚠️ The bot couldn't remove ${out.failed.map((id) => `<@${id}>`).join(", ")} today: it needs the Kick Members permission, and its role must sit above theirs. It tries again tomorrow.`,
        ).catch((err) => console.error("removal: failure note failed", err));
      }
    }
  } finally {
    await env.KV.put(STATE_KEY, JSON.stringify(state)).catch((err) => console.error("removal: state save failed", err));
  }
  return out;
}

export type StopOutcome = { ok: true; message: string } | { ok: false; reason: string };

/**
 * Stop (or Pause) on a list or a Clubs note. Keeps them this time: months
 * until next month's list, cycles until another miss. Refused when there's
 * nothing to stop, or they were already removed.
 */
export async function stopRemoval(env: Env, userId: string, by: string, snap: Snapshot | null, trainees: TraineeRecord[], now = new Date()): Promise<StopOutcome> {
  const gone = await env.KV.get<Removed>(removedKey(userId), "json");
  // Buttons on a list are at most a few days old: a removal in the last week is the one they'd stop.
  if (gone && Date.parse(gone.at) > now.getTime() - 7 * 86_400_000) {
    return { ok: false, reason: `<@${userId}> was already removed on ${gone.at.slice(0, 10)}. To bring them back, send them an invite.` };
  }
  const state = (await env.KV.get<RemovalState>(STATE_KEY, "json")) ?? { flags: {}, lists: {} };
  const prior = (await env.KV.get<Stop>(stopKey(userId), "json")) ?? undefined;
  const stop: Stop = { by, at: now.toISOString() };
  const kept: string[] = [];
  const misses = unexcusedMisses(trainees).get(userId);
  if (misses !== undefined && misses >= MISSES_TO_REMOVE) {
    stop.misses = misses;
    kept.push(`kept unless they miss another cycle (${misses} unexcused so far)`);
  } else if (prior?.misses !== undefined) {
    stop.misses = prior.misses;
  }
  const line = snap?.lines.find((l) => l.userId === userId);
  if (snap && line && line.months !== null) {
    const removalAt = await removalMonths(env);
    const c = removalCandidates([line], snap.month, removalAt, prior ? { [userId]: prior } : {}, {}).find((x) => x.why === "months");
    if (c) {
      // The month they'd be removed in (a date that already passed moves to three days after its list),
      // so the stop covers it and they're back on next month's list.
      stop.last = addMonths(snap.month, -line.months);
      stop.on = removalDay(c.on, state.lists[c.on]?.[userId] ?? null).slice(0, 7);
      kept.push("kept until next month's list");
    }
  }
  if (!kept.length) return { ok: false, reason: `<@${userId}> isn't heading for removal right now, so there's nothing to stop.` };
  await env.KV.put(stopKey(userId), JSON.stringify(stop), { expirationTtl: 400 * 86_400 });
  return { ok: true, message: `<@${userId}> won't be removed this time: ${kept.join("; ")}.` };
}
