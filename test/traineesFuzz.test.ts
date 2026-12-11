/**
 * Random sequences through trainee auditions, checked against rules that must
 * hold after every step.
 *
 * The same idea as diamondsFuzz.test.ts, pointed at the other audition flow:
 * two trainees, two coaches who are also the directors, every action in random
 * order — proposals, approvals, submissions, extensions, ballots, results,
 * lapses, reopening — with stale buttons and time jumps, and the invariants
 * below checked after each step. A failure prints the seed and the steps that
 * led to it.
 *
 * Deterministic: the seeds are fixed. Set FUZZ_SEEDS to search harder.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const discord = vi.hoisted(() => {
  const roles = new Map<string, Set<string>>();
  const dms: { to: string; content: string }[] = [];
  /** Flipped per step: closed DMs are where role and record fell out of step. */
  const failing = { dms: false, cards: false };
  let posts = 0;
  return {
    roles,
    dms,
    failing,
    sendDirectMessage: async (_env: unknown, to: string, payload: { content?: string }) => {
      if (failing.dms) return false;
      dms.push({ to, content: payload.content ?? "" });
      return true;
    },
    postToChannelByName: async (_env: unknown, _g: string, _c: string, payload: { content?: string }) => {
      if ((payload.content ?? "").length > 2000) throw new Error("Discord 400: content too long");
      return { id: `msg${++posts}`, channelId: "chan" };
    },
    postMessage: async (_env: unknown, _channel: string, payload: { content?: string }) => {
      if ((payload.content ?? "").length > 2000) throw new Error("Discord 400: content too long");
      return { id: `msg${++posts}` };
    },
    editMessage: async () => {
      if (failing.cards) throw new Error("Discord 404: Unknown Message");
    },
    archiveThread: async () => {},
    createThreadOnMessage: async () => `thread${++posts}`,
    addRole: async (_env: unknown, _guild: string, user: string, role: string) => {
      if (!discord.roles.has(user)) discord.roles.set(user, new Set());
      discord.roles.get(user)!.add(role);
    },
    removeRole: async (_env: unknown, _guild: string, user: string, role: string) => {
      discord.roles.get(user)?.delete(role);
    },
    memberRoles: async (_env: unknown, _guild: string, user: string) => [
      ...(discord.roles.get(user) ?? []),
    ],
  };
});
vi.mock("../src/discord/rest", () => ({
  sendDirectMessage: discord.sendDirectMessage,
  postToChannelByName: discord.postToChannelByName,
  postMessage: discord.postMessage,
  editMessage: discord.editMessage,
  archiveThread: discord.archiveThread,
  createThreadOnMessage: discord.createThreadOnMessage,
  addRole: discord.addRole,
  removeRole: discord.removeRole,
  memberRoles: discord.memberRoles,
}));

import {
  auditionState,
  deadline,
  isUnresolved,
  type AuditionRecord,
} from "../src/trainees/audition";
import {
  answerExtension,
  castBallot,
  currentAudition,
  decideProposal,
  proposeAudition,
  recordReviewFinal,
  reopenAudition,
  requestExtension,
  runAuditionDeadlines,
  saveReviewFeedback,
  sendReviewResult,
  submitAudition,
} from "../src/trainees/auditionFlow";
import type { Env } from "../src/env";

const SEEDS = Number(process.env.FUZZ_SEEDS ?? 300);
const STEPS = 60;
const stats = new Map<string, number>();

const COACHES = ["900000000000000001", "900000000000000002"];
const TRAINEES = ["100000000000000001", "100000000000000002"];
const ROLE = { Hearts: "111", Spades: "222", Clubs: "333" } as const;
const SUBUNIT_ROLES = new Set<string>([ROLE.Hearts, ROLE.Spades]);

function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
    chance: (p: number) => next() < p,
  };
}
type Rand = ReturnType<typeof rng>;

