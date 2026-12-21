/**
 * The cycle calendar end to end: `/cycle next`, the reminder counted back from
 * the next start, the "when does the next one run?" question on close and every
 * week after, the suggested focus — and a random-order run checking the bot
 * never reminds twice, never asks while something is planned, and never asks
 * more than once a week.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rest = vi.hoisted(() => ({
  posts: [] as { content: string; components?: unknown }[],
  postToChannelByName: vi.fn(async (_e: unknown, _g: string, _n: string, p: { content: string }) => {
    rest.posts.push(p);
    return { id: "m", channelId: "c" };
  }),
  expirePoll: vi.fn(async () => undefined),
  getMessage: vi.fn(),
  pollAnswerVoters: vi.fn(async () => []),
}));
vi.mock("../src/discord/rest", () => rest);

import {
  askAfterClose,
  beginNextCycle,
  closeCycle,
  currentCycle,
  getCycle,
  getNextPlan,
  nextDatesGuess,
  pollDraftCard,
  putCycle,
  runCyclePrompt,
  setCurrentCycle,
  setCycleFocus,
  setNextPlan,
  setSchedule,
} from "../src/cycles/cycleFlow";
import { CYCLE_FOCUSES, isDueToAskForNext, type CycleRecord } from "../src/cycles/cycle";
import type { Env } from "../src/env";

const COACH = "200000000000000002";

function makeEnv() {
  const store = new Map<string, string>([["config:features.trainee_program", "true"]]);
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
    CH_COACHES_CONFIRMATION: "coaches-bot-confirmation",
  };
  return env as unknown as Env & { store: Map<string, string> };
}

const at = (iso: string) => new Date(`${iso}T13:20:00Z`);

/** A cycle that ran, as older code or `/cycle start` would have written it. */
async function ranCycle(env: Env, over: Partial<CycleRecord> = {}): Promise<CycleRecord> {
  const cycle: CycleRecord = {
    cycleId: "2026-sep-oct",
    name: "SEP–OCT 2026",
    startsOn: "2026-09-01",
    endsOn: "2026-10-31",
    status: "active",
    focus: "Lines & Pictures",
    sessions: [{ date: "2026-09-05", start: "10:15", end: "12:15" }],
    ...over,
  };
  await putCycle(env, cycle);
  await setCurrentCycle(env, cycle.cycleId);
  return cycle;
}

let env: ReturnType<typeof makeEnv>;
beforeEach(() => {
  env = makeEnv();
  rest.posts.length = 0;
  vi.useRealTimers();
});

describe("the first cycle, with nothing on record", () => {
  it("doesn't ask until a coach sets dates", async () => {
    expect(await runCyclePrompt(env, at("2026-12-10"))).toMatchObject({ skipped: "no_cycle" });
    expect(rest.posts).toHaveLength(0);
  });

  it("reminds once, 21 days before the start", async () => {
    const set = await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    expect(set).toMatchObject({ ok: true });

    expect(await runCyclePrompt(env, at("2026-12-18"))).toMatchObject({ prompted: false });
    expect(await runCyclePrompt(env, at("2026-12-19"))).toMatchObject({ prompted: true });
    expect(await runCyclePrompt(env, at("2026-12-20"))).toMatchObject({ prompted: false });

    expect(rest.posts).toHaveLength(1);
    expect(rest.posts[0]?.content).toContain("**JAN–MAR 2027** starts Sat 9 Jan");
    expect(JSON.stringify(rest.posts[0]?.components)).toContain("cyc|begin|2027-01-09");
  });

  it("starts planning from the dates, suggesting the first focus", async () => {
    await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    const begun = await beginNextCycle(env, "2027-01-09", COACH);
    if (!begun.ok) throw new Error(begun.reason);

    expect(begun.cycle).toMatchObject({
      cycleId: "2027-01-09",
      name: "JAN–MAR 2027",
      startsOn: "2027-01-09",
      endsOn: "2027-03-06",
      datesDeclared: true,
      status: "draft",
      focus: "Isolations & Body Control",
      focusSuggested: true,
    });
    expect(begun.cycle.pollDates?.[0]).toBe("2027-01-09 10:15-12:15");
    expect(pollDraftCard(begun.cycle).content).toContain("suggested");
    // The plan became the record.
    expect(await getNextPlan(env)).toBeNull();
  });
});

