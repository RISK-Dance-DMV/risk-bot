/**
 * Random sequences through the whole Diamonds flow, checked against rules that
 * must hold after every step.
 *
 * The other tests check one action in one state. The bugs that reached real
 * auditions lived in *sequences* — ask then submit then the next round, grant
 * then register, expire then come back — so this drives two dancers and two
 * directors through every action in random order, with stale buttons, time
 * jumps and the daily sweep mixed in, and checks the invariants below after
 * each step. A failure prints the seed and the steps that led to it, so it can
 * be replayed exactly.
 *
 * Deterministic: the seeds are fixed, so a run that passes today passes in CI
 * tomorrow. Raise SEEDS locally to search harder.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Discord, as far as the flow can see it: DMs land, roles go on and off. */
const discord = vi.hoisted(() => {
  const roles = new Map<string, Set<string>>();
  const dms: { to: string; content: string }[] = [];
  /** What went into review threads: the directors' copies among it. */
  const posts: { channel: string; payload: { content?: string; components?: unknown; allowed_mentions?: { parse: string[] } } }[] = [];
  let threads = 0;
  /** Flipped per step: closed DMs are where role and record fell out of step. */
  const failing = { dms: false };
  return {
    roles,
    dms,
    posts,
    failing,
    sendDirectMessage: async (_env: unknown, to: string, payload: { content?: string }) => {
      if (failing.dms) return false;
      dms.push({ to, content: payload.content ?? "" });
      return true;
    },
    postToChannelByName: async () => ({ id: "msg", channelId: "chan" }),
    editMessage: async () => {},
    // A new id each time, so a second thread for one audition shows up.
    createThreadOnMessage: async () => `thread-${++threads}`,
    postMessage: async (_env: unknown, channel: string, payload: (typeof posts)[number]["payload"]) => {
      posts.push({ channel, payload });
      return { id: "msg" };
    },
    alertDirectors: async () => {},
    addRole: async (_env: unknown, _guild: string, user: string, role: string) => {
      if (!roles.has(user)) roles.set(user, new Set());
      roles.get(user)!.add(role);
    },
    removeRole: async (_env: unknown, _guild: string, user: string, role: string) => {
      roles.get(user)?.delete(role);
    },
    memberRoles: async (_env: unknown, _guild: string, user: string) => [
      ...(roles.get(user) ?? []),
    ],
  };
});
let talked = 0;
vi.mock("../src/discord/rest", () => ({
  sendDirectMessage: discord.sendDirectMessage,
  postToChannelByName: discord.postToChannelByName,
  editMessage: discord.editMessage,
  alertDirectors: discord.alertDirectors,
  addRole: discord.addRole,
  removeRole: discord.removeRole,
  memberRoles: discord.memberRoles,
  createThreadOnMessage: discord.createThreadOnMessage,
  postMessage: discord.postMessage,
  DiscordError: class DiscordError extends Error {
    constructor(readonly status: number, readonly body: string) {
      super(`Discord ${status}: ${body}`);
    }
  },
  // The thread check for a final call: sometimes they've talked, sometimes not.
  // Deterministic, so a failing seed replays the same way.
  authorsSince: async () => (++talked % 3 === 0 ? new Set<string>() : new Set(["900000000000000001", "900000000000000002"])),
}));

import {
  auditionFinished,
  requestPending,
  roundOf,
  roundToScore,
  feedbackOwed,
  roundZeroDocs,
  roundZeroVerdict,
  runEndsAt,
  windowClosesAt,
  type DiamondsRecord,
  type DiamondsTimeline,
  type Round,
} from "../src/diamonds/audition";
import type { DiamondsPolicy } from "../src/diamonds/config";
import {
  addEntry,
  answerAsk,
  askForDays,
  assignPiece,
  assignToAll,
  fileFeedback,
  getRecord,
  grantMembership,
  noteRound,
  panelContext,
  register,
  runDiamondsSweep,
  scoreRound,
  sendResult,
  switchToReal,
  undoResult,
  resetRound,
  setFinalCall,
  setPassAnyway,
  roundZeroDigest,
  startWindow,
  submit,
  takePractice,
  withdraw,
} from "../src/diamonds/flow";
import type { Env } from "../src/env";

