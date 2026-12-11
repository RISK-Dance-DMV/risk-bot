/**
 * Attendance (piece 4): the checklist within 15 minutes of a session's end,
 * who starts ticked, ticks and confirm, the one reminder a day later — and a
 * random-order run checking nobody is counted twice, a tick is never lost to
 * another select, and nothing goes out twice.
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
}));
vi.mock("../src/discord/rest", () => rest);

import {
  applyTicks,
  checklistCard,
  checklistPeople,
  expectedFor,
  recentlyEnded,
  parseTickExtra,
  reminderDue,
  sessionEnd,
} from "../src/cycles/attendance";
import {
  confirmAttendance,
  getAttendance,
  runAttendanceTick,
  setTicks,
} from "../src/cycles/attendanceFlow";
import { closeCycle, getCycle, putCycle, setCurrentCycle, setSchedule } from "../src/cycles/cycleFlow";
import { handleCycleComponent } from "../src/cycles/cycleHandlers";
import type { CycleRecord, CycleSession, SessionAttendance } from "../src/cycles/cycle";
import type { TraineeRecord } from "../src/trainees/roster";
import type { Env } from "../src/env";
import type { Interaction } from "../src/discord/types";

const COACH = "200000000000000002";
const TZ = "America/New_York";

const trainee = (id: string, name: string, status: TraineeRecord["status"] = "active"): TraineeRecord => ({
  discordId: id,
  name,
  startedOn: "2026-01-01",
  cyclesCompleted: 0,
  cyclesSkipped: 0,
  excusedSkips: 0,
  status,
  addedOn: "2026-01-01",
  addedBy: "bot",
});

function makeEnv(extra: Record<string, string> = {}) {
  const store = new Map<string, string>([
    ["config:features.trainee_program", "true"],
    ["config:features.attendance", "true"],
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

async function addTrainees(env: ReturnType<typeof makeEnv>, list: TraineeRecord[]) {
  for (const t of list) env.store.set(`trainee:rec:${t.discordId}`, JSON.stringify(t));
}

const PEOPLE = [
  trainee("1001", "Mimi"),
  trainee("1002", "Tay"),
  trainee("1003", "Jo"),
  trainee("1004", "Sam", "quit"),
];

/** A Saturday session 10:15–12:15 New York time: ends 17:15 UTC in winter. */
const SAT = "2027-01-16";
const endUtc = new Date("2027-01-16T17:15:00Z");
const after = (minutes: number) => new Date(endUtc.getTime() + minutes * 60_000);

async function running(env: Env, sessions: CycleSession[]): Promise<CycleRecord> {
  const cycle: CycleRecord = {
    cycleId: "2027-01-09",
    name: "JAN–MAR 2027",
    startsOn: "2027-01-09",
    endsOn: "2027-03-06",
    status: "active",
    sessions,
  };
  await putCycle(env, cycle);
  await setCurrentCycle(env, cycle.cycleId);
  return cycle;
}

let env: ReturnType<typeof makeEnv>;
beforeEach(async () => {
  env = makeEnv();
  rest.sent.length = 0;
  rest.failPosts = 0;
  await addTrainees(env, PEOPLE);
});

const att = (over: Partial<SessionAttendance> = {}): SessionAttendance => ({
  cycleId: "2027-01-09",
  date: SAT,
  came: [],
  postedAt: endUtc.toISOString(),
  channelId: "c",
  messageId: "m",
  ...over,
});