describe("the next cycle, after one has run", () => {
  it("suggests the focus after the last one", async () => {
    await ranCycle(env, { focus: "Footwork", status: "closed" });
    await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    const begun = await beginNextCycle(env, undefined, COACH);
    expect(begun).toMatchObject({ ok: true, cycle: { focus: "Isolations & Body Control" } });
  });

  it("forgets the suggestion once a coach picks", async () => {
    await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    await beginNextCycle(env, undefined, COACH);
    const picked = await setCycleFocus(env, "2027-01-09", "Groove");
    expect(picked).toMatchObject({ ok: true, cycle: { focus: "Groove" } });
    if (picked.ok) {
      expect(picked.cycle.focusSuggested).toBeUndefined();
      expect(pollDraftCard(picked.cycle).content).not.toContain("suggested");
    }
  });

  it("asks for the next dates on close, then weekly, until they're set", async () => {
    const running = await ranCycle(env);
    const closed = await closeCycle(env);
    if (!closed.ok) throw new Error(closed.reason);
    expect(await askAfterClose(env, closed.cycle)).toContain("asked in the channel");
    expect(rest.posts.at(-1)?.content).toContain(`**${running.name}** closed.`);
    expect(JSON.stringify(rest.posts.at(-1)?.components)).toContain("cyc|next-dates|plan");

    const now = new Date();
    const day = (n: number) => new Date(now.getTime() + n * 86_400_000);
    expect((await runCyclePrompt(env, day(3))).asked).toBeUndefined();
    expect(await runCyclePrompt(env, day(7))).toMatchObject({ asked: true });
    expect(rest.posts.at(-1)?.content).toContain("Nothing is planned after");
    expect((await runCyclePrompt(env, day(8))).asked).toBeUndefined();

    const iso = (d: Date) => d.toISOString().slice(0, 10);
    await setNextPlan(env, COACH, iso(day(60)), iso(day(120)), day(8));
    const before = rest.posts.length;
    expect(await runCyclePrompt(env, day(15))).toMatchObject({ prompted: false });
    expect(rest.posts).toHaveLength(before);
  });

  it("says what's next on close when the dates are already set", async () => {
    await ranCycle(env, { endsOn: "2026-12-20" });
    await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    const closed = await closeCycle(env);
    if (!closed.ok) throw new Error(closed.reason);
    expect(await askAfterClose(env, closed.cycle)).toContain("JAN–MAR 2027");
    expect(rest.posts).toHaveLength(0);
  });

  it("prefills the form from the first Saturday after the last cycle", async () => {
    await ranCycle(env, { endsOn: "2026-12-26", status: "closed" });
    expect(await nextDatesGuess(env, at("2026-12-09"))).toEqual({
      startsOn: "2027-01-02",
      endsOn: "2027-03-01",
    });
  });

  it("prefills the form with the dates already set", async () => {
    await setNextPlan(env, COACH, "2027-02-06", "2027-04-03", at("2026-12-09"));
    expect(await nextDatesGuess(env, at("2026-12-09"))).toEqual({
      startsOn: "2027-02-06",
      endsOn: "2027-04-03",
    });
  });
});

