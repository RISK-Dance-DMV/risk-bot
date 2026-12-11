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
      poll: {
        answers: (m?.poll?.answers ?? []).map((_a, i) => ({ answer_id: i + 1 })),
        ...(rest.ended.has(messageId) ? { results: { is_finalized: true } } : {}),
      },
    };
  }),
  unreadable: new Set<string>(),
  pollAnswerVoters: vi.fn(async (_e: unknown, _c: string, messageId: string, answerId: number) => {
    if (rest.unreadable.has(`${messageId}:${answerId}`)) throw new Error("Discord 429");
    return rest.voters.get(`${messageId}:${answerId}`) ?? [];
  }),
  expirePoll: vi.fn(async (_e: unknown, _c: string, messageId: string) => {
    if (rest.refuseExpire.has(messageId)) throw new Error("Discord 403");
    rest.expired.push(messageId);
  }),
  refuseExpire: new Set<string>(),
  ended: new Set<string>(),
  // What the channel shows: every poll the bot has posted.
  botPollsSince: vi.fn(async () =>
    rest.sent
      .filter((m) => m.poll)
      .map((m) => ({
        id: m.id,
        question: m.poll?.question.text ?? "",
        answers: m.poll?.answers.map((a) => a.poll_media.text) ?? [],
        timestamp: "2027-01-01T00:00:00.000Z",
      })),
  ),
  postMessage: vi.fn(),
  createThreadOnMessage: vi.fn(),
  resolveChannelId: vi.fn(async (_e: unknown, _g: string, name: string) => `id-${name}`),
  editOriginalResponse: vi.fn(),
  editMessage: vi.fn(),
}));
vi.mock("../src/discord/rest", () => rest);

import {
  closeCycle,
  closePollAndReport,
  closePollEarly,
  pollPosting,
  postedParts,
  runPollClose,
  getCycle,
  pollDraftCard,
  pollPartsOf,
  postAvailabilityPoll,
  putCycle,
  readPollResults,
  setPollDates,
  splitPollDates,
} from "../src/cycles/cycleFlow";
import { formatPollOption, type CycleRecord } from "../src/cycles/cycle";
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
  rest.refuseExpire.clear();
  rest.ended.clear();
  rest.unreadable.clear();
});

/** Makes the nth post from now fail once. */
function failPost(n: number) {
  let calls = 0;
  const real = rest.postToChannelByName.getMockImplementation() as NonNullable<
    ReturnType<typeof rest.postToChannelByName.getMockImplementation>
  >;
  rest.postToChannelByName.mockImplementation((async (...args: Parameters<typeof real>) => {
    calls++;
    if (calls === n) {
      rest.postToChannelByName.mockImplementation(real as never);
      throw new Error("Discord 500");
    }
    return real(...args);
  }) as never);
}

describe("splitting the dates", () => {
  it("fills each poll with 9, in order", () => {
    expect(splitPollDates(saturdays(9)).map((p) => p.length)).toEqual([9]);
    expect(splitPollDates(saturdays(13)).map((p) => p.length)).toEqual([9, 4]);
    expect(splitPollDates(saturdays(27)).map((p) => p.length)).toEqual([9, 9, 9]);
    expect(splitPollDates(saturdays(45)).map((p) => p.length)).toEqual([9, 9, 9, 9, 9]);
    expect(splitPollDates(saturdays(13))[1]?.[0]).toBe(saturdays(13)[9]);
  });

  it("takes up to 45 dates (5 polls of 9), and says so past that", async () => {
    await draft(env, saturdays(3));
    expect((await setPollDates(env, ID, saturdays(45).join("\n"))).ok).toBe(true);
    const over = await setPollDates(env, ID, saturdays(46).join("\n"));
    expect(over).toMatchObject({ ok: false });
    if (!over.ok) expect(over.reason).toContain("45");
  });

  it("the draft card shows each part before anything posts", async () => {
    const cycle = await draft(env, saturdays(13));
    const card = pollDraftCard(cycle);
    expect(card.content).toContain("across 2 polls");
    expect(card.content).toContain("**Part 1 of 2:** Sat 9 Jan – Sat 6 Mar (9 options)");
    expect(card.content).toContain("**Part 2 of 2:** Sat 13 Mar – Sat 3 Apr (4 options) · plus \"None of these\"");
    expect(rest.sent).toHaveLength(0);
  });
});