const SEEDS = Number(process.env.FUZZ_SEEDS ?? 300);
const STEPS = 80;
/** Set FUZZ_STATS=1 to print how often each action succeeded: coverage, roughly. */
const stats = new Map<string, number>();

const ROLE = "role-diamonds";
const DIRECTORS = ["900000000000000001", "900000000000000002"];
const DANCERS = ["100000000000000001", "100000000000000002"];
const TIMELINE: DiamondsTimeline = { opensAt: "2026-11-15T05:01:00.000Z" };
const POLICY: DiamondsPolicy = {
  windowDays: 3,
  bar: 7.5,
  floor: 6,
  requiredSteps: 1,
  nudgeDays: 3,
  headsUpDays: 10,
  reviewMinDays: 1,
  reviewMaxDays: 5,
  minScores: 2,
  noticeDays: [20, 30, 60],
  retryMonths: 6,
  runDays: 60,
} as DiamondsPolicy;
const CTX = panelContext(TIMELINE, POLICY);
const DOC = {
  content: "A good season.",
  strengths: ["held the front line", "learned fast", "showed up"],
  growthAreas: ["arms"],
};
/** Written in the one open box: no lists. */
const BOX = { content: "A good season. Next: your arms.", strengths: [], growthAreas: [] };

/** mulberry32: small, fast, and the same sequence for the same seed everywhere. */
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

/** The directors' copies are on for odd seeds, so both ways get played. */
let dmLogOn = false;

function freshEnv(): Env {
  const store = new Map<string, string>([
    ["config:director_ids", DIRECTORS.join(",")],
    ["config:role.diamonds", ROLE],
    ["config:features.diamonds", "true"],
    ["config:features.diamonds_dm_log", dmLogOn ? "true" : "false"],
  ]);
  return {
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
    CH_AUDITION_REVIEW: "audition-review",
    CH_DIAMONDS_BOT: "diamonds-bot",
    CH_DIRECTORS_CONFIRMATION: "directors-bot-confirmation",
  } as unknown as Env;
}

type Rand = ReturnType<typeof rng>;
type Step = { name: string; who?: string; restart?: boolean; run: () => Promise<unknown> };

const ROUNDS: Round[] = [0, 1, 2];
const score = (r: Rand) => r.int(3, 10) + (r.chance(0.5) ? 0.5 : 0);

/**
 * The sensible next thing for one dancer, as a real cohort would do it.
 *
 * Purely random actions almost never line up the chain the process needs —
 * two verdicts, then the feedback, then a piece, then start and submit inside
 * three days — so a random walk stalls at Round 0 and never reaches the states
 * where the bugs were. This walks a dancer forward, and `chooseStep` mixes it
 * with random actions, stale buttons and time jumps.
 */
