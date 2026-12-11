/**
 * More than 9 dates: the availability poll goes out as several parts (9 each,
 * in date order, up to 3), "None of these" on the last part only, and the
 * answers come back as one list. Plus a random-order run with posts failing
 * part-way, checking no part ever goes up twice.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type PollPayload = {
  poll: { question: { text: string }; answers: { poll_media: { text: string } }[] };
};

const rest = vi.hoisted(() => ({
  sent: [] as { where: string; id: string; poll?: PollPayload["poll"]; content?: string }[],
  failPosts: 0,
  expired: [] as string[],
  voters: new Map<string, { id: string; global_name: string }[]>(),
  postToChannelByName: vi.fn(async (_e: unknown, _g: string, name: string, p: Partial<PollPayload> & { content?: string }) => {
    if (rest.failPosts > 0) {
      rest.failPosts--;
      throw new Error("Discord 500");
    }
    const id = `m${rest.sent.length + 1}`;
    rest.sent.push({ where: `#${name}`, id, ...p });
    return { id, channelId: `chan-${name}` };
  }),
  getMessage: vi.fn(async (_e: unknown, _c: string, messageId: string) => {
    const m = rest.sent.find((x) => x.id === messageId);
    return {
      id: messageId,
      poll: { answers: (m?.poll?.answers ?? []).map((_a, i) => ({ answer_id: i + 1 })) },
    };
  }),
  pollAnswerVoters: vi.fn(async (_e: unknown, _c: string, messageId: string, answerId: number) => {
    return rest.voters.get(`${messageId}:${answerId}`) ?? [];
  }),
  expirePoll: vi.fn(async (_e: unknown, _c: string, messageId: string) => {
    rest.expired.push(messageId);
  }),
  postMessage: vi.fn(),
  createThreadOnMessage: vi.fn(),
  resolveChannelId: vi.fn(async (_e: unknown, _g: string, name: string) => `id-${name}`),
  editOriginalResponse: vi.fn(),
  editMessage: vi.fn(),
}));
vi.mock("../src/discord/rest", () => rest);

import {
  closeCycle,
  closePollEarly,
  getCycle,
  pollDraftCard,
  pollPartsOf,
  postAvailabilityPoll,
  putCycle,
  readPollResults,
  setPollDates,
  splitPollDates,
} from "../src/cycles/cycleFlow";
import type { CycleRecord } from "../src/cycles/cycle";
import type { Env } from "../src/env";

const ID = "2027-01-09";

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
    CH_CLUB_ANNOUNCEMENTS: "club-announcements",
  };
  return env as unknown as Env & { store: Map<string, string> };
}

/** Saturdays from 9 Jan 2027, as many as asked. */
function saturdays(n: number): string[] {
  return Array.from({ length: n }, (_, i) =>
    new Date(Date.UTC(2027, 0, 9 + 7 * i)).toISOString().slice(0, 10),
  );
}

async function draft(env: Env, dates: string[]): Promise<CycleRecord> {
  const cycle: CycleRecord = {
    cycleId: ID,
    name: "JAN–MAR 2027",
    startsOn: dates[0] as string,
    endsOn: dates.at(-1) as string,
    status: "draft",
    focus: "Hip hop",
    pollDates: dates,
  };
  await putCycle(env, cycle);
  return cycle;
}

let env: ReturnType<typeof makeEnv>;
beforeEach(() => {
  env = makeEnv();
  rest.sent.length = 0;
  rest.expired.length = 0;
  rest.voters.clear();
  rest.failPosts = 0;
});

describe("splitting the dates", () => {
  it("fills each poll with 9, in order", () => {
    expect(splitPollDates(saturdays(9)).map((p) => p.length)).toEqual([9]);
    expect(splitPollDates(saturdays(13)).map((p) => p.length)).toEqual([9, 4]);
    expect(splitPollDates(saturdays(27)).map((p) => p.length)).toEqual([9, 9, 9]);
    expect(splitPollDates(saturdays(13))[1]?.[0]).toBe(saturdays(13)[9]);
  });

  it("takes up to 27 dates, and says so past that", async () => {
    await draft(env, saturdays(3));
    expect((await setPollDates(env, ID, saturdays(27).join("\n"))).ok).toBe(true);
    const over = await setPollDates(env, ID, saturdays(28).join("\n"));
    expect(over).toMatchObject({ ok: false });
    if (!over.ok) expect(over.reason).toContain("27");
  });

  it("the draft card shows each part before anything posts", async () => {
    const cycle = await draft(env, saturdays(13));
    const card = pollDraftCard(cycle);
    expect(card.content).toContain("across 2 polls");
    expect(card.content).toContain("**Part 1 of 2:** Sat 9 Jan – Sat 6 Mar (9 dates)");
    expect(card.content).toContain("**Part 2 of 2:** Sat 13 Mar – Sat 3 Apr (4 dates) · plus \"None of these\"");
    expect(rest.sent).toHaveLength(0);
  });
});

