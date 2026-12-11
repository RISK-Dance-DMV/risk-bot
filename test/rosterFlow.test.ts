/**
 * The trainee list end to end: the morning check against a server, `/coach`
 * add, edit and list, and a random-order run showing the morning check never
 * undoes what a coach set.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rest = vi.hoisted(() => {
  class DiscordError extends Error {
    constructor(
      readonly status: number,
      readonly body: string,
    ) {
      super(`Discord ${status}: ${body}`);
    }
  }
  return {
    DiscordError,
    members: [] as unknown[],
    failWith: null as null | number,
    listGuildMembers: vi.fn(async () => {
      if (rest.failWith) throw new DiscordError(rest.failWith, "{}");
      return rest.members;
    }),
    posts: [] as string[],
    postToChannelByName: vi.fn(async (_e: unknown, _g: string, _n: string, p: { content: string }) => {
      rest.posts.push(p.content);
      return { id: "m", channelId: "c" };
    }),
    resolveChannelId: vi.fn(async (_e: unknown, _g: string, name: string) => `id-${name}`),
    replies: [] as string[],
    editOriginalResponse: vi.fn(async (_e: unknown, _a: string, _t: string, p: { content: string }) => {
      rest.replies.push(p.content);
    }),
    followUp: vi.fn(async (_e: unknown, _a: string, _t: string, p: { content: string }) => {
      rest.replies.push(p.content);
    }),
  };
});
vi.mock("../src/discord/rest", () => rest);
vi.mock("../src/trainees/auditionFlow", () => ({ currentAudition: vi.fn(), reopenAudition: vi.fn() }));

import { getTrainee, listTrainees, runTraineeSync } from "../src/trainees/rosterFlow";
import { handleCoachCommand } from "../src/trainees/coachHandlers";
import type { Env } from "../src/env";
import type { Interaction } from "../src/discord/types";

const COACH = "200000000000000002";
/** Role IDs, as config holds them. */
const R = { club: "11", coach: "12", hearts: "13", spades: "14" };