function progressStep(env: Env, r: Rand, now: Date, dancer: string, record: DiamondsRecord | null): Step | undefined {
  const director = r.pick(DIRECTORS);
  const scoreBy = (by: string): Step => ({
    name: "score", who: dancer,
    run: () => scoreRound(env, dancer, by, {
      verdict: r.chance(0.8) ? "pass" : "fail",
      targetScore: r.chance(0.7) ? r.int(6, 10) : r.int(2, 5),
      scores: { technicality: score(r), execution: score(r), performance: score(r), musicality: score(r) },
    }, POLICY, now),
  });
  if (!record) {
    return {
      name: "register", who: dancer, restart: true,
      run: () => register(env, dancer, "Dancer", r.chance(0.3) ? "returning" : "new",
        "https://cover.example/x", TIMELINE, POLICY, now, r.chance(0.15)),
    };
  }
  if (requestPending(record) && r.chance(0.6)) {
    return { name: "answer ask", who: dancer, run: () => answerAsk(env, dancer, director, r.chance(0.7), "ok", POLICY, now) };
  }

  // The directors' side: whatever round is waiting on a decision.
  const owed = roundToScore(record, POLICY.minScores);
  if (owed !== undefined) {
    const entry = roundOf(record, owed);
    const missing = DIRECTORS.filter((d) => !entry.ballots?.[d]);
    if (missing.length > 0 && r.chance(0.8)) return scoreBy(r.pick(missing));
    // Each director who called it writes their own.
    // (Practice has no calls, so it's simply whoever hasn't written yet.)
    const unwritten =
      owed !== 0
        ? []
        : record.practiceFrom === 0
          ? DIRECTORS.filter((d) => !roundZeroDocs(record)[d])
          : feedbackOwed(record);
    if (owed === 0 && (unwritten.length > 0 || !record.document)) {
      const writer = unwritten[0] ?? director;
      return { name: "feedback", who: dancer, run: () => fileFeedback(env, dancer, r.chance(0.5) ? BOX : DOC, writer, TIMELINE, POLICY, now) };
    }
    // A split gets talked through and called.
    if (owed === 0 && missing.length === 0 && roundZeroVerdict(record, POLICY.minScores) === "split") {
      return { name: "final call", who: dancer, run: () => setFinalCall(env, dancer, director, r.chance(0.6) ? "pass" : "fail", POLICY, now) };
    }
    if (owed === 0 && !roundOf(record, 1).assignedPiece) {
      return {
        name: "assign 1", who: dancer,
        run: () => assignPiece(env, dancer, 1, "https://piece.example/1", { note: "elbows collapse", before: r.int(2, 6) }, TIMELINE, POLICY, now),
      };
    }
    // Round 0 is read back and sent like the others once it's ready.
    // Usually through a read-back, as the card does it, so the digest check runs.
    if (owed === 0) {
      const expected = r.chance(0.7) ? { round: 0 as Round, digest: roundZeroDigest(record, POLICY) } : undefined;
      return { name: "send", who: dancer, run: () => sendResult(env, dancer, DIRECTORS, CTX, POLICY, now, expected) };
    }
    if (owed > 0 && !entry.feedback?.[director]) {
      return { name: "note", who: dancer, run: () => noteRound(env, dancer, director, "Clean lines.", POLICY, now) };
    }
    if (owed === 1 && r.chance(0.3)) {
      return { name: "pass anyway", who: dancer, run: () => setPassAnyway(env, dancer, director, true, POLICY, now) };
    }
    if (owed > 0) return { name: "send", who: dancer, run: () => sendResult(env, dancer, DIRECTORS, CTX, POLICY, now) };
  }

  // The dancer's side: the round they're in.
  for (const round of [1, 2] as Round[]) {
    const entry = roundOf(record, round);
    if (entry.submittedAt) continue;
    if (!entry.assignedPiece) {
      return round === 2
        ? { name: "assign 2", who: dancer, run: () => assignPiece(env, dancer, 2, "https://piece.example/2", { note: undefined, before: undefined }, TIMELINE, POLICY, now) }
        : undefined;
    }
    if (!entry.windowOpenedAt) {
      return { name: `start ${round}`, who: dancer, run: () => startWindow(env, dancer, round, TIMELINE, POLICY, now) };
    }
    if (r.chance(0.25)) {
      return { name: "ask", who: dancer, run: () => askForDays(env, dancer, r.int(1, 5), "a reason", POLICY, now) };
    }
    return { name: `submit ${round}`, who: dancer, run: () => submit(env, dancer, round, "https://video.example/v", TIMELINE, POLICY, now) };
  }
  if (r.chance(0.3)) return { name: "practice", who: dancer, restart: true, run: () => takePractice(env, dancer, POLICY, now) };
  return undefined;
}