describe("posting", () => {
  it("one poll of 9 or fewer is exactly as before", async () => {
    await draft(env, saturdays(5));
    const res = await postAvailabilityPoll(env, ID);
    expect(res.ok).toBe(true);
    expect(rest.sent).toHaveLength(1);
    expect(rest.sent[0]?.poll?.question.text).toBe("JAN–MAR 2027 — which dates are you free for this cycle?");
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
      "JAN–MAR 2027 — which dates are you free for this cycle? (1 of 2)",
      "JAN–MAR 2027 — which dates are you free for this cycle? (2 of 2)",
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
    expect(await pollPosting(env, ID)).toBe(1);
    expect(pollDraftCard(half, 1).content).toContain("Only 1 of 3 parts went up");
    expect(await setPollDates(env, ID, saturdays(5).join("\n"))).toMatchObject({ ok: false });

    expect((await postAvailabilityPoll(env, ID)).ok).toBe(true);
    const questions = rest.sent.map((m) => m.poll?.question.text);
    expect(questions).toEqual([
      "JAN–MAR 2027 — which dates are you free for this cycle? (1 of 3)",
      "JAN–MAR 2027 — which dates are you free for this cycle? (2 of 3)",
      "JAN–MAR 2027 — which dates are you free for this cycle? (3 of 3)",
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

describe("found in review", () => {
  it("a retry that reads KV from before the failure still doesn't repost what's up", async () => {
    await draft(env, saturdays(20));
    failPost(3);
    await expect(postAvailabilityPoll(env, ID)).rejects.toThrow();
    // As if this edge's KV hadn't seen the saved parts yet.
    for (const k of [...env.store.keys()]) if (k.startsWith("cycle:poll-part:")) env.store.delete(k);
    expect((await postAvailabilityPoll(env, ID)).ok).toBe(true);
    expect(rest.sent.map((m) => m.poll?.question.text.slice(-6))).toEqual(["1 of 3)", "2 of 3)", "3 of 3)"].map((q) => q.slice(-6)));
    expect(rest.sent).toHaveLength(3);
    const cycle = (await getCycle(env, ID)) as CycleRecord;
    expect(pollPartsOf(cycle).map((p) => p.messageId)).toEqual(["m1", "m2", "m3"]);
  });

  it("a second press while the first is posting is turned away, and so is a date edit", async () => {
    await draft(env, saturdays(13));
    env.store.set(`cycle:poll-posting:${ID}`, "1");
    expect(await postAvailabilityPoll(env, ID)).toMatchObject({ ok: false });
    expect(await setPollDates(env, ID, saturdays(3).join("\n"))).toMatchObject({ ok: false });
    expect(rest.sent).toHaveLength(0);
  });

  it("stops if the dates change mid-way, and doesn't leave the cycle polling", async () => {
    await draft(env, saturdays(13));
    const real = rest.postToChannelByName.getMockImplementation() as NonNullable<
      ReturnType<typeof rest.postToChannelByName.getMockImplementation>
    >;
    rest.postToChannelByName.mockImplementation((async (...args: Parameters<typeof real>) => {
      const out = await real(...args);
      // Another coach's change lands while part 1 posts.
      const c = (await getCycle(env, ID)) as CycleRecord;
      await putCycle(env, { ...c, pollDates: saturdays(12) });
      return out;
    }) as never);
    const res = await postAvailabilityPoll(env, ID);
    rest.postToChannelByName.mockImplementation(real as never);
    expect(res).toMatchObject({ ok: false });
    expect(rest.sent).toHaveLength(1);
    expect((await getCycle(env, ID))?.status).toBe("draft");
  });

  it("cancelled while posting: stays closed, and what went up is ended", async () => {
    await draft(env, saturdays(13));
    const real = rest.postToChannelByName.getMockImplementation() as NonNullable<
      ReturnType<typeof rest.postToChannelByName.getMockImplementation>
    >;
    let calls = 0;
    rest.postToChannelByName.mockImplementation((async (...args: Parameters<typeof real>) => {
      const out = await real(...args);
      if (++calls === 2) {
        const c = (await getCycle(env, ID)) as CycleRecord;
        await putCycle(env, { ...c, status: "closed" });
      }
      return out;
    }) as never);
    const res = await postAvailabilityPoll(env, ID);
    rest.postToChannelByName.mockImplementation(real as never);
    expect(res).toMatchObject({ ok: false });
    expect((await getCycle(env, ID))?.status).toBe("closed");
    expect(rest.expired).toEqual(["m1", "m2"]);
  });

  it("a late retry makes the last part close when the first does", async () => {
    await draft(env, saturdays(13));
    failPost(2);
    await expect(postAvailabilityPoll(env, ID)).rejects.toThrow();
    const first = (await postedParts(env, ID))[0];
    // Two days later.
    env.store.set(
      `cycle:poll-part:${ID}:0`,
      JSON.stringify({ ...first, postedAt: new Date(Date.now() - 48 * 3_600_000).toISOString() }),
    );
    expect((await postAvailabilityPoll(env, ID)).ok).toBe(true);
    const duration = (rest.sent[1]?.poll as unknown as { duration: number }).duration;
    expect(duration).toBeLessThan((rest.sent[0]?.poll as unknown as { duration: number }).duration);
    const cycle = (await getCycle(env, ID)) as CycleRecord;
    const closes = new Date(cycle.pollClosesAt as string).getTime();
    // Closes a full poll's length after the first part went up, not the last.
    const fullHours = (rest.sent[0]?.poll as unknown as { duration: number }).duration;
    const firstAt = Date.now() - 48 * 3_600_000;
    expect(Math.abs(closes - (firstAt + fullHours * 3_600_000))).toBeLessThan(60_000);
  });

  it("closing early fails, naming the part, if one won't end; one already ended is fine", async () => {
    await draft(env, saturdays(13));
    await postAvailabilityPoll(env, ID);
    rest.refuseExpire.add("m2");
    const res = await closePollEarly(env, ID);
    expect(res).toMatchObject({ ok: false });
    if (!res.ok) expect(res.reason).toContain("part 2 of 2");
    expect((await getCycle(env, ID))?.status).toBe("polling");

    rest.ended.add("m2");
    expect((await closePollEarly(env, ID)).ok).toBe(true);
  });

  it("a date whose voters couldn't be read says so, rather than nobody", async () => {
    await draft(env, saturdays(11));
    await postAvailabilityPoll(env, ID);
    rest.unreadable.add("m2:1");
    const res = await closePollAndReport(env, ID);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.card.content).toContain("Sat 13 Mar — ⚠️ couldn't read");
  }, 10_000);

  it("a long results card goes in parts, buttons on the last", async () => {
    await draft(env, saturdays(27));
    await postAvailabilityPoll(env, ID);
    const many = Array.from({ length: 20 }, (_, i) => ({ id: String(9000 + i), global_name: `Trainee ${i}` }));
    for (let m = 1; m <= 3; m++) for (let a = 1; a <= 9; a++) rest.voters.set(`m${m}:${a}`, many);
    await closePollEarly(env, ID);
    const before = rest.sent.length;
    expect(await runPollClose(env)).toMatchObject({ reported: 1 });
    const cards = rest.sent.slice(before);
    expect(cards.length).toBeGreaterThan(1);
    for (const c of cards) expect((c.content ?? "").length).toBeLessThanOrEqual(2000);
    expect((cards.at(-1) as { components?: unknown[] }).components?.length).toBe(1);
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
        // Sometimes the next read is from before the parts were saved.
        if (rand() < 0.3) for (const k of [...env.store.keys()]) if (k.startsWith("cycle:poll-part:")) env.store.delete(k);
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
        const res = await postAvailabilityPoll(env, ID);
        // Refused only when an edit slipped past a stale read: nothing wrong was recorded.
        if (!res.ok) {
          expect(res.reason).toContain("already up with different dates");
          continue;
        }
      }
      const final = (await getCycle(env, ID)) as CycleRecord;
      expect(final.status).toBe("polling");
      // What's recorded for each part is what that poll actually asks.
      for (const part of pollPartsOf(final)) {
        const m = rest.sent.find((x) => x.id === part.messageId);
        expect(m?.poll?.answers.slice(0, part.dates.length).map((a) => a.poll_media.text)).toEqual(
          part.dates.map(formatPollOption),
        );
      }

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

describe("times on the poll", () => {
  it("Edit dates takes dates and times as typed, the same day twice, and posts each with its time", async () => {
    await draft(env, saturdays(2));
    const saved = await setPollDates(env, ID, "Jan 16 1pm-3pm\nJan 16\n2027-01-09\nJan 16 10:15-12:15", new Date("2026-12-11T00:00:00Z"));
    expect(saved.ok).toBe(true);
    expect((await getCycle(env, ID))?.pollDates).toEqual([
      "2027-01-09 10:15-12:15",
      "2027-01-16 10:15-12:15",
      "2027-01-16 13:00-15:00",
    ]);
    await postAvailabilityPoll(env, ID);
    expect(rest.sent[0]?.poll?.answers.map((a) => a.poll_media.text)).toEqual([
      "Sat 9 Jan · 10:15–12:15",
      "Sat 16 Jan · 10:15–12:15",
      "Sat 16 Jan · 13:00–15:00",
      "None of these",
    ]);
  });

  it("a line it can't read changes nothing and says how to write it", async () => {
    await draft(env, saturdays(2));
    const res = await setPollDates(env, ID, "Jan 16\nnext week");
    expect(res).toMatchObject({ ok: false, reason: expect.stringContaining("Jan 16") });
    expect((await getCycle(env, ID))?.pollDates).toEqual(saturdays(2));
  });

  it("a draft from older code, with bare dates, posts exactly as it would have", async () => {
    await draft(env, saturdays(2));
    await postAvailabilityPoll(env, ID);
    expect(rest.sent[0]?.poll?.answers.map((a) => a.poll_media.text)).toEqual(["Sat 9 Jan", "Sat 16 Jan", "None of these"]);
  });
});

describe("times on the poll, coming back", () => {
  it("results carry each option's time, and the schedule starts at it", async () => {
    await draft(env, ["2027-01-09 13:00-15:00", "2027-01-09 10:15-12:15", "2027-01-16 11:00-13:00"]);
    await postAvailabilityPoll(env, ID);
    rest.voters.set("m1:1", [{ id: "1001", global_name: "Mimi" }]);
    rest.voters.set("m1:2", [{ id: "1002", global_name: "Tay" }, { id: "1003", global_name: "Jo" }]);
    rest.voters.set("m1:3", [{ id: "1001", global_name: "Mimi" }]);
    const results = await readPollResults(env, (await getCycle(env, ID)) as CycleRecord);
    expect(results?.map((r) => `${r.date} ${r.start}`)).toEqual(["2027-01-09 13:00", "2027-01-09 10:15", "2027-01-16 11:00"]);
    const { pollResultLines } = await import("../src/cycles/cycleFlow");
    expect(pollResultLines(results ?? [], "10:15-12:15")).toBe("2027-01-09 10:15-12:15 | Tay, Jo\n2027-01-16 11:00-13:00 | Mimi");
  });
});
