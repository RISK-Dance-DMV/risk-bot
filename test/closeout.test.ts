/**
 * Closing a cycle (piece 5): the card the day after a cycle ends, ticking who
 * completed and who's excused, [Close cycle] counting everyone once — and a
 * random-order run checking nobody is ever counted twice or left out.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rest = vi.hoisted(() => ({
  sent: [] as { where: string; content: string; components?: unknown; allowed_mentions?: unknown }[],
  failPosts: 0,
  postToChannelByName: vi.fn(async (_e: unknown, _g: string, name: string, p: { content: string }) => {
    if (rest.failPosts > 0) {
      rest.failPosts--;
      throw new Error("Discord 500");
    }
    rest.sent.push({ where: `#${name}`, ...p });
    return { id: `m${rest.sent.length}`, channelId: "chan-coaches" };
  }),
  postMessage: vi.fn(),
  createThreadOnMessage: vi.fn(),
  resolveChannelId: vi.fn(async (_e: unknown, _g: string, name: string) => `id-${name}`),
  editOriginalResponse: vi.fn(),
  editMessage: vi.fn(),
  expirePoll: vi.fn(),
  getMessage: vi.fn(),
  pollAnswerVoters: vi.fn(),
  listGuildMembers: vi.fn(),
  followUp: vi.fn(),
  DiscordError: class extends Error {},
}));
vi.mock("../src/discord/rest", () => rest);

import {
  closeoutCard,
  closeoutDigest,
  closeoutPeople,
  countPatch,
  parseCloseoutExtra,
  summarizeAttendance,
  type CycleCloseout,
} from "../src/cycles/closeout";
import {
  finishCloseout,
  getCloseout,
  postCloseout,
  runCloseoutCheck,
  setCloseoutTicks,
} from "../src/cycles/closeoutFlow";
import { getCycle, putCycle, setCurrentCycle } from "../src/cycles/cycleFlow";
import { handleCycleComponent } from "../src/cycles/cycleHandlers";
import type { CycleRecord, SessionAttendance } from "../src/cycles/cycle";
import type { TraineeRecord } from "../src/trainees/roster";
import { getTrainee, listTrainees } from "../src/trainees/rosterFlow";
import type { Env } from "../src/env";
import type { Interaction } from "../src/discord/types";

const COACH = "200000000000000002";
const ID = "2027-01-09";

const trainee = (
  id: string,
  name: string,
  status: TraineeRecord["status"] = "active",
  over: Partial<TraineeRecord> = {},
): TraineeRecord => ({
  discordId: id,
  name,
  startedOn: "2026-01-01",
  cyclesCompleted: 0,
  cyclesSkipped: 0,
  excusedSkips: 0,
  status,
  addedOn: "2026-01-01",
  addedBy: "bot",
  ...over,
});

function makeEnv(extra: Record<string, string> = {}) {
  const store = new Map<string, string>([
    ["config:features.trainee_program", "true"],
    ["config:features.cycle_closeout", "true"],
    ["config:role.coach", "12"],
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
    CH_COACHES_CONFIRMATION: "coaches-bot-confirmation",
    CH_CLUB_ANNOUNCEMENTS: "club-announcements",
  };
  return env as unknown as Env & { store: Map<string, string> };
}

function addTrainees(env: ReturnType<typeof makeEnv>, list: TraineeRecord[]) {
  for (const t of list) env.store.set(`trainee:rec:${t.discordId}`, JSON.stringify(t));
}

function addAttendance(env: ReturnType<typeof makeEnv>, a: Partial<SessionAttendance> & { date: string }) {
  const full: SessionAttendance = {
    cycleId: ID,
    came: [],
    postedAt: "x",
    channelId: "c",
    messageId: "m",
    ...a,
  };
  env.store.set(`cycle:att:${ID}:${a.date}`, JSON.stringify(full));
}

const PEOPLE = [
  trainee("1001", "Mimi", "active", { cyclesCompleted: 4 }),
  trainee("1002", "Tay"),
  trainee("1003", "Jo"),
  trainee("1004", "Sam", "quit"),
];

const DATES = ["2027-01-16", "2027-01-23", "2027-01-30"];

async function running(env: Env): Promise<CycleRecord> {
  const cycle: CycleRecord = {
    cycleId: ID,
    name: "JAN 2027",
    startsOn: "2027-01-09",
    endsOn: "2027-01-30",
    status: "active",
    sessions: DATES.map((date) => ({ date, start: "10:15", end: "12:15" })),
  };
  await putCycle(env, cycle);
  await setCurrentCycle(env, ID);
  return cycle;
}

const DAY_AFTER = new Date("2027-02-01T13:20:00Z");
const ON_LAST_DAY = new Date("2027-01-30T20:00:00Z");

let env: ReturnType<typeof makeEnv>;
beforeEach(() => {
  env = makeEnv();
  rest.sent.length = 0;
  rest.failPosts = 0;
  addTrainees(env, PEOPLE);
});

const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;
const click = (custom_id: string, values?: string[], member = { user: { id: COACH }, roles: ["12"] }) =>
  ({
    type: 3,
    channel_id: "id-coaches-bot-confirmation",
    member,
    data: { custom_id, ...(values ? { values } : {}) },
  }) as unknown as Interaction;

async function press(custom_id: string, values?: string[]) {
  const [, action, cycleId, extra] = custom_id.split("|");
  const res = await handleCycleComponent(env, click(custom_id, values), ctx, action as never, cycleId ?? "", extra);
  return (await res.json()) as { type: number; data: { content: string; components?: unknown[] } };
}

/** The digest the card's button carries right now. */
async function digestNow(e: Env = env): Promise<string> {
  const co = (await getCloseout(e, ID)) as CycleCloseout;
  const cycle = (await getCycle(e, ID)) as CycleRecord;
  return closeoutDigest(co, closeoutPeople(await listTrainees(e), co, cycle));
}