function freshEnv(): { env: Env; store: Map<string, string> } {
  const store = new Map<string, string>([
    ["config:director_ids", COACHES.join(",")],
    ["config:role.hearts", ROLE.Hearts],
    ["config:role.spades", ROLE.Spades],
    ["config:role.clubs", ROLE.Clubs],
    ["config:features.auditions", "true"],
    ["config:features.trainee_program", "true"],
  ]);
  const env = {
    KV: {
      get: async (key: string, type?: string) => {
        const raw = store.get(key);
        if (raw === undefined) return null;
        return type === "json" ? JSON.parse(raw) : raw;
      },
      put: async (key: string, value: string) => void store.set(key, value),
      delete: async (key: string) => void store.delete(key),
      list: async ({ prefix }: { prefix: string }) => ({
        keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
        list_complete: true,
        cursor: undefined,
      }),
    },
    GUILD_DANCE_ID: "g-dance",
    GUILD_COMMUNITY_ID: "g-community",
    CH_TRAINEE_BOT: "trainee-bot",
    CH_COACHES_CONFIRMATION: "coaches-bot-confirmation",
    CH_DIRECTORS_CONFIRMATION: "directors-bot-confirmation",
    CH_AUDITION_REVIEW: "audition-review",
  } as unknown as Env;
  return { env, store };
}

type Step = { name: string; who?: string; id?: string; run: () => Promise<unknown> };

async function allAuditions(store: Map<string, string>): Promise<AuditionRecord[]> {
  return [...store.entries()]
    .filter(([key]) => key.startsWith("aud:rec:"))
    .map(([, value]) => JSON.parse(value) as AuditionRecord);
}

/** The sensible next thing for one trainee's current audition. */
async function progressStep(env: Env, r: Rand, trainee: string): Promise<Step | undefined> {
  const coach = r.pick(COACHES);
  const current = await currentAudition(env, trainee);
  const propose = (): Step => ({
    name: "propose", who: trainee,
    run: () => proposeAudition(env, trainee, {
      targetSubunit: r.pick(["Hearts", "Spades"]), song: "A Song", songLink: "https://song.example",
      timestamp: "1:00-1:30", displayName: "Trainee",
    }),
  });
  if (!current || !isUnresolved(current)) return propose();
  const id = current.auditionId;
  switch (auditionState(current)) {
    case "proposed":
      return { name: "decide", who: trainee, id, run: () => decideProposal(env, id, coach, r.chance(0.8) ? "approve" : r.pick(["another-song", "decline"] as const), "a note") };
    case "approved":
      if (current.extension && current.extension.granted === undefined) {
        return { name: "answer ext", who: trainee, id, run: () => answerExtension(env, id, coach, r.chance(0.7), "a note") };
      }
      return r.chance(0.25)
        ? { name: "ask ext", who: trainee, id, run: () => requestExtension(env, trainee, r.int(1, 7), "a reason") }
        : { name: "submit", who: trainee, id, run: () => submitAudition(env, trainee, "https://video.example") };
    case "submitted": {
      const missing = COACHES.filter((c) => !current.decision?.ballots?.[c]);
      if (missing.length > 0 && r.chance(0.8)) {
        return { name: "ballot", who: trainee, id, run: () => castBallot(env, id, r.pick(missing), r.chance(0.7)) };
      }
      if (!current.decision?.feedback?.[coach]) {
        return { name: "feedback", who: trainee, id, run: () => saveReviewFeedback(env, id, coach, "Clean lines.") };
      }
      if (r.chance(0.3)) return { name: "final", who: trainee, id, run: () => recordReviewFinal(env, id, coach, r.chance(0.6)) };
      return { name: "send", who: trainee, id, run: () => sendReviewResult(env, id, coach, "") };
    }
    default:
      return propose();
  }
}