describe("posting", () => {
  it("one poll of 9 or fewer is exactly as before", async () => {
    await draft(env, saturdays(5));
    const res = await postAvailabilityPoll(env, ID);
    expect(res.ok).toBe(true);
    expect(rest.sent).toHaveLength(1);
    expect(rest.sent[0]?.poll?.question.text).toBe("JAN–MAR 2027 — which Saturdays can you make?");
    expect(rest.sent[0]?.poll?.answers.at(-1)?.poll_media.text).toBe("None of these");
    const cycle = (await getCycle(env, ID)) as CycleRecord;
    expect(cycle.pollParts).toBeUndefined();
    expect(cycle).toMatchObject({ status: "polling", pollMessageId: "m1" });
  });

  it("13 dates go out as two polls, None of these on the last only", async () => {
    await draft(env, saturdays(13));
    expect((await postAvailabilityPoll(env, ID)).ok).toBe(true);
    expect(rest.sent.map((m) => m.where)).toEqual(["#club-announcements", "#club-announcements"]);
    expect(rest.sent.map((m) => m.poll?.question.text)).toEqual([
      "JAN–MAR 2027 — which Saturdays can you make? (1 of 2)",
      "JAN–MAR 2027 — which Saturdays can you make? (2 of 2)",
    ]);
    expect(rest.sent[0]?.poll?.answers).toHaveLength(9);
    expect(rest.sent[0]?.poll?.answers.map((a) => a.poll_media.text)).not.toContain("None of these");
    expect(rest.sent[1]?.poll?.answers.map((a) => a.poll_media.text)).toEqual([
      "Sat 13 Mar", "Sat 20 Mar", "Sat 27 Mar", "Sat 3 Apr", "None of these",
    ]);
    const cycle = (await getCycle(env, ID)) as CycleRecord;
    expect(cycle.status).toBe("polling");
    expect(pollPartsOf(cycle).map((p) => p.messageId)).toEqual(["m1", "m2"]);
  });

  it("a post failing part-way posts only the missing part next time, and locks the dates", async () => {
    await draft(env, saturdays(20));
    // The second part fails.
    let calls = 0;
    const real = rest.postToChannelByName.getMockImplementation();
    rest.postToChannelByName.mockImplementation((async (...args: Parameters<NonNullable<typeof real>>) => {
      calls++;
      if (calls === 2) throw new Error("Discord 500");
      return (real as NonNullable<typeof real>)(...args);
    }) as never);
    await expect(postAvailabilityPoll(env, ID)).rejects.toThrow();
    rest.postToChannelByName.mockImplementation(real as never);

    const half = (await getCycle(env, ID)) as CycleRecord;
    expect(half.status).toBe("draft");
    expect(half.pollParts).toHaveLength(1);
    expect(pollDraftCard(half).content).toContain("Only 1 of 3 parts went up");
    expect(await setPollDates(env, ID, saturdays(5).join("\n"))).toMatchObject({ ok: false });

    expect((await postAvailabilityPoll(env, ID)).ok).toBe(true);
    const questions = rest.sent.map((m) => m.poll?.question.text);
    expect(questions).toEqual([
      "JAN–MAR 2027 — which Saturdays can you make? (1 of 3)",
      "JAN–MAR 2027 — which Saturdays can you make? (2 of 3)",
      "JAN–MAR 2027 — which Saturdays can you make? (3 of 3)",
    ]);
  });
});

