import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import type { DanceRecord } from "../src/dances/dance";
import { CREDIT_SETTLE_MS, useCredit } from "../src/dances/moneyFlow";

/** A KV whose list of keys lags its writes, the way Cloudflare's can. */
function makeEnv(listLagMs = 60_000) {
  const store = new Map<string, { value: string; at: number }>();
  let clock = Date.parse("2027-01-10T20:00:00Z");
  const env = {
    advance: (ms: number) => (clock += ms),
    now: () => new Date(clock),
    store,
    KV: {
      get: async (k: string, t?: unknown) => {
        const raw = store.get(k)?.value;
        if (raw === undefined) return null;
        return t === "json" ? JSON.parse(raw) : raw;
      },
      put: async (k: string, v: string) => void store.set(k, { value: v, at: clock }),
      delete: async (k: string) => void store.delete(k),
      list: async ({ prefix }: { prefix: string }) => ({
        keys: [...store.entries()].filter(([k, e]) => k.startsWith(prefix) && clock - e.at >= listLagMs).map(([name]) => ({ name })),
        list_complete: true,
      }),
    },
  };
  return env as unknown as Env & { advance: (ms: number) => number; now: () => Date; store: typeof store };
}

const dance = (id: string): DanceRecord => ({ id, name: id, deposit: 20, stage: "signups", leaderId: "L", coLeaderIds: [], deadline: "2027-01-20", startsOn: "2027-01-21", endsOn: "2027-02-20" }) as unknown as DanceRecord;

describe("Use my credit", () => {
  it("won't spend the same credit on two dances while the list is behind", async () => {
    const env = makeEnv();
    await env.KV.put("dance-credit:u1:final:old", JSON.stringify({ id: "final:old", danceId: "old", danceName: "Old", cents: 2000, at: "" }));
    env.advance(120_000);

    const first = await useCredit(env, dance("a"), "u1", env.now());
    expect(first).toMatchObject({ ok: true, usedCents: 2000, covered: true });

    env.advance(5_000);
    const second = await useCredit(env, dance("b"), "u1", env.now());
    expect(second.ok).toBe(false);

    // Once the list has caught up, the balance is right: nothing left.
    env.advance(CREDIT_SETTLE_MS);
    const later = await useCredit(env, dance("b"), "u1", env.now());
    expect(later).toMatchObject({ ok: false, reason: "You don't have any credit." });
  });

  it("lets credit go on to a second dance once the first use shows", async () => {
    const env = makeEnv();
    await env.KV.put("dance-credit:u1:final:old", JSON.stringify({ id: "final:old", danceId: "old", danceName: "Old", cents: 3000, at: "" }));
    env.advance(120_000);
    expect(await useCredit(env, dance("a"), "u1", env.now())).toMatchObject({ ok: true, usedCents: 2000 });
    env.advance(CREDIT_SETTLE_MS);
    expect(await useCredit(env, dance("b"), "u1", env.now())).toMatchObject({ ok: true, usedCents: 1000, covered: false });
  });
});

describe("Use my credit, same dance twice", () => {
  it("is refused the second time by the existing guard, not the wait", async () => {
    const env = makeEnv();
    await env.KV.put("dance-credit:u1:final:old", JSON.stringify({ id: "final:old", danceId: "old", danceName: "Old", cents: 500, at: "" }));
    env.advance(120_000);
    expect(await useCredit(env, dance("a"), "u1", env.now())).toMatchObject({ ok: true, usedCents: 500, covered: false });
    env.advance(2_000);
    expect(await useCredit(env, dance("a"), "u1", env.now())).toMatchObject({ ok: false, reason: "You've already used credit for this dance." });
  });
});