describe("when the checklist is due", () => {
  it("ends on the crew's clock, not UTC", () => {
    expect(sessionEnd({ date: SAT, start: "10:15", end: "12:15" }, TZ).toISOString()).toBe(
      "2027-01-16T17:15:00.000Z",
    );
    // Summer time moves it an hour — including on the day the clocks change.
    expect(sessionEnd({ date: "2027-07-17", start: "10:15", end: "12:15" }, TZ).toISOString()).toBe(
      "2027-07-17T16:15:00.000Z",
    );
    expect(sessionEnd({ date: "2027-03-14", start: "10:15", end: "12:15" }, TZ).toISOString()).toBe(
      "2027-03-14T16:15:00.000Z",
    );
  });

  it("is due once the session has ended, and not before", () => {
    const s: CycleSession = { date: SAT, start: "10:15", end: "12:15" };
    expect(recentlyEnded([s], after(-1), TZ)).toHaveLength(0);
    expect(recentlyEnded([s], after(0), TZ)).toHaveLength(1);
  });

  /** Switching it on mustn't post checklists for last month's sessions. */
  it("isn't posted for sessions more than two days gone", () => {
    const s: CycleSession = { date: SAT, start: "10:15", end: "12:15" };
    expect(recentlyEnded([s], after(49 * 60), TZ)).toHaveLength(0);
  });

  it("reminds once, a day after posting, only if unconfirmed", () => {
    expect(reminderDue(att(), after(23 * 60))).toBe(false);
    expect(reminderDue(att(), after(24 * 60))).toBe(true);
    expect(reminderDue(att({ confirmedAt: "x" }), after(30 * 60))).toBe(false);
    expect(reminderDue(att({ remindedAt: "x" }), after(30 * 60))).toBe(false);
  });
});

describe("who starts ticked", () => {
  /** Poll names are display names, which rarely match the list — accounts do. */
  it("uses the poll's accounts, and shows voters not on the list by name", () => {
    const s: CycleSession = {
      date: SAT,
      start: "",
      end: "",
      attendees: ["mimi_dances", "Riley"],
      expectedPeople: [{ name: "mimi_dances", id: "1001" }, { name: "Riley", id: "9999" }],
    };
    expect(expectedFor(s, PEOPLE)).toEqual({ ids: ["1001"], unmatched: ["Riley"] });
  });

  it("matches typed names to the trainee list, keeping the misses", () => {
    const s: CycleSession = { date: SAT, start: "", end: "", attendees: ["mimi ", "TAY", "Riley"] };
    expect(expectedFor(s, PEOPLE)).toEqual({ ids: ["1001", "1002"], unmatched: ["Riley"] });
  });

  it("lists active trainees, plus anyone ticked who has since left", () => {
    expect(checklistPeople(PEOPLE, []).map((t) => t.name)).toEqual(["Jo", "Mimi", "Tay"]);
    expect(checklistPeople(PEOPLE, ["1004"]).map((t) => t.name)).toContain("Sam");
  });
});

describe("ticks", () => {
  it("one select's change leaves the others' ticks alone", () => {
    expect(applyTicks(["1", "2", "30"], ["1", "2", "3"], ["2", "3"])).toEqual(["30", "2", "3"]);
  });

  it("reads its custom id back", () => {
    expect(parseTickExtra("2027-01-16~1")).toEqual({ date: "2027-01-16", chunk: 1 });
    expect(parseTickExtra("nonsense")).toBeNull();
  });

  it("splits a long list across selects of 25", () => {
    const many = Array.from({ length: 60 }, (_, i) => trainee(String(5000 + i), `T${String(i).padStart(2, "0")}`));
    const card = checklistCard(
      { cycleId: "c", name: "X", startsOn: "", endsOn: "", status: "active" },
      { date: SAT, start: "10:15", end: "12:15" },
      att({ cycleId: "c" }),
      many,
    );
    const rows = card.components as { components: { custom_id: string; options?: unknown[] }[] }[];
    expect(rows).toHaveLength(4);
    expect(rows[2]?.components[0]?.options).toHaveLength(10);
    expect(rows[3]?.components[0]?.custom_id).toBe(`cyc|att-ok|c|${SAT}`);
  });
});