/** One random action, by anyone, against whatever state things are in. */
function chooseStep(env: Env, r: Rand, now: Date): Step {
  const dancer = r.pick(DANCERS);
  const director = r.pick(DIRECTORS);
  const round = r.pick(ROUNDS);
  const options: [number, Step][] = [
    [3, {
      name: "register", who: dancer, restart: true,
      run: () => register(env, dancer, "Dancer", r.pick(["new", "returning"] as const),
        "https://cover.example/x", TIMELINE, POLICY, now, r.chance(0.15)),
    }],
    [1, {
      name: "add", who: dancer, restart: true,
      run: () => addEntry(env, dancer, r.pick(["new", "returning"] as const), 0, TIMELINE, POLICY, now),
    }],
    [1, { name: "withdraw", who: dancer, run: () => withdraw(env, dancer) }],
    // Any round, because an old button carries whichever round it was drawn for.
    [5, { name: `start ${round}`, who: dancer, run: () => startWindow(env, dancer, round, TIMELINE, POLICY, now) }],
    [5, { name: `submit ${round}`, who: dancer, run: () => submit(env, dancer, round, "https://video.example/v", TIMELINE, POLICY, now) }],
    // A door back into a failed audition by design, so allowed to reopen one.
    [1, { name: "practice", who: dancer, restart: true, run: () => takePractice(env, dancer, POLICY, now) }],
    [2, { name: "ask", who: dancer, run: () => askForDays(env, dancer, r.int(1, 5), "a reason", POLICY, now) }],
    [2, { name: "answer ask", who: dancer, run: () => answerAsk(env, dancer, director, r.chance(0.7), "ok", POLICY, now) }],
    [1, {
      name: "grant", who: dancer,
      run: () => grantMembership(env, dancer, "Dancer",
        r.chance(0.5) ? undefined : new Date(now.getTime() + r.int(1, 400) * 86400000).toISOString(), now),
    }],
    [4, {
      name: "assign 1", who: dancer,
      run: () => assignPiece(env, dancer, 1, "https://piece.example/1",
        { note: "elbows collapse", before: r.int(2, 6) }, TIMELINE, POLICY, now),
    }],
    [3, { name: "assign 2", who: dancer, run: () => assignPiece(env, dancer, 2, "https://piece.example/2", { note: undefined, before: undefined }, TIMELINE, POLICY, now) }],
    [2, { name: "assign-all", run: () => assignToAll(env, 2, "https://piece.example/all", TIMELINE, POLICY, now) }],
    [6, {
      name: "score", who: dancer,
      run: () => scoreRound(env, dancer, director, {
        verdict: r.chance(0.75) ? "pass" : "fail",
        targetScore: score(r),
        scores: { technicality: score(r), execution: score(r), performance: score(r), musicality: score(r) },
      }, POLICY, now),
    }],
    [3, { name: "note", who: dancer, run: () => noteRound(env, dancer, director, "Clean lines.", POLICY, now) }],
    [3, { name: "feedback", who: dancer, run: () => fileFeedback(env, dancer, r.chance(0.5) ? BOX : DOC, director, TIMELINE, POLICY, now) }],
    [4, { name: "send", who: dancer, run: () => sendResult(env, dancer, DIRECTORS, CTX, POLICY, now, undefined, r.chance(0.3) ? "Edited in Review & send." : undefined) }],
    [1, { name: "final call", who: dancer, run: () => setFinalCall(env, dancer, director, r.chance(0.5) ? "pass" : "fail", POLICY, now) }],
    [1, { name: `reset ${round}`, who: dancer, run: () => resetRound(env, dancer, round, director, "try again", "Do it again.", POLICY, now) }],
    [1, { name: `undo result ${round}`, who: dancer, run: () => undoResult(env, dancer, round, director, "by mistake", "Please disregard that.", POLICY, now) }],
    [1, { name: "practice to real", who: dancer, run: () => switchToReal(env, dancer, director, "by mistake", "You're on a real audition now.", POLICY, now) }],
    [2, { name: "pass anyway", who: dancer, run: () => setPassAnyway(env, dancer, director, r.chance(0.8), POLICY, now) }],
  ];
  const total = options.reduce((sum, [weight]) => sum + weight, 0);
  let roll = r.next() * total;
  for (const [weight, step] of options) {
    roll -= weight;
    if (roll < 0) return step;
  }
  return options[0]![1];
}