/** Presses [Close cycle] the way Discord does: held, then the card edited. */
async function pressClose(custom_id: string) {
  const pending: Promise<unknown>[] = [];
  const later = { waitUntil: (p: Promise<unknown>) => void pending.push(p) } as unknown as ExecutionContext;
  rest.editOriginalResponse.mockClear();
  rest.followUp.mockClear();
  const [, , cycleId, extra] = custom_id.split("|");
  const res = await handleCycleComponent(env, click(custom_id), later, "co-ok", cycleId ?? "", extra);
  const first = (await res.json()) as { type: number };
  await Promise.all(pending);
  const edited = rest.editOriginalResponse.mock.calls.at(-1)?.[3] as { content: string; components?: unknown[] } | undefined;
  return { first, edited, followUps: rest.followUp.mock.calls.map((c) => (c[3] as { content: string }).content) };
}

function buttonOf(card: { components?: unknown[] }): string {
  const rows = (card.components ?? []) as { components: { type: number; custom_id: string }[] }[];
  return rows.flatMap((r) => r.components).find((c) => c.type === 2)?.custom_id ?? "";
}

describe("the card", () => {
  it("shows how many sessions each came to, flags unconfirmed and missing checklists", async () => {
    const cycle = await running(env);
    addAttendance(env, { date: DATES[0] as string, came: ["1001", "1002"], confirmedAt: "x" });
    addAttendance(env, { date: DATES[1] as string, came: ["1001"] });
    const records = [...env.store.entries()]
      .filter(([k]) => k.startsWith("cycle:att:"))
      .map(([, v]) => JSON.parse(v) as SessionAttendance);
    const summary = summarizeAttendance(cycle, records);
    expect(summary).toMatchObject({ counted: 2, unconfirmed: [DATES[1]], missing: [DATES[2]] });

    const co: CycleCloseout = { cycleId: ID, completed: [], excused: [], postedAt: "", channelId: "", messageId: "" };
    const card = closeoutCard(cycle, co, PEOPLE, summary);
    expect(card.content).toContain("Mimi — came 2 of 2 · ➖ skipped");
    expect(card.content).toContain("Jo — came 0 of 2");
    expect(card.content).toContain("never confirmed: Sat 23 Jan");
    expect(card.content).toContain("No checklist: Sat 30 Jan");
    // Quit trainees aren't listed; nothing is suggested.
    expect(card.content).not.toContain("Sam");
    expect(card.content).toContain("**0 completed · 3 skipped · 0 excused**");
    expect(card.allowed_mentions).toEqual({ parse: [] });
  });

  it("a checklist for a session since removed from the schedule isn't counted", async () => {
    const cycle = await running(env);
    const s = summarizeAttendance(cycle, [
      { cycleId: ID, date: "2027-01-02", came: ["1001"], postedAt: "", channelId: "", messageId: "" },
    ]);
    expect(s.counted).toBe(0);
    expect(s.came.size).toBe(0);
  });

  it("reads its custom id back", () => {
    expect(parseCloseoutExtra("c~1")).toEqual({ list: "c", chunk: 1 });
    expect(parseCloseoutExtra("x~0")).toEqual({ list: "x", chunk: 0 });
    expect(parseCloseoutExtra("z~0")).toBeNull();
  });

  it("adds completed, skipped and excused to the right counts", () => {
    const r = { cyclesCompleted: 1, cyclesSkipped: 1, excusedSkips: 0 };
    expect(countPatch(r, "completed")).toEqual({ cyclesCompleted: 2, cyclesSkipped: 1, excusedSkips: 0 });
    expect(countPatch(r, "skipped")).toEqual({ cyclesCompleted: 1, cyclesSkipped: 2, excusedSkips: 0 });
    expect(countPatch(r, "excused")).toEqual({ cyclesCompleted: 1, cyclesSkipped: 2, excusedSkips: 1 });
  });

  it("fits a long list in one message", async () => {
    const cycle = await running(env);
    const many = Array.from({ length: 120 }, (_, i) => trainee(String(5000 + i), `Trainee number ${i}`));
    const co: CycleCloseout = { cycleId: ID, completed: [], excused: [], postedAt: "", channelId: "", messageId: "" };
    const card = closeoutCard(cycle, co, many, summarizeAttendance(cycle, []));
    expect(card.content?.length).toBeLessThanOrEqual(2000);
    expect(card.content).toContain("more — the lists below have everyone");
    expect(card.components).toHaveLength(5);
  });
});