describe("found in review", () => {
  /** The usual path: the next cycle started from its reminder before this one ended. */
  it("doesn't ask for dates on close when the next cycle is being set up", async () => {
    await ranCycle(env, { endsOn: "2026-12-31" });
    await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    await beginNextCycle(env, undefined, COACH);
    const closed = await closeCycle(env, "2026-sep-oct");
    if (!closed.ok) throw new Error(closed.reason);
    expect(await askAfterClose(env, closed.cycle)).toContain("**JAN–MAR 2027**, being set up");
    expect(rest.posts).toHaveLength(0);
  });

  it("a bare /cycle poll finds the draft already made", async () => {
    await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    await beginNextCycle(env, undefined, COACH);
    expect(await beginNextCycle(env, undefined, COACH)).toMatchObject({
      ok: true,
      cycle: { cycleId: "2027-01-09", status: "draft" },
    });
  });

  it("a bare /cycle poll finds a draft older code made under a grid id", async () => {
    await ranCycle(env, { status: "closed" });
    await putCycle(env, {
      cycleId: "2027-jan-feb",
      name: "JAN–FEB 2027",
      startsOn: "2027-01-01",
      endsOn: "2027-02-28",
      status: "draft",
    });
    expect(await beginNextCycle(env, undefined, COACH)).toMatchObject({
      ok: true,
      cycle: { cycleId: "2027-jan-feb" },
    });
  });

  it("[Start] clicked again once the poll is up says the poll is open", async () => {
    await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    const begun = await beginNextCycle(env, undefined, COACH);
    if (!begun.ok) throw new Error(begun.reason);
    await putCycle(env, { ...begun.cycle, status: "polling" });
    const again = await beginNextCycle(env, "2027-01-09", COACH);
    expect(again).toMatchObject({ ok: false });
    if (!again.ok) expect(again.reason).toContain("poll is still open");
  });

  /** A cycle left running by older code, never closed, mustn't go quiet for good. */
  it("asks weekly once a running cycle's end has passed unclosed", async () => {
    await ranCycle(env, { endsOn: "2026-10-31" });
    expect(await runCyclePrompt(env, at("2026-12-09"))).toMatchObject({ asked: true });
    expect(rest.posts[0]?.content).toContain("Nothing is planned after **SEP–OCT 2026**");
  });

  /** Cycles run nearly back to back, so waiting for the close is too late. */
  it("asks 4 weeks before a running cycle ends, then weekly, while nothing is set", async () => {
    await ranCycle(env, { endsOn: "2026-10-31" });
    expect(await runCyclePrompt(env, at("2026-10-02"))).toMatchObject({ prompted: false });
    expect(rest.posts).toHaveLength(0);
    expect(await runCyclePrompt(env, at("2026-10-03"))).toMatchObject({ asked: true });
    expect(rest.posts[0]?.content).toContain("Nothing is planned after **SEP–OCT 2026**");
    expect((await runCyclePrompt(env, at("2026-10-05"))).asked).toBeUndefined();
    expect(await runCyclePrompt(env, at("2026-10-10"))).toMatchObject({ asked: true });
  });

  it("the lead time is a setting", async () => {
    await env.KV.put("config:cycle_ask_days", "14");
    await ranCycle(env, { endsOn: "2026-10-31" });
    expect((await runCyclePrompt(env, at("2026-10-16"))).asked).toBeUndefined();
    expect(await runCyclePrompt(env, at("2026-10-17"))).toMatchObject({ asked: true });
  });

  it("doesn't ask while the next cycle is being set up", async () => {
    await ranCycle(env, { endsOn: "2026-12-26" });
    await setNextPlan(env, COACH, "2027-01-02", "2027-03-01", at("2026-11-20"));
    await beginNextCycle(env, undefined, COACH);
    expect((await runCyclePrompt(env, at("2026-12-10"))).asked).toBeUndefined();
  });

  it("doesn't ask before the end when the next dates are already set", async () => {
    await ranCycle(env, { endsOn: "2026-12-26" });
    await setNextPlan(env, COACH, "2027-01-02", "2027-03-01", at("2026-11-20"));
    expect((await runCyclePrompt(env, at("2026-12-01"))).asked).toBeUndefined();
  });

  it("a failed post doesn't turn a close into an error", async () => {
    await ranCycle(env);
    const closed = await closeCycle(env);
    if (!closed.ok) throw new Error(closed.reason);
    rest.postToChannelByName.mockRejectedValueOnce(new Error("Discord 500"));
    expect(await askAfterClose(env, closed.cycle)).toContain("/cycle next");
    // Nothing stamped, so the morning job asks instead.
    expect(await runCyclePrompt(env, new Date(Date.now() + 86_400_000))).toMatchObject({ asked: true });
  });

  it("renames a cycle in setup when the schedule moves its months", async () => {
    await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    await beginNextCycle(env, undefined, COACH);
    const done = await setSchedule(env, "2027-01-09", "2027-01-09\n2027-02-20", undefined, {
      startsOn: "2027-01-09",
      endsOn: "2027-02-27",
    });
    expect(done).toMatchObject({ ok: true, cycle: { name: "JAN–FEB 2027" } });
  });

  /** Set inside the window, the confirming card has the button; no second reminder. */
  it("doesn't remind twice for dates set late", async () => {
    await setNextPlan(env, COACH, "2026-12-19", "2027-02-20", at("2026-12-09"));
    expect(await runCyclePrompt(env, at("2026-12-10"))).toMatchObject({ prompted: false });
    expect(rest.posts).toHaveLength(0);
  });

  it("says cancelled, not closed, for a setup that never ran", async () => {
    await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    await beginNextCycle(env, undefined, COACH);
    const closed = await closeCycle(env, "2027-01-09");
    if (!closed.ok) throw new Error(closed.reason);
    await askAfterClose(env, closed.cycle);
    expect(rest.posts.at(-1)?.content).toContain("**JAN–MAR 2027** cancelled.");
  });
});