/** Anything at all, including against an old audition id — a stale button. */
async function randomStep(env: Env, store: Map<string, string>, r: Rand): Promise<Step> {
  const trainee = r.pick(TRAINEES);
  const coach = r.pick(COACHES);
  const ids = (await allAuditions(store)).map((a) => a.auditionId);
  const id = ids.length > 0 ? r.pick(ids) : "none";
  const options: Step[] = [
    { name: "propose", who: trainee, run: () => proposeAudition(env, trainee, { targetSubunit: r.pick(["Hearts", "Spades"]), song: "S", songLink: "https://s.example", timestamp: "", displayName: "T" }) },
    { name: "decide", id, run: () => decideProposal(env, id, coach, r.pick(["approve", "another-song", "decline"] as const), "note") },
    { name: "submit", who: trainee, run: () => submitAudition(env, trainee, "https://video.example") },
    { name: "ask ext", who: trainee, run: () => requestExtension(env, trainee, r.int(1, 7), "a reason") },
    { name: "answer ext", id, run: () => answerExtension(env, id, coach, r.chance(0.7), "note") },
    { name: "ballot", id, run: () => castBallot(env, id, coach, r.chance(0.6)) },
    { name: "feedback", id, run: () => saveReviewFeedback(env, id, coach, "Notes.") },
    { name: "final", id, run: () => recordReviewFinal(env, id, coach, r.chance(0.5)) },
    { name: "send", id, run: () => sendReviewResult(env, id, coach, "") },
    { name: "reopen", id, run: () => reopenAudition(env, id) },
    // A cycle starts or ends between proposals: later ones are filed under it, or under nothing.
    {
      name: "cycle",
      run: async () => {
        const id = r.pick(["2027-01-09", "2027-04-03"]);
        const end = new Date(Date.now() + r.int(-10, 60) * 86_400_000).toISOString().slice(0, 10);
        const start = new Date(Date.now() + r.int(-90, 20) * 86_400_000).toISOString().slice(0, 10);
        store.set(`cycle:rec:${id}`, JSON.stringify({ cycleId: id, name: `C ${id}`, startsOn: start, endsOn: end, status: r.pick(["active", "closed", "draft"]) }));
        if (r.chance(0.1)) store.set("config:features.trainee_program", r.chance(0.5) ? "true" : "false");
        store.set("cycle:current", id);
      },
    },
  ];
  return r.pick(options);
}

const CLOSED = new Set(["passed", "failed", "lapsed", "declined", "another-song"]);

function violations(step: Step, before: AuditionRecord | undefined, after: AuditionRecord): string[] {
  const broke: string[] = [];
  if (!before) return broke;
  const was = auditionState(before);
  const now = auditionState(after);

  // 1. A result, once sent, is final.
  if (before.resultSentAt && (after.resultSentAt !== before.resultSentAt || after.result !== before.result)) {
    broke.push("a sent result changed");
  }

  // Filed under a cycle only if it says which, and indexed there.
  if (after.cycleId && !after.cycleName) broke.push("filed under a cycle with no name");

  // Filing under a cycle never changes once made.
  if (before.cycleId !== after.cycleId || before.cycleName !== after.cycleName) {
    broke.push("an audition moved cycle");
  }

  // 2. Ballots don't disappear.
  for (const coach of Object.keys(before.decision?.ballots ?? {})) {
    if (!after.decision?.ballots?.[coach]) broke.push(`lost ${coach.slice(-1)}'s ballot`);
  }

  // 3. A deadline never moves earlier.
  const dueBefore = deadline(before);
  const dueAfter = deadline(after);
  if (dueBefore && dueAfter && dueAfter < dueBefore) broke.push(`deadline moved earlier (${dueBefore} → ${dueAfter})`);

  // 4. A deadline only moves while the audition is waiting on a video. Closed
  //    means closed: an extension landing on a submitted or lapsed audition
  //    moves nothing that matters, and says it did.
  //    Reopening a lapse is the exception: it hands back a fresh deadline.
  if (dueBefore && dueAfter !== dueBefore && was !== "approved" && !(was === "lapsed" && step.name === "reopen")) {
    broke.push(`deadline moved while "${was}" (via ${step.name})`);
  }

  // 5. A video is only taken while the audition is open for one.
  if (!before.submittedOn && after.submittedOn && was !== "approved") {
    broke.push(`a submission was taken while "${was}"`);
  }

  // 4b. A reopened audition gets a deadline that hasn't already passed, so the
  //     next sweep doesn't lapse it straight back.
  if (was === "lapsed" && now === "approved" && step.name === "reopen") {
    const due = deadline(after);
    if (!due || new Date(due).getTime() <= Date.now()) broke.push("reopened with a deadline already past");
  }

  // 6. Closed stays closed, except a lapse that a coach reopens.
  if (CLOSED.has(was) && !CLOSED.has(now) && !(was === "lapsed" && step.name === "reopen")) {
    broke.push(`a ${was} audition reopened via "${step.name}"`);
  }

  // 7. A result is only sent on an audition that was submitted.
  if (!before.resultSentAt && after.resultSentAt && was !== "submitted") {
    broke.push(`a result was sent on a "${was}" audition`);
  }

  return broke;
}

