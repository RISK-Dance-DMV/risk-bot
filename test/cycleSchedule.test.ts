/**
 * Schedule and reminders (piece 3): the schedule announcement a coach reads
 * before it goes out, refused if it changed; the places thread; reminders in
 * #club-announcements with @Club; `/cycle place`; and the two old problems —
 * `/cycle schedule` reopening a closed cycle, `/cycle close` guessing — plus a
 * random-order run checking nothing reaches trainees unread or twice.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rest = vi.hoisted(() => {
  class DiscordError extends Error {
    constructor(readonly status: number, readonly body: string) {
      super(`Discord ${status}: ${body}`);
    }
  }
  return {
    DiscordError,
    /** Everything posted anywhere, with where. */
    sent: [] as { where: string; content: string; allowed_mentions?: unknown; components?: unknown }[],
    failThread: false,
    postToChannelByName: vi.fn(async (_e: unknown, _g: string, name: string, p: { content: string }) => {
      rest.sent.push({ where: `#${name}`, ...p });
      return { id: `m${rest.sent.length}`, channelId: `id-${name}` };
    }),
    postMessage: vi.fn(async (_e: unknown, channelId: string, p: { content: string }) => {
      rest.sent.push({ where: channelId, ...p });
      return { id: `m${rest.sent.length}` };
    }),
    createThreadOnMessage: vi.fn(async (_e: unknown, _c: string, messageId: string) => {
      if (rest.failThread) throw new DiscordError(403, "Missing Access");
      return `thread-${messageId}`;
    }),
    resolveChannelId: vi.fn(async (_e: unknown, _g: string, name: string) => `id-${name}`),
    replies: [] as { content: string; components?: unknown }[],
    edited: [] as { messageId: string; components?: unknown }[],
    editMessage: vi.fn(async (_e: unknown, _c: string, messageId: string, p: { components?: unknown }) => {
      rest.edited.push({ messageId, ...p });
    }),
    editOriginalResponse: vi.fn(async (_e: unknown, _a: string, _t: string, p: { content: string }) => {
      rest.replies.push(p);
    }),
    expirePoll: vi.fn(async () => undefined),
    getMessage: vi.fn(),
    pollAnswerVoters: vi.fn(async () => []),
  };
});
vi.mock("../src/discord/rest", () => rest);

import {
  closeCycle,
  getCycle,
  listOpenCycles,
  markBooked,
  notePlace,
  postSchedule,
  putCycle,
  runSessionReminders,
  scheduleAnnouncement,
  scheduleReviewCard,
  setCurrentCycle,
  setNextPlan,
  setSchedule,
  upcomingSessions,
} from "../src/cycles/cycleFlow";
import {
  handleCycleCommand,
  handleCycleComponent,
  routeCycleInteraction,
} from "../src/cycles/cycleHandlers";
import { validateBooking } from "../src/cycles/booking";
import { scheduleAnnouncementText, textDigest } from "../src/cycles/announce";
import type { CycleRecord } from "../src/cycles/cycle";
import type { Env } from "../src/env";
import type { Interaction } from "../src/discord/types";

const COACH = "200000000000000002";
const CLUB = "11";
const PLACES = "1460102100263375010";