describe("the 15-minute timer", () => {
  it("posts the checklist once, ticked from the poll, to coaches only", async () => {
    await running(env, [{ date: SAT, start: "10:15", end: "12:15", lead: "Ashna", expectedPeople: [{ name: "a", id: "1001" }, { name: "b", id: "1002" }] }]);
    expect(await runAttendanceTick(env, after(-5))).toMatchObject({ posted: 0 });
    expect(await runAttendanceTick(env, after(10))).toMatchObject({ posted: 1 });
    expect(await runAttendanceTick(env, after(25))).toMatchObject({ posted: 0 });

    expect(rest.sent).toHaveLength(1);
    const card = rest.sent[0];
    expect(card?.where).toBe("#coaches-bot-confirmation");
    expect(card?.allowed_mentions).toEqual({ parse: [] });
    expect(card?.content).toContain("Attendance — Sat 16 Jan, 10:15–12:15");
    expect(card?.content).toContain("**2 of 3** ticked");

    expect(await getAttendance(env, "2027-01-09", SAT)).toMatchObject({ came: ["1001", "1002"], messageId: "m1" });
  });

  it("reminds once after a day, with a link, if nobody confirmed", async () => {
    await running(env, [{ date: SAT, start: "10:15", end: "12:15" }]);
    await runAttendanceTick(env, after(10));
    expect(await runAttendanceTick(env, after(23 * 60))).toMatchObject({ reminded: 0 });
    expect(await runAttendanceTick(env, after(24 * 60 + 15))).toMatchObject({ reminded: 1 });
    expect(await runAttendanceTick(env, after(30 * 60))).toMatchObject({ reminded: 0 });
    expect(rest.sent.at(-1)?.content).toContain("https://discord.com/channels/g/chan-coaches/m1");
  });

  it("doesn't remind once confirmed", async () => {
    await running(env, [{ date: SAT, start: "10:15", end: "12:15" }]);
    await runAttendanceTick(env, after(10));
    await confirmAttendance(env, "2027-01-09", SAT, COACH);
    expect(await runAttendanceTick(env, after(25 * 60))).toMatchObject({ reminded: 0 });
  });

  it("does nothing while switched off", async () => {
    env = makeEnv({ "config:features.attendance": "false" });
    await running(env, [{ date: SAT, start: "10:15", end: "12:15" }]);
    expect(await runAttendanceTick(env, after(10))).toMatchObject({ skipped: "flag_off" });
    expect(rest.sent).toHaveLength(0);
  });
});

describe("the checklist", () => {
  it("saves ticks straight away and confirms", async () => {
    await running(env, [{ date: SAT, start: "10:15", end: "12:15", expectedPeople: [{ name: "a", id: "1001" }] }]);
    await runAttendanceTick(env, after(10));
    const ticked = await setTicks(env, "2027-01-09", SAT, 0, ["1002", "1003"], COACH);
    expect(ticked).toMatchObject({ ok: true });
    if (ticked.ok) expect(ticked.card.content).toContain("**2 of 3** ticked");

    const confirmed = await confirmAttendance(env, "2027-01-09", SAT, COACH);
    if (confirmed.ok) expect(confirmed.card.content).toContain(`Confirmed by <@${COACH}>`);
    expect(await getAttendance(env, "2027-01-09", SAT)).toMatchObject({ came: ["1002", "1003"], confirmedBy: COACH });
  });

  it("is final once the cycle closes, and the card is redrawn as stored", async () => {
    await running(env, [{ date: SAT, start: "10:15", end: "12:15" }]);
    await runAttendanceTick(env, after(10));
    await closeCycle(env, "2027-01-09");
    const refused = await setTicks(env, "2027-01-09", SAT, 0, ["1001"], COACH);
    expect(refused).toMatchObject({ ok: false });
    if (!refused.ok) expect(refused.card?.content).toContain("**0 of 3** ticked");
    expect((await getAttendance(env, "2027-01-09", SAT))?.came).toEqual([]);
  });

  it("survives the schedule being saved again", async () => {
    await running(env, [{ date: SAT, start: "10:15", end: "12:15" }]);
    await runAttendanceTick(env, after(10));
    await setTicks(env, "2027-01-09", SAT, 0, ["1001"], COACH);
    const saved = await setSchedule(env, "2027-01-09", `${SAT} 10:15-12:15 Ashna\n2027-01-23`);
    if (!saved.ok) throw new Error(saved.reason);
    expect((await getAttendance(env, "2027-01-09", SAT))?.came).toEqual(["1001"]);
  });

  it("answers a tick by redrawing the card, for coaches only", async () => {
    await running(env, [{ date: SAT, start: "10:15", end: "12:15" }]);
    await runAttendanceTick(env, after(10));
    const tick = {
      type: 3,
      channel_id: "id-coaches-bot-confirmation",
      member: { user: { id: COACH }, roles: ["12"] },
      data: { custom_id: `cyc|att|2027-01-09|${SAT}~0`, values: ["1003"] },
    } as unknown as Interaction;
    const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;
    const res = await handleCycleComponent(env, tick, ctx, "att", "2027-01-09", `${SAT}~0`);
    const body = (await res.json()) as { type: number; data: { content: string } };
    expect(body.type).toBe(7);
    expect(body.data.content).toContain("**1 of 3** ticked");

    const stranger = { ...tick, member: { user: { id: "999" }, roles: [] } } as unknown as Interaction;
    const denied = (await (await handleCycleComponent(env, stranger, ctx, "att", "2027-01-09", `${SAT}~0`)).json()) as {
      data: { content: string };
    };
    expect(denied.data.content).toContain("coaches");
  });
});