describe("what /cycle next refuses", () => {
  it("dates overlapping the cycle that's running", async () => {
    await ranCycle(env, { endsOn: "2027-01-15" });
    const set = await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    expect(set).toMatchObject({ ok: false });
    if (!set.ok) expect(set.reason).toContain("runs until Fri 15 Jan");
  });

  it("new dates once planning has started", async () => {
    await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    await beginNextCycle(env, undefined, COACH);
    const again = await setNextPlan(env, COACH, "2027-01-16", "2027-03-06", at("2026-12-09"));
    expect(again).toMatchObject({ ok: false });
    if (!again.ok) expect(again.reason).toContain("already started");
  });

  /** Found by the random run: a running cycle used to hide the one being set up. */
  it("new dates while the next cycle is being set up during a running one", async () => {
    await ranCycle(env, { endsOn: "2026-12-31" });
    await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    await beginNextCycle(env, undefined, COACH);
    const again = await setNextPlan(env, COACH, "2027-01-16", "2027-03-06", at("2026-12-09"));
    expect(again).toMatchObject({ ok: false });
  });

  /** A cancelled setup leaves the way clear to plan again. */
  it("nothing once that setup is cancelled", async () => {
    await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    await beginNextCycle(env, undefined, COACH);
    await closeCycle(env, "2027-01-09");
    const again = await setNextPlan(env, COACH, "2027-01-16", "2027-03-06", at("2026-12-09"));
    expect(again).toMatchObject({ ok: true });
  });
});

describe("older records", () => {
  /** A reminder posted by older code carries the grid id; with no dates set, it says so. */
  it("an old reminder's button asks for dates rather than guessing the grid", async () => {
    await ranCycle(env);
    const begun = await beginNextCycle(env, "2027-jan-feb", COACH);
    expect(begun).toMatchObject({ ok: false });
    if (!begun.ok) expect(begun.reason).toContain("/cycle next");
  });

  it("a cycle on the old grid id still closes and is followed", async () => {
    await ranCycle(env, { endsOn: "2026-12-20" });
    const closed = await closeCycle(env);
    expect(closed).toMatchObject({ ok: true, cycle: { cycleId: "2026-sep-oct", status: "closed" } });
    await setNextPlan(env, COACH, "2027-01-09", "2027-03-06", at("2026-12-09"));
    const begun = await beginNextCycle(env, undefined, COACH);
    expect(begun).toMatchObject({ ok: true, cycle: { cycleId: "2027-01-09", focus: "Groove" } });
    // The last cycle that ran stays the reference until a new one is scheduled.
    expect((await currentCycle(env))?.cycleId).toBe("2026-sep-oct");
  });
});

// ------------------------------------------------------------ random order

/** Small seeded generator, so a failing run can be replayed. */
function rng(seed: number) {
  let x = seed || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) % 1_000_000) / 1_000_000;
  };
}