function makeEnv(extra: Record<string, string> = {}) {
  const store = new Map<string, string>([
    ["config:features.trainee_program", "true"],
    ["config:role.clubs", CLUB],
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
    CH_SESSION_PLACES_ID: PLACES,
  };
  return env as unknown as Env & { store: Map<string, string> };
}

const iso = (plusDays: number) =>
  new Date(Date.now() + plusDays * 86_400_000).toISOString().slice(0, 10);

/** A running cycle with three sessions, a week apart from next week. */
async function running(env: Env, over: Partial<CycleRecord> = {}): Promise<CycleRecord> {
  const cycle: CycleRecord = {
    cycleId: iso(5),
    name: "JAN–MAR 2027",
    startsOn: iso(5),
    endsOn: iso(60),
    status: "active",
    focus: "Groove",
    sessions: [
      { date: iso(7), start: "10:15", end: "12:15", lead: "Ashna" },
      { date: iso(14), start: "10:15", end: "12:15", lead: "Alina" },
      { date: iso(21), start: "11:00", end: "13:00" },
    ],
    ...over,
  };
  await putCycle(env, cycle);
  await setCurrentCycle(env, cycle.cycleId);
  return cycle;
}

const place = { venue: "Georgetown", room: "ICC 105", venueType: "free (no booking)", cost: "" };

let env: ReturnType<typeof makeEnv>;
beforeEach(() => {
  env = makeEnv();
  rest.sent.length = 0;
  rest.replies.length = 0;
  rest.edited.length = 0;
  rest.failThread = false;
});

describe("the schedule announcement", () => {
  it("lists every session with its place or 'to be confirmed', and pings @Club", async () => {
    const cycle = await running(env);
    await markBooked(env, cycle.cycleId, iso(7), COACH, { ...place, venueType: "studio", venue: "DL", room: "Studio 2", cost: "100" });
    const { text } = await scheduleAnnouncement(env, (await getCycle(env, cycle.cycleId)) as CycleRecord);
    expect(text).toContain("📅 **JAN–MAR 2027 schedule** <@&11>");
    expect(text).toContain("Focus: **Groove**");
    expect(text).toMatch(/· 10:15–12:15 · led by Ashna · DL Studio 2/);
    expect(text).toMatch(/led by Alina · _place to be confirmed_/);
    expect(text).toContain(`<#${PLACES}>`);
  });

  it("says 'updated' once a version has gone out", () => {
    const base: CycleRecord = { cycleId: "x", name: "JAN–MAR 2027", startsOn: "", endsOn: "", status: "active" };
    expect(scheduleAnnouncementText({ ...base, schedulePostedAt: "t" }, CLUB, null)).toContain(
      "**JAN–MAR 2027 — updated schedule**",
    );
  });

  /** The review card shows the message to coaches without pinging anyone. */
  it("is shown to coaches first, pinging nobody", async () => {
    const cycle = await running(env);
    const card = await scheduleReviewCard(env, cycle);
    expect(card.allowed_mentions).toEqual({ parse: [] });
    expect(card.content).toContain("exactly what trainees will see");
    const { digest } = await scheduleAnnouncement(env, cycle);
    expect(JSON.stringify(card.components)).toContain(`cyc|post-schedule|${cycle.cycleId}|${digest}`);
  });

  it("goes out as read, with @Club, and starts the places thread", async () => {
    const cycle = await running(env);
    await markBooked(env, cycle.cycleId, iso(7), COACH, place);
    const fresh = (await getCycle(env, cycle.cycleId)) as CycleRecord;
    const { digest, text } = await scheduleAnnouncement(env, fresh);

    const posted = await postSchedule(env, cycle.cycleId, digest);
    expect(posted).toMatchObject({ ok: true });

    const announced = rest.sent.find((m) => m.where === "#club-announcements");
    expect(announced?.content).toBe(text);
    expect(announced?.allowed_mentions).toEqual({ parse: [], roles: [CLUB] });

    // The thread hangs off a starter message in the linked channel, and gets
    // the places already known.
    expect(rest.sent.some((m) => m.where === PLACES && m.content.includes("JAN–MAR 2027 — sessions"))).toBe(true);
    const saved = (await getCycle(env, cycle.cycleId)) as CycleRecord;
    expect(saved.placesThreadId).toMatch(/^thread-/);
    expect(saved.schedulePostedAt).toBeTruthy();
    expect(rest.sent.filter((m) => m.where === saved.placesThreadId)[0]?.content).toContain("Georgetown ICC 105");
  });

  it("is refused if the schedule changed since it was read", async () => {
    const cycle = await running(env);
    const { digest } = await scheduleAnnouncement(env, cycle);
    await markBooked(env, cycle.cycleId, iso(14), COACH, place);

    const posted = await postSchedule(env, cycle.cycleId, digest);
    expect(posted).toMatchObject({ ok: false });
    expect(rest.sent.some((m) => m.where === "#club-announcements")).toBe(false);
  });

  it("can't go out twice from the same review", async () => {
    const cycle = await running(env);
    const { digest } = await scheduleAnnouncement(env, cycle);
    expect(await postSchedule(env, cycle.cycleId, digest)).toMatchObject({ ok: true });
    expect(await postSchedule(env, cycle.cycleId, digest)).toMatchObject({ ok: false });
    expect(rest.sent.filter((m) => m.where === "#club-announcements")).toHaveLength(1);
  });

  it("pings nobody in quiet mode", async () => {
    env = makeEnv({ "config:features.quiet_pings": "true" });
    const cycle = await running(env);
    const { digest } = await scheduleAnnouncement(env, cycle);
    await postSchedule(env, cycle.cycleId, digest);
    expect(rest.sent.find((m) => m.where === "#club-announcements")?.allowed_mentions).toEqual({ parse: [] });
  });

  it("still goes out when the thread can't be started, and says so", async () => {
    const cycle = await running(env);
    rest.failThread = true;
    const { digest } = await scheduleAnnouncement(env, cycle);
    const posted = await postSchedule(env, cycle.cycleId, digest);
    expect(posted).toMatchObject({ ok: true });
    if (posted.ok) expect(posted.threadNote).toContain("couldn't start the places thread");
    expect(rest.sent.some((m) => m.where === "#club-announcements")).toBe(true);
  });
});

describe("places", () => {
  it("takes a place with no booking, and that settles the session", () => {
    expect(validateBooking(place)).toMatchObject({ ok: true, booking: { venueType: "free", cost: 0 } });
  });

  it("adds a line to the thread when a place is set, saying what it was", async () => {
    const cycle = await running(env, { placesThreadId: "t1" });
    await markBooked(env, cycle.cycleId, iso(7), COACH, { ...place, venue: "DL", room: "Studio 2", venueType: "studio" });
    let fresh = (await getCycle(env, cycle.cycleId)) as CycleRecord;
    expect(await notePlace(env, fresh, iso(7))).toBeNull();

    await markBooked(env, cycle.cycleId, iso(7), COACH, place);
    fresh = (await getCycle(env, cycle.cycleId)) as CycleRecord;
    await notePlace(env, fresh, iso(7), "DL Studio 2");
    const lines = rest.sent.filter((m) => m.where === "t1").map((m) => m.content);
    expect(lines[0]).toContain("DL Studio 2");
    expect(lines[1]).toContain("Georgetown ICC 105 _(was DL Studio 2)_");
  });

  it("writes nothing before the schedule has gone out", async () => {
    const cycle = await running(env);
    expect(await notePlace(env, cycle, iso(7))).toBeNull();
    expect(rest.sent).toHaveLength(0);
  });

  it("offers every session still to come, not only the next 30 days", async () => {
    const cycle = await running(env, {
      sessions: [
        { date: iso(-3), start: "10:15", end: "12:15" },
        { date: iso(45), start: "10:15", end: "12:15" },
      ],
    });
    expect(upcomingSessions(cycle).map((s) => s.date)).toEqual([iso(45)]);
  });
});

describe("session reminders", () => {
  it("go to #club-announcements; the two-day one pings @Club, the video one doesn't", async () => {
    await running(env, {
      sessions: [
        { date: iso(2), start: "10:15", end: "12:15", lead: "Ashna" },
        { date: iso(1), start: "10:15", end: "12:15", lead: "Alina" },
      ],
    });
    expect(await runSessionReminders(env)).toMatchObject({ sessionReminders: 1, videoReminders: 1 });
    const [two, one] = rest.sent;
    expect(two?.where).toBe("#club-announcements");
    expect(two?.content).toContain("<@&11>");
    expect(two?.content).toContain("place to be confirmed");
    expect(two?.allowed_mentions).toEqual({ parse: [], roles: [CLUB] });
    expect(one?.content).toContain("Send your videos to **Alina**");
    expect(one?.allowed_mentions).toEqual({ parse: [] });

    // Once each.
    expect(await runSessionReminders(env)).toMatchObject({ sessionReminders: 0, videoReminders: 0 });
  });

  /** A place set while the job ran mustn't be undone by the reminder stamp. */
  it("keeps a place set between reading and stamping", async () => {
    const cycle = await running(env, { sessions: [{ date: iso(2), start: "10:15", end: "12:15" }] });
    rest.postToChannelByName.mockImplementationOnce(async (_e, _g, name, p) => {
      await markBooked(env, cycle.cycleId, iso(2), COACH, place);
      rest.sent.push({ where: `#${name}`, ...p });
      return { id: "m", channelId: "c" };
    });
    await runSessionReminders(env);
    const saved = (await getCycle(env, cycle.cycleId)) as CycleRecord;
    expect(saved.sessions?.[0]?.booking?.venue).toBe("Georgetown");
    expect(saved.sessions?.[0]?.remindedSessionAt).toBeTruthy();
  });
});

describe("the two old problems", () => {
  it("a closed cycle's schedule can't be changed", async () => {
    const cycle = await running(env);
    await closeCycle(env, cycle.cycleId);
    const edit = await setSchedule(env, cycle.cycleId, `${iso(30)}`);
    expect(edit).toMatchObject({ ok: false });
    expect((await getCycle(env, cycle.cycleId))?.status).toBe("closed");
  });

  it("scheduling with only a closed cycle on record makes a new one", async () => {
    const cycle = await running(env, { endsOn: iso(3) });
    await closeCycle(env, cycle.cycleId);
    await setNextPlan(env, COACH, iso(20), iso(80));
    const made = await setSchedule(env, null, `${iso(21)}\n${iso(28)}`);
    expect(made).toMatchObject({ ok: true, cycle: { status: "active", cycleId: iso(21) } });
    expect((await getCycle(env, cycle.cycleId))?.status).toBe("closed");
    // The next cycle's dates were used up by it.
    expect(env.store.has("cycle:next")).toBe(false);
  });

  it("lists every open cycle, oldest first", async () => {
    await running(env);
    await putCycle(env, { cycleId: iso(90), name: "APR–MAY 2027", startsOn: iso(90), endsOn: iso(150), status: "draft" });
    expect((await listOpenCycles(env)).map((c) => c.status)).toEqual(["active", "draft"]);
  });
});

describe("found in review", () => {
  it("re-saving the schedule keeps places and which reminders went out", async () => {
    const cycle = await running(env, {
      sessions: [
        { date: iso(7), start: "10:15", end: "12:15", remindedSessionAt: "t1" },
        { date: iso(14), start: "10:15", end: "12:15" },
      ],
    });
    await markBooked(env, cycle.cycleId, iso(7), COACH, place);
    const saved = await setSchedule(env, cycle.cycleId, `${iso(7)} 11:00-13:00 Ashna\n${iso(21)}`);
    if (!saved.ok) throw new Error(saved.reason);
    const kept = saved.cycle.sessions?.find((s) => s.date === iso(7));
    expect(kept).toMatchObject({ start: "11:00", lead: "Ashna", remindedSessionAt: "t1" });
    expect(kept?.booking?.venue).toBe("Georgetown");
    expect(saved.cycle.sessions?.map((s) => s.date)).toEqual([iso(7), iso(21)]);
  });

  it("a place set after posting doesn't undo the post", async () => {
    const cycle = await running(env);
    const { digest } = await scheduleAnnouncement(env, cycle);
    await postSchedule(env, cycle.cycleId, digest);
    await markBooked(env, cycle.cycleId, iso(7), COACH, place);
    const saved = (await getCycle(env, cycle.cycleId)) as CycleRecord;
    expect(saved.schedulePostedDigest).toBe(digest);
    expect(saved.placesThreadId).toBeTruthy();
  });

  it("re-saving an unchanged schedule after posting says there's nothing to post", async () => {
    const cycle = await running(env);
    const { digest } = await scheduleAnnouncement(env, cycle);
    await postSchedule(env, cycle.cycleId, digest);
    const fresh = (await getCycle(env, cycle.cycleId)) as CycleRecord;
    const card = await scheduleReviewCard(env, fresh);
    expect(card.content).toContain("nothing to post");
    expect(card.components).toBeUndefined();
    // And an older card for the same content is refused as already out, not "changed".
    const again = await postSchedule(env, cycle.cycleId, digest);
    expect(again).toMatchObject({ ok: false, reason: expect.stringContaining("already gone out") });
  });

  it("a double-click posts once", async () => {
    const cycle = await running(env);
    const { digest } = await scheduleAnnouncement(env, cycle);
    // The second click reads the record from before the first one's write.
    const stale = JSON.stringify(cycle);
    await postSchedule(env, cycle.cycleId, digest);
    env.store.set(`cycle:rec:${cycle.cycleId}`, stale);
    expect(await postSchedule(env, cycle.cycleId, digest)).toMatchObject({ ok: false });
    expect(rest.sent.filter((m) => m.where === "#club-announcements")).toHaveLength(1);
  });

  it("a place can't be set on a closed cycle", async () => {
    const cycle = await running(env);
    await closeCycle(env, cycle.cycleId);
    expect(await markBooked(env, cycle.cycleId, iso(7), COACH, place)).toMatchObject({ ok: false });
  });

  it("saving the same place again adds nothing to the thread", async () => {
    const cycle = await running(env, { placesThreadId: "t1" });
    const set = await markBooked(env, cycle.cycleId, iso(7), COACH, place);
    if (!set.ok) throw new Error(set.reason);
    expect(await notePlace(env, set.cycle, iso(7), "Georgetown ICC 105")).toBeNull();
    expect(rest.sent).toHaveLength(0);
  });
});

// --------------------------------------------------------------- handlers

function command(sub: string, options: { name: string; value: string }[] = []): Interaction {
  return {
    id: "i",
    application_id: "app",
    token: "tok",
    type: 2,
    channel_id: "id-coaches-bot-confirmation",
    member: { user: { id: COACH }, roles: ["12"] },
    data: { name: "cycle", options: [{ name: sub, type: 1, options }] },
  } as unknown as Interaction;
}

function component(customId: string, values?: string[]): Interaction {
  return {
    id: "i",
    application_id: "app",
    token: "tok",
    type: 3,
    channel_id: "id-coaches-bot-confirmation",
    member: { user: { id: COACH }, roles: ["12"] },
    data: { custom_id: customId, ...(values ? { values } : {}) },
  } as unknown as Interaction;
}

async function run(response: Promise<Response>, waits: Promise<unknown>[]) {
  const res = await response;
  await Promise.all(waits);
  return res.json() as Promise<{ type: number; data?: { custom_id?: string; components?: unknown } }>;
}

describe("/cycle handlers", () => {
  const ctx = () => {
    const waits: Promise<unknown>[] = [];
    return { waits, ctx: { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as unknown as ExecutionContext };
  };

  it("/cycle close asks which, when more than one is open", async () => {
    await running(env);
    await putCycle(env, { cycleId: iso(90), name: "APR–MAY 2027", startsOn: iso(90), endsOn: iso(150), status: "draft" });
    const c = ctx();
    await run(handleCycleCommand(env, command("close"), c.ctx), c.waits);
    expect(rest.replies[0]?.content).toContain("Which one should I close?");
    expect(JSON.stringify(rest.replies[0]?.components)).toContain(`cyc|close|${iso(90)}`);
    expect((await listOpenCycles(env))).toHaveLength(2);

    const d = ctx();
    await run(handleCycleComponent(env, component(`cyc|close|${iso(90)}`), d.ctx, "close", iso(90)), d.waits);
    expect((await getCycle(env, iso(90)))?.status).toBe("closed");
    expect((await getCycle(env, iso(5)))?.status).toBe("active");
  });

  it("/cycle close with one open closes it", async () => {
    await running(env);
    const c = ctx();
    await run(handleCycleCommand(env, command("close"), c.ctx), c.waits);
    expect(rest.replies[0]?.content).toContain("closed");
    expect((await getCycle(env, iso(5)))?.status).toBe("closed");
  });

  it("/cycle schedule never opens a closed cycle", async () => {
    const cycle = await running(env);
    await closeCycle(env, cycle.cycleId);
    const c = ctx();
    const body = await run(handleCycleCommand(env, command("schedule"), c.ctx), c.waits);
    expect(body.data?.custom_id).toBe("cyc|manual-save|new");
  });

  it("/cycle place lists sessions still to come with their places", async () => {
    const cycle = await running(env);
    await markBooked(env, cycle.cycleId, iso(14), COACH, place);
    const c = ctx();
    await run(handleCycleCommand(env, command("place"), c.ctx), c.waits);
    const menu = JSON.stringify(rest.replies[0]?.components);
    expect(menu).toContain(`cyc|book|${cycle.cycleId}`);
    expect(menu).toContain("Georgetown ICC 105");
    expect(menu).toContain("No place yet");
  });

  it("the place form starts from the session's own place when changing it", async () => {
    const cycle = await running(env);
    await markBooked(env, cycle.cycleId, iso(14), COACH, place);
    const c = ctx();
    const body = await run(
      handleCycleComponent(env, component(`cyc|book|${cycle.cycleId}`, [iso(14)]), c.ctx, "book", cycle.cycleId),
      c.waits,
    );
    expect(JSON.stringify(body.data?.components)).toContain("Georgetown");
  });

  /** The blocker: the form's session date was dropped on the way in. */
  it("a place form submitted through the worker's routing saves the place", async () => {
    const cycle = await running(env);
    const c = ctx();
    const submit = {
      ...component(`cyc|book-save|${cycle.cycleId}|${iso(14)}`),
      type: 5,
      data: {
        custom_id: `cyc|book-save|${cycle.cycleId}|${iso(14)}`,
        components: [
          { type: 1, components: [{ type: 4, custom_id: "venue", value: "Georgetown" }] },
          { type: 1, components: [{ type: 4, custom_id: "room", value: "ICC 105" }] },
          { type: 1, components: [{ type: 4, custom_id: "venue_type", value: "free (no booking)" }] },
          { type: 1, components: [{ type: 4, custom_id: "cost", value: "" }] },
        ],
      },
    } as unknown as Interaction;
    const routed = routeCycleInteraction(env, submit, c.ctx);
    expect(routed).not.toBeNull();
    await run(routed as Promise<Response>, c.waits);
    expect(rest.replies[0]?.content).toContain("Georgetown ICC 105");
    const saved = (await getCycle(env, cycle.cycleId)) as CycleRecord;
    expect(saved.sessions?.find((s) => s.date === iso(14))?.booking?.venueType).toBe("free");
  });

  it("posting takes the button off the review card", async () => {
    const cycle = await running(env);
    const { digest } = await scheduleAnnouncement(env, cycle);
    const c = ctx();
    const click = {
      ...component(`cyc|post-schedule|${cycle.cycleId}|${digest}`),
      message: { id: "card1", content: "review" },
    } as unknown as Interaction;
    await run(routeCycleInteraction(env, click, c.ctx) as Promise<Response>, c.waits);
    expect(rest.replies[0]?.content).toContain("Posted the **JAN–MAR 2027** schedule");
    expect(rest.edited[0]).toMatchObject({ messageId: "card1", components: [] });
  });

  it("saving a schedule shows coaches the announcement, and posts nothing to trainees", async () => {
    await running(env);
    const c = ctx();
    const modal = {
      ...component(`cyc|manual-save|${iso(5)}`),
      type: 5,
      data: {
        custom_id: `cyc|manual-save|${iso(5)}`,
        components: [
          { type: 1, components: [{ type: 4, custom_id: "sessions", value: `${iso(7)} 10:15-12:15 Ashna` }] },
          { type: 1, components: [{ type: 4, custom_id: "starts", value: "" }] },
          { type: 1, components: [{ type: 4, custom_id: "ends", value: "" }] },
        ],
      },
    } as unknown as Interaction;
    await run(handleCycleComponent(env, modal, c.ctx, "manual-save", iso(5)), c.waits);
    expect(rest.sent.some((m) => m.where === "#club-announcements")).toBe(false);
    const review = rest.sent.find((m) => m.where === "#coaches-bot-confirmation");
    expect(review?.content).toContain("exactly what trainees will see");
    expect(review?.allowed_mentions).toEqual({ parse: [] });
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

describe("random sequences through schedule and places", () => {
  const seeds = Number(process.env.FUZZ_SEEDS ?? 100);

  it(`holds every invariant across ${seeds} random runs`, async () => {
    for (let seed = 1; seed <= seeds; seed++) {
      env = makeEnv();
      rest.sent.length = 0;
      const rand = rng(seed);
      const pick = <T>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)] as T;
      const cycle = await running(env);
      /** Digests coaches have been shown, as review cards would carry them. */
      const shown: string[] = [];
      const announced: string[] = [];

      for (let step = 0; step < 40; step++) {
        const action = pick(["review", "post", "post-stale", "place", "schedule", "close"]);
        const fresh = (await getCycle(env, cycle.cycleId)) as CycleRecord;

        if (action === "review") {
          shown.push((await scheduleAnnouncement(env, fresh)).digest);
        } else if (action === "post" || action === "post-stale") {
          const digest = action === "post" ? shown.at(-1) : pick(shown);
          if (!digest) continue;
          const before = rest.sent.filter((m) => m.where === "#club-announcements").length;
          const result = await postSchedule(env, cycle.cycleId, digest);
          const after = rest.sent.filter((m) => m.where === "#club-announcements");
          if (result.ok) {
            // What went out is exactly a message a coach was shown.
            const text = after.at(-1)?.content as string;
            // The digest is of the content; the heading says "updated" after
            // the first post.
            expect(textDigest(text.replace(" — updated schedule**", " schedule**"))).toBe(digest);
            // Never the version that's already out. (A schedule changed and
            // changed back can rightly go out again later.)
            expect(text).not.toBe(announced.at(-1));
            announced.push(text);
          } else {
            expect(after).toHaveLength(before);
          }
        } else if (action === "place") {
          const session = pick(fresh.sessions ?? []);
          if (!session) continue;
          const result = await markBooked(env, cycle.cycleId, session.date, COACH, {
            ...place,
            venue: pick(["Georgetown", "DL", "Park"]),
          });
          if (result.ok) await notePlace(env, result.cycle, session.date);
        } else if (action === "schedule") {
          const days = [7, 14, 21, 28].filter(() => rand() < 0.7);
          await setSchedule(env, cycle.cycleId, (days.length ? days : [7]).map((d) => iso(d)).join("\n"));
        } else if (fresh.status !== "closed" && rand() < 0.2) {
          await closeCycle(env, cycle.cycleId);
        }

        const now = (await getCycle(env, cycle.cycleId)) as CycleRecord;
        // Thread lines only ever go to the cycle's own thread, and only once it exists.
        const threadLines = rest.sent.filter((m) => m.where.startsWith("thread-"));
        if (!now.placesThreadId) expect(threadLines).toHaveLength(0);
        else for (const m of threadLines) expect(m.where).toBe(now.placesThreadId);
        // Nothing posted to coaches or trainees pings anyone but @Club.
        for (const m of rest.sent) {
          const allowed = m.allowed_mentions as { parse?: string[]; roles?: string[] } | undefined;
          expect(allowed?.parse ?? []).toEqual([]);
          if (allowed?.roles) expect(m.where).toBe("#club-announcements");
        }
        if (fresh.status === "closed") expect(now.status).toBe("closed");
      }
    }
  });
});