describe("the daily job", () => {
  it("posts the card the day after the cycle's last day, once, to coaches", async () => {
    await running(env);
    expect(await runCloseoutCheck(env, ON_LAST_DAY)).toMatchObject({ posted: 0 });
    expect(await runCloseoutCheck(env, DAY_AFTER)).toMatchObject({ posted: 1 });
    expect(await runCloseoutCheck(env, DAY_AFTER)).toMatchObject({ posted: 0 });
    expect(rest.sent).toHaveLength(1);
    expect(rest.sent[0]?.where).toBe("#coaches-bot-confirmation");
    expect(rest.sent[0]?.content).toContain("Close JAN 2027");
    // Nothing closes until a coach presses the button.
    expect((await getCycle(env, ID))?.status).toBe("active");
  });

  it("a failed post tries again tomorrow", async () => {
    await running(env);
    rest.failPosts = 1;
    expect(await runCloseoutCheck(env, DAY_AFTER)).toMatchObject({ posted: 0, failed: 1 });
    expect(await runCloseoutCheck(env, DAY_AFTER)).toMatchObject({ posted: 1 });
  });

  it("does nothing while switched off", async () => {
    env.store.delete("config:features.cycle_closeout");
    await running(env);
    expect(await runCloseoutCheck(env, DAY_AFTER)).toMatchObject({ skipped: "flag_off" });
    expect(rest.sent).toHaveLength(0);
  });
});

