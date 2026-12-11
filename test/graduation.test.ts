/**
 * Graduation (piece 7): the three ways in (five cycles from the close-out
 * card, Hearts and Spades from the morning check, a coach's /coach edit), the
 * card, and Review & send: roles before the DM, nothing sent before a coach
 * reads it, refused if it moved, never twice — plus a random-order run.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const discord = vi.hoisted(() => {
  const state = {
    posts: [] as { channel: string; content: string; components?: unknown[] }[],
    edits: [] as { messageId: string; content: string }[],
    dms: [] as { to: string; content: string }[],
    roles: new Map<string, Set<string>>(),
    dmsClosed: false,
    failRole: "" as string,
    n: 0,
  };
  const key = (guild: string, user: string) => `${guild}:${user}`;
  return {
    state,
    postToChannelByName: async (_e: unknown, _g: string, channel: string, p: { content?: string; components?: unknown[] }) => {
      state.posts.push({ channel, content: p.content ?? "", components: p.components });
      return { id: `m${++state.n}`, channelId: "chan" };
    },
    editMessage: async (_e: unknown, _c: string, messageId: string, p: { content?: string }) => {
      state.edits.push({ messageId, content: p.content ?? "" });
    },
    sendDirectMessage: async (_e: unknown, to: string, p: { content?: string }) => {
      if (state.dmsClosed) return false;
      state.dms.push({ to, content: p.content ?? "" });
      return true;
    },
    addRole: async (_e: unknown, guild: string, user: string, role: string) => {
      if (state.failRole === `add:${role}`) throw new Error("Discord 403");
      if (!state.roles.has(key(guild, user))) state.roles.set(key(guild, user), new Set());
      state.roles.get(key(guild, user))!.add(role);
    },
    removeRole: async (_e: unknown, guild: string, user: string, role: string) => {
      if (state.failRole === `remove:${role}`) throw new Error("Discord 403");
      state.roles.get(key(guild, user))?.delete(role);
    },
    editOriginalResponse: vi.fn(),
    followUp: vi.fn(),
    listGuildMembers: vi.fn(),
    resolveChannelId: async () => "chan",
    memberRoles: async () => [],
    postMessage: vi.fn(),
    createThreadOnMessage: vi.fn(),
    archiveThread: vi.fn(),
    DiscordError: class extends Error {},
  };
});
vi.mock("../src/discord/rest", () => discord);

import { graduationCard, graduationDigest, graduationMessage, parseGraduationCustomId } from "../src/trainees/graduation";
import { graduate, sendGraduation } from "../src/trainees/graduationFlow";
import { routeGraduationInteraction } from "../src/trainees/graduationHandlers";
import { getTrainee } from "../src/trainees/rosterFlow";
import { closeoutCard, summarizeAttendance, type CycleCloseout } from "../src/cycles/closeout";
import type { TraineeRecord } from "../src/trainees/roster";
import type { CycleRecord } from "../src/cycles/cycle";
import type { Env } from "../src/env";
import type { Interaction } from "../src/discord/types";

const COACH = "200000000000000002";
const MIA = "100000000000000001";
const CLUB = "333333333333333333";
const GRADUATE = "777777777777777777";

const trainee = (over: Partial<TraineeRecord> = {}): TraineeRecord => ({
  discordId: MIA,
  name: "Mia",
  startedOn: "2025-01-01",
  cyclesCompleted: 5,
  cyclesSkipped: 0,
  excusedSkips: 0,
  status: "active",
  addedOn: "2025-01-01",
  addedBy: "bot",
  ...over,
});

function makeEnv() {
  const store = new Map<string, string>([
    ["config:features.graduation", "true"],
    ["config:role.coach", "12"],
    ["config:role.clubs", CLUB],
    ["config:role.graduate", GRADUATE],
  ]);
  const env = {
    store,
    KV: {
      get: async (k: string, t?: unknown) => {
        const raw = store.get(k);
        if (raw === undefined) return null;
        return t === "json" ? JSON.parse(raw) : raw;
      },
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
      list: async ({ prefix }: { prefix: string }) => ({
        keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
        list_complete: true,
      }),
    },
    GUILD_DANCE_ID: "dance",
    GUILD_COMMUNITY_ID: "community",
    CH_COACHES_CONFIRMATION: "coaches-bot-confirmation",
  };
  return env as unknown as Env & { store: Map<string, string> };
}

const put = (env: ReturnType<typeof makeEnv>, t: TraineeRecord) =>
  env.store.set(`trainee:rec:${t.discordId}`, JSON.stringify(t));
const roles = (guild: string) => discord.state.roles.get(`${guild}:${MIA}`) ?? new Set<string>();

let env: ReturnType<typeof makeEnv>;
beforeEach(() => {
  env = makeEnv();
  Object.assign(discord.state, { posts: [], edits: [], dms: [], dmsClosed: false, failRole: "", n: 0 });
  discord.state.roles = new Map([[`dance:${MIA}`, new Set([CLUB])]]);
  put(env, trainee());
});

async function graduateAndRead() {
  const res = await graduate(env, MIA, "cycles", COACH);
  expect(res.ok).toBe(true);
  return (await getTrainee(env, MIA)) as TraineeRecord;
}

describe("graduating", () => {
  it("marks them graduated and puts a card up for coaches, with nothing sent yet", async () => {
    const record = await graduateAndRead();
    expect(record).toMatchObject({ status: "graduated", graduatedBecause: "cycles", graduationCardMessageId: "m1" });
    expect(discord.state.posts[0]?.channel).toBe("coaches-bot-confirmation");
    expect(discord.state.posts[0]?.content).toContain("Mia");
    expect(discord.state.posts[0]?.content).toContain("completed 5 cycles");
    expect(discord.state.dms).toHaveLength(0);
    expect(roles("dance").has(CLUB)).toBe(true);
  });

  it("a second press doesn't post a second card", async () => {
    await graduate(env, MIA, "cycles", COACH);
    expect(await graduate(env, MIA, "cycles", COACH)).toMatchObject({ ok: false });
    expect(discord.state.posts).toHaveLength(1);
  });

  it("the message says why, and opens for the coach to edit", () => {
    expect(graduationMessage({ name: "Mia", graduatedBecause: "cycles" })).toContain("after completing 5 training cycles");
    expect(graduationMessage({ name: "Mia", graduatedBecause: "auditioned-out" })).toContain("Hearts and Spades");
    expect(graduationMessage({ name: "Mia", graduatedBecause: "coach" })).toContain("graduated from the RISK training program.");
  });

  it("reads its custom id back, and only for real accounts", () => {
    expect(parseGraduationCustomId(`grad|send|${MIA}|abc`)).toEqual({ action: "send", discordId: MIA, extra: "abc" });
    expect(parseGraduationCustomId("grad|go|nope")).toBeNull();
    expect(parseGraduationCustomId(`cyc|go|${MIA}`)).toBeNull();
  });
});

describe("Review & send", () => {
  it("takes Club off, gives Graduate in the community server, then DMs what the coach wrote", async () => {
    const record = await graduateAndRead();
    const res = await sendGraduation(env, MIA, "Well done, Mia!", graduationDigest(record), COACH);
    expect(res.ok).toBe(true);
    expect(roles("dance").has(CLUB)).toBe(false);
    expect(roles("community").has(GRADUATE)).toBe(true);
    // No subunit role in the dance server.
    expect([...roles("dance")]).toEqual([]);
    expect(discord.state.dms).toEqual([{ to: MIA, content: "Well done, Mia!" }]);
    expect(await getTrainee(env, MIA)).toMatchObject({ graduationSentBy: COACH });
    expect(discord.state.edits.at(-1)?.content).toContain("Told by DM");
  });

  it("never sends twice", async () => {
    const record = await graduateAndRead();
    await sendGraduation(env, MIA, "Hi", graduationDigest(record), COACH);
    expect(await sendGraduation(env, MIA, "Hi", graduationDigest(record), COACH)).toMatchObject({ ok: false });
    expect(discord.state.dms).toHaveLength(1);
  });

  it("refuses if the graduation moved after the form opened", async () => {
    const record = await graduateAndRead();
    const stale = graduationDigest({ ...record, graduatedBecause: "coach" });
    expect(await sendGraduation(env, MIA, "Hi", stale, COACH)).toMatchObject({ ok: false });
    expect(discord.state.dms).toHaveLength(0);
    expect(roles("dance").has(CLUB)).toBe(true);
  });

  it("without the Graduate role set up, nothing changes and nothing is sent", async () => {
    env.store.delete("config:role.graduate");
    const record = await graduateAndRead();
    const res = await sendGraduation(env, MIA, "Hi", graduationDigest(record), COACH);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toContain("config:role.graduate");
    expect(roles("dance").has(CLUB)).toBe(true);
    expect(discord.state.dms).toHaveLength(0);
  });

  it("a role that won't change stops it before the DM", async () => {
    const record = await graduateAndRead();
    discord.state.failRole = `add:${GRADUATE}`;
    expect(await sendGraduation(env, MIA, "Hi", graduationDigest(record), COACH)).toMatchObject({ ok: false });
    expect(discord.state.dms).toHaveLength(0);
    expect(roles("dance").has(CLUB)).toBe(true);
  });

  it("closed DMs: roles done, card says so, and pressing again tries the DM again", async () => {
    const record = await graduateAndRead();
    discord.state.dmsClosed = true;
    expect(await sendGraduation(env, MIA, "Hi", graduationDigest(record), COACH)).toMatchObject({ ok: false });
    expect(roles("community").has(GRADUATE)).toBe(true);
    expect(discord.state.edits.at(-1)?.content).toContain("DMs are closed");
    discord.state.dmsClosed = false;
    expect((await sendGraduation(env, MIA, "Hi", graduationDigest(record), COACH)).ok).toBe(true);
    expect(discord.state.dms).toHaveLength(1);
  });

  it("the form opens on the message, for coaches only, and not while switched off", async () => {
    await graduateAndRead();
    const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;
    const click = (roles: string[], id = "999") =>
      ({ type: 3, member: { user: { id }, roles }, data: { custom_id: `grad|review|${MIA}` } }) as unknown as Interaction;
    const form = (await (await routeGraduationInteraction(env, click(["12"], COACH), ctx))!.json()) as {
      type: number;
      data: { components: { components: { value: string }[] }[] };
    };
    expect(form.type).toBe(9);
    expect(form.data.components[0]?.components[0]?.value).toContain("Congratulations, Mia!");

    const stranger = (await (await routeGraduationInteraction(env, click([]), ctx))!.json()) as { data: { content: string } };
    expect(stranger.data.content).toContain("coaches");

    env.store.delete("config:features.graduation");
    const off = (await (await routeGraduationInteraction(env, click(["12"], COACH), ctx))!.json()) as { data: { content: string } };
    expect(off.data.content).toContain("switched off");
  });

  it("a card for an older graduate draws with Review & send", () => {
    const old = trainee({ status: "graduated", graduatedBecause: "auditioned-out" });
    expect(JSON.stringify(graduationCard(old).components)).toContain(`grad|review|${MIA}`);
  });
});

describe("found in review", () => {
  it("a refused save after the DM still reports it sent, and says not to press again", async () => {
    vi.useFakeTimers();
    try {
      const record = await graduateAndRead();
      const put = env.KV.put;
      env.KV.put = (async (k: string, v: string) => {
        if (discord.state.dms.length && k === `trainee:rec:${MIA}`) throw new Error("KV 429");
        return put(k, v);
      }) as typeof env.KV.put;
      const pending = sendGraduation(env, MIA, "Hi", graduationDigest(record), COACH);
      await vi.runAllTimersAsync();
      const res = await pending;
      expect(res).toMatchObject({ ok: true, note: expect.stringContaining("Don't press Review & send again") });
      expect(discord.state.dms).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a save refused once, straight after the DM, is tried again and lands", async () => {
    vi.useFakeTimers();
    try {
      const record = await graduateAndRead();
      const put = env.KV.put;
      let refuse = 0;
      env.KV.put = (async (k: string, v: string) => {
        if (k === `trainee:rec:${MIA}` && discord.state.dms.length && refuse++ === 0) throw new Error("KV 429");
        return put(k, v);
      }) as typeof env.KV.put;
      const pending = sendGraduation(env, MIA, "Hi", graduationDigest(record), COACH);
      await vi.runAllTimersAsync();
      expect((await pending).ok).toBe(true);
      expect(await getTrainee(env, MIA)).toMatchObject({ graduationSentBy: COACH });
    } finally {
      vi.useRealTimers();
    }
  });

  it("without the Club role set up, nothing changes and nothing is sent", async () => {
    env.store.delete("config:role.clubs");
    const record = await graduateAndRead();
    const res = await sendGraduation(env, MIA, "Hi", graduationDigest(record), COACH);
    expect(res).toMatchObject({ ok: false, reason: expect.stringContaining("config:role.clubs") });
    expect(roles("community").has(GRADUATE)).toBe(false);
    expect(discord.state.dms).toHaveLength(0);
  });

  it("a second press while the first is still posting puts up one card", async () => {
    const first = graduate(env, MIA, "cycles", COACH);
    await new Promise((r) => setTimeout(r, 0));
    const second = graduate(env, MIA, "cycles", COACH);
    await Promise.all([first, second]);
    expect(discord.state.posts).toHaveLength(1);
  });

  it("someone graduated before cards existed gets one when Graduate is pressed", async () => {
    put(env, trainee({ status: "graduated", graduatedBecause: "coach" }));
    expect((await graduate(env, MIA, "cycles", COACH)).ok).toBe(true);
    expect(discord.state.posts).toHaveLength(1);
    expect(await getTrainee(env, MIA)).toMatchObject({ graduatedBecause: "coach", graduatedOn: expect.any(String) });
  });
});

describe("the close-out card", () => {
  it("leaves a Graduate button for each person who reached five", () => {
    const cycle = { cycleId: "c1", name: "JAN", startsOn: "2027-01-01", endsOn: "2027-03-01", status: "closed", sessions: [] } as CycleRecord;
    const co: CycleCloseout = {
      cycleId: "c1",
      completed: [MIA],
      excused: [],
      postedAt: "",
      channelId: "",
      messageId: "",
      closedAt: "x",
      closedBy: COACH,
      counted: { [MIA]: "completed" },
      reachedFive: ["Mia"],
      reachedFiveIds: [MIA],
    };
    const card = closeoutCard(cycle, co, [trainee()], summarizeAttendance(cycle, []), {
      closedComponents: [{ type: 1, components: [{ type: 2, custom_id: `grad|go|${MIA}`, label: "Graduate Mia" }] }],
    });
    expect(JSON.stringify(card.components)).toContain(`grad|go|${MIA}`);
  });
});

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("random sequences through graduating", () => {
  const seeds = Number(process.env.FUZZ_SEEDS ?? 100);

  it(`never DMs before roles, or twice, across ${seeds} random runs`, async () => {
    for (let seed = 1; seed <= seeds; seed++) {
      env = makeEnv();
      Object.assign(discord.state, { posts: [], edits: [], dms: [], dmsClosed: false, failRole: "", n: 0 });
      discord.state.roles = new Map([[`dance:${MIA}`, new Set([CLUB])]]);
      put(env, trainee());
      const rand = rng(seed);
      const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)] as T;

      for (let step = 0; step < 20; step++) {
        discord.state.dmsClosed = rand() < 0.2;
        discord.state.failRole = rand() < 0.15 ? pick([`add:${GRADUATE}`, `remove:${CLUB}`]) : "";
        const action = pick(["graduate", "send", "send", "stale"]);
        const record = (await getTrainee(env, MIA)) as TraineeRecord;
        if (action === "graduate") await graduate(env, MIA, pick(["cycles", "coach"] as const), COACH);
        else if (action === "send") await sendGraduation(env, MIA, "Hi", graduationDigest(record), COACH);
        else await sendGraduation(env, MIA, "Hi", "stale", COACH);

        const now = (await getTrainee(env, MIA)) as TraineeRecord;
        // At most one DM, only once graduated, only with both roles done.
        expect(discord.state.dms.length).toBeLessThanOrEqual(1);
        if (discord.state.dms.length) {
          expect(now.status).toBe("graduated");
          expect(roles("community").has(GRADUATE)).toBe(true);
          expect(roles("dance").has(CLUB)).toBe(false);
          expect(now.graduationSentAt).toBeDefined();
        }
        // Never more than one card.
        expect(discord.state.posts.length).toBeLessThanOrEqual(1);
      }
      discord.state.failRole = "";
    }
  });
});