/** Which audition a record is on, counting restarts. */
const auditionNo = (record: DiamondsRecord | null) => (record?.history?.length ?? 0) + 1;

/** Result DMs: the Round 0 document, or a Round 1/2 result. */
function resultRound(content: string): Round | undefined {
  if (/^\*\*Round 0 — your (result|feedback)\*\*/.test(content)) return 0;
  const match = /^\*\*[^*\n]+ — Round ([12])\b/.exec(content);
  return match ? (Number(match[1]) as Round) : undefined;
}

/**
 * The invariants, checked between one step and the next. Each returns a
 * description of what broke, or nothing.
 */
function violations(
  step: Step,
  before: DiamondsRecord | null,
  after: DiamondsRecord | null,
  who: string,
  at: Date,
): string[] {
  const broke: string[] = [];
  if (!after) return broke;
  const same = !!before && auditionNo(before) === auditionNo(after);
  const isActor = step.who === who;

  // 1. A role means a membership. Grant records people who already hold it, so
  //    this only looks at roles the bot itself put on.
  const held = discord.roles.get(who)?.has(ROLE) ?? false;
  if (held && (!after.memberSince || after.lapsedAt)) {
    broke.push("holds the Diamonds role with no membership behind it");
  }

  if (!before || !same) return broke;

  for (const round of ROUNDS) {
    const was = roundOf(before, round);
    const now = roundOf(after, round);

    // 2. A sent result is final: never unsent, never re-dated, never changed.
    //    Except by "undo result", whose whole point is to take one back — and
    //    then only by clearing it, never by changing it to something else.
    const undoing = step.name === `undo result ${round}` && isActor && !now.resultSentAt && !now.outcome;
    if (was.resultSentAt && !undoing && (now.resultSentAt !== was.resultSentAt || now.outcome !== was.outcome)) {
      broke.push(`Round ${round}'s sent result changed`);
    }

    // 3. Ballots don't disappear — except when a director resets that very
    //    round, which clears its attempt on purpose (and only if it wasn't sent).
    const resetting = step.name === `reset ${round}` && isActor && !was.resultSentAt;
    for (const director of resetting ? [] : Object.keys(was.ballots ?? {})) {
      if (!now.ballots?.[director]) broke.push(`Round ${round} lost ${director}'s ballot`);
    }

    // 4. A window only opens on a live audition with a piece up.
    if (now.windowOpenedAt && !was.windowOpenedAt) {
      if (auditionFinished(before)) broke.push(`Round ${round}'s window opened on a finished audition`);
      if (!was.assignedPiece) broke.push(`Round ${round}'s window opened with no piece`);
    }

    // 5. A window's close never moves earlier.
    const closedBefore = windowClosesAt(was, POLICY.windowDays);
    const closesNow = windowClosesAt(now, POLICY.windowDays);
    if (closedBefore && closesNow && was.windowOpenedAt === now.windowOpenedAt && closesNow < closedBefore) {
      broke.push(`Round ${round}'s window close moved earlier (${closedBefore} → ${closesNow})`);
    }
  }

  // 6. A finished audition only reopens through the doors meant for it.
  //    Undoing the result that finished it is one of those doors.
  if (auditionFinished(before) && !auditionFinished(after) && !(isActor && (step.restart || step.name.startsWith("undo result")))) {
    broke.push(`a finished audition reopened via "${step.name}"`);
  }

  // 9. Practice is chosen at the door or after a fail — never switched on in
  //    the middle of a judged audition, where it turns the rest into practice
  //    and makes walking away cost nothing.
  if (before.practiceFrom === undefined && after.practiceFrom === 0) {
    const judged = ROUNDS.some((r) => Object.keys(roundOf(before, r).ballots ?? {}).length > 0 || roundOf(before, r).resultSentAt);
    if (judged) broke.push(`"${step.name}" turned a judged audition into practice`);
  }

  // 10. Withdrawing from an audition that has already ended changes nothing.
  if (step.name === "withdraw" && isActor && auditionFinished(before) && after.withdrawnAt !== before.withdrawnAt) {
    broke.push("withdrawing re-stamped an audition that had already ended");
  }

  // 8. Once the 60 days are up, only register and add bring it back.
  const ends = runEndsAt(before, POLICY.runDays);
  const outOfTime =
    !!before.expiredAt ||
    (!!ends && at.getTime() > new Date(ends).getTime() && !roundOf(before, 2).submittedAt);
  const allowed = ["register", "add"].includes(step.name);
  if (outOfTime && auditionFinished(before) && !auditionFinished(after) && !allowed) {
    broke.push(`"${step.name}" reopened an audition whose ${POLICY.runDays} days were up`);
  }

  return broke;
}