describe("ticking and closing", () => {
  it("ticks, excuses, closes and counts everyone once", async () => {
    await running(env);
    await postCloseout(env, ID);

    let card = await press(`cyc|co|${ID}|c~0`, ["1001", "1002"]);
    expect(card.type).toBe(7);
    expect(card.data.content).toContain("**2 completed · 1 skipped · 0 excused**");
    card = await press(`cyc|co|${ID}|x~0`, ["1003"]);
    expect(card.data.content).toContain("**2 completed · 0 skipped · 1 excused**");

    const closed = await pressClose(buttonOf(card.data));
    // Held straight away, so a long list can't outrun Discord's 3 seconds.
    expect(closed.first.type).toBe(6);
    expect(closed.edited?.content).toContain("Closed JAN 2027");
    expect(closed.edited?.content).toContain("Mimi** has now completed 5 cycles");
    expect(closed.edited?.components).toEqual([]);
    expect(closed.followUps).toEqual([]);
    // The note stays on every later redraw.
    const redraw = await press(`cyc|co|${ID}|c~0`, ["1001"]);
    expect(redraw.data.content).toContain("Mimi** has now completed 5 cycles");

    expect((await getCycle(env, ID))?.status).toBe("closed");
    expect(await getTrainee(env, "1001")).toMatchObject({ cyclesCompleted: 5, cyclesSkipped: 0, countedCycles: [ID] });
    expect(await getTrainee(env, "1002")).toMatchObject({ cyclesCompleted: 1 });
    expect(await getTrainee(env, "1003")).toMatchObject({ cyclesSkipped: 1, excusedSkips: 1 });
    // Not active, never ticked: not counted.
    expect(await getTrainee(env, "1004")).toMatchObject({ cyclesSkipped: 0 });
  });

  it("everyone not ticked counts as skipped, including someone who never came", async () => {
    await running(env);
    await postCloseout(env, ID);
    expect((await finishCloseout(env, ID, await digestNow(), COACH)).ok).toBe(true);
    for (const id of ["1001", "1002", "1003"]) {
      expect(await getTrainee(env, id)).toMatchObject({ cyclesSkipped: 1, excusedSkips: 0 });
    }
  });

  it("someone who joined partway through is on the card and counted", async () => {
    addTrainees(env, [trainee("1005", "Newbie", "active", { startedOn: "2027-01-25" })]);
    await running(env);
    await postCloseout(env, ID);
    expect(rest.sent.at(-1)?.content).toContain("Newbie");
  });

  it("ticking completed takes someone off excused", async () => {
    await running(env);
    await postCloseout(env, ID);
    await setCloseoutTicks(env, ID, "x", 0, ["1002"], COACH);
    await setCloseoutTicks(env, ID, "c", 0, ["1002"], COACH);
    expect(await getCloseout(env, ID)).toMatchObject({ completed: ["1002"], excused: [] });
  });

  it("never counts anyone twice, even pressed again after a failure part-way", async () => {
    await running(env);
    await postCloseout(env, ID);
    await setCloseoutTicks(env, ID, "c", 0, ["1002"], COACH);
    // As if the first press counted Tay and then stopped before closing.
    const tay = (await getTrainee(env, "1002")) as TraineeRecord;
    env.store.set(
      "trainee:rec:1002",
      JSON.stringify({ ...tay, cyclesCompleted: 1, countedCycles: [ID] }),
    );
    const digest = await digestNow();
    expect((await finishCloseout(env, ID, digest, COACH)).ok).toBe(true);
    expect(await getTrainee(env, "1002")).toMatchObject({ cyclesCompleted: 1 });

    // And once closed, pressing again changes nothing.
    const again = await finishCloseout(env, ID, digest, COACH);
    expect(again.ok).toBe(false);
    expect(await getTrainee(env, "1002")).toMatchObject({ cyclesCompleted: 1 });
    expect(await getTrainee(env, "1001")).toMatchObject({ cyclesSkipped: 1 });
  });

  it("refuses to close on ticks it hasn't caught up with", async () => {
    await running(env);
    await postCloseout(env, ID);
    const stale = closeoutDigest({ completed: ["1001"], excused: [] });
    const res = await finishCloseout(env, ID, stale, COACH);
    expect(res).toMatchObject({ ok: false });
    expect((await getCycle(env, ID))?.status).toBe("active");
    expect(await getTrainee(env, "1001")).toMatchObject({ cyclesSkipped: 0, cyclesCompleted: 4 });
  });

  it("a tick on a closed cycle redraws the card as it closed", async () => {
    await running(env);
    await postCloseout(env, ID);
    await finishCloseout(env, ID, await digestNow(), COACH);
    const card = await press(`cyc|co|${ID}|c~0`, ["1001"]);
    expect(card.type).toBe(7);
    expect(card.data.content).toContain("Closed JAN 2027");
    expect(await getCloseout(env, ID)).toMatchObject({ completed: [] });
  });

  it("is for coaches only", async () => {
    await running(env);
    await postCloseout(env, ID);
    const res = await handleCycleComponent(
      env,
      click(`cyc|co|${ID}|c~0`, ["1001"], { user: { id: "999" }, roles: [] }),
      ctx,
      "co",
      ID,
      "c~0",
    );
    expect(((await res.json()) as { data: { content: string } }).data.content).toContain("coaches");
  });
});