describe("random sequences through the cycle calendar", () => {
  const seeds = Number(process.env.FUZZ_SEEDS ?? 150);

  it(`holds every invariant across ${seeds} random runs`, async () => {
    for (let seed = 1; seed <= seeds; seed++) {
      env = makeEnv();
      rest.posts.length = 0;
      const rand = rng(seed);
      const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)] as T;

      let today = new Date("2026-12-01T13:20:00Z");
      const iso = (d: Date, plus = 0) =>
        new Date(d.getTime() + plus * 86_400_000).toISOString().slice(0, 10);
      if (rand() < 0.5) await ranCycle(env, { endsOn: iso(today, Math.floor(rand() * 30)) });

      const remindedFor = new Map<string, number>();
      const askedOn: number[] = [];
      vi.useFakeTimers({ toFake: ["Date"] });

      for (let step = 0; step < 50; step++) {
        vi.setSystemTime(today);
        const action = pick(["next", "begin", "close", "focus", "day", "day", "day", "week"]);
        const before = rest.posts.length;
        const planBefore = await getNextPlan(env);

        if (action === "next") {
          const start = Math.floor(rand() * 60) - 2;
          await setNextPlan(env, COACH, iso(today, start), iso(today, start + 20 + Math.floor(rand() * 70)), today);
        } else if (action === "begin") {
          await beginNextCycle(env, planBefore ? planBefore.startsOn : undefined, COACH);
          // Planning started: the dates moved onto the record.
          if (planBefore) {
            const made = await getCycle(env, planBefore.startsOn);
            if (made?.status === "draft") expect(await getNextPlan(env)).toBeNull();
          }
        } else if (action === "close") {
          const closed = await closeCycle(env);
          if (closed.ok) {
            await askAfterClose(env, closed.cycle);
            if (rest.posts.length > before) {
              // Asked only when nothing is planned and nothing is being set up.
              expect(planBefore).toBeNull();
              const keys = (await env.KV.list({ prefix: "cycle:rec:" })).keys;
              for (const { name } of keys) {
                const c = JSON.parse(env.store.get(name) as string) as CycleRecord;
                expect(["active", "closed"]).toContain(c.status);
              }
              askedOn.push(today.getTime());
            }
          }
        } else if (action === "focus") {
          const open = (await env.KV.list({ prefix: "cycle:rec:" })).keys;
          for (const { name } of open) {
            const c = JSON.parse(env.store.get(name) as string) as CycleRecord;
            if (c.status === "draft") await setCycleFocus(env, c.cycleId, pick(CYCLE_FOCUSES));
          }
        } else {
          today = new Date(today.getTime() + (action === "week" ? 7 : 1) * 86_400_000);
          vi.setSystemTime(today);
          const result = await runCyclePrompt(env, today);
          const plan = await getNextPlan(env);

          if (result.prompted) {
            // Only ever for dates that are set, and only once per set of dates.
            expect(plan?.remindedAt).toBeTruthy();
            const key = `${plan?.startsOn}|${plan?.setAt}`;
            expect(remindedFor.has(key)).toBe(false);
            remindedFor.set(key, today.getTime());
          }
          if (result.asked) {
            // Never while something is planned or in setup, nor while a cycle
            // is more than 4 weeks from its end.
            expect(planBefore).toBeNull();
            const keys = (await env.KV.list({ prefix: "cycle:rec:" })).keys;
            for (const { name } of keys) {
              const c = JSON.parse(env.store.get(name) as string) as CycleRecord;
              if (c.status === "active") expect(isDueToAskForNext(c, 28, today)).toBe(true);
              else expect(c.status).toBe("closed");
            }
            // And never more than once a week.
            const last = askedOn.at(-1);
            if (last !== undefined) {
              expect(today.getTime() - last).toBeGreaterThanOrEqual(6 * 86_400_000);
            }
            askedOn.push(today.getTime());
          }
          expect(rest.posts.length - before).toBeLessThanOrEqual(1);
        }

        // A suggested focus is always one of the five, and the plan never
        // overlaps a cycle that's running.
        const keys = (await env.KV.list({ prefix: "cycle:rec:" })).keys;
        const plan = await getNextPlan(env);
        for (const { name } of keys) {
          const c = JSON.parse(env.store.get(name) as string) as CycleRecord;
          if (c.focus) expect(CYCLE_FOCUSES).toContain(c.focus);
          if (plan && c.status === "active") expect(plan.startsOn > c.endsOn).toBe(true);
        }
      }
      vi.useRealTimers();
    }
  });
});