async function play(seed: number) {
  const r = rng(seed);
  const { env, store } = freshEnv();
  discord.roles.clear();
  discord.dms.length = 0;
  let now = new Date("2026-11-16T12:00:00Z");
  const trail: string[] = [];

  for (let i = 0; i < STEPS; i++) {
    const jump = r.chance(0.04) ? r.int(8, 30) : r.chance(0.25) ? r.int(1, 3) : 0;
    now = new Date(now.getTime() + jump * 86400000 + r.int(0, 6) * 3600000);
    vi.setSystemTime(now);
    discord.failing.dms = r.chance(0.12);
    discord.failing.cards = r.chance(0.08);

    const guided = r.chance(0.65) ? await progressStep(env, r, r.pick(TRAINEES)) : undefined;
    const step: Step = r.chance(0.08)
      ? { name: "sweep", run: () => runAuditionDeadlines(env) }
      : guided ?? (await randomStep(env, store, r));

    const before = new Map((await allAuditions(store)).map((a) => [a.auditionId, a]));
    let outcome = "";
    try {
      const result = (await step.run()) as { ok?: boolean; reason?: string } | undefined;
      outcome = result && "ok" in result ? (result.ok ? "ok" : `no: ${result.reason?.slice(0, 60)}`) : "done";
    } catch (err) {
      trail.push(`${i}: +${jump}d ${step.name} → THREW`);
      return { seed, trail, broke: [`"${step.name}" threw: ${err instanceof Error ? err.message : String(err)}`] };
    }
    trail.push(`${i}: +${jump}d ${step.name} ${step.who?.slice(-1) ?? step.id?.slice(0, 6) ?? ""} → ${outcome}`);
    if (process.env.FUZZ_STATS) {
      const key = `${step.name} ${outcome === "ok" || outcome === "done" ? "ok" : "refused"}`;
      stats.set(key, (stats.get(key) ?? 0) + 1);
    }

    const broke: string[] = [];
    const after = await allAuditions(store);
    if (process.env.FUZZ_DEBUG && seed === Number(process.env.FUZZ_DEBUG)) {
      console.log(i, step.name, outcome.slice(0, 30), after.map((a) => `${a.discordId.slice(-1)}:${a.auditionId.slice(0, 4)}:${auditionState(a)}`).join(" "), "cur1=", store.get("aud:current:" + TRAINEES[0])?.slice(0, 4));
    }
    for (const audition of after) {
      broke.push(...violations(step, before.get(audition.auditionId), audition).map((b) => `trainee ${audition.discordId.slice(-1)}: ${b}`));
    }

    for (const trainee of TRAINEES) {
      const mine = after.filter((a) => a.discordId === trainee);

      // 8. At most one audition in progress per trainee.
      const open = mine.filter(isUnresolved);
      if (open.length > 1) broke.push(`trainee ${trainee.slice(-1)}: ${open.length} auditions open at once`);

      // 9. A subunit role only comes with a pass.
      const held = [...(discord.roles.get(trainee) ?? [])].filter((role) => SUBUNIT_ROLES.has(role));
      if (held.length > 0 && !mine.some((a) => a.result === "pass")) {
        broke.push(`trainee ${trainee.slice(-1)}: holds a subunit role with no pass on record`);
      }
    }

    if (broke.length > 0) return { seed, trail, broke };
  }
  return undefined;
}

describe("random sequences through trainee auditions", () => {
  beforeAll(() => vi.useFakeTimers({ toFake: ["Date"] }));
  afterAll(() => {
    vi.useRealTimers();
    if (process.env.FUZZ_STATS) console.log([...stats].sort().map(([k, v]) => `${k}: ${v}`).join("\n"));
  });
  beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

  it(`holds every invariant across ${SEEDS} random runs of ${STEPS} steps`, async () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const failure = await play(seed);
      if (failure) {
        expect.fail(`seed ${failure.seed}: ${failure.broke.join("; ")}\n  ${failure.trail.slice(-25).join("\n  ")}`);
      }
    }
  }, 120_000);
});