function makeEnv(extra: Record<string, string> = {}) {
  const store = new Map<string, string>([
    ["config:features.trainee_list", "true"],
    ["config:role.clubs", "11"],
    ["config:role.coach", "12"],
    ["config:role.hearts", "13"],
    ["config:role.spades", "14"],
    ...Object.entries(extra),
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
    GUILD_DANCE_ID: "g",
    CH_TRAINEE_BOT: "trainee-bot",
    CH_COACHES_CONFIRMATION: "coaches-bot-confirmation",
  };
  return env as unknown as Env & { store: Map<string, string> };
}

const member = (id: string, roles: string[], nick?: string) => ({
  user: { id, username: `user${id}` },
  roles,
  nick,
  joined_at: "2025-03-01T10:00:00.000Z",
});

function command(sub: string, options: Record<string, unknown>, resolved?: unknown): Interaction {
  return {
    application_id: "app",
    token: "tok",
    channel_id: "id-coaches-bot-confirmation",
    member: { roles: [R.coach], user: { id: COACH } },
    data: {
      name: "coach",
      options: [{ name: sub, options: Object.entries(options).map(([name, value]) => ({ name, value })) }],
      resolved,
    },
  } as unknown as Interaction;
}

async function coach(env: Env, interaction: Interaction): Promise<string> {
  rest.replies = [];
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext;
  const res = await handleCoachCommand(env, interaction, ctx);
  await Promise.all(pending);
  const body = (await res.json()) as { data?: { content?: string } };
  return body.data?.content ?? rest.replies.join("\n");
}

beforeEach(() => {
  rest.members = [];
  rest.failWith = null;
  rest.posts = [];
});

describe("the morning check", () => {
  it("does nothing while switched off", async () => {
    const env = makeEnv({ "config:features.trainee_list": "false" });
    expect((await runTraineeSync(env)).skipped).toBe("flag_off");
    expect(rest.listGuildMembers).not.toHaveBeenCalledWith(env, "g");
  });

  it("adds Club members once, and a re-run changes nothing", async () => {
    const env = makeEnv();
    rest.members = [member("1", [R.club]), member("2", [R.club, R.coach])];
    expect((await runTraineeSync(env)).added).toBe(1);
    expect(rest.posts).toEqual([expect.stringContaining("<@1>")]);
    expect((await runTraineeSync(env)).added).toBe(0);
    expect(rest.posts).toHaveLength(1);
    expect((await listTrainees(env)).map((r) => r.discordId)).toEqual(["1"]);
  });

  it("explains the missing setting once, not every morning, and again if it comes back", async () => {
    const env = makeEnv();
    rest.failWith = 403;
    expect((await runTraineeSync(env)).skipped).toBe("no_member_access");
    await runTraineeSync(env);
    expect(rest.posts).toEqual([expect.stringContaining("Server Members Intent")]);

    rest.failWith = null;
    await runTraineeSync(env);
    rest.failWith = 403;
    await runTraineeSync(env);
    expect(rest.posts).toHaveLength(2);
  });

  it("explains a missing Club role setting once", async () => {
    const env = makeEnv();
    env.store.delete("config:role.clubs");
    await runTraineeSync(env);
    await runTraineeSync(env);
    expect(rest.posts).toEqual([expect.stringContaining("config:role.clubs")]);
  });

  it("posts a long first-morning note in parts, none over Discord's limit", async () => {
    const env = makeEnv();
    rest.members = Array.from({ length: 150 }, (_, i) =>
      member(`1000000000000${String(i).padStart(5, "0")}`, [R.club], `Trainee number ${i}`),
    );
    expect((await runTraineeSync(env)).added).toBe(150);
    expect(rest.posts.length).toBeGreaterThan(1);
    for (const part of rest.posts) expect(part.length).toBeLessThanOrEqual(2000);
    expect(rest.posts.join("\n").match(/<@/g)).toHaveLength(150);
  });

  it("lets any other Discord failure through, for the job runner to report", async () => {
    rest.failWith = 500;
    await expect(runTraineeSync(makeEnv())).rejects.toThrow(/500/);
  });
});

describe("/coach add, edit and list", () => {
  const resolvedFor = (id: string, roles: string[]) => ({
    users: { [id]: { id, username: `user${id}` } },
    members: { [id]: { roles, nick: "Tay", joined_at: "2024-09-01T00:00:00.000Z" } },
  });

  it("adds someone with the Club role, starting the day they joined", async () => {
    const env = makeEnv();
    const reply = await coach(env, command("add", { trainee: "7" }, resolvedFor("7", [R.club])));
    expect(reply).toMatch(/Added/);
    expect(await getTrainee(env, "7")).toMatchObject({ name: "Tay", startedOn: "2024-09-01", addedBy: COACH });
  });

  it("refuses someone without the Club role, a coach, or someone already listed", async () => {
    const env = makeEnv();
    expect(await coach(env, command("add", { trainee: "7" }, resolvedFor("7", [])))).toMatch(/doesn't have the Club role/);
    expect(await coach(env, command("add", { trainee: "8" }, resolvedFor("8", [R.club, R.coach])))).toMatch(/is a coach/);
    await coach(env, command("add", { trainee: "9" }, resolvedFor("9", [R.club])));
    expect(await coach(env, command("add", { trainee: "9" }, resolvedFor("9", [R.club])))).toMatch(/already on the list/);
  });

  it("edits counts, date and status, and refuses someone not on the list", async () => {
    const env = makeEnv();
    await coach(env, command("add", { trainee: "7" }, resolvedFor("7", [R.club])));
    const reply = await coach(env, command("edit", { trainee: "7", completed: 3, skipped: 2, excused: 1, started: "2024-01-06" }));
    expect(reply).toMatch(/3 done · 2 skipped \(1 excused\)/);
    expect(await getTrainee(env, "7")).toMatchObject({ startedOn: "2024-01-06", updatedBy: COACH });
    expect(await coach(env, command("edit", { trainee: "8", completed: 1 }))).toMatch(/isn't on the trainee list/);
    expect(await coach(env, command("edit", { trainee: "7", excused: 5 }))).toMatch(/can't be more than/);
  });

  it("lists everyone, only to the coach", async () => {
    const env = makeEnv();
    await coach(env, command("add", { trainee: "7" }, resolvedFor("7", [R.club])));
    expect(await coach(env, command("list", {}))).toMatch(/\*\*Active \(1\)\*\*\n\*\*Tay\*\* \(<@7>\)/);
  });

  it("is refused to trainees, and while switched off", async () => {
    const env = makeEnv();
    const asTrainee = command("list", {});
    (asTrainee.member as { roles: string[] }).roles = [R.club];
    expect(await coach(env, asTrainee)).toMatch(/coaches and directors/);
    expect(await coach(makeEnv({ "config:features.trainee_list": "false" }), command("list", {}))).toMatch(/trainee list is switched off/);
  });

  it("sends a long list in parts, none over Discord's limit", async () => {
    const env = makeEnv();
    for (let i = 0; i < 60; i++) {
      const id = `1000000000000000${String(i).padStart(2, "0")}`;
      env.store.set(`trainee:rec:${id}`, JSON.stringify({
        discordId: id, name: `t${i}`, startedOn: "2025-01-01", cyclesCompleted: 1, cyclesSkipped: 0,
        excusedSkips: 0, status: "active", addedOn: "x", addedBy: "sync",
      }));
    }
    await coach(env, command("list", {}));
    expect(rest.replies.length).toBeGreaterThan(1);
    for (const part of rest.replies) expect(part.length).toBeLessThanOrEqual(2000);
    expect(rest.replies.join("\n").match(/<@/g)).toHaveLength(60);
  });
});

describe("random order: the morning check never undoes a coach", () => {
  const seeds = Number(process.env.FUZZ_SEEDS ?? 100);

  it(`holds over ${seeds} random runs`, async () => {
    for (let seed = 1; seed <= seeds; seed++) {
      let state = seed;
      const rand = (n: number) => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return state % n;
      };
      const env = makeEnv();
      const people = ["1", "2", "3"];
      const roles: Record<string, string[]> = { 1: [R.club], 2: [R.club], 3: [] };
      /** What the coach last set, per person. */
      const set: Record<string, { completed?: number; status?: string }> = {};
      const pick = <T,>(xs: T[]) => xs[rand(xs.length)]!;

      for (let step = 0; step < 25; step++) {
        const who = pick(people);
        const move = rand(5);
        if (move === 0) {
          roles[who] = pick([[R.club], [], [R.club, R.hearts], [R.hearts, R.spades], [R.club, R.coach]]);
        } else if (move === 1 && (await getTrainee(env, who))) {
          const completed = rand(6);
          await coach(env, command("edit", { trainee: who, completed }));
          set[who] = { ...set[who], completed };
        } else if (move === 2 && (await getTrainee(env, who))) {
          const status = pick(["active", "graduated", "quit"]);
          await coach(env, command("edit", { trainee: who, status }));
          set[who] = { ...set[who], status };
        } else {
          rest.members = people.map((id) => member(id, roles[id]!));
          await runTraineeSync(env);
        }

        for (const id of people) {
          const record = await getTrainee(env, id);
          if (!record) continue;
          const mine = set[id];
          const where = `seed ${seed} step ${step} trainee ${id}`;
          if (mine?.completed !== undefined) expect(record.cyclesCompleted, where).toBe(mine.completed);
          if (mine?.status === "quit") expect(record.status, where).toBe("quit");
          if (mine?.status === "graduated") expect(record.status, where).toBe("graduated");
          expect(record.excusedSkips, where).toBeLessThanOrEqual(record.cyclesSkipped);
        }
      }
    }
  });
});

describe("graduation cards, with graduation switched on", () => {
  const on = { "config:features.graduation": "true" };

  it("the morning check puts up a card for someone in both Hearts and Spades", async () => {
    const env = makeEnv(on);
    rest.members = [member("7", [R.club])];
    await runTraineeSync(env);
    rest.posts = [];
    rest.members = [member("7", [R.club, R.hearts, R.spades])];
    await runTraineeSync(env);
    expect(await getTrainee(env, "7")).toMatchObject({ status: "graduated", graduatedBecause: "auditioned-out" });
    expect(rest.posts.some((p) => p.includes("graduated — "))).toBe(true);
    // The next morning doesn't put up another.
    const before = rest.posts.length;
    await runTraineeSync(env);
    expect(rest.posts.slice(before).some((p) => p.includes("graduated — "))).toBe(false);
  });

  it("puts up no card while graduation is off", async () => {
    const env = makeEnv();
    rest.members = [member("7", [R.club])];
    await runTraineeSync(env);
    rest.posts = [];
    rest.members = [member("7", [R.club, R.hearts, R.spades])];
    await runTraineeSync(env);
    expect(rest.posts.some((p) => p.includes("graduated — "))).toBe(false);
  });

  it("/coach edit to graduated puts up the card; back to active is refused", async () => {
    const env = makeEnv(on);
    rest.members = [member("7", [R.club])];
    await runTraineeSync(env);
    rest.posts = [];
    expect(await coach(env, command("edit", { trainee: "7", status: "graduated" }))).toMatch(/Review & send/);
    expect(rest.posts.filter((p) => p.includes("graduated — "))).toHaveLength(1);
    expect(await getTrainee(env, "7")).toMatchObject({ status: "graduated", graduationCardMessageId: "m" });

    expect(await coach(env, command("edit", { trainee: "7", status: "active" }))).toMatch(/don't go back to training/);
    expect(await getTrainee(env, "7")).toMatchObject({ status: "graduated" });
  });

  it("while graduation is off, a coach can still undo a graduation", async () => {
    const env = makeEnv();
    rest.members = [member("7", [R.club])];
    await runTraineeSync(env);
    await coach(env, command("edit", { trainee: "7", status: "graduated" }));
    await coach(env, command("edit", { trainee: "7", status: "active" }));
    expect(await getTrainee(env, "7")).toMatchObject({ status: "active" });
  });

  it("a card that never went up is tried again the next morning", async () => {
    const env = makeEnv(on);
    env.store.set(
      "trainee:rec:7",
      JSON.stringify({
        discordId: "7", name: "Tay", startedOn: "2025-01-01", cyclesCompleted: 5, cyclesSkipped: 0,
        excusedSkips: 0, status: "graduated", graduatedBecause: "cycles", graduatedOn: "2027-01-01T00:00:00Z",
        addedOn: "x", addedBy: "sync",
      }),
    );
    rest.members = [member("7", [R.club])];
    await runTraineeSync(env);
    expect(rest.posts.filter((p) => p.includes("graduated — "))).toHaveLength(1);
    await runTraineeSync(env);
    expect(rest.posts.filter((p) => p.includes("graduated — "))).toHaveLength(1);
  });

  it("someone graduated before cards existed gets one when a coach sets graduated again", async () => {
    const env = makeEnv();
    rest.members = [member("7", [R.club])];
    await runTraineeSync(env);
    await coach(env, command("edit", { trainee: "7", status: "graduated" }));
    env.store.set("config:features.graduation", "true");
    rest.posts = [];
    // Switching on alone doesn't flood the channel with old graduates.
    await runTraineeSync(env);
    expect(rest.posts.some((p) => p.includes("graduated — "))).toBe(false);
    expect(await coach(env, command("edit", { trainee: "7", status: "graduated" }))).toMatch(/Review & send/);
    expect(rest.posts.filter((p) => p.includes("graduated — "))).toHaveLength(1);
  });
});