describe("found in review", () => {
  /** The next cycle becomes current once scheduled; this one's last sessions still count. */
  it("posts and reminds for a cycle that's no longer current", async () => {
    await running(env, [{ date: SAT, start: "10:15", end: "12:15" }]);
    await putCycle(env, {
      cycleId: "2027-03-13",
      name: "MAR–APR 2027",
      startsOn: "2027-03-13",
      endsOn: "2027-04-24",
      status: "active",
      sessions: [{ date: "2027-03-13", start: "10:15", end: "12:15" }],
    });
    await setCurrentCycle(env, "2027-03-13");
    expect(await runAttendanceTick(env, after(10))).toMatchObject({ posted: 1 });
    expect(await runAttendanceTick(env, after(24 * 60 + 15))).toMatchObject({ reminded: 1 });
  });

  it("the poll's accounts survive the coach editing times in the form", async () => {
    await running(env, []);
    const cycle = (await getCycle(env, "2027-01-09")) as CycleRecord;
    await putCycle(env, {
      ...cycle,
      pollResults: [{ date: SAT, names: ["mimi_dances", "tay.t"], ids: ["1001", "1002"] }],
    });
    // As the [Confirm] form would send it back, times changed, one name removed.
    const saved = await setSchedule(env, "2027-01-09", `${SAT} 11:00-13:00 | mimi_dances, Riley`);
    if (!saved.ok) throw new Error(saved.reason);
    expect(saved.cycle.sessions?.[0]?.expectedPeople).toEqual([
      { name: "mimi_dances", id: "1001" },
      { name: "Riley" },
    ]);
    expect(expectedFor(saved.cycle.sessions?.[0] as CycleSession, PEOPLE)).toEqual({
      ids: ["1001"],
      unmatched: ["Riley"],
    });
  });

  it("a failed post gives the checklist back for the next run, without stopping the rest", async () => {
    await running(env, [
      { date: SAT, start: "10:15", end: "12:15" },
      { date: "2027-01-17", start: "08:00", end: "09:00" },
    ]);
    rest.failPosts = 1;
    const first = await runAttendanceTick(env, new Date("2027-01-17T15:00:00Z"));
    expect(first).toMatchObject({ posted: 1, failed: 1 });
    expect(await getAttendance(env, "2027-01-09", SAT)).toBeNull();
    const second = await runAttendanceTick(env, new Date("2027-01-17T15:15:00Z"));
    expect(second).toMatchObject({ posted: 1, failed: 0 });
    expect(rest.sent).toHaveLength(2);
  });

  it("a checklist and another's reminder in the same run both go, once", async () => {
    await running(env, [
      { date: SAT, start: "10:15", end: "12:15" },
      { date: "2027-01-17", start: "10:15", end: "12:15" },
    ]);
    await runAttendanceTick(env, after(10));
    const both = await runAttendanceTick(env, after(24 * 60 + 10));
    expect(both).toMatchObject({ posted: 1, reminded: 1 });
    expect(await runAttendanceTick(env, after(24 * 60 + 25))).toMatchObject({ posted: 0, reminded: 0 });
  });

  /** "Aaron" joins after the card went out: the tick applies to who the select showed. */
  it("applies a tick to the people the coach saw, not today's list", async () => {
    await running(env, [{ date: SAT, start: "10:15", end: "12:15" }]);
    await runAttendanceTick(env, after(10));
    await addTrainees(env, [trainee("1000", "Aaron")]);
    await setTicks(env, "2027-01-09", SAT, 0, ["1003"], COACH, ["1001", "1002", "1003"]);
    expect((await getAttendance(env, "2027-01-09", SAT))?.came).toEqual(["1003"]);
  });

  it("a tick before the checklist's record is readable says to try again", async () => {
    await running(env, [{ date: SAT, start: "10:15", end: "12:15" }]);
    const refused = await setTicks(env, "2027-01-09", SAT, 0, ["1001"], COACH);
    expect(refused).toMatchObject({ ok: false, reason: expect.stringContaining("Try again in a minute") });
  });
});

