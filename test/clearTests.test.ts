import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";

const log: string[] = [];
vi.mock("../src/discord/rest", () => ({
  deleteRole: vi.fn(async (_e: unknown, _g: string, id: string) => void log.push(`role ${id}`)),
  deleteChannel: vi.fn(async (_e: unknown, id: string) => {
    if (id === "broken") throw new Error("Missing Permissions");
    log.push(`channel ${id}`);
  }),
  deleteMessage: vi.fn(async (_e: unknown, c: string, m: string) => void log.push(`message ${c}/${m}`)),
  editOriginalResponse: vi.fn(),
  followUp: vi.fn(),
}));

import { previewClear, previewText, runClear } from "../src/dances/clearTestsFlow";

function makeEnv() {
  const store = new Map<string, string>();
  return {
    GUILD_DANCE_ID: "g",
    store,
    KV: {
      get: async (k: string, t?: unknown) => {
        const raw = store.get(k);
        if (raw === undefined) return null;
        return t === "json" ? JSON.parse(raw) : raw;
      },
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
      list: async ({ prefix }: { prefix: string }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
    },
  } as unknown as Env & { store: Map<string, string> };
}

const put = (env: { store: Map<string, string> }, k: string, v: unknown) => env.store.set(k, JSON.stringify(v));

describe("clearing test dances", () => {
  it("lists, then deletes only test dances and their records; real Venmo payments are kept and listed", async () => {
    const env = makeEnv();
    put(env, "dance:t1", { id: "t1", name: "test-Genie", test: true, card: { channelId: "bot", messageId: "c1" }, threadId: "th1", signupPost: { channelId: "coord", messageId: "s1", threadId: "sth1" } });
    put(env, "dance:t10", { id: "t10", name: "test-Danger", test: true });
    put(env, "dance:r1", { id: "r1", name: "Aladdin", test: false });
    put(env, "dance-signup:t1:u1", { danceId: "t1", userId: "u1" });
    put(env, "dance-signup:t10:u2", { danceId: "t10", userId: "u2" });
    put(env, "dance-signup:r1:u1", { danceId: "r1", userId: "u1" });
    put(env, "dance-cast:t1", { roleId: "role1", final: [] });
    put(env, "dance-lineup:t1", { channel: { id: "ch1", name: "test-genie" } });
    put(env, "dance-settle:t1:final", { post: { channelId: "deposits", messageId: "m1" } });
    put(env, "dance-credit:u1:final:t1", { id: "final:t1", danceId: "t1", cents: 500, test: true });
    put(env, "dance-credit:u1:final:r1", { id: "final:r1", danceId: "r1", cents: 500 });
    put(env, "venmo-pay:sim-1", { danceId: "t1", payment: { simulated: true, payer: "A", cents: 2000, note: "test-Genie" } });
    put(env, "venmo-pay:real-1", { danceId: "t1", payment: { payer: "Real Person", cents: 2000, note: "Genie" } });
    put(env, "dance-receipt:t1:u1", { danceId: "t1", userId: "u1", venmo: { paymentId: "4123", cents: 1500, payer: "Ticked Person" } });
    put(env, "dance-receipt:t1:u3", { danceId: "t1", userId: "u3", venmo: { paymentId: "sim-9", cents: 1500, payer: "Fake" } });

    const p = await previewClear(env);
    expect(p.plans.map((x) => x.dance.name).sort()).toEqual(["test-Danger", "test-Genie"]);
    const genie = p.plans.find((x) => x.dance.id === "t1")!;
    // t1's prefix never picks up t10's records.
    expect(genie.keys).not.toContain("dance-signup:t10:u2");
    const text = previewText(p);
    expect(text).toContain("**test-Genie**: 1 sign-up, 1 role, #test-genie, leader thread, sign-up thread");
    expect(text).toContain("Real Person paid $20");
    expect(text).toContain("Ticked Person paid $15, ticked a sign-up (test-Genie)");
    expect(text).not.toContain("Fake");
    expect(text).not.toContain("Aladdin");

    const res = await runClear(env, p);
    expect(res).toEqual({ dances: 2, problems: [] });
    expect(log).toEqual(expect.arrayContaining(["role role1", "channel ch1", "channel th1", "channel sth1", "message bot/c1", "message coord/s1", "message deposits/m1"]));
    expect([...env.store.keys()].sort()).toEqual(["dance-credit:u1:final:r1", "dance-receipt:t1:u1", "dance-signup:r1:u1", "dance:r1", "venmo-pay:real-1"]);
    // Nothing left: says so, and no button.
    expect(previewText(await previewClear(env))).toContain("no test dances");
  });

  it("stops between dances when time is short, and a second run finishes", async () => {
    const env = makeEnv();
    put(env, "dance:t1", { id: "t1", name: "test-A", test: true });
    put(env, "dance:t2", { id: "t2", name: "test-B", test: true });
    const first = await runClear(env, await previewClear(env), Date.now() - 1);
    expect(first).toMatchObject({ dances: 0, more: true });
    expect(await runClear(env, await previewClear(env))).toMatchObject({ dances: 2 });
    expect([...env.store.keys()]).toEqual([]);
  });

  it("a Discord failure is reported, and the list changes when anything moves", async () => {
    const env = makeEnv();
    put(env, "dance:t1", { id: "t1", name: "test-A", test: true, threadId: "broken" });
    const before = await previewClear(env);
    put(env, "dance-signup:t1:u9", { danceId: "t1", userId: "u9" });
    const after = await previewClear(env);
    expect(after.digest).not.toBe(before.digest);
    const res = await runClear(env, after);
    expect(res.problems).toEqual(["test-A: leader thread (Missing Permissions)"]);
  });
});
