/**
 * Auditions tied to cycles (piece 6): a proposal is filed under the cycle
 * running when it's made, the window is a guide (flagged, never refused), and
 * the close-out card lists who passed and what's still going.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const discord = vi.hoisted(() => {
  const posts: { channel: string; payload: { content?: string; embeds?: { description?: string }[] } }[] = [];
  let n = 0;
  return {
    posts,
    sendDirectMessage: async () => true,
    postToChannelByName: async (_e: unknown, _g: string, channel: string, payload: { content?: string }) => {
      posts.push({ channel, payload });
      return { id: `msg${++n}`, channelId: "chan" };
    },
    postMessage: async (_e: unknown, channel: string, payload: { content?: string }) => {
      posts.push({ channel, payload });
      return { id: `msg${++n}` };
    },
    editMessage: async () => {},
    archiveThread: async () => {},
    createThreadOnMessage: async () => `thread${++n}`,
    resolveChannelId: async (_e: unknown, _g: string, name: string) => `id-${name}`,
    addRole: async () => {},
    removeRole: async () => {},
    memberRoles: async () => [],
    expirePoll: async () => {},
    getMessage: async () => ({ id: "x" }),
    pollAnswerVoters: async () => [],
    botPollsSince: async () => [],
    editOriginalResponse: async () => {},
    followUp: async () => {},
    listGuildMembers: async () => [],
    DiscordError: class extends Error {},
  };
});
vi.mock("../src/discord/rest", () => discord);

import { auditionLines, closeoutCard, summarizeAttendance } from "../src/cycles/closeout";
import { postCloseout } from "../src/cycles/closeoutFlow";
import { putCycle, setCurrentCycle } from "../src/cycles/cycleFlow";
import type { CycleRecord } from "../src/cycles/cycle";
import type { AuditionRecord } from "../src/trainees/audition";
import { renderProposalCard, renderReviewCard } from "../src/trainees/auditionCard";
import { runningCycle } from "../src/cycles/cycle";
import { auditionsForCycle, proposeAudition } from "../src/trainees/auditionFlow";
import type { Env } from "../src/env";
import { DEFAULT_TIME_ZONE } from "../src/config/settings";

const ID = "2027-01-09";

function makeEnv() {
  const store = new Map<string, string>([
    ["config:features.auditions", "true"],
    ["config:features.trainee_program", "true"],
    ["config:features.cycle_closeout", "true"],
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
    GUILD_COMMUNITY_ID: "gc",
    CH_TRAINEE_BOT: "trainee-bot",
    CH_COACHES_CONFIRMATION: "coaches-bot-confirmation",
    CH_AUDITION_REVIEW: "audition-review",
    CH_CLUB_ANNOUNCEMENTS: "club-announcements",
  };
  return env as unknown as Env & { store: Map<string, string> };
}

/** A running cycle ending `daysAhead` from today, so today's place in the window is known. */
async function running(env: Env, daysAhead: number): Promise<CycleRecord> {
  // On the crew's clock, as the bot counts it: a UTC date is already tomorrow
  // every evening in New York, and this test failed whenever it ran then.
  const day = (n: number) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: DEFAULT_TIME_ZONE }).format(new Date(Date.now() + n * 86_400_000));
  const cycle: CycleRecord = {
    cycleId: ID,
    name: "JAN–MAR 2027",
    startsOn: day(daysAhead - 60),
    endsOn: day(daysAhead),
    status: "active",
    sessions: [{ date: day(daysAhead), start: "10:15", end: "12:15" }],
  };
  await putCycle(env, cycle);
  await setCurrentCycle(env, ID);
  return cycle;
}

const propose = (env: Env, who = "100000000000000001") =>
  proposeAudition(env, who, {
    targetSubunit: "Hearts",
    song: "Song",
    songLink: "https://song.example",
    timestamp: "",
    displayName: "Mimi",
  });