async function play(seed: number): Promise<{ seed: number; trail: string[]; broke: string[] } | undefined> {
  const r = rng(seed);
  dmLogOn = seed % 2 === 1;
  const env = freshEnv();
  discord.roles.clear();
  discord.dms.length = 0;
  let now = new Date("2026-11-16T12:00:00Z");
  const trail: string[] = [];
  /** Result DMs per dancer, audition and round — at most one each. */
  const sent = new Map<string, number>();

  for (let i = 0; i < STEPS; i++) {
    // Time moves on: mostly hours, sometimes days, occasionally weeks.
    const jump = r.chance(0.03) ? r.int(10, 40) : r.chance(0.25) ? r.int(1, 2) : 0;
    now = new Date(now.getTime() + jump * 86400000 + r.int(0, 6) * 3600000);
    vi.setSystemTime(now);
    discord.failing.dms = r.chance(0.12);

    const focus = r.pick(DANCERS);
    const guided = r.chance(0.65) ? progressStep(env, r, now, focus, await getRecord(env, focus)) : undefined;
    const step: Step = r.chance(0.08)
      ? { name: "sweep", run: () => runDiamondsSweep(env, TIMELINE, POLICY, now) }
      : guided ?? chooseStep(env, r, now);

    const before = new Map<string, DiamondsRecord | null>();
    for (const who of DANCERS) before.set(who, await getRecord(env, who));
    const dmsBefore = discord.dms.length;
    const postsBefore = discord.posts.length;

    let outcome = "";
    try {
      const result = (await step.run()) as { ok?: boolean; reason?: string } | undefined;
      outcome = result && "ok" in result ? (result.ok ? "ok" : `no: ${result.reason?.slice(0, 60)}`) : "done";
    } catch (err) {
      trail.push(`${i}: +${jump}d ${step.name} ${step.who ?? ""} → THREW`);
      return { seed, trail, broke: [`"${step.name}" threw: ${err instanceof Error ? err.message : String(err)}`] };
    }
    trail.push(`${i}: +${jump}d ${step.name} ${step.who?.slice(-1) ?? ""} → ${outcome}`);
    if (process.env.FUZZ_STATS) {
      const key = `${step.name} ${outcome === "ok" || outcome === "done" ? "ok" : "refused"}`;
      stats.set(key, (stats.get(key) ?? 0) + 1);
    }

    const broke: string[] = [];
    for (const who of DANCERS) {
      const after = await getRecord(env, who);
      broke.push(...violations(step, before.get(who) ?? null, after, who, now).map((b) => `dancer ${who.slice(-1)}: ${b}`));
    }

    // 11. A practice run is never told it didn't go through.
    for (const dm of discord.dms.slice(dmsBefore)) {
      const record = await getRecord(env, dm.to);
      if (record?.practiceFrom === 0 && /decided not to take it through/.test(dm.content)) {
        broke.push(`dancer ${dm.to.slice(-1)}: a practice run was sent a rejection`);
      }
    }

    // 14. With the log on, every DM that arrived has its copy in a thread, and
    //     no copy pings anybody or carries a live button.
    const copies = discord.posts.slice(postsBefore).filter((p) => /^(📨|⚠️ \*\*Didn't reach)/.test(p.payload.content ?? ""));
    for (const copy of copies) {
      if (copy.payload.components) broke.push(`a copy carried live buttons`);
      if (copy.payload.allowed_mentions?.parse.length !== 0) broke.push(`a copy could ping`);
    }
    if (dmLogOn) {
      for (const dm of discord.dms.slice(dmsBefore)) {
        const head = `📨 **Sent to <@${dm.to}> by DM:**`;
        if (!copies.some((c) => c.payload.content?.startsWith(head))) {
          broke.push(`dancer ${dm.to.slice(-1)}: a DM had no copy for the directors`);
        }
      }
    } else if (copies.length > 0) {
      broke.push(`copies posted with the log switched off`);
    }

    // 15. One thread per audition: once a dancer has one, it stays theirs.
    for (const who of DANCERS) {
      const was = before.get(who);
      const now = await getRecord(env, who);
      if (was?.reviewThreadId && now?.reviewThreadId && auditionNo(was) === auditionNo(now) && was.reviewThreadId !== now.reviewThreadId) {
        broke.push(`dancer ${who.slice(-1)}: a second thread was started`);
      }
      // A card that went up after the copies started a thread went into it.
      const raw = await env.KV.get(`diamonds:logthread:${who}`);
      const log = raw ? (JSON.parse(raw) as { thread: string; audition: number }) : undefined;
      if (now?.reviewThreadId && log && log.audition === auditionNo(now) && log.thread !== now.reviewThreadId) {
        broke.push(`dancer ${who.slice(-1)}: their card started a thread beside the copies' one`);
      }
    }

    // 12. Round 2's piece reaches everyone waiting for it, practice included.
    if (step.name === "assign-all" && outcome !== "") {
      for (const who of DANCERS) {
        const record = await getRecord(env, who);
        if (!record || auditionFinished(record)) continue;
        const one = roundOf(record, 1);
        const waitingOn2 = !!one.resultSentAt && one.outcome !== "failed" && !roundOf(record, 2).assignedPiece;
        if (waitingOn2) broke.push(`dancer ${who.slice(-1)}: assign-all left them without Round 2's piece`);
      }
    }

    // 7. Each result goes to each dancer at most once per audition — counted
    //    afresh for a round whose result a director has just undone.
    if (step.name.startsWith("undo result") && step.who) {
      const was = before.get(step.who);
      const now = await getRecord(env, step.who);
      for (const round of ROUNDS) {
        if (was && now && roundOf(was, round).resultSentAt && !roundOf(now, round).resultSentAt) {
          sent.delete(`${step.who}:${auditionNo(now)}:${round}`);
        }
      }
    }
    for (const dm of discord.dms.slice(dmsBefore)) {
      const round = resultRound(dm.content);
      if (round === undefined) continue;
      const key = `${dm.to}:${auditionNo(await getRecord(env, dm.to))}:${round}`;
      sent.set(key, (sent.get(key) ?? 0) + 1);
      if (sent.get(key)! > 1) broke.push(`dancer ${dm.to.slice(-1)}: Round ${round} result DMed twice`);
      // 13. Results only ever go out from a director's Send — nothing else
      // (feedback, a verdict, a piece) sends one.
      if (step.name !== "send") broke.push(`"${step.name}" sent a Round ${round} result; only Send may`);
    }

    if (broke.length > 0) return { seed, trail, broke };
  }
  return undefined;
}

describe("random sequences through the Diamonds flow", () => {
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
        const tail = failure.trail.slice(-25).join("\n  ");
        expect.fail(`seed ${failure.seed}: ${failure.broke.join("; ")}\n  ${tail}`);
      }
    }
  }, 120_000);
});