// ------------------------------------------------------------ random order

function rng(seed: number) {
  let x = seed || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return ((x >>> 0) % 1_000_000) / 1_000_000;
  };
}

describe("random sequences through attendance", () => {
  const seeds = Number(process.env.FUZZ_SEEDS ?? 100);

  it(`holds every invariant across ${seeds} random runs`, async () => {
    for (let seed = 1; seed <= seeds; seed++) {
      env = makeEnv();
      rest.sent.length = 0;
      const rand = rng(seed);
      const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)] as T;
      const people = Array.from({ length: 1 + Math.floor(rand() * 40) }, (_, i) =>
        trainee(String(7000 + i), `P${String(i).padStart(2, "0")}`, rand() < 0.1 ? "quit" : "active"),
      );
      await addTrainees(env, people);
      const dates = ["2027-01-16", "2027-01-23", "2027-01-30"];
      await running(
        env,
        dates.map((date) => ({
          date,
          start: "10:15",
          end: "12:15",
          expectedPeople: people.filter(() => rand() < 0.5).map((p) => ({ name: p.name, id: p.discordId })),
        })),
      );

      let now = new Date("2027-01-16T12:00:00Z");
      const postedFor = new Map<string, number>();
      const remindedFor = new Map<string, number>();

      for (let step = 0; step < 60; step++) {
        const action = pick(["tick", "tick", "confirm", "time", "time", "time", "fail"]);
        const cycle = (await getCycle(env, "2027-01-09")) as CycleRecord;
        const session = pick(cycle.sessions ?? []);
        const a = await getAttendance(env, "2027-01-09", session.date);

        if (action === "fail") {
          rest.failPosts = 1;
        } else if (action === "time") {
          now = new Date(now.getTime() + Math.floor(rand() * 20) * 60 * 60_000 + 15 * 60_000);
          const before = rest.sent.length;
          await runAttendanceTick(env, now);
          for (const m of rest.sent.slice(before)) {
            const date = dates.find((d) => m.content.includes(`Sat ${Number(d.slice(8))} Jan`)) ?? "?";
            const map = m.content.startsWith("📋") ? postedFor : remindedFor;
            map.set(date, (map.get(date) ?? 0) + 1);
          }
        } else if (a && action === "tick") {
          const shownPeople = checklistPeople(people, a.came);
          const chunk = Math.floor(rand() * Math.ceil(shownPeople.length / 25));
          const shown = shownPeople.slice(chunk * 25, chunk * 25 + 25).map((p) => p.discordId);
          const ticked = shown.filter(() => rand() < 0.5);
          const othersBefore = a.came.filter((id) => !shown.includes(id));
          await setTicks(env, "2027-01-09", session.date, chunk, ticked, COACH, shown, now);
          const after = await getAttendance(env, "2027-01-09", session.date);
          // Ticks in other selects are never lost.
          for (const id of othersBefore) expect(after?.came).toContain(id);
        } else if (a && action === "confirm") {
          await confirmAttendance(env, "2027-01-09", session.date, COACH, now);
        }

        for (const d of dates) {
          const came = (await getAttendance(env, "2027-01-09", d))?.came ?? [];
          // Nobody counted twice, and only real trainees.
          expect(new Set(came).size).toBe(came.length);
          for (const id of came) expect(people.some((p) => p.discordId === id)).toBe(true);
        }
      }
      // One checklist and at most one reminder per session.
      for (const n of postedFor.values()) expect(n).toBe(1);
      for (const n of remindedFor.values()) expect(n).toBe(1);
    }
  });
});