describe("found in review", () => {
  it("someone who joined after the cycle ended isn't on the card or counted", async () => {
    addTrainees(env, [trainee("1006", "Later", "active", { startedOn: "2027-02-03" })]);
    await running(env);
    await postCloseout(env, ID);
    expect(rest.sent.at(-1)?.content).not.toContain("Later");
    expect((await finishCloseout(env, ID, await digestNow(), COACH)).ok).toBe(true);
    expect(await getTrainee(env, "1006")).toMatchObject({ cyclesSkipped: 0, cyclesCompleted: 0 });
  });

  it("someone added to the list after the card was drawn stops the close until it's redrawn", async () => {
    await running(env);
    await postCloseout(env, ID);
    const shown = await digestNow();
    addTrainees(env, [trainee("1007", "Newcomer")]);
    expect(await finishCloseout(env, ID, shown, COACH)).toMatchObject({ ok: false });
    expect((await getCycle(env, ID))?.status).toBe("active");
  });

  it("two coaches ticking different people don't undo each other", async () => {
    await running(env);
    await postCloseout(env, ID);
    // Both read the card before either saved: each change is its own key.
    await Promise.all([
      setCloseoutTicks(env, ID, "c", 0, ["1002"], COACH, ["1002"]),
      setCloseoutTicks(env, ID, "x", 0, ["1003"], "other", ["1003"]),
    ]);
    expect(await getCloseout(env, ID)).toMatchObject({ completed: ["1002"], excused: ["1003"] });
  });

  it("a tick only changes the people its list showed", async () => {
    await running(env);
    await postCloseout(env, ID);
    await setCloseoutTicks(env, ID, "c", 0, ["1001"], COACH);
    await setCloseoutTicks(env, ID, "x", 0, [], COACH, ["1002", "1003"]);
    expect(await getCloseout(env, ID)).toMatchObject({ completed: ["1001"] });
  });

  it("warns when the excused list can't show everyone yet", async () => {
    const cycle = await running(env);
    const many = Array.from({ length: 30 }, (_, i) => trainee(String(5000 + i), `T${String(i).padStart(2, "0")}`));
    const co: CycleCloseout = { cycleId: ID, completed: [], excused: [], postedAt: "", channelId: "", messageId: "" };
    expect(closeoutCard(cycle, co, many, summarizeAttendance(cycle, [])).content).toContain(
      "excused list shows the first 25",
    );
    const fewer = { ...co, completed: many.slice(0, 10).map((t) => t.discordId) };
    expect(closeoutCard(cycle, fewer, many, summarizeAttendance(cycle, [])).content).not.toContain(
      "excused list shows",
    );
  });

  it("a close that stopped part-way finishes on the next press, counting nobody twice", async () => {
    await running(env);
    await postCloseout(env, ID);
    await setCloseoutTicks(env, ID, "c", 0, ["1001"], COACH);
    const digest = await digestNow();
    // The close-out is saved, then closing the cycle itself fails once.
    const realPut = env.KV.put;
    let failed = false;
    env.KV.put = (async (k: string, v: string, o?: unknown) => {
      if (!failed && k.startsWith("cycle:rec:") && v.includes('"closed"')) {
        failed = true;
        throw new Error("KV 500");
      }
      return (realPut as (k: string, v: string, o?: unknown) => Promise<void>)(k, v, o);
    }) as typeof env.KV.put;
    await expect(finishCloseout(env, ID, digest, COACH)).rejects.toThrow();
    expect((await getCycle(env, ID))?.status).toBe("active");

    const retry = await finishCloseout(env, ID, "anything", COACH);
    expect(retry.ok).toBe(true);
    expect((await getCycle(env, ID))?.status).toBe("closed");
    expect(await getTrainee(env, "1001")).toMatchObject({ cyclesCompleted: 5 });
    expect(await getTrainee(env, "1002")).toMatchObject({ cyclesSkipped: 1 });
    if (retry.ok) expect(retry.card.content).toContain("Mimi** has now completed 5 cycles");
  });

  it("a refused close says why, privately, and leaves the card", async () => {
    await running(env);
    await postCloseout(env, ID);
    const r = await pressClose(`cyc|co-ok|${ID}|stale`);
    expect(r.first.type).toBe(6);
    expect(r.edited).toBeUndefined();
    expect(r.followUps[0]).toContain("Not closed");
  });
});