let env: ReturnType<typeof makeEnv>;
beforeEach(() => {
  env = makeEnv();
  discord.posts.length = 0;
});

describe("filing a proposal under its cycle", () => {
  it("inside the window: filed, not flagged, and the coaches' card says the cycle", async () => {
    // Default window: 35 to 14 days before the end. 20 days out is inside it.
    await running(env, 20);
    const res = await propose(env);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.audition).toMatchObject({ cycleId: ID, cycleName: "JAN–MAR 2027" });
    expect(res.audition.outsideWindow).toBeUndefined();
    expect(JSON.stringify(renderProposalCard(res.audition))).toContain("**Cycle:** JAN–MAR 2027");
  });

  it("outside the window: still accepted, filed, and flagged for coaches", async () => {
    await running(env, 50);
    const res = await propose(env);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.audition).toMatchObject({ cycleId: ID, outsideWindow: true });
    expect(JSON.stringify(renderProposalCard(res.audition))).toContain("outside the audition window");
  });

  it("no cycle running: accepted and flagged, filed under nothing", async () => {
    const res = await propose(env);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.audition.cycleId).toBeUndefined();
      expect(res.audition.outsideWindow).toBe(true);
    }
  });

  it("with cycles switched off, nothing changes from before", async () => {
    env.store.delete("config:features.trainee_program");
    await running(env, 50);
    const res = await propose(env);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.audition.cycleId).toBeUndefined();
      expect(res.audition.outsideWindow).toBeUndefined();
    }
  });

  it("an older audition with no cycle still draws", () => {
    const old = {
      auditionId: "a",
      discordId: "1",
      proposedOn: "2026-01-01T00:00:00Z",
      targetSubunit: "Hearts",
      song: "S",
      songLink: "https://s",
      timestamp: "",
      proposalStatus: "proposed",
    } as AuditionRecord;
    expect(JSON.stringify(renderProposalCard(old))).not.toContain("Cycle:");
  });
});

describe("found in review", () => {
  const day = (n: number) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(Date.now() + n * 86_400_000));

  it("the next cycle, scheduled while the last still runs, doesn't take its proposals", async () => {
    await running(env, 20);
    const next: CycleRecord = {
      cycleId: "2027-04-03",
      name: "APR–JUN 2027",
      startsOn: day(30),
      endsOn: day(90),
      status: "active",
    };
    await putCycle(env, next);
    await setCurrentCycle(env, next.cycleId);
    const res = await propose(env);
    expect(res.ok && res.audition.cycleId).toBe(ID);
  });

  it("only a cycle that hasn't started: filed under nothing, marked", async () => {
    await putCycle(env, { cycleId: "2027-04-03", name: "APR", startsOn: day(10), endsOn: day(70), status: "active" });
    await setCurrentCycle(env, "2027-04-03");
    const res = await propose(env);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.audition).toMatchObject({ outsideWindow: true });
    if (res.ok) expect(res.audition.cycleId).toBeUndefined();
  });

  it("a cycle left running past its end still takes proposals, marked", async () => {
    await running(env, -3);
    const res = await propose(env);
    expect(res.ok && res.audition).toMatchObject({ cycleId: ID, outsideWindow: true });
  });

  it("picks the running cycle by its dates", () => {
    const c = (id: string, startsOn: string, endsOn: string, status: CycleRecord["status"] = "active") =>
      ({ cycleId: id, name: id, startsOn, endsOn, status }) as CycleRecord;
    const old = c("old", "2027-01-01", "2027-03-01");
    const next = c("next", "2027-03-06", "2027-05-01");
    expect(runningCycle([old, next], "2027-02-20")?.cycleId).toBe("old");
    expect(runningCycle([old, next], "2027-03-03")?.cycleId).toBe("old");
    expect(runningCycle([old, next], "2027-03-06")?.cycleId).toBe("next");
    expect(runningCycle([c("d", "2027-01-01", "2027-03-01", "draft")], "2027-02-01")).toBeNull();
  });

  it("the window's first and last days are inside it; the days either side aren't", async () => {
    // Window: 35 to 14 days before the end, on the crew's clock.
    for (const [ahead, inside] of [[36, false], [35, true], [14, true], [13, false]] as const) {
      env = makeEnv();
      await running(env, ahead);
      const res = await propose(env);
      expect(res.ok).toBe(true);
      if (res.ok) expect([ahead, !!res.audition.outsideWindow]).toEqual([ahead, !inside]);
    }
  });

  it("the review card shows the cycle", async () => {
    await running(env, 20);
    const res = await propose(env);
    if (!res.ok) throw new Error(res.reason);
    const card = JSON.stringify(renderReviewCard(res.audition, { minVotes: 2, directorIds: [] }));
    expect(card).toContain('"name":"Cycle","value":"JAN–MAR 2027"');
  });

  it("a name with markdown in it doesn't break the card; no name falls back to a mention", () => {
    const base = { auditionId: "a", discordId: "42", proposedOn: "", targetSubunit: "Hearts", song: "", songLink: "", timestamp: "", proposalStatus: "proposed" } as AuditionRecord;
    expect(auditionLines([{ ...base, displayName: "*star*" }])[1]).toContain("\\*star\\*");
    expect(auditionLines([base])[1]).toContain("<@42>");
  });
});