describe("reading and closing", () => {
  it("brings every part's answers back as one list, in date order, with accounts", async () => {
    await draft(env, saturdays(11));
    await postAvailabilityPoll(env, ID);
    rest.voters.set("m1:1", [{ id: "1001", global_name: "Mimi" }]);
    rest.voters.set("m2:2", [{ id: "1002", global_name: "Tay" }]);
    // "None of these" on part 2 is answer 3, and isn't a date.
    rest.voters.set("m2:3", [{ id: "1003", global_name: "Jo" }]);

    const results = await readPollResults(env, (await getCycle(env, ID)) as CycleRecord);
    expect(results?.map((r) => r.date)).toEqual(saturdays(11));
    expect(results?.[0]).toMatchObject({ names: ["Mimi"], ids: ["1001"] });
    expect(results?.[10]).toMatchObject({ names: ["Tay"], ids: ["1002"] });
    expect(results?.flatMap((r) => r.names)).not.toContain("Jo");
  });

  it("reads a poll posted by older code, before parts existed", async () => {
    await draft(env, saturdays(3));
    await postAvailabilityPoll(env, ID);
    const old = (await getCycle(env, ID)) as CycleRecord;
    expect(old.pollParts).toBeUndefined();
    rest.voters.set("m1:2", [{ id: "1002", global_name: "Tay" }]);
    expect((await readPollResults(env, old))?.[1]).toMatchObject({ names: ["Tay"] });
  });

  it("closing early, or cancelling, ends every part", async () => {
    await draft(env, saturdays(20));
    await postAvailabilityPoll(env, ID);
    expect((await closePollEarly(env, ID)).ok).toBe(true);
    expect(rest.expired).toEqual(["m1", "m2", "m3"]);

    rest.expired.length = 0;
    await closeCycle(env, ID);
    expect(rest.expired).toEqual(["m1", "m2", "m3"]);
  });

  it("cancelling a draft with only some parts up ends those parts", async () => {
    await draft(env, saturdays(13));
    let calls = 0;
    const real = rest.postToChannelByName.getMockImplementation();
    rest.postToChannelByName.mockImplementation((async (...args: Parameters<NonNullable<typeof real>>) => {
      calls++;
      if (calls === 2) throw new Error("Discord 500");
      return (real as NonNullable<typeof real>)(...args);
    }) as never);
    await expect(postAvailabilityPoll(env, ID)).rejects.toThrow();
    rest.postToChannelByName.mockImplementation(real as never);
    await closeCycle(env, ID);
    expect(rest.expired).toEqual(["m1"]);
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

describe("random sequences through posting the poll", () => {
  const seeds = Number(process.env.FUZZ_SEEDS ?? 100);

  it(`never posts a part twice, across ${seeds} random runs`, async () => {
    for (let seed = 1; seed <= seeds; seed++) {
      env = makeEnv();
      rest.sent.length = 0;
      rest.failPosts = 0;
      const rand = rng(seed);
      const n = 1 + Math.floor(rand() * 27);
      const dates = saturdays(n);
      await draft(env, dates);

      for (let step = 0; step < 12; step++) {
        if (rand() < 0.3) rest.failPosts = 1;
        try {
          await postAvailabilityPoll(env, ID);
        } catch {
          // tried again on the next step
        }
        if (rand() < 0.2) await setPollDates(env, ID, dates.slice(0, Math.max(1, n - 1)).join("\n"));
      }
      rest.failPosts = 0;
      const cycle = (await getCycle(env, ID)) as CycleRecord;
      if (cycle.status === "draft") {
        await postAvailabilityPoll(env, ID);
      }
      const final = (await getCycle(env, ID)) as CycleRecord;
      expect(final.status).toBe("polling");

      const expected = splitPollDates(final.pollDates ?? []);
      // Exactly one post per part, in order, None of these on the last only.
      expect(rest.sent).toHaveLength(expected.length);
      rest.sent.forEach((m, i) => {
        const texts = m.poll?.answers.map((a) => a.poll_media.text) ?? [];
        const last = i === expected.length - 1;
        expect(texts.includes("None of these")).toBe(last);
        expect(texts.length).toBe((expected[i]?.length ?? 0) + (last ? 1 : 0));
        expect(texts.length).toBeLessThanOrEqual(10);
      });
      expect(pollPartsOf(final).flatMap((p) => p.dates)).toEqual(final.pollDates);
    }
  });
});