describe("/cycle close", () => {
  // The close button answers later, through the deferred reply.
  async function closeButton() {
    const pending: Promise<unknown>[] = [];
    const later = { waitUntil: (p: Promise<unknown>) => void pending.push(p) } as unknown as ExecutionContext;
    rest.editOriginalResponse.mockClear();
    await handleCycleComponent(env, click(`cyc|close|${ID}`), later, "close", ID);
    await Promise.all(pending);
    return JSON.stringify(rest.editOriginalResponse.mock.calls);
  }

  it("opens the card for a running cycle instead of closing it", async () => {
    await running(env);
    expect(await closeButton()).toContain("close-out card");
    expect((await getCycle(env, ID))?.status).toBe("active");
    expect(rest.sent.at(-1)?.content).toContain("Close JAN 2027");
  });

  it("closes straight away while switched off, counting nothing", async () => {
    env.store.delete("config:features.cycle_closeout");
    await running(env);
    expect(await closeButton()).toContain("Nothing was counted on the trainee list");
    expect((await getCycle(env, ID))?.status).toBe("closed");
    expect(await getTrainee(env, "1002")).toMatchObject({ cyclesSkipped: 0 });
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

describe("random sequences through closing", () => {
  const seeds = Number(process.env.FUZZ_SEEDS ?? 100);

  it(`counts everyone exactly once across ${seeds} random runs`, async () => {
    for (let seed = 1; seed <= seeds; seed++) {
      env = makeEnv();
      rest.sent.length = 0;
      rest.failPosts = 0;
      const rand = rng(seed);
      const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)] as T;
      const people = Array.from({ length: 1 + Math.floor(rand() * 60) }, (_, i) =>
        trainee(String(7000 + i), `P${String(i).padStart(2, "0")}`, rand() < 0.1 ? "quit" : "active"),
      );
      addTrainees(env, people);
      await running(env);
      const startCounts = new Map(people.map((p) => [p.discordId, p]));

      let digestShown = "";
      for (let step = 0; step < 40; step++) {
        const action = pick(["tickC", "tickC", "tickX", "post", "fail", "close", "close"]);
        const co = await getCloseout(env, ID);
        if (action === "fail") {
          rest.failPosts = 1;
        } else if (action === "post") {
          try {
            await runCloseoutCheck(env, DAY_AFTER);
          } catch {
            // counted below
          }
        } else if (co && (action === "tickC" || action === "tickX")) {
          const list = action === "tickC" ? "c" : "x";
          const ticked = people.filter(() => rand() < 0.4).map((p) => p.discordId);
          const chunk = list === "c" ? Math.floor(rand() * 3) : 0;
          const res = await setCloseoutTicks(env, ID, list, chunk, ticked, COACH);
          if (res.ok) digestShown = buttonOf(res.card).split("|")[3] ?? "";
        } else if (co && action === "close") {
          // Sometimes with the card's digest, sometimes a stale one.
          const digest = rand() < 0.8 ? await digestNow() : digestShown || "stale";
          await finishCloseout(env, ID, digest, COACH);
        }

        const fresh = await getCloseout(env, ID);
        if (fresh) {
          // Nobody both completed and excused, nobody listed twice.
          for (const id of fresh.completed) expect(fresh.excused).not.toContain(id);
          expect(new Set(fresh.completed).size).toBe(fresh.completed.length);
          expect(new Set(fresh.excused).size).toBe(fresh.excused.length);
        }
      }

      // At most one card from the daily job.
      expect(rest.sent.filter((m) => m.content.includes("Close JAN 2027")).length).toBeLessThanOrEqual(1);

      const cycle = (await getCycle(env, ID)) as CycleRecord;
      const co = await getCloseout(env, ID);
      for (const p of people) {
        const now = (await getTrainee(env, p.discordId)) as TraineeRecord;
        const before = startCounts.get(p.discordId) as TraineeRecord;
        const added =
          now.cyclesCompleted - before.cyclesCompleted + (now.cyclesSkipped - before.cyclesSkipped);
        if (cycle.status === "closed" && p.status === "active") {
          // Every active trainee counted exactly once, as the card said.
          expect(added).toBe(1);
          const outcome = co?.counted?.[p.discordId];
          expect(outcome).toBeDefined();
          if (outcome === "completed") expect(now.cyclesCompleted).toBe(before.cyclesCompleted + 1);
          if (outcome === "excused") expect(now.excusedSkips).toBe(before.excusedSkips + 1);
        } else if (cycle.status !== "closed") {
          expect(added).toBe(0);
        } else {
          expect(added).toBeLessThanOrEqual(1);
        }
        expect(now.excusedSkips).toBeLessThanOrEqual(now.cyclesSkipped);
      }
    }
  });
});

describe("graduate buttons on the closed card", () => {
  it("only with graduation on, only for people still training who reached five", async () => {
    env.store.set("config:features.graduation", "true");
    await running(env);
    await postCloseout(env, ID);
    const card = await press(`cyc|co|${ID}|c~0`, ["1001", "1002"]);
    const closed = await pressClose(buttonOf(card.data));
    const buttons = JSON.stringify(closed.edited?.components ?? []);
    expect(buttons).toContain("grad|go|1001");
    expect(buttons).toContain("Graduate Mimi");
    expect(buttons).not.toContain("grad|go|1002");

    // Once graduated, the button goes on the next redraw.
    env.store.set("trainee:rec:1001", JSON.stringify({ ...(await getTrainee(env, "1001")), status: "graduated" }));
    const redraw = await press(`cyc|co|${ID}|c~0`, ["1001"]);
    expect(JSON.stringify(redraw.data.components ?? [])).not.toContain("grad|go|");
  });

  it("no buttons while graduation is off", async () => {
    await running(env);
    await postCloseout(env, ID);
    const card = await press(`cyc|co|${ID}|c~0`, ["1001"]);
    const closed = await pressClose(buttonOf(card.data));
    expect(closed.edited?.components).toEqual([]);
  });
});