describe("the close-out card", () => {
  const a = (over: Partial<AuditionRecord>): AuditionRecord =>
    ({
      auditionId: Math.random().toString(36),
      discordId: "1",
      displayName: "Mimi",
      proposedOn: "2027-01-01T00:00:00Z",
      targetSubunit: "Hearts",
      song: "S",
      songLink: "https://s",
      timestamp: "",
      proposalStatus: "proposed",
      cycleId: ID,
      ...over,
    }) as AuditionRecord;

  it("notes who passed, and lists what's still going", () => {
    const lines = auditionLines([
      a({ displayName: "Mimi", result: "pass", subunits: ["Hearts"] }),
      a({ displayName: "Tay", proposalStatus: "approved", approvedOn: "x", dueOn: "2027-02-01T00:00:00Z" }),
      a({ displayName: "Jo", result: "fail" }),
      a({ displayName: "Sam", proposalStatus: "declined" }),
    ]);
    expect(lines).toEqual([
      "🎤 **Mimi** passed into Hearts (proposed this cycle).",
      "🎤 **Auditions still going** (they carry on after the close):",
      "• Tay — Hearts, waiting on their video",
    ]);
  });

  it("is on the card coaches get, from this cycle's auditions only", async () => {
    const cycle = await running(env, -2);
    const res = await propose(env);
    expect(res.ok).toBe(true);
    const other = a({ cycleId: "2026-09-05", displayName: "Elsewhere" });
    env.store.set(`aud:rec:${other.auditionId}`, JSON.stringify(other));
    expect((await auditionsForCycle(env, ID)).map((x) => x.displayName)).toEqual(["Mimi"]);

    await postCloseout(env, ID);
    const card = discord.posts.at(-1)?.payload.content ?? "";
    expect(card).toContain("Auditions still going");
    expect(card).toContain("Mimi — Hearts, waiting on a coach");
    expect(card).not.toContain("Elsewhere");
    expect(
      closeoutCard(cycle, { cycleId: ID, completed: [], excused: [], postedAt: "", channelId: "", messageId: "" }, [], summarizeAttendance(cycle, [])).content,
    ).not.toContain("🎤");
  });

  it("keeps a long list to the first five", () => {
    const many = Array.from({ length: 14 }, (_, i) => a({ displayName: `T${i}` }));
    const lines = auditionLines(many);
    expect(lines.at(-1)).toBe("…and 9 more");
    expect(lines).toHaveLength(7);
  });
});
