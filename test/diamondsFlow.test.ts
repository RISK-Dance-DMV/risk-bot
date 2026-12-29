import { beforeEach, describe, expect, it, vi } from "vitest";
import { feedbackModal } from "../src/diamonds/handlers";

// Hoisted, because vi.mock's factory is lifted above the imports and cannot
// reach a plain top-level const.
const {
  sendDirectMessage,
  postToChannelByName,
  editMessage,
  alertDirectors,
  removeRole,
  addRole,
  memberRoles,
  createThreadOnMessage,
  postMessage,
  authorsSince,
} =
  vi.hoisted(() => ({
    // Who posted in a card's thread since the split: both directors, by default.
    authorsSince: vi.fn(
      async (_env: unknown, _channelId: string, _since: Date): Promise<Set<string>> => new Set(["d1", "d2"]),
    ),
    sendDirectMessage: vi.fn(
      async (
        _env: unknown,
        _userId: string,
        _payload: { content?: string; components?: unknown },
      ): Promise<boolean> => true,
    ),
    postToChannelByName: vi.fn(
      async (
        _env: unknown,
        _guildId: string,
        _name: string,
        _payload: unknown,
      ): Promise<{ id: string; channelId: string }> => ({
        id: "msg1",
        channelId: "chan1",
      }),
    ),
    addRole: vi.fn(
      async (
        _env: unknown,
        _guildId: string,
        _userId: string,
        _roleId: string,
      ): Promise<void> => undefined,
    ),
    memberRoles: vi.fn(
      async (_env: unknown, _guildId: string, _userId: string): Promise<string[] | null> => [],
    ),
    removeRole: vi.fn(
      async (
        _env: unknown,
        _guildId: string,
        _userId: string,
        _roleId: string,
      ): Promise<void> => {},
    ),
    editMessage: vi.fn(
      async (
        _env: unknown,
        _channelId: string,
        _messageId: string,
        _payload: unknown,
      ): Promise<void> => {},
    ),
    alertDirectors: vi.fn(async (_env: unknown, _content: string): Promise<void> => {}),
    createThreadOnMessage: vi.fn(
      async (_env: unknown, _channelId: string, _messageId: string, _name: string): Promise<string> =>
        "thread1",
    ),
    postMessage: vi.fn(
      async (_env: unknown, _channelId: string, _payload: unknown): Promise<{ id: string }> => ({
        id: "msg2",
      }),
    ),
  }));
vi.mock("../src/discord/rest", () => ({
  sendDirectMessage,
  postToChannelByName,
  editMessage,
  alertDirectors,
  removeRole,
  addRole,
  memberRoles,
  createThreadOnMessage,
  postMessage,
  authorsSince,
  DiscordError: class DiscordError extends Error {
    constructor(readonly status: number, readonly body: string) {
      super(`Discord ${status}: ${body}`);
    }
  },
}));

import { documentReady } from "../src/diamonds/audition";
import { sendForm } from "../src/auditions/sendForm";
import {
  activeRound,
  composeFeedback,
  retryBlockedUntil,
  DEFAULT_WEIGHTS,
  feedbackRevealed,
  roundOf,
  runDaysLeft,
  runEndsAt,
  renewalUnderway,
  runExpired,
  settleRound,
  roundToScore,
  tally,
  type Round,
  type DiamondsRecord,
  type DiamondsTimeline,
} from "../src/diamonds/audition";
import {
  ballotReceipt,
  configReadout,
  parseDiamondsCustomId,
  reviewCard,
  feedbackArrived,
  feedbackRefused,
  rosterReadout,
  roundPanel,
  statusPanel,
} from "../src/diamonds/card";
import {
  getDiamondsTimeline,
  getDiamondsPolicy,
  inspectDiamondsConfig,
  resolveTimeline,
  setDiamondsTimeline,
  type DiamondsPolicy,
} from "../src/diamonds/config";
import {
  addEntry,
  allRecords,
  assignPiece,
  assignToAll,
  currentGroupPiece,
  answerAsk,
  askForDays,
  extendRun,
  extendWindow,
  nextSweepUnix,
  resendFeedback,
  fileFeedback,
  reviewDeadlineMessage,
  calendarDaysBetween,
  feedbackMessage,
  getRecord,
  grantExtension,
  grantMembership,
  noteRound,
  panelContext,
  register,
  runDiamondsSweep,
  needsRenewalDate,
  readBackDigest,
  scoreRound,
  NOT_A_JUDGE,
  sendResult,
  resetRound,
  undoResult,
  switchToReal,
  resultDigest,
  setFinalCall,
  setPassAnyway,
  roundZeroDigest,
  startWindow,
  submit,
  takePractice,
  withdraw,
} from "../src/diamonds/flow";
import type { Env } from "../src/env";

/**
 * A KV double. Stores raw strings, because this module reads both kinds out of
 * the same namespace — records as JSON, config values as plain text — and a
 * double that only did one would hide a mix-up between them.
 */
function kvDouble(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const kv = {
    get: async (key: string, type?: string) => {
      const raw = store.get(key);
      if (raw === undefined) return null;
      return type === "json" ? JSON.parse(raw) : raw;
    },
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
    list: async ({ prefix }: { prefix: string }) => ({
      keys: [...store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true as const,
      cursor: undefined,
    }),
  };
  return { kv, store };
}

function envWith(initial: Record<string, string> = {}) {
  const { kv, store } = kvDouble(initial);
  return {
    env: {
      KV: kv,
      GUILD_DANCE_ID: "g-dance",
      GUILD_COMMUNITY_ID: "g-community",
      CH_AUDITION_REVIEW: "audition-review",
      CH_DIAMONDS_BOT: "diamonds-bot",
    } as unknown as Env,
    store,
  };
}

/** The custom ids on whatever was last posted or edited, in order. */
const cardButtons = (call: { mock: { calls: unknown[][] } }, index = -1): string[] => {
  const payload = call.mock.calls.at(index)?.at(-1) as {
    components?: { components?: { custom_id?: string }[] }[];
  };
  return (payload.components ?? []).flatMap((row) =>
    (row.components ?? []).map((one) => one.custom_id ?? ""),
  );
};

/** The embed description of whatever was last posted or edited. */
const cardText = (call: { mock: { calls: unknown[][] } }, index = -1): string => {
  const calls = call.mock.calls;
  const payload = calls.at(index)?.at(-1) as {
    embeds?: { description?: string; fields?: { name: string; value: string }[]; footer?: { text: string } }[];
  };
  const embed = payload.embeds?.[0];
  return [
    embed?.description ?? "",
    ...(embed?.fields ?? []).map((f) => `${f.name}: ${f.value}`),
    embed?.footer?.text ?? "",
  ].join("\n");
};

const seed = (record: DiamondsRecord): [string, string] => [
  `dia:rec:${record.discordId}`,
  JSON.stringify(record),
];

const dancer = (over: Partial<DiamondsRecord> = {}): DiamondsRecord => ({
  discordId: "100",
  displayName: "Ada",
  cohort: "new",
  rounds: {},
  ...over,
});

/** The announced open date, which is also what the default resolves to. */
const TIMELINE: DiamondsTimeline = {
  opensAt: "2026-11-15T05:01:00.000Z",
};

const POLICY: DiamondsPolicy = {
  windowDays: 3,
  bar: 7.5,
  floor: 6,
  requiredSteps: 1,
  nudgeDays: 3,
  headsUpDays: 10,
  reviewMinDays: 1,
  reviewMaxDays: 5,
  minScores: 2,
  noticeDays: [20, 30, 60],
  retryMonths: 6,
  runDays: 60,
  weights: DEFAULT_WEIGHTS,
};

const CTX = panelContext(TIMELINE, POLICY);

/**
 * Round 1's target, as the directors set it when they put the piece up. The
 * before-number is theirs, not anything Round 0 produced.
 */
const sealed = {
  targetFixedAt: "2026-11-17T00:00:00.000Z",
  target: "elbows collapse on extensions",
  targetBefore: 4,
};

/** What `/director diamonds assign` carries for Round 1. */
const TARGET = { note: "elbows collapse on extensions", before: 4 };

/** Both directors have called it a pass; nothing has been sent yet. */
const bothPass = (at = "2026-11-17T00:00:00.000Z") => ({
  submittedAt: "2026-11-16T00:00:00.000Z",
  ballots: {
    d1: { verdict: "pass" as const, at },
    d2: { verdict: "pass" as const, at },
  },
});

/** A Round 0 that passed and has been told, which is what opens Round 1. */
const zeroPassed = (at = "2026-11-17T00:00:00.000Z") => ({
  submittedAt: "2026-11-16T00:00:00.000Z",
  ballots: {
    d1: { verdict: "pass" as const, at },
    d2: { verdict: "pass" as const, at },
  },
  outcome: "passed" as const,
  outcomeAt: at,
  resultSentAt: at,
});

/** Feedback they were told about *and opened* — the thing that opens Round 1. */
const feedbackSent = (at = "2026-11-18T00:00:00.000Z") => ({
  content: "A good season.",
  strengths: ["held the front line", "learned fast", "showed up"],
  growthAreas: ["arms"],
  writtenBy: "d1",
  submittedAt: at,
  deliveredAt: at,
});
/** A sweep that said nothing to anybody. */
/** The roster order the composed feedback follows. */
const DIRECTORS = ["d1", "d2"];
const quiet = {
  reminded: 0,
  nudged: 0,
  headsUp: 0,
  round0: 0,
  planned: 0,
  unread: 0,
  warned: 0,
  expired: 0,
  renewals: 0,
  lapsed: 0,
  blocked: 0,
  setHolds: 0,
};
/** A Round 0 cover, since registering is sending one. */
const COVER = "https://cover.example/ada";
const OPEN = new Date("2026-11-18T00:00:00Z");
/** The morning after, when they open the document. */
const REVIEWED = new Date("2026-11-19T09:00:00Z");
/** And later still, when they come back to it mid-window. */
const LATER = new Date("2026-11-24T09:00:00Z");

beforeEach(() => {
  // `mockReset` rather than `mockClear`, because a `mockResolvedValueOnce` that
  // a test queued and didn't consume survives `mockClear` and then fires inside
  // whichever test runs next — which is a failure that looks like a bug in the
  // code and isn't. Reset drops the queue, so the default has to be set again.
  sendDirectMessage.mockReset();
  sendDirectMessage.mockResolvedValue(true);
  postToChannelByName.mockClear();
  postToChannelByName.mockResolvedValue({ id: "msg1", channelId: "chan1" });
  editMessage.mockClear();
  alertDirectors.mockClear();
  removeRole.mockClear();
  removeRole.mockResolvedValue(undefined);
  addRole.mockClear();
  addRole.mockResolvedValue(undefined);
  // Nobody is a Diamond Director unless a test says so.
  memberRoles.mockClear();
  memberRoles.mockResolvedValue([]);
});

describe("the timeline", () => {
  it("opens at the start of its day", () => {
    // 00:01 in New York, which is what the announcement means by "opens NOV 15".
    expect(resolveTimeline({}, "America/New_York").opensAt).toBe("2026-11-15T05:01:00.000Z");
  });

  /**
   * Pins the fixture the rest of this file reasons about to the shipped
   * defaults, so a timeline change can't quietly leave every other test
   * asserting against dates nobody is running.
   */
  it("is the timeline the rest of these tests assume", () => {
    expect(resolveTimeline({}, "America/New_York")).toEqual(TIMELINE);
  });

  it("falls back to the announced day when an override is malformed", () => {
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(resolveTimeline({ opensAt: "Nov 15th" }, "America/New_York").opensAt).toBe(
      TIMELINE.opensAt,
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("takes an override that is a real date", async () => {
    const { env } = envWith({ "config:diamonds.opens": "2026-11-20" });
    expect((await getDiamondsTimeline(env)).opensAt).toBe("2026-11-20T05:01:00.000Z");
  });

  it("reads the bar from KV so it can move without a deploy", async () => {
    const { env } = envWith({ "config:diamonds_bar": "7.1" });
    const policy = await getDiamondsPolicy(env);
    expect(policy.bar).toBe(7.1);
    expect(policy.floor).toBe(6);
    expect(policy.reviewMinDays).toBe(1);
    expect(policy.reviewMaxDays).toBe(5);
  });

});

describe("setting the timeline before the flag goes on", () => {
  it("writes the date and reads the whole thing back", async () => {
    const { env } = envWith();
    expect((await setDiamondsTimeline(env, { opensAt: "2026-11-20" })).ok).toBe(true);
    const readout = await inspectDiamondsConfig(env);
    expect(readout.timeline.opensAt).toBe("2026-11-20T05:01:00.000Z");
    expect(readout.dateSources.opensAt).toBe("set");
    // And says which values are still whatever the code shipped with, because
    // that is the thing to check against the announcement before turning it on.
    expect(readout.policySources.diamonds_bar).toBe("default");
    expect(readout.enabled).toBe(false);
  });

  it("refuses anything that isn't a date", async () => {
    const { env } = envWith();
    expect((await setDiamondsTimeline(env, { opensAt: "Nov 15th" })).ok).toBe(false);
    expect((await setDiamondsTimeline(env, { opensAt: "2026-13-45" })).ok).toBe(false);
    expect((await setDiamondsTimeline(env, {})).ok).toBe(false);
  });

  it("warns when the Diamonds role isn't set, since everyone then counts as new", async () => {
    const { env } = envWith();
    expect((await inspectDiamondsConfig(env)).roleConfigured).toBe(false);
    const { env: configured } = envWith({ "config:role.diamonds": "123456789012345678" });
    expect((await inspectDiamondsConfig(configured)).roleConfigured).toBe(true);
  });

  it("the settings readout names the Diamond role, and says when diamond_role: changed it", async () => {
    const { env } = envWith({ "config:role.diamonds": "123456789012345678" });
    const text = (p: { content?: string; embeds?: { description?: string }[] }) =>
      JSON.stringify(p);
    const shown = text(configReadout(await inspectDiamondsConfig(env)) as never);
    expect(shown).toContain("<@&123456789012345678>");
    const changed = text(configReadout({ ...(await inspectDiamondsConfig(env)), roleChangedFrom: "999999999999999999" }) as never);
    expect(changed).toContain("changed from <@&999999999999999999>");
  });
});

describe("registering", () => {
  it("is idempotent, and reads as being on the list rather than an error", async () => {
    const { env } = envWith();
    await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, OPEN);
    const second = await register(env, "100", "Ada L", "new", COVER, TIMELINE, POLICY, OPEN);
    expect(second.ok).toBe(true);
    expect(second.ok && second.record.displayName).toBe("Ada L");
    // The cover from the first run stands; the second doesn't replace it.
    expect(second.ok && roundOf(second.record, 0).submittedAt).toBe(OPEN.toISOString());
  });

  /**
   * Registering *is* the Round 0 submission, so there is no longer a gap
   * between putting your name down and sending something — which was the state
   * people went quiet in.
   */
  it("records the cover as the submission", async () => {
    const { env } = envWith();
    const first = await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, OPEN);
    expect(first.ok && roundOf(first.record, 0).submissionUrl).toBe(COVER);
    expect(first.ok && roundOf(first.record, 0).submittedAt).toBe(OPEN.toISOString());
  });

  it("refuses a newcomer with no cover, and says what one is", async () => {
    const { env } = envWith();
    const result = await register(env, "100", "Ada", "new", undefined, TIMELINE, POLICY, OPEN);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/needs a link/);
    expect(result.ok === false && result.reason).toMatch(/last six months/);
  });

  it("refuses something that isn't a link", async () => {
    const { env } = envWith();
    expect(
      (await register(env, "100", "Ada", "new", "my google drive", TIMELINE, POLICY, OPEN)).ok,
    ).toBe(false);
  });

  /** A returning Diamond owes no cover, so they need pass nothing. */
  it("takes a returning Diamond with nothing at all", async () => {
    const { env } = envWith();
    const result = await register(env, "100", "Ada", "returning", undefined, TIMELINE, POLICY, OPEN);
    expect(result.ok).toBe(true);
    expect(result.ok && roundOf(result.record, 0).submittedAt).toBeUndefined();
  });

  it("doesn't touch a round that's already under way", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ rounds: { 1: { assignedPiece: "https://p", windowOpenedAt: "x" } } })),
      ]),
    );
    await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, OPEN);
    expect(roundOf((await getRecord(env, "100"))!, 1).windowOpenedAt).toBe("x");
  });

  /**
   * Registration used to shut on the shared close date. Nothing closes now —
   * membership is enforced per person, so a newcomer in February is just a
   * newcomer, and the only thing that can still turn anyone away is the retry
   * wait after an audition that didn't pass.
   */
  it("takes a newcomer long after the old close date", async () => {
    const { env } = envWith();
    const later = new Date("2027-02-01T00:00:00Z");
    expect((await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, later)).ok).toBe(
      true,
    );
  });

  it("holds someone who withdrew to the wait, same as a failure", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer())]));
    await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, OPEN);
    await withdraw(env, "100");

    const back = await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, OPEN);
    expect(back.ok).toBe(false);
    expect(back.ok === false && back.reason).toMatch(/6-month wait/);
    expect((await getRecord(env, "100"))?.withdrawnAt).toBeTruthy();
  });
});

/**
 * The directors' end of a submission. `#audition-review` already holds the
 * applicant and trainee videos, so this is one stack to work through rather
 * than a third place to remember to look.
 */
describe("the review card", () => {
  it("posts the video to #audition-review and remembers where it put it", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer())]));
    await submit(env, "100", 0, "https://cover", TIMELINE, POLICY, OPEN);

    expect(postToChannelByName).toHaveBeenCalledTimes(1);
    const [, guild, channel] = postToChannelByName.mock.calls[0]!;
    expect(guild).toBe("g-community");
    expect(channel).toBe("audition-review");
    expect(cardText(postToChannelByName)).toContain("https://cover");

    const entry = roundOf((await getRecord(env, "100"))!, 0);
    expect(entry.reviewMessageId).toBe("msg1");
    expect(entry.reviewChannelId).toBe("chan1");
  });

  it("says what the round still needs, and where the command works", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer())]));
    await submit(env, "100", 0, "https://cover", TIMELINE, POLICY, OPEN);
    const text = cardText(postToChannelByName);
    expect(text).toMatch(/Pass or fail/);
    expect(text).toMatch(/0 of 2 ballots/);
  });

  /**
   * The card hangs where both directors read it, so it is one more surface the
   * seal has to hold on — a number on it would anchor the second of them
   * exactly as a visible tally in the reply would.
   */
  it("shows a count and never a ballot while the round is open", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              0: zeroPassed(),
              1: {
                assignedPiece: "https://piece",
                windowOpenedAt: "2026-11-18T00:00:00.000Z",
                reviewMessageId: "msg1",
                reviewChannelId: "chan1",
              },
            },
            ...sealed,
            document: feedbackSent(),
          }),
        ),
      ]),
    );
    await submit(env, "100", 1, "https://after", TIMELINE, POLICY, OPEN);
    await scoreRound(env, "100", "d1", { targetScore: 8 }, POLICY, OPEN);

    const text = cardText(editMessage);
    expect(text).toMatch(/1 of 2 ballots/);
    expect(text).not.toContain("8.00");
    expect(text).not.toMatch(/Advances/);
  });

  it("with director_roles on, only Diamonds Directors score; a ballot already in stays", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              0: zeroPassed(),
              1: {
                assignedPiece: "https://piece",
                windowOpenedAt: "2026-11-18T00:00:00.000Z",
                reviewMessageId: "msg1",
                reviewChannelId: "chan1",
              },
            },
            ...sealed,
            document: feedbackSent(),
          }),
        ),
      ]),
    );
    await submit(env, "100", 1, "https://after", TIMELINE, POLICY, OPEN);
    // Cast before the switch: 201 isn't a Diamonds Director, and that's fine then.
    expect((await scoreRound(env, "100", "201", { targetScore: 8 }, POLICY, OPEN)).ok).toBe(true);

    await env.KV.put("config:features.director_roles", "true");
    await env.KV.put("config:diamonds_judge_ids.from_role", "202,203");
    const refused = await scoreRound(env, "100", "201", { targetScore: 9 }, POLICY, OPEN);
    expect(refused).toMatchObject({ ok: false, reason: NOT_A_JUDGE });

    const counted = await scoreRound(env, "100", "202", { targetScore: 8 }, POLICY, OPEN);
    expect(counted.ok).toBe(true);
    if (counted.ok) expect(counted.settled).toBeTruthy(); // 201's earlier ballot still counts
  });

  it("with director_roles on, the final call and pass anyway are Diamonds Directors' too", async () => {
    const { env } = envWith({ "config:features.director_roles": "true", "config:diamonds_judge_ids.from_role": "202" });
    expect(await setFinalCall(env, "100", "201", "pass", POLICY, OPEN)).toMatchObject({ ok: false, reason: NOT_A_JUDGE });
    expect(await setPassAnyway(env, "100", "201", true, POLICY, OPEN)).toMatchObject({ ok: false, reason: NOT_A_JUDGE });
  });

  it("puts the scores on once the round has settled", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              0: zeroPassed(),
              1: {
                assignedPiece: "https://piece",
                windowOpenedAt: "2026-11-18T00:00:00.000Z",
                submittedAt: "2026-11-19T00:00:00.000Z",
                submissionUrl: "https://after",
                reviewMessageId: "msg1",
                reviewChannelId: "chan1",
                feedback: { d1: { text: "Arms much better.", at: "x" } },
                ballots: { d1: { targetScore: 8, at: "2026-11-19T00:00:00.000Z" } },
              },
            },
            ...sealed,
            document: feedbackSent(),
          }),
        ),
      ]),
    );
    await scoreRound(env, "100", "d2", { targetScore: 8 }, POLICY, OPEN);

    const text = cardText(editMessage);
    expect(text).toMatch(/4\.00 → 8\.00/);
    expect(text).toMatch(/Advances/);
    expect(text).toMatch(/settled, not sent/);
  });

  /**
   * Round 1's card is unreadable without these two: a video of someone dancing
   * says nothing until you know which one thing you are watching, and what it
   * looked like before.
   */
  it("carries Round 1's target and its fixed before-number", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              0: zeroPassed(),
              1: {
                assignedPiece: "https://piece",
                windowOpenedAt: "2026-11-18T00:00:00.000Z",
              },
            },
            ...sealed,
            document: feedbackSent(),
          }),
        ),
      ]),
    );
    await submit(env, "100", 1, "https://after", TIMELINE, POLICY, OPEN);
    const text = cardText(postToChannelByName);
    expect(text).toContain("elbows collapse on extensions");
    expect(text).toContain("4.00/10");
  });

  it("replaces the video on the card it already has, rather than posting twice", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              0: {
                submittedAt: "2026-11-16T00:00:00.000Z",
                submissionUrl: "https://first",
                reviewMessageId: "msg1",
                reviewChannelId: "chan1",
              },
            },
          }),
        ),
      ]),
    );
    await submit(env, "100", 0, "https://second", TIMELINE, POLICY, OPEN);

    expect(postToChannelByName).not.toHaveBeenCalled();
    expect(editMessage).toHaveBeenCalledTimes(1);
    expect(cardText(editMessage)).toContain("https://second");
  });

  /**
   * The submission is written before the card is posted, so a Discord failure
   * degrades to how the process worked before the card existed.
   */
  it("keeps the submission when the card can't be posted, and says so", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer())]));
    postToChannelByName.mockRejectedValueOnce(new Error("no such channel"));

    const result = await submit(env, "100", 0, "https://cover", TIMELINE, POLICY, OPEN);
    expect(result.ok).toBe(true);
    expect(roundOf((await getRecord(env, "100"))!, 0).submissionUrl).toBe("https://cover");
    expect(alertDirectors).toHaveBeenCalledTimes(1);
    expect(String(alertDirectors.mock.calls[0]?.[1])).toMatch(/submission is\s+recorded/);
  });

  /** A stale card is bad; a scoring command that reports failure is worse. */
  it("doesn't fail a ballot because the card couldn't be edited", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              0: {
                submittedAt: "2026-11-16T00:00:00.000Z",
                reviewMessageId: "msg1",
                reviewChannelId: "chan1",
              },
            },
          }),
        ),
      ]),
    );
    editMessage.mockRejectedValueOnce(new Error("message gone"));

    const result = await scoreRound(env, "100", "d1", { verdict: "pass" }, POLICY, OPEN);
    expect(result.ok).toBe(true);
    expect(roundOf((await getRecord(env, "100"))!, 0).ballots?.d1?.verdict).toBe("pass");
  });

  it("marks the card sent once the result has gone out", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              0: zeroPassed(),
              1: {
                assignedPiece: "https://piece",
                windowOpenedAt: "2026-11-18T00:00:00.000Z",
                submittedAt: "2026-11-19T00:00:00.000Z",
                submissionUrl: "https://after",
                reviewMessageId: "msg1",
                reviewChannelId: "chan1",
                feedback: { d1: { text: "Arms much better.", at: "x" } },
                ballots: {
                  d1: { targetScore: 8, at: "2026-11-19T00:00:00.000Z" },
                  d2: { targetScore: 8, at: "2026-11-19T00:00:00.000Z" },
                },
              },
            },
            ...sealed,
            document: feedbackSent(),
          }),
        ),
      ]),
    );
    const result = await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    expect(result.ok).toBe(true);

    const text = cardText(editMessage);
    expect(text).toMatch(/Result sent/);
    expect(text).toMatch(/result sent/);
    // Keeps what happened, numbers and all, rather than a bare "Settled."
    expect(text).toMatch(/6\.50 → 8\.00|→ 8\.00/);
    expect(text).toMatch(/Advance/);
  });
});

/**
 * The card's buttons are the point of putting it in that channel at all:
 * `/diamonds` is registered to the dance guild and the card hangs in the
 * community one, so a command named on it is a command you have to go
 * elsewhere to run.
 */
describe("the review card's buttons", () => {
  it("gives Round 0 a pass, a fail and the document", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer())]));
    await submit(env, "100", 0, "https://cover", TIMELINE, POLICY, OPEN);

    expect(cardButtons(postToChannelByName)).toEqual([
      "dia|verdict|100:pass",
      "dia|verdict|100:fail",
      "dia|doc|100",
    ]);
  });

  /**
   * No round in any of them. A button lives as long as its message, so the
   * round is derived from the record when it's pressed — a card from last week
   * with `:1` baked in would take a Round 1 ballot on a Round 2 video.
   */
  it("names the dancer and never the round", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              0: zeroPassed(),
              1: { assignedPiece: "https://piece", windowOpenedAt: "2026-11-18T00:00:00.000Z" },
            },
            ...sealed,
            document: feedbackSent(),
          }),
        ),
      ]),
    );
    await submit(env, "100", 1, "https://after", TIMELINE, POLICY, OPEN);

    const ids = cardButtons(postToChannelByName);
    expect(ids).toEqual(["dia|score|100", "dia|note|100"]);
    expect(ids.every((one) => !/\|\d$/.test(one))).toBe(true);
  });

  /** The send button is a read-back, never a send — it is the irreversible step. */
  it("offers the read-back only once the round has settled", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              0: zeroPassed(),
              1: {
                assignedPiece: "https://piece",
                windowOpenedAt: "2026-11-18T00:00:00.000Z",
                submittedAt: "2026-11-19T00:00:00.000Z",
                submissionUrl: "https://after",
                reviewMessageId: "msg1",
                reviewChannelId: "chan1",
                feedback: { d1: { text: "Arms much better.", at: "x" } },
                ballots: { d1: { targetScore: 8, at: "2026-11-19T00:00:00.000Z" } },
              },
            },
            ...sealed,
            document: feedbackSent(),
          }),
        ),
      ]),
    );
    await scoreRound(env, "100", "d2", { targetScore: 8 }, POLICY, OPEN);
    expect(cardButtons(editMessage)).toContain("dia|preview|100");
  });

  it("takes every button off once the result has gone", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              0: zeroPassed(),
              1: {
                assignedPiece: "https://piece",
                windowOpenedAt: "2026-11-18T00:00:00.000Z",
                submittedAt: "2026-11-19T00:00:00.000Z",
                submissionUrl: "https://after",
                reviewMessageId: "msg1",
                reviewChannelId: "chan1",
                feedback: { d1: { text: "Arms much better.", at: "x" } },
                ballots: {
                  d1: { targetScore: 8, at: "2026-11-19T00:00:00.000Z" },
                  d2: { targetScore: 8, at: "2026-11-19T00:00:00.000Z" },
                },
              },
            },
            ...sealed,
            document: feedbackSent(),
          }),
        ),
      ]),
    );
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    expect(cardButtons(editMessage)).toEqual([]);
  });

  it("offers to rewrite a document that exists", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              0: {
                submittedAt: "2026-11-16T00:00:00.000Z",
                reviewMessageId: "msg1",
                reviewChannelId: "chan1",
              },
            },
          }),
        ),
      ]),
    );
    await fileFeedback(
      env,
      "100",
      {
        content: "Clean lines.",
        strengths: ["a", "b", "c"],
        growthAreas: ["arms"],
      },
      "d1",
      TIMELINE,
      POLICY,
      OPEN,
    );
    expect(cardText(editMessage)).toMatch(/Feedback:\*\* written by <@d1>/);
    expect(cardButtons(editMessage)).toContain("dia|doc|100");
  });

  /** Every new action has to survive the round trip through a custom id. */
  it("parses each of its own ids back", () => {
    for (const id of [
      "dia|verdict|100:pass",
      "dia|score|100",
      "dia|score-save|100",
      "dia|doc|100",
      "dia|note|100",
      "dia|preview|100",
    ]) {
      expect(parseDiamondsCustomId(id)).not.toBeNull();
    }
    expect(parseDiamondsCustomId("dia|verdict|")).toBeNull();
  });
});

/**
 * Membership, which is the only thing on the record that outlives the audition.
 */
describe("membership", () => {
  const eights = {
    technicality: 8,
    execution: 8,
    performance: 8,
    musicality: 8,
  } as const;

  /** Everything done but the Round 2 result. */
  const finalist = (over: Partial<DiamondsRecord> = {}): DiamondsRecord =>
    dancer({
      rounds: {
        0: zeroPassed(),
        1: {
          submittedAt: "2026-11-19T00:00:00.000Z",
          resultSentAt: "2026-11-20T00:00:00.000Z",
          outcome: "advanced",
        },
        2: {
          assignedPiece: "https://final",
          windowOpenedAt: "2026-11-21T00:00:00.000Z",
          submittedAt: "2026-11-22T00:00:00.000Z",
          submissionUrl: "https://mine",
          ballots: {
            d1: { scores: { ...eights }, at: "2026-11-23T00:00:00.000Z" },
            d2: { scores: { ...eights }, at: "2026-11-23T00:00:00.000Z" },
          },
          // A written note, because no result goes out without one — the
          // scores never reach the dancer, so this is the whole message.
          feedback: { d1: { text: "Lines held all the way through.", at: "x" } },
        },
      },
      ...sealed,
      document: feedbackSent(),
      ...over,
    });

  it("starts membership when the pass is sent, and sets the date from it", async () => {
    const { env } = envWith(Object.fromEntries([seed(finalist())]));
    const sent = new Date("2026-11-24T12:00:00Z");

    const result = await sendResult(env, "100", DIRECTORS, CTX, POLICY, sent);
    expect(result.ok && result.outcome).toBe("passed");

    const stored = (await getRecord(env, "100"))!;
    expect(stored.memberSince).toBe(sent.toISOString());
    // November, so the January two years out.
    expect(stored.enforcedAt).toBe("2028-01-01T05:00:00.000Z");
  });

  /**
   * Said once, at the one moment it is unambiguously good news. First hearing
   * of it sixty days before it expires would make it an eviction notice.
   */
  it("tells them the date inside the message that welcomes them", async () => {
    const { env } = envWith(Object.fromEntries([seed(finalist())]));
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));

    const sent = String(sendDirectMessage.mock.calls.at(-1)?.[2]?.content);
    expect(sent).toMatch(/You've passed/);
    expect(sent).toMatch(/membership runs to/);
  });

  /**
   * Keyed by rung, so a renewed member carrying last term's markers would have
   * every rung of the new term already marked sent — and would never be warned
   * again. The bug can't fire until re-auditions exist; the guard goes in with
   * the thing it guards.
   */
  it("starts the ladder over when the date moves", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          finalist({
            renewalNoticedAt: {
              "60": "2026-01-01T00:00:00.000Z",
              "30": "2026-02-01T00:00:00.000Z",
              "20": "2026-02-10T00:00:00.000Z",
            },
          }),
        ),
      ]),
    );
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));
    expect((await getRecord(env, "100"))?.renewalNoticedAt).toBeUndefined();
  });

  it("gives a Diamond Director no date to be chased about", async () => {
    const { env } = envWith({
      "config:role.diamonds_director": "role-judge",
      ...Object.fromEntries([seed(finalist({ discordId: "d1" }))]),
    });
    memberRoles.mockResolvedValue(["role-judge"]);
    await sendResult(env, "d1", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));

    const stored = (await getRecord(env, "d1"))!;
    expect(roundOf(stored, 2).outcome).toBe("passed");
    expect(stored.enforcedAt).toBeUndefined();
  });

  /**
   * The role is the only effect of passing that happens outside the bot, and it
   * had been missing: the record said Diamond and Discord didn't.
   */
  it("adds the Diamonds role when someone passes", async () => {
    const { env } = envWith({
      "config:role.diamonds": "role-diamonds",
      ...Object.fromEntries([seed(finalist())]),
    });
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));
    expect(addRole).toHaveBeenCalledWith(env, "g-dance", "100", "role-diamonds");
  });

  /** Like a Clubs pass: the Directory's subunit cell is written the next morning without asking. */
  it("marks the Directory's subunit cell due when the pass puts the role on", async () => {
    const { env } = envWith({
      "config:role.diamonds": "role-diamonds",
      "config:features.subunit_sync": "true",
      ...Object.fromEntries([seed(finalist())]),
    });
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));
    expect(await env.KV.get("activity:subunit-due:100")).toBeTruthy();
  });

  it("marks nothing for a renewing Diamond who already had the role", async () => {
    memberRoles.mockResolvedValue(["role-diamonds"]);
    const { env } = envWith({
      "config:role.diamonds": "role-diamonds",
      "config:features.subunit_sync": "true",
      ...Object.fromEntries([seed(finalist())]),
    });
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));
    expect(await env.KV.get("activity:subunit-due:100")).toBeNull();
  });

  /** And a result that's been decided still reaches them if the role doesn't. */
  it("sends the result even when the role can't be added", async () => {
    const { env } = envWith(Object.fromEntries([seed(finalist())]));
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));
    expect(sent.ok).toBe(true);
    expect(addRole).not.toHaveBeenCalled();
    expect((await getRecord(env, "100"))!.enforcedAt).toBeTruthy();
  });

  it("gives nothing to someone who didn't pass", async () => {
    const low = { technicality: 5, execution: 5, performance: 5, musicality: 5 } as const;
    const { env } = envWith(
      Object.fromEntries([
        seed(
          finalist({
            rounds: {
              ...finalist().rounds,
              2: {
                ...finalist().rounds[2]!,
                ballots: {
                  d1: { scores: { ...low }, at: "2026-11-23T00:00:00.000Z" },
                  d2: { scores: { ...low }, at: "2026-11-23T00:00:00.000Z" },
                },
              },
            },
          }),
        ),
      ]),
    );
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));

    const stored = (await getRecord(env, "100"))!;
    expect(stored.memberSince).toBeUndefined();
    expect(stored.enforcedAt).toBeUndefined();
  });

  /** A role with no date behind it is one the sweep never enforces. */
  it("takes the role back off when the result DM fails", async () => {
    const { env } = envWith({
      "config:role.diamonds": "role-diamonds",
      ...Object.fromEntries([seed(finalist())]),
    });
    memberRoles.mockResolvedValueOnce([]);
    sendDirectMessage.mockResolvedValueOnce(false);
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));
    expect(sent.ok).toBe(false);
    expect(removeRole).toHaveBeenCalledWith(env, "g-dance", "100", "role-diamonds");
    expect((await getRecord(env, "100"))!.enforcedAt).toBeUndefined();
  });

  it("leaves a renewing member's role alone when the DM fails", async () => {
    const { env } = envWith({
      "config:role.diamonds": "role-diamonds",
      ...Object.fromEntries([seed(finalist())]),
    });
    memberRoles.mockResolvedValueOnce(["role-diamonds"]);
    sendDirectMessage.mockResolvedValueOnce(false);
    removeRole.mockClear();
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));
    expect(removeRole).not.toHaveBeenCalled();
  });

  it("says so when Discord refused the role", async () => {
    const { env } = envWith({
      "config:role.diamonds": "role-diamonds",
      ...Object.fromEntries([seed(finalist())]),
    });
    addRole.mockRejectedValueOnce(new Error("Discord 403"));
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));
    expect(sent.ok && sent.warning).toMatch(/role didn't go on/);
  });

  /** What was read back is what goes out, or nothing does. */
  it("sends only what was read back", async () => {
    const { env } = envWith(Object.fromEntries([seed(finalist())]));
    const notes = composeFeedback(roundOf(finalist(), 2), DIRECTORS).trim();
    const now = new Date("2026-11-24T12:00:00Z");

    const stale = await sendResult(env, "100", DIRECTORS, CTX, POLICY, now, {
      round: 2,
      digest: readBackDigest(2, "failed", notes),
    });
    expect(stale.ok).toBe(false);
    expect(!stale.ok && stale.reason).toMatch(/Out of date — nothing was sent/);
    expect(sendDirectMessage).not.toHaveBeenCalled();

    const fresh = await sendResult(env, "100", DIRECTORS, CTX, POLICY, now, {
      round: 2,
      digest: readBackDigest(2, "passed", notes),
    });
    expect(fresh.ok).toBe(true);
  });

  it("refuses a second Send while the first is still going", async () => {
    const { env } = envWith({
      ...Object.fromEntries([seed(finalist())]),
      "sending:dia:100": "x",
    });
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));
    expect(sent.ok).toBe(false);
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });

  it("sends once when the other director presses Send mid-send", async () => {
    const { env } = envWith(Object.fromEntries([seed(finalist())]));
    const now = new Date("2026-11-24T12:00:00Z");
    let second: Awaited<ReturnType<typeof sendResult>> | undefined;
    // The second press arrives while the first is still DMing.
    sendDirectMessage.mockImplementationOnce(async () => {
      second = await sendResult(env, "100", DIRECTORS, CTX, POLICY, now);
      return true;
    });
    const first = await sendResult(env, "100", DIRECTORS, CTX, POLICY, now);
    expect(first.ok).toBe(true);
    expect(second?.ok).toBe(false);
    expect(sendDirectMessage).toHaveBeenCalledTimes(1);
  });
});

/**
 * Registering again is the door. One door rather than a second command: a
 * dancer who has finished and wants another go looks for the thing they used
 * the first time.
 */
describe("registering again", () => {
  const finished = (): DiamondsRecord =>
    dancer({
      registeredAt: "2026-10-01T00:00:00.000Z",
      rounds: {
        0: zeroPassed(),
        1: { submittedAt: "a", resultSentAt: "b", outcome: "advanced" },
        2: { submittedAt: "c", resultSentAt: "d", outcome: "passed" },
      },
      ...sealed,
      document: feedbackSent(),
      memberSince: "2026-11-24T00:00:00.000Z",
      enforcedAt: "2028-01-01T05:00:00.000Z",
    });

  it("archives the finished audition and starts a clean one", async () => {
    const { env } = envWith(Object.fromEntries([seed(finished())]));
    const again = new Date("2027-06-01T12:00:00Z");

    const result = await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, again);
    expect(result.ok).toBe(true);

    const stored = (await getRecord(env, "100"))!;
    expect(stored.history).toHaveLength(1);
    expect(stored.cohort).toBe("returning");
    expect(stored.enforcedAt).toBe("2028-01-01T05:00:00.000Z");
    expect(stored.targetFixedAt).toBeUndefined();

    // Clean apart from the new audition's review card, which goes up on
    // registration — a returning Diamond is reviewable the moment they're on
    // the list, since their Round 0 is decided on the season already watched.
    expect(Object.keys(stored.rounds)).toEqual(["0"]);
    expect(roundOf(stored, 0).submittedAt).toBeUndefined();
    expect(roundOf(stored, 0).reviewMessageId).toBe("msg1");
  });

  /**
   * Someone who withdrew part-way and came back is picking up where they left
   * off, not starting again — which is what this always did.
   */
  /**
   * A director overriding a withdrawal is almost always fixing a mistake, so
   * that door restores the audition. The dancer's own door starts a new one.
   */
  it("lets a director restore an audition that was dropped", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: { 0: zeroPassed(), 1: { assignedPiece: "https://piece" } },
            ...sealed,
            document: feedbackSent(),
            withdrawnAt: "2026-12-01T00:00:00.000Z",
          }),
        ),
      ]),
    );
    await addEntry(env, "100", "new", 1, TIMELINE, POLICY, OPEN);

    const stored = (await getRecord(env, "100"))!;
    expect(stored.history).toBeUndefined();
    expect(roundOf(stored, 1).assignedPiece).toBe("https://piece");
    expect(stored.withdrawnAt).toBeUndefined();
  });

  /** The reset runs, and then the cohort the director chose wins. */
  it("lets a director add a finished member back with a cohort of their choosing", async () => {
    const { env } = envWith(Object.fromEntries([seed(finished())]));
    const result = await addEntry(env, "100", "new", 0, TIMELINE, POLICY, new Date("2027-06-01T12:00:00Z"));
    expect(result.ok).toBe(true);

    const stored = (await getRecord(env, "100"))!;
    expect(stored.history).toHaveLength(1);
    expect(stored.rounds).toEqual({});
    expect(stored.cohort).toBe("new");
  });

  /** Round 0 for a renewing member is the application and current feedback. */
  it("asks a renewing member for nothing and opens their feedback", async () => {
    const { env } = envWith(Object.fromEntries([seed(finished())]));
    await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, new Date("2027-06-01T12:00:00Z"));
    const stored = (await getRecord(env, "100"))!;

    expect((await submit(env, "100", 0, "https://nope", TIMELINE, POLICY, new Date("2027-06-02T12:00:00Z"))).ok).toBe(false);
    expect(statusPanel(stored, 0, CTX, new Date("2027-06-02T12:00:00Z")).content).toMatch(
      /renewal is in/,
    );
    expect(statusPanel(stored, 0, CTX, new Date("2027-06-02T12:00:00Z")).content).toMatch(
      /audition 2/,
    );
  });
});

describe("the renewal notices", () => {
  const member = (over: Partial<DiamondsRecord> = {}): DiamondsRecord =>
    dancer({
      rounds: { 0: zeroPassed(), 2: { resultSentAt: "2027-11-15T00:00:00.000Z", outcome: "passed" } },
      document: feedbackSent(),
      memberSince: "2027-11-15T00:00:00.000Z",
      enforcedAt: "2029-01-01T05:00:00.000Z",
      ...over,
    });

  it("says nothing while the date is months off", async () => {
    const { env } = envWith(Object.fromEntries([seed(member())]));
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2028-09-01T12:00:00Z"));
    expect(run).toEqual(quiet);
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });

  it("sends the two-month notice, once", async () => {
    const { env } = envWith(Object.fromEntries([seed(member())]));
    const day = new Date("2028-11-05T12:00:00Z");

    expect(await runDiamondsSweep(env, TIMELINE, POLICY, day)).toEqual({
      ...quiet,
      renewals: 1,
    });
    expect(String(sendDirectMessage.mock.calls[0]?.[2]?.content)).toMatch(
      /membership runs to/,
    );
    expect((await getRecord(env, "100"))?.renewalNoticedAt?.["60"]).toBeTruthy();

    sendDirectMessage.mockClear();
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, day)).toEqual(quiet);
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });

  /**
   * A sweep that was down for a fortnight sends the urgent rung and marks the
   * gentle ones off, rather than working through the ladder a day at a time.
   */
  it("sends only the most urgent rung, and retires the rest", async () => {
    const { env } = envWith(Object.fromEntries([seed(member())]));
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2028-12-20T12:00:00Z"));

    const sent = String(sendDirectMessage.mock.calls[0]?.[2]?.content);
    expect(sent).toMatch(/12 days/);
    expect(sent).toMatch(/the Diamonds role comes off/);

    const marked = (await getRecord(env, "100"))?.renewalNoticedAt ?? {};
    expect(Object.keys(marked).sort()).toEqual(["20", "30", "60"]);
  });

  /** The gentle one never says it. Three removal warnings is none. */
  it("doesn't threaten removal two months out", async () => {
    const { env } = envWith(Object.fromEntries([seed(member())]));
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2028-11-05T12:00:00Z"));
    expect(String(sendDirectMessage.mock.calls[0]?.[2]?.content)).not.toMatch(/come off/);
  });

  /** Past the date there is nothing left to warn about — it's revoked instead. */
  it("stops warning once the date has gone by", async () => {
    const { env } = envWith(Object.fromEntries([seed(member())]));
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-01-15T12:00:00Z"));
    expect(run.renewals).toBe(0);
  });

  /** They're doing the thing the notice would be asking for. */
  it("goes quiet while they're mid-re-audition", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(member({
          registeredAt: "2028-11-20T00:00:00.000Z",
          rounds: { 0: { submittedAt: "2028-12-01T00:00:00.000Z", submissionUrl: "https://again" } },
        })),
      ]),
    );
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2028-12-20T12:00:00Z"));
    expect(run.renewals).toBe(0);
  });

  /**
   * The two directors are Diamonds too, and their renewal is a formality —
   * they're the ones judging it. Chasing them for a verdict they would have to
   * give themselves is the bot chasing its own judges.
   */
  it("doesn't chase a Diamond Director about their own renewal", async () => {
    const { env } = envWith({
      "config:role.diamonds_director": "role-judge",
      ...Object.fromEntries([seed(member({ discordId: "d1" }))]),
    });
    memberRoles.mockResolvedValue(["role-judge"]);
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2028-12-20T12:00:00Z"));
    expect(run.renewals).toBe(0);
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });

  /**
   * And it is the *role* that exempts, not being a director. The director list
   * runs rank 7's cycles and rank 12's auditions too, so someone on it who
   * doesn't judge Diamonds owes their renewal like anyone else.
   */
  it("still chases a director who doesn't judge Diamonds", async () => {
    const { env } = envWith({
      "config:role.diamonds_director": "role-judge",
      ...Object.fromEntries([seed(member({ discordId: "d1" }))]),
    });
    memberRoles.mockResolvedValue(["some-other-role"]);
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2028-12-20T12:00:00Z"));
    expect(run.renewals).toBe(1);
  });

  /** No role configured means nobody is exempt, which is the safe direction. */
  it("chases everybody when the judge role isn't set", async () => {
    const { env } = envWith(Object.fromEntries([seed(member({ discordId: "d1" }))]));
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2028-12-20T12:00:00Z"));
    expect(run.renewals).toBe(1);
  });

  /** Forgetting the list chases everybody rather than nobody. */
  it("chases everyone when no director list is given", async () => {
    const { env } = envWith(Object.fromEntries([seed(member({ discordId: "d1" }))]));
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2028-12-20T12:00:00Z"));
    expect(run.renewals).toBe(1);
  });

  /**
   * Withdrawing stops the renewal reminders too: they dropped their renewal
   * audition and know where they stand. The membership still ends on its date.
   */
  it("doesn't remind a member who dropped their re-audition", async () => {
    const { env } = envWith(
      Object.fromEntries([seed(member({ withdrawnAt: "2028-06-01T00:00:00.000Z" }))]),
    );
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2028-12-20T12:00:00Z"));
    expect(run).toEqual(quiet);
  });

  it("stops the round reminders for someone who withdrew", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            withdrawnAt: "2028-06-01T00:00:00.000Z",
            rounds: {
              0: zeroPassed(),
              1: {
                assignedPiece: "https://piece",
                // A window closing tomorrow, which would otherwise be reminded.
                windowOpenedAt: "2028-12-18T12:00:00.000Z",
              },
            },
            ...sealed,
            document: feedbackSent(),
          }),
        ),
      ]),
    );
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2028-12-20T12:00:00Z"));
    expect(run).toEqual(quiet);
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });

  /** Dropping it costs them nothing that membership depends on. */
  it("keeps the membership through a withdrawal", async () => {
    const { env } = envWith(Object.fromEntries([seed(member())]));
    await withdraw(env, "100");
    const stored = (await getRecord(env, "100"))!;
    expect(stored.memberSince).toBe("2027-11-15T00:00:00.000Z");
    expect(stored.enforcedAt).toBe("2029-01-01T05:00:00.000Z");
  });
});

/**
 * The only thing in this system that changes something outside the bot, and the
 * reason it runs daily rather than twice a year: with nine to fifteen months and
 * three warnings, reaching the date at all is rare, so this is a trickle of at
 * most a person or two rather than a mass event needing a dry run.
 */
describe("membership running out", () => {
  const ROLE = { "config:role.diamonds": "role-diamonds" };

  const member = (over: Partial<DiamondsRecord> = {}): DiamondsRecord =>
    dancer({
      rounds: { 0: zeroPassed(), 2: { resultSentAt: "2027-11-15T00:00:00.000Z", outcome: "passed" } },
      document: feedbackSent(),
      memberSince: "2027-11-15T00:00:00.000Z",
      enforcedAt: "2029-01-01T05:00:00.000Z",
      renewalNoticedAt: { "60": "x", "30": "y", "20": "z" },
      ...over,
    });

  const AFTER = new Date("2029-01-01T12:00:00Z");

  it("takes the role off, records it, and tells them", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(member())]) });
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);

    expect(run.lapsed).toBe(1);
    expect(removeRole).toHaveBeenCalledWith(
      expect.anything(),
      "g-dance",
      "100",
      "role-diamonds",
    );
    expect(String(sendDirectMessage.mock.calls[0]?.[2]?.content)).toMatch(
      /membership has ended/,
    );
  });

  it("clears the membership and keeps the fact", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(member())]) });
    await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);

    const stored = (await getRecord(env, "100"))!;
    expect(stored.lapsedAt).toBe(AFTER.toISOString());
    expect(stored.memberSince).toBeUndefined();
    expect(stored.enforcedAt).toBeUndefined();
    expect(stored.renewalNoticedAt).toBeUndefined();
  });

  /** Never silent: a role coming off somebody is something the directors hear. */
  it("tells the directors every time", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(member())]) });
    await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
    expect(String(alertDirectors.mock.calls[0]?.[1])).toMatch(/has come off Diamonds/);
  });

  /** Someone who never re-auditioned is told so, and that they can go again any time. */
  it("says 'no re-audition' only when there wasn't one", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(member())]) });
    await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
    expect(String(alertDirectors.mock.calls[0]?.[1])).toMatch(/with no re-audition/);
    expect(String(sendDirectMessage.mock.calls[0]?.[2]?.content)).toMatch(/whenever you like/);
  });

  /**
   * A failed re-audition starts the wait, so "whenever you like" was wrong for
   * exactly the people most likely to read it, and "no re-audition" was wrong
   * for the directors.
   */
  it("says how a failed re-audition ended, and when they can go again", async () => {
    const failed = member({
      registeredAt: "2028-11-20T00:00:00.000Z",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2028-11-22T00:00:00.000Z" },
        1: { submittedAt: "2028-12-01T00:00:00.000Z", resultSentAt: "2028-12-05T00:00:00.000Z", outcome: "failed" },
      },
    });
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(failed)]) });
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
    expect(run.lapsed).toBe(1);
    const dm = String(sendDirectMessage.mock.calls.at(-1)?.[2]?.content);
    expect(dm).toMatch(/re-audition didn't pass/);
    expect(dm).toMatch(/You can re-audition from <t:\d+:D>/);
    expect(dm).not.toMatch(/whenever you like/);
    const alert = String(alertDirectors.mock.calls.at(-1)?.[1]);
    expect(alert).toMatch(/their re-audition didn't pass/);
    expect(alert).not.toMatch(/no re-audition/);
  });

  it("names a withdrawn re-audition", async () => {
    const dropped = member({ registeredAt: "2028-11-20T00:00:00.000Z", withdrawnAt: "2028-12-01T00:00:00.000Z", rounds: {} });
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(dropped)]) });
    await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
    expect(String(alertDirectors.mock.calls.at(-1)?.[1])).toMatch(/withdrew from their re-audition/);
    expect(String(sendDirectMessage.mock.calls.at(-1)?.[2]?.content)).not.toMatch(/whenever you like/);
  });

  /** A grant on top of an audition that had already failed: that wasn't a re-audition. */
  it("doesn't call an audition from before the membership a re-audition", async () => {
    const old = member({
      registeredAt: "2027-06-01T00:00:00.000Z",
      memberSince: "2027-11-15T00:00:00.000Z",
      rounds: { 0: { ...zeroPassed(), resultSentAt: "2027-06-03T00:00:00.000Z" }, 1: { resultSentAt: "2027-07-01T00:00:00.000Z", outcome: "failed" } },
    });
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(old)]) });
    await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
    expect(String(alertDirectors.mock.calls.at(-1)?.[1])).toMatch(/with no re-audition/);
  });

  /** And the hold that grant now gets still ends with their 60 days. */
  it("takes the role off once a granted member's own 60 days run out", async () => {
    const granted = member({
      registeredAt: "2028-10-20T00:00:00.000Z",
      memberSince: "2028-10-25T00:00:00.000Z",
      rounds: { 0: { ...zeroPassed(), resultSentAt: "2028-10-22T00:00:00.000Z" } },
    });
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(granted)]) });
    const first = await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
    expect(first.expired).toBe(1);
    const next = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-01-02T12:00:00Z"));
    expect(next.lapsed).toBe(1);
    expect(String(alertDirectors.mock.calls.at(-1)?.[1])).toMatch(/ran out of time/);
  });

  /**
   * The Jan 1 bug: a Diamond put on the books with `grant` after they had
   * already registered had a membership that started after the registration,
   * so their audition didn't count as a renewal and the role came off on the
   * date in the middle of it.
   */
  it("keeps the role of someone granted after they registered, while they audition", async () => {
    const granted = member({
      registeredAt: "2028-12-01T00:00:00.000Z",
      memberSince: "2028-12-10T00:00:00.000Z",
      rounds: { 0: { ...zeroPassed(), resultSentAt: "2028-12-03T00:00:00.000Z" } },
    });
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(granted)]) });
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
    expect(run.lapsed).toBe(0);
    expect(removeRole).not.toHaveBeenCalled();
    expect((await getRecord(env, "100"))!.enforcedAt).toBe("2029-01-01T05:00:00.000Z");
  });

  describe("kept on for a Diamonds set", () => {
    const HOLD = { "config:features.diamonds_set_hold": "true" };
    const set = (over: Record<string, unknown> = {}, cast: Record<string, unknown> = {}) => ({
      "dance:s1": JSON.stringify({ id: "s1", name: "Wings", test: false, diamonds: { openTo: "diamonds" }, ...over }),
      "dance-cast:s1": JSON.stringify({
        danceId: "s1", pool: ["100"], final: ["100"], names: {}, pays: {},
        locked: { by: "d", at: "2028-12-01T00:00:00.000Z" }, updatedAt: "x", ...cast,
      }),
    });

    it("keeps the role while they're cast in a running set, and says so once", async () => {
      const { env } = envWith({ ...ROLE, ...HOLD, ...set(), ...Object.fromEntries([seed(member())]) });
      const run = await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
      expect(run.lapsed).toBe(0);
      expect(run.setHolds).toBe(1);
      expect(removeRole).not.toHaveBeenCalled();
      expect(String(sendDirectMessage.mock.calls.at(-1)?.[2]?.content)).toMatch(/keep the Diamonds role until it's\s+finished/);
      expect(String(alertDirectors.mock.calls.at(-1)?.[1])).toMatch(/cast in \*\*Wings\*\*/);
      const stored = (await getRecord(env, "100"))!;
      expect(stored.setHold?.sets).toEqual(["Wings"]);
      expect(stored.enforcedAt).toBe("2029-01-01T05:00:00.000Z");

      const dms = sendDirectMessage.mock.calls.length;
      await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-01-02T12:00:00Z"));
      expect(sendDirectMessage.mock.calls.length).toBe(dms);
    });

    it("takes it off the morning after the set is finished", async () => {
      const { env, store } = envWith({ ...ROLE, ...HOLD, ...set(), ...Object.fromEntries([seed(member())]) });
      await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
      const cast = JSON.parse(store.get("dance-cast:s1")!);
      store.set("dance-cast:s1", JSON.stringify({ ...cast, finished: { by: "d", at: "2029-02-01T00:00:00.000Z" } }));
      const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-02-02T12:00:00Z"));
      expect(run.lapsed).toBe(1);
      expect(removeRole).toHaveBeenCalled();
      expect((await getRecord(env, "100"))!.setHold).toBeUndefined();
    });

    it("tells directors once at 90 days, and takes nothing off", async () => {
      const { env } = envWith({ ...ROLE, ...HOLD, ...set(), ...Object.fromEntries([seed(member())]) });
      await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
      alertDirectors.mockClear();
      await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-04-01T12:00:00Z"));
      expect(String(alertDirectors.mock.calls.at(-1)?.[1])).toMatch(/kept the Diamonds role for 90 days/);
      await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-04-02T12:00:00Z"));
      expect(alertDirectors).toHaveBeenCalledTimes(1);
      expect(removeRole).not.toHaveBeenCalled();
    });

    it("does nothing different while the switch is off", async () => {
      const { env } = envWith({ ...ROLE, ...set(), ...Object.fromEntries([seed(member())]) });
      expect((await runDiamondsSweep(env, TIMELINE, POLICY, AFTER)).lapsed).toBe(1);
    });

    it("doesn't count a sign-up before the role is made, a test set, or someone not in the final cast", async () => {
      for (const kv of [set({}, { locked: undefined }), set({ test: true }), set({}, { final: ["200"] }), set({}, { cancelled: { by: "d", at: "x" } })]) {
        removeRole.mockClear();
        const { env } = envWith({ ...ROLE, ...HOLD, ...kv, ...Object.fromEntries([seed(member())]) });
        expect((await runDiamondsSweep(env, TIMELINE, POLICY, AFTER)).lapsed).toBe(1);
      }
    });
  });

  it("does it once", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(member())]) });
    await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
    removeRole.mockClear();

    const again = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-01-02T12:00:00Z"));
    expect(again.lapsed).toBe(0);
    expect(removeRole).not.toHaveBeenCalled();
  });

  it("leaves a membership that hasn't run out alone", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(member())]) });
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2028-12-31T12:00:00Z"));
    expect(run.lapsed).toBe(0);
    expect(removeRole).not.toHaveBeenCalled();
  });

  /** This is the case the directors asked for in so many words. */
  it("revokes a member who dropped a re-audition and never picked it up", async () => {
    const { env } = envWith({
      ...ROLE,
      ...Object.fromEntries([seed(member({ withdrawnAt: "2028-12-05T00:00:00.000Z" }))]),
    });
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
    expect(run.lapsed).toBe(1);
    expect((await getRecord(env, "100"))?.lapsedAt).toBeTruthy();
  });

  it("never revokes a Diamond Director", async () => {
    const { env } = envWith({
      ...ROLE,
      "config:role.diamonds_director": "role-judge",
      ...Object.fromEntries([seed(member({ discordId: "d1" }))]),
    });
    memberRoles.mockResolvedValue(["role-judge"]);
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
    expect(run.lapsed).toBe(0);
    expect(removeRole).not.toHaveBeenCalled();
  });

  /**
   * Fails closed, both ways. A record marked revoked while the role stayed on
   * is the one failure here that nobody would ever notice.
   */
  it("records nothing when no role is configured", async () => {
    const { env } = envWith(Object.fromEntries([seed(member())]));
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);

    expect(run).toEqual({ ...quiet, blocked: 1 });
    expect((await getRecord(env, "100"))?.lapsedAt).toBeUndefined();
    expect((await getRecord(env, "100"))?.enforcedAt).toBe("2029-01-01T05:00:00.000Z");
  });

  it("records nothing when Discord refuses the removal", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(member())]) });
    removeRole.mockRejectedValueOnce(new Error("missing permissions"));

    const run = await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
    expect(run).toEqual({ ...quiet, blocked: 1 });
    expect((await getRecord(env, "100"))?.lapsedAt).toBeUndefined();
  });

  /**
   * The DM comes after the role and cannot stop it — a membership that could
   * only end if the person were reachable would make closed DMs a way to stay a
   * Diamond for ever.
   */
  it("still revokes someone it can't reach, and says so", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(member())]) });
    sendDirectMessage.mockResolvedValueOnce(false);

    const run = await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
    expect(run.lapsed).toBe(1);
    expect((await getRecord(env, "100"))?.lapsedAt).toBeTruthy();
    expect(String(alertDirectors.mock.calls[0]?.[1])).toMatch(/Couldn't DM/);
  });
});

/**
 * The wait after an audition that didn't pass, at the door it is enforced at.
 */
describe("registering inside the wait", () => {
  const failed = (over: Partial<DiamondsRecord> = {}): DiamondsRecord =>
    dancer({
      rounds: {
        0: zeroPassed(),
        1: { submittedAt: "a", resultSentAt: "2026-11-20T00:00:00.000Z", outcome: "failed" },
      },
      ...sealed,
      document: feedbackSent(),
      ...over,
    });

  it("refuses, and says when they can", async () => {
    const { env } = envWith(Object.fromEntries([seed(failed())]));
    const result = await register(
      env, "100", "Ada", "new", COVER, TIMELINE, POLICY,
      new Date("2027-01-10T12:00:00Z"),
    );
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/6-month wait/);
    expect(result.ok === false && result.reason).toMatch(/ask a director/i);
  });

  it("lets them in once it's run out", async () => {
    const { env } = envWith(Object.fromEntries([seed(failed())]));
    const result = await register(
      env, "100", "Ada", "new", COVER, TIMELINE, POLICY,
      new Date("2027-05-21T12:00:00Z"),
    );
    expect(result.ok).toBe(true);
    expect((await getRecord(env, "100"))?.history).toHaveLength(1);
  });

  /** Checked before the archive, which is what would hide the audition it counts from. */
  it("doesn't archive the audition it's counted from", async () => {
    const { env } = envWith(Object.fromEntries([seed(failed())]));
    await register(
      env, "100", "Ada", "new", COVER, TIMELINE, POLICY,
      new Date("2027-01-10T12:00:00Z"),
    );
    const stored = (await getRecord(env, "100"))!;
    expect(stored.history).toBeUndefined();
    expect(roundOf(stored, 1).outcome).toBe("failed");
  });

  /** The refusal routes a judgement to the two people entitled to make it. */
  it("lets a director put them on the list anyway", async () => {
    const { env } = envWith(Object.fromEntries([seed(failed())]));
    const result = await addEntry(
      env, "100", "new", 0, TIMELINE, POLICY, new Date("2027-01-10T12:00:00Z"),
    );
    expect(result.ok).toBe(true);
    const stored = (await getRecord(env, "100"))!;
    expect(stored.history).toHaveLength(1);
    expect(stored.rounds).toEqual({});
  });

  /**
   * The exploit this closes: withdraw before the result, keep the record clean,
   * register again next week.
   */
  it("holds someone who dropped out to the same wait", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: { 0: zeroPassed(), 1: { assignedPiece: "https://piece" } },
            ...sealed,
            document: feedbackSent(),
            withdrawnAt: "2026-12-01T00:00:00.000Z",
          }),
        ),
      ]),
    );
    const soon = await register(
      env, "100", "Ada", "new", COVER, TIMELINE, POLICY,
      new Date("2026-12-02T12:00:00Z"),
    );
    expect(soon.ok).toBe(false);

    const later = await register(
      env, "100", "Ada", "new", COVER, TIMELINE, POLICY,
      new Date("2027-06-02T12:00:00Z"),
    );
    expect(later.ok).toBe(true);
    // And it starts a new audition rather than resuming the dropped one: the
    // only thing in `rounds` is the cover they just sent with the registration.
    expect(Object.keys((await getRecord(env, "100"))!.rounds)).toEqual(["0"]);
    expect(roundOf((await getRecord(env, "100"))!, 0).submissionUrl).toBe(COVER);
    expect((await getRecord(env, "100"))?.history).toHaveLength(1);
    expect((await getRecord(env, "100"))?.cohort).toBe("new");
  });

  it("tells them the date on their status without making them try", async () => {
    const stored = failed();
    expect(statusPanel(stored, 1, CTX, new Date("2027-01-10T12:00:00Z")).content).toMatch(
      /register again from/,
    );
  });
});

/**
 * Grandfathering. The roster predates the bot: there are Diamonds whose
 * audition happened in a room, and until somebody writes their date down they
 * are invisible to all of this.
 */
describe("granting a membership", () => {
  const NOW = new Date("2026-11-20T12:00:00Z");

  it("records a date with no audition behind it", async () => {
    const { env } = envWith();
    const result = await grantMembership(env, "200", "Jo", "2028-07-01T23:59:00.000Z", NOW);
    expect(result.ok).toBe(true);

    const stored = (await getRecord(env, "200"))!;
    expect(stored.enforcedAt).toBe("2028-07-01T23:59:00.000Z");
    expect(stored.memberSince).toBe(NOW.toISOString());
    expect(stored.rounds).toEqual({});
    expect(stored.cohort).toBe("returning");
  });

  it("derives the date from today when none is given", async () => {
    const { env } = envWith();
    await grantMembership(env, "200", "Jo", undefined, NOW);
    // November, so the January two years out.
    expect((await getRecord(env, "200"))?.enforcedAt).toBe("2028-01-01T05:00:00.000Z");
  });

  it("tells them, since a date nobody knows about is no use", async () => {
    const { env } = envWith();
    await grantMembership(env, "200", "Jo", undefined, NOW);
    expect(String(sendDirectMessage.mock.calls[0]?.[2]?.content)).toMatch(/on the books until/);
  });

  it("starts them on the notice ladder", async () => {
    const { env } = envWith();
    await grantMembership(env, "200", "Jo", "2026-12-20T23:59:00.000Z", NOW);
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-12-05T12:00:00Z"));
    expect(run.renewals).toBe(1);
  });

  /**
   * The two mistakes aren't symmetrical: refusing to shorten a membership costs
   * a conversation, and silently shortening one costs somebody their place.
   */
  it("won't guess a new date over one somebody earned", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ memberSince: "2026-01-01T00:00:00.000Z", enforcedAt: "2027-07-01T04:00:00.000Z" })),
      ]),
    );
    const result = await grantMembership(env, "100", "Ada", undefined, NOW);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/already a member/);
    expect((await getRecord(env, "100"))?.enforcedAt).toBe("2027-07-01T04:00:00.000Z");
  });

  it("will move it when the date is given explicitly", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ memberSince: "2026-01-01T00:00:00.000Z", enforcedAt: "2027-07-01T04:00:00.000Z" })),
      ]),
    );
    const result = await grantMembership(env, "100", "Ada", "2029-01-01T23:59:00.000Z", NOW);
    expect(result.ok).toBe(true);
    expect((await getRecord(env, "100"))?.enforcedAt).toBe("2029-01-01T23:59:00.000Z");
  });

  it("refuses a date that has already gone", async () => {
    const { env } = envWith();
    const result = await grantMembership(env, "200", "Jo", "2026-01-01T23:59:00.000Z", NOW);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/already passed/);
  });

  /** Granting after a lapse is how somebody is put back. */
  it("clears a lapse and the old ladder", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            lapsedAt: "2026-01-01T00:00:00.000Z",
            renewalNoticedAt: { "20": "x" },
          }),
        ),
      ]),
    );
    await grantMembership(env, "100", "Ada", "2028-07-01T23:59:00.000Z", NOW);
    const stored = (await getRecord(env, "100"))!;
    expect(stored.lapsedAt).toBeUndefined();
    expect(stored.renewalNoticedAt).toBeUndefined();
  });
});

/**
 * The decision the directors made out loud: a member who fails a renewal is out
 * at their date, and can try again six months after the failure.
 *
 * Written as one sequence rather than four unit tests because it is not one
 * rule — it's the enforcement date, the retry wait, the lapse and the cohort
 * reset interacting, and each of them was decided separately. This is the test
 * that fails if any one of them moves.
 */
describe("a failed renewal, start to finish", () => {
  const ROLE = { "config:role.diamonds": "role-diamonds" };

  /** A Diamond since Nov 2027 whose renewal didn't advance at Round 1. */
  const seeded = () =>
    dancer({
      cohort: "returning",
      registeredAt: "2028-09-01T00:00:00.000Z",
      rounds: {
        0: {
          resultSentAt: "2028-09-10T00:00:00.000Z",
          outcome: "passed",
          ballots: {
            d1: { verdict: "pass" as const, at: "2028-09-09T00:00:00.000Z" },
            d2: { verdict: "pass" as const, at: "2028-09-09T00:00:00.000Z" },
          },
        },
        1: {
          submittedAt: "2028-10-15T00:00:00.000Z",
          resultSentAt: "2028-10-20T00:00:00.000Z",
          outcome: "failed",
        },
      },
      document: feedbackSent("2028-09-10T00:00:00.000Z"),
      ...sealed,
      memberSince: "2027-11-15T00:00:00.000Z",
      enforcedAt: "2029-01-01T05:00:00.000Z",
      history: [{ rounds: {}, outcome: "passed" as const, finishedAt: "2027-11-15T00:00:00.000Z" }],
    });

  it("warns them that the wait outruns their date, and points at a director", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(seeded())]) });
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2028-12-20T12:00:00Z"));

    expect(run.renewals).toBe(1);
    const sent = String(sendDirectMessage.mock.calls[0]?.[2]?.content);
    expect(sent).toMatch(/can't re-audition before/);
    expect(sent).toMatch(/a director/i);
    // Never tells them to do the thing they are barred from doing, and never
    // suggests the date is negotiable.
    // "renewal date" is fine; being told to renew is not.
    expect(sent).not.toMatch(/Re-auditioning before then/);
    expect(sent).not.toMatch(/put you back on/);
  });

  it("takes the role off on their date", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(seeded())]) });
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-01-01T12:00:00Z"));

    expect(run.lapsed).toBe(1);
    expect(removeRole).toHaveBeenCalledWith(expect.anything(), "g-dance", "100", "role-diamonds");
    expect((await getRecord(env, "100"))?.enforcedAt).toBeUndefined();
  });

  it("won't let them back before six months from the failure", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(seeded())]) });
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-01-01T12:00:00Z"));

    const early = await register(
      env, "100", "Ada", "new", COVER, TIMELINE, POLICY,
      new Date("2029-02-01T12:00:00Z"),
    );
    expect(early.ok).toBe(false);
    expect(early.ok === false && early.reason).toMatch(/6-month wait/);
  });

  /** Six months from the result, which was 20 October. */
  it("lets them back after it, owing a cover", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(seeded())]) });
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-01-01T12:00:00Z"));

    const back = await register(
      env, "100", "Ada", "new", COVER, TIMELINE, POLICY,
      new Date("2029-04-21T12:00:00Z"),
    );
    expect(back.ok).toBe(true);

    const stored = (await getRecord(env, "100"))!;
    expect(stored.history).toHaveLength(2);
    // Failed, so a newcomer again — which is why that registration needed a
    // cover, and why the new audition already has one in.
    expect(stored.cohort).toBe("new");
    expect(Object.keys(stored.rounds)).toEqual(["0"]);
    expect(stored.memberSince).toBeUndefined();
  });

  /**
   * The wait is six months from the failure, not "never again before your
   * date" — so a renewal that fails early enough leaves room to try again
   * before the date, and that is deliberate.
   */
  it("leaves room for another go when the failure lands early", async () => {
    const early = dancer({
      ...seeded(),
      rounds: {
        ...seeded().rounds,
        1: {
          submittedAt: "2028-02-10T00:00:00.000Z",
          resultSentAt: "2028-02-15T00:00:00.000Z",
          outcome: "failed",
        },
      },
    });
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(early)]) });

    const back = await register(
      env, "100", "Ada", "new", COVER, TIMELINE, POLICY,
      new Date("2028-08-16T12:00:00Z"),
    );
    expect(back.ok).toBe(true);
    // Still a member, with the same date — they have until January to pass.
    expect((await getRecord(env, "100"))?.enforcedAt).toBe("2029-01-01T05:00:00.000Z");
  });
});

describe("Round 0 is not a window", () => {
  it("takes a submission at any point while auditions are open", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer())]));
    const result = await submit(env, "100", 0, "https://a", TIMELINE, POLICY, OPEN);
    expect(result.ok).toBe(true);
  });

  it("lets someone replace what they already sent", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ rounds: { 0: { submittedAt: "x", submissionUrl: "https://a" } } })),
      ]),
    );
    const result = await submit(env, "100", 0, "https://b", TIMELINE, POLICY, OPEN);
    expect(result.ok).toBe(true);
    expect(roundOf((await getRecord(env, "100"))!, 0).submissionUrl).toBe("https://b");
  });

  it("has nothing for a returning Diamond to submit", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer({ cohort: "returning" }))]));
    const result = await submit(env, "100", 0, "https://a", TIMELINE, POLICY, OPEN);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/nothing to submit/);
  });

  it("refuses something that isn't a link", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer())]));
    expect(
      (await submit(env, "100", 0, "my google drive", TIMELINE, POLICY, OPEN)).ok,
    ).toBe(false);
  });

  /**
   * Round 0 has no window of its own, so the only clock on it is the two months
   * for the whole run — their own date, counted from their own registration,
   * which is the only kind of deadline left.
   */
  it("names their own deadline, not a shared one", () => {
    const panel = roundPanel(
      dancer({ registeredAt: "2026-11-16T00:00:00.000Z" }),
      0,
      CTX,
      OPEN,
    );
    expect(panel.content).toMatch(/All three rounds by/);
    // Registered NOV 16, panel read NOV 18: 58 of the 60 days left.
    expect(panel.content).toMatch(/\*\*58\*\* left/);
  });

  /** And says nothing about a clock to somebody who was never given one. */
  it("says nothing to a record from before the deadline existed", () => {
    expect(roundPanel(dancer(), 0, CTX, OPEN).content).not.toMatch(/All three rounds by/);
  });

  it("switches to the ran-out line once it has", () => {
    const panel = roundPanel(
      dancer({ registeredAt: "2026-11-16T00:00:00.000Z" }),
      0,
      CTX,
      new Date("2027-03-30T00:00:00Z"),
    );
    expect(panel.content).toMatch(/ran out/);
    expect(panel.content).toMatch(/this audition\s+is closed/);
  });

  it("promises the review turnaround once they've submitted", () => {
    const record = dancer({ rounds: { 0: { submittedAt: OPEN.toISOString() } } });
    expect(roundPanel(record, 0, CTX, OPEN).content).toMatch(/within \*\*1–5 days\*\*/);
  });
});

describe("waiting on a director", () => {
  /**
   * The wait between rounds is invisible under rolling rounds unless something
   * says how long it is, and an invisible wait is what people actually complain
   * about.
   */
  it("says who they're waiting on and for how long", () => {
    const record = dancer({
      document: feedbackSent(OPEN.toISOString()),
      rounds: { 0: { submittedAt: OPEN.toISOString() } },
    });
    const panel = roundPanel(record, 1, CTX, OPEN);
    expect(panel.content).toMatch(/Waiting on us/);
    expect(panel.content).toMatch(/\*\*1–5 days\*\*/);
    expect(panel.components).toBeUndefined();
  });
});

describe("starting a window", () => {
  const assigned = (over: Record<string, unknown> = {}) =>
    dancer({
      rounds: {
        2: { assignedPiece: "https://piece", assignedAt: "2026-12-01T00:00:00.000Z", ...over },
        // Round 1 decided: Round 2 only opens after its result.
        1: {
          submittedAt: "2026-11-30T00:00:00.000Z",
          resultSentAt: "2026-12-01T00:00:00.000Z",
          outcome: "advanced",
        },
      },
    });
  const now = new Date("2026-12-02T12:00:00Z");

  it("reveals the piece and starts the clock in one write", async () => {
    const { env } = envWith(Object.fromEntries([seed(assigned())]));
    const result = await startWindow(env, "100", 2, TIMELINE, POLICY, now);
    expect(result.ok).toBe(true);
    expect(result.ok && roundOf(result.record, 2).windowOpenedAt).toBe(now.toISOString());
    expect(result.ok && roundPanel(result.record, 2, CTX, now).content).toContain("https://piece");
  });

  it("shows nothing but the warning before it's pressed", () => {
    const panel = roundPanel(assigned(), 2, CTX, now);
    expect(panel.content).not.toContain("https://piece");
    expect(panel.content).toMatch(/can.t be undone/);
    expect(panel.components).toBeTruthy();
  });

  it("refuses a second press rather than resetting the clock", async () => {
    const { env } = envWith(Object.fromEntries([seed(assigned())]));
    await startWindow(env, "100", 2, TIMELINE, POLICY, now);
    const again = await startWindow(
      env,
      "100",
      2,
      TIMELINE,
      POLICY,
      new Date("2026-12-03T12:00:00Z"),
    );
    expect(again.ok).toBe(false);
    expect(roundOf((await getRecord(env, "100"))!, 2).windowOpenedAt).toBe(now.toISOString());
  });

  /** And there is no longer any such thing as too late to start. */
  it("lets them start whenever, with nothing shared to run into", async () => {
    const { env } = envWith(Object.fromEntries([seed(assigned())]));
    const result = await startWindow(
      env,
      "100",
      2,
      TIMELINE,
      POLICY,
      new Date("2027-06-09T12:00:00Z"),
    );
    expect(result.ok).toBe(true);
  });

  /** Round 1 only, and the panel reads as good news rather than a refusal. */
  /**
   * The whole ordering, end to end: a cover, feedback, a piece, a start. The
   * feedback is the gate, so the piece can't even be put up before it.
   */
  it("runs cover -> score -> feedback -> piece -> read -> start, in that order", async () => {
    const { env } = envWith();
    const joined = new Date("2026-11-16T10:00:00Z");
    await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, joined);
    await submit(env, "100", 0, "https://cover", TIMELINE, POLICY, joined);

    const doc = {
      content: "Good cover.",
      strengths: ["clean lines", "good pockets", "committed"],
      growthAreas: ["arms"],
    };

    // The document can be written before Round 0 has been called — it waits,
    // because the verdict travels out inside it.
    const held = await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, joined);
    expect(held.ok).toBe(true);
    expect(held.ok && held.warning).toMatch(/waiting on the verdict/i);
    // Each of them writes their own.
    await fileFeedback(env, "100", doc, "d2", TIMELINE, POLICY, joined);
    expect((await getRecord(env, "100"))?.document?.deliveredAt).toBeUndefined();

    const reviewed = new Date("2026-11-18T10:00:00Z");
    await scoreRound(env, "100", "d1", { verdict: "pass" }, POLICY, reviewed);
    const second = await scoreRound(env, "100", "d2", { verdict: "pass" }, POLICY, reviewed);
    expect(second.ok && second.settled?.outcome).toBe("passed");

    // Two verdicts are no longer enough to release a pass: it waits for the
    // piece as well, so the one message they get has everything behind it.
    expect(second.ok && second.record.document?.deliveredAt).toBeUndefined();
    expect((second.ok ? ballotReceipt(second.record, second.round, second.tally, second.splits, second.settled, POLICY).content : "")).toMatch(/held until their Round 1 piece is up/);

    // The piece makes it ready, and nothing goes until a director sends it.
    sendDirectMessage.mockClear();
    const up = await assignPiece(env, "100", 1, "https://piece", TARGET, TIMELINE, POLICY, reviewed);
    expect(up.ok).toBe(true);
    expect(up.ok && up.record.document?.deliveredAt).toBeUndefined();
    // Putting the piece up tells the dancer nothing; the result is still to come.
    expect(sendDirectMessage).not.toHaveBeenCalled();
    expect(up.ok && up.warning).toMatch(/Review & send/);
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, reviewed);
    expect(sent.ok && sent.round).toBe(0);
    expect((await getRecord(env, "100"))?.document?.deliveredAt).toBe(reviewed.toISOString());

    // And the start button on that message works the moment it lands — there is
    // no step between the pass and the piece any more.
    expect(
      (await startWindow(env, "100", 1, TIMELINE, POLICY, new Date("2026-11-18T11:00:00Z"))).ok,
    ).toBe(true);
  });
});

describe("putting a piece up", () => {
  it("on a Round 0 pass with no feedback yet, says so and sends nothing", async () => {
    const passed = dancer({ rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z", ballots: { d1: { verdict: "pass", at: "x" }, d2: { verdict: "pass", at: "x" } } } } });
    const { env } = envWith(Object.fromEntries([seed(passed)]));
    sendDirectMessage.mockClear();
    const r = await assignPiece(env, "100", 1, "https://piece", TARGET, TIMELINE, POLICY, new Date("2026-11-24T12:00:00Z"), "0:30–1:00");
    expect(r.ok && r.warning).toMatch(/no feedback written yet/);
    expect(sendDirectMessage).not.toHaveBeenCalled();
    expect(roundOf((await getRecord(env, "100"))!, 0).ballots).toBeDefined();
  });

  const now = new Date("2026-11-24T12:00:00Z");
  /** Feedback already out, which is what Round 1's piece depends on. */
  const briefed = (over: Partial<DiamondsRecord> = {}) =>
    dancer({
      document: feedbackSent(),
      rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z" } },
      ...over,
    });

  it("DMs the dancer, because self-serve needs them to know it's there", async () => {
    const { env } = envWith(Object.fromEntries([seed(briefed())]));
    const result = await assignPiece(env, "100", 1, "https://piece", TARGET, TIMELINE, POLICY, now);
    expect(result.ok).toBe(true);
    expect(sendDirectMessage).toHaveBeenCalledTimes(1);
  });

  /** The Round 1 gap counts from here, so the assignment has to timestamp itself. */
  it("records when it went up", async () => {
    const { env } = envWith(Object.fromEntries([seed(briefed())]));
    await assignPiece(env, "100", 1, "https://piece", TARGET, TIMELINE, POLICY, now);
    expect(roundOf((await getRecord(env, "100"))!, 1).assignedAt).toBe(now.toISOString());
  });

  it("says so when the DM didn't land, rather than reporting success", async () => {
    sendDirectMessage.mockResolvedValueOnce(false);
    const { env } = envWith(Object.fromEntries([seed(briefed())]));
    const result = await assignPiece(env, "100", 1, "https://piece", TARGET, TIMELINE, POLICY, now);
    expect(result.ok && result.warning).toMatch(/DMs are closed/);
  });

  it("refuses to swap a piece out from under someone mid-window", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          briefed({
            rounds: {
              0: { submittedAt: "2026-11-16T00:00:00.000Z" },
              1: { assignedPiece: "https://a", windowOpenedAt: "x" },
            },
          }),
        ),
      ]),
    );
    const result = await assignPiece(env, "100", 1, "https://b", TARGET, TIMELINE, POLICY, now);
    expect(result.ok).toBe(false);
    expect(roundOf((await getRecord(env, "100"))!, 1).assignedPiece).toBe("https://a");
  });
});

/**
 * Round 2's single piece. This is also the path taken if the piece ever gets
 * out, which is why "everyone who hasn't started" is the set it acts on: the
 * people to leave alone are exactly the ones who did nothing wrong.
 */
describe("one piece to everyone", () => {
  const now = new Date("2026-12-22T12:00:00Z");

  const cohort = () =>
    Object.fromEntries([
      seed(dancer({ discordId: "1", rounds: { 1: { outcome: "advanced" } } })),
      seed(
        dancer({
          discordId: "2",
          rounds: {
            1: { outcome: "advanced" },
            2: { assignedPiece: "https://old", windowOpenedAt: "x" },
          },
        }),
      ),
      seed(
        dancer({
          discordId: "3",
          rounds: {
            1: { outcome: "advanced" },
            2: { assignedPiece: "https://old", submittedAt: "x" },
          },
        }),
      ),
      seed(dancer({ discordId: "4", rounds: { 1: { outcome: "failed" } } })),
      seed(dancer({ discordId: "5", withdrawnAt: "x", rounds: { 1: { outcome: "advanced" } } })),
    ]);

  it("reaches only the people who haven't started", async () => {
    const { env } = envWith(cohort());
    const { assigned, skipped } = await assignToAll(env, 2, "https://final", TIMELINE, POLICY, now);
    expect(assigned).toEqual(["1"]);
    expect(skipped.sort()).toEqual(["2", "3", "4"]);
  });

  it("leaves a running window's piece exactly as it was", async () => {
    const { env } = envWith(cohort());
    await assignToAll(env, 2, "https://final", TIMELINE, POLICY, now);
    expect(roundOf((await getRecord(env, "2"))!, 2).assignedPiece).toBe("https://old");
    expect(roundOf((await getRecord(env, "3"))!, 2).assignedPiece).toBe("https://old");
  });

  it("names whoever couldn't be reached", async () => {
    sendDirectMessage.mockResolvedValueOnce(false);
    const { env } = envWith(cohort());
    const { unreachable } = await assignToAll(env, 2, "https://final", TIMELINE, POLICY, now);
    expect(unreachable).toEqual(["1"]);
  });
});

describe("extensions", () => {
  it("move the close time and let the reminder fire again against the new one", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              1: {
                assignedPiece: "https://p",
                windowOpenedAt: "2026-11-24T12:00:00.000Z",
                remindedAt: "2026-11-26T12:00:00.000Z",
              },
            },
          }),
        ),
      ]),
    );
    const result = await grantExtension(
      env, "100", 1, 2, "sprained an ankle", "d1", POLICY, new Date("2026-11-26T12:00:00Z"),
    );
    expect(result.ok).toBe(true);
    const entry = roundOf((await getRecord(env, "100"))!, 1);
    expect(entry.extension?.days).toBe(2);
    expect(entry.remindedAt).toBeUndefined();
  });

  /** 5 extra days then 1 more is 6, not 1. */
  it("adds a second grant to the first rather than replacing it", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ rounds: { 1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-24T12:00:00.000Z" } } })),
      ]),
    );
    const at = new Date("2026-11-26T12:00:00Z");
    await grantExtension(env, "100", 1, 5, "ill", "d1", POLICY, at);
    await grantExtension(env, "100", 1, 1, "still ill", "d2", POLICY, at);
    expect(roundOf((await getRecord(env, "100"))!, 1).extension?.days).toBe(6);
  });

  it("won't extend a window that has already closed", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ rounds: { 1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-24T12:00:00.000Z" } } })),
      ]),
    );
    const late = await grantExtension(env, "100", 1, 1, "late", "d1", POLICY, new Date("2026-12-05T12:00:00Z"));
    expect(late.ok).toBe(false);
  });

  it("won't extend a window nobody opened, and says what to do instead", async () => {
    const { env } = envWith(
      Object.fromEntries([seed(dancer({ rounds: { 1: { assignedPiece: "https://p" } } }))]),
    );
    const result = await grantExtension(env, "100", 1, 2, "nothing yet", "d1", POLICY);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/no window to\s+extend/);
  });
});

describe("the daily sweep", () => {

  it("reminds an open window once, a day out", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-24T12:00:00.000Z" },
            },
          }),
        ),
      ]),
    );
    const now = new Date("2026-11-27T00:00:00Z");
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, now)).toEqual({ ...quiet, reminded: 1 });
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, now)).toEqual(quiet);
    expect(sendDirectMessage).toHaveBeenCalledTimes(1);
  });

  it("puts the Submit and Ask buttons on the closing reminder, and names no command", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-24T12:00:00.000Z" },
            },
          }),
        ),
      ]),
    );
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-27T00:00:00Z"));
    const payload = vi.mocked(sendDirectMessage).mock.calls[0]![2] as { content: string; components: unknown };
    expect(payload.content).toMatch(/Press \*\*Submit my video\*\* below/);
    expect(payload.content).not.toMatch(/\/diamonds/);
    const labels = JSON.stringify(payload.components);
    expect(labels).toContain("Submit my video");
    expect(labels).toContain("Ask for more time");
  });

  it("leaves Ask for more time off the closing reminder while an ask is waiting", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-24T12:00:00.000Z" },
            },
            request: { days: 2, reason: "ill", at: "2026-11-26T00:00:00.000Z", round: 1 },
          }),
        ),
      ]),
    );
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-27T00:00:00Z"));
    const payload = vi.mocked(sendDirectMessage).mock.calls[0]![2] as { content: string; components: unknown };
    expect(JSON.stringify(payload.components)).toContain("Submit my video");
    expect(JSON.stringify(payload.components)).not.toContain("Ask for more time");
    expect(payload.content).not.toMatch(/Ask for more time/);
  });

  /**
   * The only nudge left that isn't about a clock. Reachable through
   * `/director diamonds add` alone — registering is sending the cover, so a dancer can't
   * put themselves in this state — and kept because somebody a director added
   * is the person least likely to know what they owe.
   *
   * The two that used to sit beside it are gone: the planned-start reminder and
   * the ten-days-on-a-piece heads-up. The 60-day clock reminds people on its
   * own schedule, and three messages about one fact is two too many.
   */
  it("nudges somebody a director added who hasn't sent a cover", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer({ registeredAt: "2026-11-20T00:00:00.000Z" }))]));
    expect(
      await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-29T00:00:00Z")),
    ).toEqual(quiet);

    const due = new Date("2026-11-30T00:00:00Z");
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, due)).toEqual({ ...quiet, round0: 1 });
    const said = sendDirectMessage.mock.calls[0]![2].content!;
    expect(said).toMatch(/don't have your cover yet/);
    // Says why they didn't register themselves, because that's the confusing part.
    expect(said).toMatch(/A director put you on/);
    // And ends the way every dancer-facing message does now.
    expect(said).toMatch(/a director/i);
    expect(said).not.toMatch(/\/diamonds/);
    expect(JSON.stringify(sendDirectMessage.mock.calls[0]![2].components)).toContain("Submit my cover");
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, due)).toEqual(quiet);
  });

  it("leaves a returning Diamond out of the Round 0 nudge — they owe nothing", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ cohort: "returning", registeredAt: "2026-11-20T00:00:00.000Z" })),
      ]),
    );
    expect(
      await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-12-24T00:00:00Z")),
    ).toEqual(quiet);
  });

  it("says nothing to someone with no piece up — that's a director's problem", async () => {
    const { env } = envWith(
      Object.fromEntries([seed(dancer({ rounds: { 0: { submittedAt: "x" } } }))]),
    );
    expect(
      await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-12-10T00:00:00Z")),
    ).toEqual(quiet);
  });

  it("leaves anyone who withdrew alone", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            withdrawnAt: "x",
            rounds: {
              1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-24T12:00:00.000Z" },
            },
          }),
        ),
      ]),
    );
    expect(
      await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-27T00:00:00Z")),
    ).toEqual(quiet);
  });

  /** One message per person per run, whatever else is true of their record. */
  it("never sends two things to one person in one run", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: {
              1: { assignedPiece: "https://a", windowOpenedAt: "2026-12-20T12:00:00.000Z" },
              2: { assignedPiece: "https://b", windowOpenedAt: "2026-12-20T12:00:00.000Z" },
            },
          }),
        ),
      ]),
    );
    const now = new Date("2026-12-23T00:00:00Z");
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, now)).toEqual({ ...quiet, reminded: 1 });
    expect(sendDirectMessage).toHaveBeenCalledTimes(1);
  });
});

describe("a late entry", () => {
  const shut = new Date("2027-02-01T00:00:00Z");

  /**
   * The companion to registration refusing late. Refusing is right — the
   * command shouldn't decide whether someone skips what everyone else did — but
   * a refusal pointing at a director needs a director to have a way to act, or
   * it's a dead end with better manners.
   */
  it("goes on the list regardless of the date, and gets told", async () => {
    const { env } = envWith();
    expect((await addEntry(env, "100", "new", 0, TIMELINE, POLICY, shut)).ok).toBe(true);
    expect((await getRecord(env, "100"))?.cohort).toBe("new");
    expect(sendDirectMessage).toHaveBeenCalledTimes(1);
  });

  it("keeps the rounds of someone already on the list", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ withdrawnAt: "x", rounds: { 0: { submittedAt: "y" } } })),
      ]),
    );
    await addEntry(env, "100", "returning", 1, TIMELINE, POLICY, shut);
    const record = (await getRecord(env, "100"))!;
    expect(record.withdrawnAt).toBeUndefined();
    expect(record.cohort).toBe("returning");
    expect(roundOf(record, 0).submittedAt).toBe("y");
  });
});

describe("the Round 1 target", () => {
  const doc = {
    content: "A good season.",
    strengths: ["held the front line", "learned fast", "showed up"],
    growthAreas: ["arms"],
  };

  /** Both of them, set by the same act that picks the piece. */
  it("is fixed when the piece goes up, in the director's own words", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ cohort: "returning", document: feedbackSent(), rounds: { 0: zeroPassed() } })),
      ]),
    );
    const result = await assignPiece(env, "100", 1, "https://p", TARGET, TIMELINE, POLICY, OPEN);
    expect(result.ok).toBe(true);
    const record = (await getRecord(env, "100"))!;
    expect(record.target).toBe("elbows collapse on extensions");
    expect(record.targetBefore).toBe(4);
    expect(record.targetFixedAt).toBe(OPEN.toISOString());
  });

  /**
   * The piece without the pair is a round with nothing to measure, so it is
   * refused rather than assigned and patched up later — by then the dancer has
   * the piece and any number you pick has seen what they did with it.
   */
  it("refuses a Round 1 piece with no target or no starting number", async () => {
    const seeded = () =>
      envWith(
        Object.fromEntries([
          seed(
            dancer({ cohort: "returning", document: feedbackSent(), rounds: { 0: zeroPassed() } }),
          ),
        ]),
      ).env;

    for (const half of [
      { note: "weak arms", before: undefined },
      { note: undefined, before: 4 },
      { note: "   ", before: 4 },
    ]) {
      const env = seeded();
      const result = await assignPiece(env, "100", 1, "https://p", half, TIMELINE, POLICY, OPEN);
      expect(result.ok).toBe(false);
      expect(roundOf((await getRecord(env, "100"))!, 1).assignedPiece).toBeUndefined();
    }
  });

  /** Moving it after the fact is moving the goalposts, whichever way it goes. */
  it("refuses to re-fix a target that's already set", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            ...sealed,
            document: feedbackSent(),
            rounds: { 0: zeroPassed(), 1: { assignedPiece: "https://p" } },
          }),
        ),
      ]),
    );
    const result = await assignPiece(
      env,
      "100",
      1,
      "https://q",
      { note: "poor timing", before: 2 },
      TIMELINE,
      POLICY,
      OPEN,
    );
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/can't be changed/);
    expect((await getRecord(env, "100"))?.target).toBe("elbows collapse on extensions");
  });

  /** And the panel says plainly that this round isn't scored like Round 2. */
  it("reaches the dancer on their Round 1 panel, with the number it starts from", () => {
    const record = dancer({
      target: "timing drifts late in the second eight",
      targetBefore: 4,
      rounds: {
        0: zeroPassed(),
        1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-24T12:00:00.000Z" },
      },
    });
    const panel = roundPanel(record, 1, CTX, new Date("2026-11-25T12:00:00Z"));
    // The thing, in words. **Never the number** — the panel used to quote both
    // the starting read and the score to beat, and that turned the round into a
    // figure to chase instead of a thing to fix.
    // The named thing is no longer on the panel at all — it reaches them in
    // the written feedback, with a sentence round it rather than as a target.
    expect(panel.content).not.toContain("timing drifts late in the second eight");
    expect(panel.content).toMatch(/Director's Choice/);
    expect(panel.content).not.toMatch(/\d\/10|\d\.\d/);
  });

  /** A document that didn't arrive hasn't opened anything. */
  it("only opens Round 1 once the feedback has actually reached them", async () => {
    sendDirectMessage.mockResolvedValueOnce(false);
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            cohort: "returning",
            rounds: { 0: bothPass(), 1: { assignedPiece: "https://piece" } },
            ...sealed,
          }),
        ),
      ]),
    );
    await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, OPEN);
    await fileFeedback(env, "100", doc, "d2", TIMELINE, POLICY, OPEN);
    const result = await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    expect(!result.ok && result.reason).toMatch(/Couldn't DM/);
    expect((await getRecord(env, "100"))?.document?.deliveredAt).toBeUndefined();
    // And Round 0 stays open, because its result is that same message.
    expect(roundOf((await getRecord(env, "100"))!, 0).resultSentAt).toBeUndefined();
  });
});

describe("the director's readout", () => {
  const now = new Date("2026-11-27T00:00:00Z");

  /**
   * Nobody shares a round any more, so the only useful sort is by who is
   * waiting on a director.
   */
  it("separates what a director owes from what the dancers owe", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            discordId: "1",
            displayName: "Zoe",
            ...sealed,
            document: feedbackSent(),
            rounds: {
              0: zeroPassed(),
              1: { assignedPiece: "p", assignedAt: "2026-11-18T00:00:00.000Z" },
            },
          }),
        ),
        seed(
          dancer({ discordId: "2", displayName: "Ada", rounds: { 0: { submittedAt: "x" } } }),
        ),
        seed(dancer({ discordId: "3", displayName: "Bo" })),
      ]),
    );
    const readout = rosterReadout(await allRecords(env), CTX, now);

    // Only 2 is waiting on a director — they've sent a cover and owe nothing.
    // 3 hasn't filmed one yet, which is the opposite, and is what a
    // `windowState`-only sort got wrong: Round 0 never has an assigned piece.
    expect(readout.content).toMatch(/1 waiting on you/);
    const [ours, theirs] = readout.content!.split("with them");
    expect(ours).toContain("<@2>");
    expect(theirs).toContain("<@3>");
    expect(theirs).toContain("<@1>");
  });

  it("counts a returning Diamond's undecided Round 0 as the director's move", async () => {
    const { env } = envWith(
      Object.fromEntries([seed(dancer({ discordId: "1", cohort: "returning" }))]),
    );
    const readout = rosterReadout(await allRecords(env), CTX, now);
    expect(readout.content).toMatch(/1 waiting on you/);
    // Feedback only: no call to make, just the writing.
    expect(readout.content).toMatch(/needs feedback written/);
    expect(readout.content).not.toMatch(/pass\/fail|ballots/);
  });

  /** Written already: now the only thing left is the call itself. */
  it("drops the written half of the note once the document exists", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            discordId: "1",
            cohort: "returning",
            document: { ...feedbackSent(), deliveredAt: undefined },
          }),
        ),
      ]),
    );
    const readout = rosterReadout(await allRecords(env), CTX, now);
    // Written: now it's their Round 1 piece.
    expect(readout.content).toMatch(/needs their Round 1 piece/);
    expect(readout.content).not.toMatch(/feedback written|pass\/fail/);
  });

  /**
   * The failure DIAMONDS.md warns about: a round on one ballot against a
   * threshold of two, settling never, and nothing surfacing it.
   */
  it("surfaces a round stuck on one ballot", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            discordId: "1",
            ...sealed,
            document: feedbackSent(),
            rounds: {
              0: zeroPassed(),
              1: { submittedAt: "y", ballots: { d1: { targetScore: 6, at: "z" } } },
            },
          }),
        ),
      ]),
    );
    const readout = rosterReadout(await allRecords(env), CTX, now);
    expect(readout.content).toMatch(/1 of 2 ballots/);
    expect(readout.content).toMatch(/waiting on another director/);
  });

  /**
   * The estimate used to be on this line, and `/diamonds plan` went with it.
   * What's there instead is the days they have left, which is the thing the
   * roster is actually for — a date somebody guessed at was never what told you
   * when to expect them.
   */
  it("shows the days each of them has left", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ registeredAt: "2026-11-16T00:00:00.000Z" })),
        // No registration date, so no clock and nothing to show.
        seed(dancer({ discordId: "200", registeredAt: undefined })),
      ]),
    );
    const readout = rosterReadout(await allRecords(env), CTX, now);
    expect(readout.content).toMatch(/<@100> .*· \d+d left/);
    expect(readout.content).not.toMatch(/<@200> .*d left/);
    expect(readout.content).not.toContain("plans");
  });

  it("puts a newcomer who owes a cover on the other side from a Round 0 we owe", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ discordId: "1", cohort: "returning" })),
        seed(dancer({ discordId: "2", cohort: "new" })),
      ]),
    );
    const readout = rosterReadout(await allRecords(env), CTX, now);
    const [ours, theirs] = readout.content!.split("with them");
    expect(ours).toMatch(/<@1>[^\n]*needs feedback written/);
    // The newcomer owes a cover, not a decision, and sits on the other side.
    expect(theirs).toMatch(/<@2>[^\n]*no Round 0 cover yet/);
  });

  it("says plainly when nobody has registered", () => {
    expect(rosterReadout([], CTX, now).content).toMatch(/nobody registered/);
  });
});

describe("status", () => {
  it("names no dates at all, because there aren't any", () => {
    const panel = statusPanel(dancer(), 0, CTX, OPEN);
    expect(panel.content).toMatch(/Where everything stands/);
    // No date of any kind — a Discord timestamp is how every date here renders.
    expect(panel.content).not.toMatch(/<t:\d+/);
    // The end-to-end estimate, so nobody has to add it up themselves.
    expect(panel.content).toMatch(/16 days/);
  });
});

describe("the start button's custom id", () => {
  it("round-trips", () => {
    expect(parseDiamondsCustomId("dia|start|1")).toEqual({ action: "start", arg: "1" });
    expect(parseDiamondsCustomId("dia|doc-save|100")).toEqual({
      action: "doc-save",
      arg: "100",
    });
  });

  it("refuses anything else", () => {
    for (const junk of ["", "dia|start", "aud|start|1", "dia|nope|1", "dia|start|../../x"]) {
      expect(parseDiamondsCustomId(junk)).toBeNull();
    }
  });
});

/**
 * The estimate. Per round, because each round is a separate decision about
 * when to find three days — and because an estimate guessed in November about a
 * round reached in December is not a plan.
 */

/**
 * One feedback path for both cohorts. The cohort decides only whether a cover
 * has to come first — not who gets feedback, and not what opens Round 1.
 */
describe("feedback, for either cohort", () => {
  const doc = {
    content: "A good cover.",
    strengths: ["clean lines", "good pockets", "committed"],
    growthAreas: ["arms"],
  };

  it("refuses a newcomer who hasn't sent a cover — there's nothing to write against", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer())]));
    const result = await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, OPEN);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/hasn't submitted a Round 0 cover/);
  });

  it("takes one for a newcomer who has", async () => {
    const { env } = envWith(
      Object.fromEntries([seed(dancer({ rounds: { 0: { submittedAt: "x" } } }))]),
    );
    expect((await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, OPEN)).ok).toBe(
      true,
    );
  });

  it("takes one for a returning Diamond who has sent nothing", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer({ cohort: "returning" }))]));
    expect((await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, OPEN)).ok).toBe(
      true,
    );
  });

  /**
   * A pass with its Round 1 piece already up, which is what releases it. The
   * piece going up is now the thing that sends the feedback, so a fixture
   * without one is a document that is still correctly being held.
   */
  const ready = (over: Partial<DiamondsRecord> = {}) =>
    dancer({
      cohort: "new",
      rounds: { 0: bothPass(), 1: { assignedPiece: "https://piece" } },
      ...sealed,
      ...over,
    });

  /** Delivery is the gate, so an undelivered one must not open anything. */
  it("leaves them in Round 0 when the DM fails, and says so", async () => {
    sendDirectMessage.mockResolvedValueOnce(false);
    const { env } = envWith(Object.fromEntries([seed(ready())]));
    await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, OPEN);
    await fileFeedback(env, "100", doc, "d2", TIMELINE, POLICY, OPEN);
    const result = await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    expect(!result.ok && result.reason).toMatch(/hasn't opened/);
    const record = (await getRecord(env, "100"))!;
    expect(record.document?.deliveredAt).toBeUndefined();
    expect(activeRound(record, OPEN)).toEqual({ ok: true, round: 0 });
  });

  /**
   * The verdict and the reasons as one message, in that order — the reasons
   * first, because they are the part that's worth something either way.
   */
  /**
   * The pass arrives whole — verdict and reasons — and the button is for the
   * next round rather than for the document. Nothing a dancer is owed sits
   * behind a click; what they choose the moment of is opening Round 1.
   */
  it("sends the pass, the document and the start button as one message", async () => {
    const { env } = envWith(Object.fromEntries([seed(ready())]));
    await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, OPEN);
    await fileFeedback(env, "100", doc, "d2", TIMELINE, POLICY, OPEN);
    // Saving sends nothing; the directors' Send does.
    expect(sendDirectMessage).not.toHaveBeenCalled();
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);

    const sent = sendDirectMessage.mock.calls[0]![2];
    expect(sent.content!).toMatch(/you're through to Round 1/i);
    expect(sent.content!).toContain("clean lines");

    // The real start button, not a step in front of it. Two earlier versions
    // put a click between the pass and the piece; this is the one that was
    // always going to matter.
    expect(JSON.stringify(sent.components)).toContain("dia|start|1");
    // And the warning that goes with it, because pressing it starts the clock.
    expect(sent.content!).toMatch(/starts your clock/);
    expect(sent.content!).toMatch(/can.t be undone/);

    // Round 1 is open on delivery now, so the button is live the moment it lands.
    const delivered = (await getRecord(env, "100"))!;
    expect(roundOf(delivered, 0).outcome).toBe("passed");
    expect(activeRound(delivered, OPEN)).toEqual({ ok: true, round: 1 });
    expect((await startWindow(env, "100", 1, TIMELINE, POLICY, REVIEWED)).ok).toBe(true);
  });

  /** A fail says so, keeps the feedback, and ends the audition rather than opening Round 1. */
  it("carries a fail out the same way, and ends it there", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            cohort: "new",
            rounds: {
              0: {
                submittedAt: "2026-11-16T00:00:00.000Z",
                ballots: {
                  d1: { verdict: "fail", at: "x" },
                  d2: { verdict: "fail", at: "x" },
                },
              },
            },
          }),
        ),
      ]),
    );
    await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, OPEN);
    await fileFeedback(env, "100", doc, "d2", TIMELINE, POLICY, OPEN);
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    const sent = sendDirectMessage.mock.calls[0]![2];
    expect(sent.content!).toMatch(/not to take it through/);

    // Everything at once, unlike a pass. A pass holds the document because
    // opening it starts Round 1; a fail opens nothing, so a button in front of
    // the reasons would be a hoop for its own sake.
    expect(sent.content!).toContain("clean lines");
    // No start button either: there's no Round 1 for them to start.
    expect(JSON.stringify(sent.components)).not.toContain("dia|start");

    // And the offer to dance the rest anyway, which is theirs to take.
    expect(JSON.stringify(sent.components)).toContain("dia|practice|me");

    const record = (await getRecord(env, "100"))!;
    expect(roundOf(record, 0).outcome).toBe("failed");
    expect(activeRound(record, OPEN).ok).toBe(false);
  });

  /** Taking that offer puts two unjudged rounds after the fail. */
  it("lets them dance the rest as practice after a fail", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            cohort: "returning",
            document: feedbackSent(),
            rounds: { 0: { resultSentAt: "a", outcome: "failed" } },
          }),
        ),
      ]),
    );
    const taken = await takePractice(env, "100", POLICY, new Date("2026-11-25T00:00:00Z"));
    expect(taken.ok).toBe(true);
    expect(taken.ok && taken.record.practiceFrom).toBe(1);

    // Round 0's fail stands, and the audition carries on past it.
    const after = (await getRecord(env, "100"))!;
    expect(roundOf(after, 0).outcome).toBe("failed");
    expect(activeRound(after, OPEN)).toEqual({ ok: true, round: 1 });

    // Costs nothing: they can register for a real one whenever they like.
    expect(
      (await register(env, "100", "Ada", "returning", undefined, TIMELINE, POLICY, LATER)).ok,
    ).toBe(true);
  });

  it("offers that to nobody else", async () => {
    const { env } = envWith(Object.fromEntries([seed(ready())]));
    const result = await takePractice(env, "100", POLICY, new Date("2026-11-25T00:00:00Z"));
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/haven.t got one/);
  });

  /**
   * And written before either of them has decided, it waits rather than being
   * refused — which is the normal order, since the moment to write it is while
   * you're watching.
   */
  it("holds a document written before Round 0 was called", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ cohort: "new", rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z" }, 1: { assignedPiece: "https://piece" } }, ...sealed })),
      ]),
    );
    const held = await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, OPEN);
    expect(held.ok && held.warning).toMatch(/waiting on the verdict/i);
    await fileFeedback(env, "100", doc, "d2", TIMELINE, POLICY, OPEN);
    expect(sendDirectMessage).not.toHaveBeenCalled();

    await scoreRound(env, "100", "d1", { verdict: "pass" }, POLICY, OPEN);
    const second = await scoreRound(env, "100", "d2", { verdict: "pass" }, POLICY, OPEN);
    // Ready now, and still not sent: that's the directors' Send.
    expect(second.ok && second.record.document?.deliveredAt).toBeUndefined();
    expect((second.ok ? ballotReceipt(second.record, second.round, second.tally, second.splits, second.settled, POLICY).content : "")).toMatch(/Review & send/);
    expect(sendDirectMessage).not.toHaveBeenCalled();
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    expect((await getRecord(env, "100"))?.document?.deliveredAt).toBe(OPEN.toISOString());
  });

  /** And holds a pass whose piece isn't up yet, which is the new wait. */
  it("holds a decided pass until Round 1's piece is up", async () => {
    const { env } = envWith(
      Object.fromEntries([seed(dancer({ cohort: "returning", rounds: { 0: bothPass() } }))]),
    );
    await fileFeedback(env, "100", doc, "d2", TIMELINE, POLICY, OPEN);
    const waiting = await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, OPEN);
    expect(waiting.ok && waiting.warning).toMatch(/piece is up/);
    expect(sendDirectMessage).not.toHaveBeenCalled();

    const up = await assignPiece(env, "100", 1, "https://piece", TARGET, TIMELINE, POLICY, REVIEWED);
    expect(up.ok && up.record.document?.deliveredAt).toBeUndefined();
    expect(sendDirectMessage).not.toHaveBeenCalled();
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, REVIEWED);
    expect((await getRecord(env, "100"))?.document?.deliveredAt).toBe(REVIEWED.toISOString());
    // One message, not two — the notice is what tells them the piece exists.
    expect(sendDirectMessage).toHaveBeenCalledTimes(1);
    expect(sendDirectMessage.mock.calls[0]![2].content!).toMatch(/a piece we.ve picked for you/);
  });

  /** A split holds it too, and says which way each of them went. */
  it("holds a document while the two of them disagree", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer({ cohort: "new", rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z" } } }))]));
    await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, OPEN);
    await fileFeedback(env, "100", doc, "d2", TIMELINE, POLICY, OPEN);
    await scoreRound(env, "100", "d1", { verdict: "pass" }, POLICY, OPEN);
    const second = await scoreRound(env, "100", "d2", { verdict: "fail" }, POLICY, OPEN);
    expect((second.ok ? ballotReceipt(second.record, second.round, second.tally, second.splits, second.settled, POLICY).content : "")).toMatch(/One pass, one fail/);
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });

  /**
   * A newcomer who has sent a cover is owed feedback exactly as much as a
   * returning Diamond — which the roster got wrong when it sided on cohort.
   */
  it("counts a submitted newcomer as waiting on a director", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ discordId: "1", rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z" } } })),
        seed(dancer({ discordId: "2" })),
      ]),
    );
    const readout = rosterReadout(await allRecords(env), CTX, new Date("2026-11-18T00:00:00Z"));
    expect(readout.content).toMatch(/1 waiting on you/);
    expect(readout.content).toMatch(/<@1>[^\n]*needs a pass\/fail/);
    expect(readout.content).toMatch(/<@2>[^\n]*no Round 0 cover yet/);
  });
});

describe("scoring, end to end", () => {
  const FOUR = { technicality: 7, execution: 7, performance: 7, musicality: 7 };
  const now = new Date("2026-11-18T10:00:00Z");

  /** Ready for Round 0 to be scored. */
  const waiting = (over: Partial<DiamondsRecord> = {}) =>
    dancer({ rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z" } }, ...over });

  it("says only how many ballots are in until the last one lands", async () => {
    const { env } = envWith(Object.fromEntries([seed(waiting())]));
    const first = await scoreRound(env, "100", "d1", { verdict: "pass" }, POLICY, now);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.tally).toEqual({ count: 1, complete: false });
    expect(first.settled).toBeUndefined();

    const receipt = ballotReceipt(first.record, 0, first.tally, first.splits, undefined, POLICY);
    // The seal: a count, and no word of which way the other one is leaning.
    expect(receipt.content).toMatch(/1 of 2/);
    expect(receipt.content).not.toMatch(/pass|fail/i);
  });

  it("settles Round 0 when the second verdict agrees", async () => {
    const { env } = envWith(Object.fromEntries([seed(waiting())]));
    await scoreRound(env, "100", "d1", { verdict: "pass" }, POLICY, now);
    const second = await scoreRound(env, "100", "d2", { verdict: "pass" }, POLICY, now);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.tally.verdict).toBe("pass");
    expect(second.settled?.outcome).toBe("passed");
    // Nothing numeric comes out of it, and nothing is fixed for Round 1.
    expect(second.record.targetBefore).toBeUndefined();
    expect(second.record.targetFixedAt).toBeUndefined();
  });

  /**
   * One each. There is no majority of two and no mean to take on a decision
   * with two values, so nothing settles — and the receipt has to say that
   * rather than quietly picking one.
   */
  it("reports a pass-and-a-fail as a split and settles nothing", async () => {
    const { env } = envWith(Object.fromEntries([seed(waiting())]));
    await scoreRound(env, "100", "d1", { verdict: "pass" }, POLICY, now);
    const second = await scoreRound(env, "100", "d2", { verdict: "fail" }, POLICY, now);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.tally.verdict).toBe("split");
    expect(second.settled).toBeUndefined();
    expect(roundOf(second.record, 0).resultSentAt).toBeUndefined();

    const receipt = ballotReceipt(second.record, 0, second.tally, second.splits, undefined, POLICY);
    expect(receipt.content).toMatch(/One pass, one fail/);
  });

  it("lets a director change their mind rather than accumulating ballots", async () => {
    const { env } = envWith(Object.fromEntries([seed(waiting())]));
    await scoreRound(env, "100", "d1", { verdict: "pass" }, POLICY, now);
    const again = await scoreRound(env, "100", "d1", { verdict: "fail" }, POLICY, now);
    expect(again.ok && again.tally.count).toBe(1);
  });

  /** Round 0 takes no numbers, and says so rather than silently ignoring them. */
  it("refuses a ballot that's missing what its round needs", async () => {
    const { env } = envWith(Object.fromEntries([seed(waiting())]));
    const scored = await scoreRound(env, "100", "d1", { scores: FOUR, targetScore: 4 }, POLICY, now);
    expect(scored.ok).toBe(false);
    expect(scored.ok === false && scored.reason).toMatch(/pass or a fail/);
  });

  /** The whole point of the delta: before and after on the one named thing. */
  it("settles Round 1 on the delta and sends the result once", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            ...sealed,
            document: feedbackSent(),
            rounds: {
              0: zeroPassed(),
              1: {
                assignedPiece: "p",
                submittedAt: "2026-12-01T00:00:00.000Z",
                feedback: { d1: { text: "Arms much better.", at: "x" } },
              },
            },
          }),
        ),
      ]),
    );
    await scoreRound(env, "100", "d1", { targetScore: 6 }, POLICY, now);
    const both = await scoreRound(env, "100", "d2", { targetScore: 6.5 }, POLICY, now);
    expect(both.ok && both.round).toBe(1);
    expect(both.ok && both.settled?.outcome).toBe("advanced");
    // 4 before, 6.25 after — 1.8 anchor steps.
    expect(both.ok && both.settled?.advancement?.steps).toBeCloseTo(1.8);

    sendDirectMessage.mockClear();
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, now);
    expect(sent.ok).toBe(true);
    expect(sendDirectMessage.mock.calls[0]![2].content!).toMatch(/through to Round 2/);

    const entry = roundOf((await getRecord(env, "100"))!, 1);
    expect(entry.outcome).toBe("advanced");
    expect(entry.resultSentAt).toBe(now.toISOString());

    // And it can't go twice.
    expect((await sendResult(env, "100", DIRECTORS, CTX, POLICY, now)).ok).toBe(false);
  });

  /**
   * A result marked sent that never arrived is the worst of both, so nothing is
   * recorded unless the DM landed.
   */
  it("records nothing when the result DM fails", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            ...sealed,
            document: feedbackSent(),
            rounds: {
              0: zeroPassed(),
              1: {
                submittedAt: "x",
                ballots: { d1: { targetScore: 7, at: "x" }, d2: { targetScore: 7, at: "x" } },
              },
            },
          }),
        ),
      ]),
    );
    sendDirectMessage.mockResolvedValueOnce(false);
    const result = await sendResult(env, "100", DIRECTORS, CTX, POLICY, now);
    expect(result.ok).toBe(false);
    expect(roundOf((await getRecord(env, "100"))!, 1).resultSentAt).toBeUndefined();
  });

  it("won't send a result that isn't settled yet", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            ...sealed,
            document: feedbackSent(),
            rounds: {
              0: zeroPassed(),
              1: { submittedAt: "x", ballots: { d1: { targetScore: 7, at: "x" } } },
            },
          }),
        ),
      ]),
    );
    const result = await sendResult(env, "100", DIRECTORS, CTX, POLICY, now);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/1 of 2/);
  });

  it("won't send Round 0 before its feedback is written", async () => {
    const { env } = envWith(Object.fromEntries([seed(waiting())]));
    const result = await sendResult(env, "100", DIRECTORS, CTX, POLICY, now);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/Nothing written/);
  });

  it("refuses to score someone with nothing waiting", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer())]));
    const result = await scoreRound(env, "100", "d1", { scores: FOUR, targetScore: 4 }, POLICY, now);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/Nothing of/);
  });
});

/**
 * Feedback the way rank 12 does it: written whenever suits, sealed until the
 * round settles, and sent with the result.
 */
describe("feedback on a round that ends in a result", () => {
  const now = new Date("2026-12-02T10:00:00Z");

  const submitted = (over: Record<string, unknown> = {}) =>
    dancer({
      ...sealed,
      document: feedbackSent(),
      rounds: {
        0: zeroPassed(),
        1: { assignedPiece: "p", submittedAt: "2026-12-01T00:00:00.000Z", ...over },
      },
    });

  it("takes a note before any ballot, and seals it", async () => {
    const { env } = envWith(Object.fromEntries([seed(submitted())]));
    const result = await noteRound(env, "100", "d1", "Arms much better.", POLICY, now);
    expect(result.ok).toBe(true);
    expect(result.ok && result.round).toBe(1);
    expect(result.sealed).toBe(true);
    expect(roundOf((await getRecord(env, "100"))!, 1).feedback?.d1?.text).toBe(
      "Arms much better.",
    );
  });

  it("takes one after the ballots too, and says it's no longer sealed", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          submitted({
            ballots: { d1: { targetScore: 6, at: "x" }, d2: { targetScore: 6, at: "x" } },
          }),
        ),
      ]),
    );
    const result = await noteRound(env, "100", "d2", "Agreed.", POLICY, now);
    expect(result.ok).toBe(true);
    expect(result.sealed).toBe(false);
  });

  it("replaces a director's note rather than appending to it", async () => {
    const { env } = envWith(Object.fromEntries([seed(submitted())]));
    await noteRound(env, "100", "d1", "first", POLICY, now);
    await noteRound(env, "100", "d1", "second", POLICY, now);
    const written = roundOf((await getRecord(env, "100"))!, 1).feedback!;
    expect(Object.keys(written)).toEqual(["d1"]);
    expect(written.d1?.text).toBe("second");
  });

  /**
   * Tied to settlement rather than to everyone having written: the director
   * sitting this one out never writes, and waiting for them would mean the
   * dancer reads nothing.
   */
  it("reveals on settlement, not on everyone having written", async () => {
    const one = submitted({
      feedback: { d1: { text: "mine", at: "x" } },
      ballots: { d1: { targetScore: 6, at: "x" } },
    });
    expect(feedbackRevealed(one, 1, POLICY)).toBe(false);

    const both = submitted({
      feedback: { d1: { text: "mine", at: "x" } },
      ballots: { d1: { targetScore: 6, at: "x" }, d2: { targetScore: 6, at: "x" } },
    });
    expect(feedbackRevealed(both, 1, POLICY)).toBe(true);
    // One note, two ballots: still revealed.
    expect(composeFeedback(roundOf(both, 1), DIRECTORS)).toBe("mine");
  });

  it("composes the notes in roster order, whoever wrote first", () => {
    const record = submitted({
      feedback: {
        d2: { text: "second director", at: "x" },
        d1: { text: "first director", at: "x" },
      },
    });
    expect(composeFeedback(roundOf(record, 1), DIRECTORS)).toBe(
      "first director\n\nsecond director",
    );
  });

  it("sends the notes as the body of the result, with no scores", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          submitted({
            feedback: { d1: { text: "Elbows holding now.", at: "x" } },
            ballots: { d1: { targetScore: 6.5, at: "x" }, d2: { targetScore: 6.5, at: "x" } },
          }),
        ),
      ]),
    );
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, now);
    expect(sent.ok).toBe(true);
    const dm = sendDirectMessage.mock.calls[0]![2].content!;
    // The note IS the body now — no heading above it, and no scores anywhere.
    expect(dm).toContain("Elbows holding now.");
    expect(dm).not.toMatch(/What the directors wrote/);
    expect(dm).not.toMatch(/6\.5/);
  });

  /**
   * **Refused, not padded.** The scores don't reach the dancer, so a result
   * with no written note would be a bare verdict — which is the thing the shape
   * of these messages exists to prevent.
   */
  it("refuses to send a result nobody wrote anything for", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          submitted({
            ballots: { d1: { targetScore: 6.5, at: "x" }, d2: { targetScore: 6.5, at: "x" } },
          }),
        ),
      ]),
    );
    const result = await sendResult(env, "100", DIRECTORS, CTX, POLICY, now);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/the feedback/);
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });

  it("points Round 0 at its own form instead", async () => {
    const { env } = envWith(
      Object.fromEntries([seed(dancer({ rounds: { 0: { submittedAt: "x" } } }))]),
    );
    const result = await noteRound(env, "100", "d1", "something", POLICY, now);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/written document/);
  });

  it("shows who has written on the receipt, and not what", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(submitted({ feedback: { d1: { text: "secret so far", at: "x" } } })),
      ]),
    );
    const scored = await scoreRound(env, "100", "d1", { targetScore: 6 }, POLICY, now);
    expect(scored.ok).toBe(true);
    if (!scored.ok) return;
    const receipt = ballotReceipt(scored.record, 1, scored.tally, scored.splits, undefined, POLICY);
    expect(receipt.content).toMatch(/Feedback: 1 written/);
    expect(receipt.content).not.toContain("secret so far");
  });
});

/**
 * Practice, both ways in.
 *
 * Written as two sequences rather than a pile of unit tests because practice
 * isn't one rule — it's the verdict, the outcome model, the retry wait, the
 * membership and the result wording all agreeing to do nothing, and each of
 * those was decided separately. These are the tests that fail if any one of
 * them starts deciding something after all.
 */
describe("practice, asked for at the door", () => {
  /** Comfortably past the bar, so "practice doesn't pass" is the only reason it doesn't. */
  const eights = {
    technicality: 8,
    execution: 8,
    performance: 8,
    musicality: 8,
  } as const;
  const doc = {
    content: "Good season.",
    strengths: ["clean lines", "good pockets", "committed"],
    growthAreas: ["arms"],
  };

  it("runs all three rounds with nothing decided in any of them", async () => {
    const { env } = envWith();
    const joined = new Date("2026-11-16T10:00:00Z");
    await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, joined, true);
    expect((await getRecord(env, "100"))!.practiceFrom).toBe(0);

    await submit(env, "100", 0, "https://cover", TIMELINE, POLICY, joined);

    // Round 0 has no verdict to wait for, so the document *is* the round and
    // is ready the moment it's written. Nobody has called anything.
    await fileFeedback(env, "100", doc, "d2", TIMELINE, POLICY, joined);
    const filed = await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, joined);
    // It carries their Start button, so it waits for the Round 1 piece.
    expect(filed.ok && filed.warning).toMatch(/Round 1 piece is up/);
    await assignPiece(env, "100", 1, "https://piece", TARGET, TIMELINE, POLICY, joined);
    expect((await sendResult(env, "100", DIRECTORS, CTX, POLICY, joined)).ok).toBe(true);
    const zero = (await getRecord(env, "100"))!;
    expect(roundOf(zero, 0).outcome).toBe("practice");
    expect(roundOf(zero, 0).ballots).toBeUndefined();
    // And it ends nothing: they're still going.
    expect(activeRound((await getRecord(env, "100"))!, joined)).toEqual({ ok: true, round: 1 });

    // Round 1 still gets scored, because the scores are what the feedback is
    // built from — they just don't decide anything.
    const reviewed = new Date("2026-11-20T10:00:00Z");
    await assignPiece(env, "100", 1, "https://piece", TARGET, TIMELINE, POLICY, joined);
    await startWindow(env, "100", 1, TIMELINE, POLICY, joined);
    await submit(env, "100", 1, "https://mine", TIMELINE, POLICY, joined);
    await scoreRound(env, "100", "d1", { targetScore: 4 }, POLICY, reviewed);
    await scoreRound(env, "100", "d2", { targetScore: 4 }, POLICY, reviewed);
    // A note, because no result goes out without one.
    await noteRound(env, "100", "d1", "Arms much better.", POLICY, reviewed);

    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, reviewed);
    expect(sent.ok && sent.outcome).toBe("practice");
    const said = sendDirectMessage.mock.calls.at(-1)![2].content!;
    expect(said).toMatch(/practice/i);
    expect(said).not.toMatch(/through to Round 2|not through/i);

    // A target score of 4 against a before of 4 would have been a fail.
    expect(activeRound((await getRecord(env, "100"))!, reviewed)).toEqual({ ok: true, round: 2 });
  });

  it("gives them no membership, no role and no wait at the end", async () => {
    const { env } = envWith({
      "config:role.diamonds": "role-diamonds",
      ...Object.fromEntries([
        seed(
          dancer({
            practiceFrom: 0,
            document: feedbackSent(),
            rounds: {
              0: { submittedAt: "a", resultSentAt: "b", outcome: "practice" },
              1: { submittedAt: "c", resultSentAt: "d", outcome: "practice" },
              2: {
                assignedPiece: "https://final",
                submittedAt: "2026-11-22T00:00:00.000Z",
                ballots: {
                  d1: { scores: { ...eights }, at: "2026-11-23T00:00:00.000Z" },
                  d2: { scores: { ...eights }, at: "2026-11-23T00:00:00.000Z" },
                },
                feedback: { d1: { text: "Strong all through.", at: "x" } },
              },
            },
            ...sealed,
          }),
        ),
      ]),
    });

    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));
    expect(sent.ok && sent.outcome).toBe("practice");

    const stored = (await getRecord(env, "100"))!;
    // Eights would have sailed past the bar. Practice doesn't pass.
    expect(stored.memberSince).toBeUndefined();
    expect(stored.enforcedAt).toBeUndefined();
    expect(addRole).not.toHaveBeenCalled();

    // And they can go again straight away — practice costs nothing, which is
    // the deal. A wait here would make asking for it the riskier choice.
    expect(
      (await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, new Date("2026-11-25T00:00:00Z"))).ok,
    ).toBe(true);
    const again = (await getRecord(env, "100"))!;
    expect(again.history).toHaveLength(1);
    expect(again.practiceFrom).toBeUndefined();
  });
});

/**
 * The two-month clock.
 *
 * The only deadline left, and the one kind that fits a rolling process: it
 * belongs to one person, counted from their own registration, so it can't make
 * anybody wait for anybody else. Tested as a sequence because the warning, the
 * close, the two refusals and the wait are five rules that have to agree about
 * one date.
 */
describe("the two-month clock", () => {
  const JOINED = "2026-11-16T00:00:00.000Z";
  /**
   * Mid-run and waiting on a piece, so the only thing the sweep can have to say
   * is about the clock — the heads-up needs an assigned piece, and it would
   * otherwise win under the one-message-a-day rule and hide what's being tested.
   */
  const running = (over: Partial<DiamondsRecord> = {}): DiamondsRecord =>
    dancer({
      registeredAt: JOINED,
      document: feedbackSent(),
      // Decided the moment it arrived, so nothing here is waiting on the
      // directors and these tests see the 60 days alone.
      rounds: { 0: zeroPassed("2026-11-16T00:00:00.000Z") },
      ...sealed,
      ...over,
    });

  it("warns once when there are ten days left", () => {
    expect(runEndsAt(running(), 60)).toBe("2027-01-15T00:00:00.000Z");
    expect(runDaysLeft(running(), 60, new Date("2027-01-04T00:00:00Z"))).toBe(11);
  });

  it("sends that warning, and only once", async () => {
    const { env } = envWith(Object.fromEntries([seed(running())]));
    const tenOut = new Date("2027-01-05T12:00:00Z");
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, tenOut)).toEqual({
      ...quiet,
      warned: 1,
    });
    const said = sendDirectMessage.mock.calls[0]![2].content!;
    expect(said).toMatch(/days left on your audition/);
    // Points at a director before the date, not at an extension that no longer
    // exists: nothing can add days to a run, so the ask has to come early.
    expect(said).toMatch(/a director/i);
    // And no longer suggests the deadline can be moved for them.
    expect(said).not.toMatch(/put you back on|ask a director/i);
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, tenOut)).toEqual(quiet);
  });

  it("closes the audition when the clock runs out, and tells everyone", async () => {
    const { env } = envWith(Object.fromEntries([seed(running())]));
    const after = new Date("2027-01-16T12:00:00Z");
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, after)).toEqual({
      ...quiet,
      expired: 1,
    });

    const stored = (await getRecord(env, "100"))!;
    expect(stored.expiredAt).toBe(after.toISOString());
    expect(sendDirectMessage.mock.calls[0]![2].content!).toMatch(/audition has closed/);
    expect(alertDirectors.mock.calls[0]![1]).toMatch(/audition has closed/);
    // Points the directors at the way back, because there is one.
    expect(alertDirectors.mock.calls[0]![1]).toMatch(/director diamonds add/);

    // Once. The record carries the fact, so tomorrow's sweep says nothing.
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, after)).toEqual(quiet);
  });

  it("refuses a start and a submission once it has run out", async () => {
    const { env } = envWith(Object.fromEntries([seed(running())]));
    const after = new Date("2027-01-16T12:00:00Z");

    const started = await startWindow(env, "100", 1, TIMELINE, POLICY, after);
    expect(started.ok).toBe(false);
    expect(started.ok === false && started.reason).toMatch(/ran out/);
    // Names the wait and where to find the date, rather than inviting them to
    // ask a director to reopen it — that's a decision, not a service.
    expect(started.ok === false && started.reason).toMatch(/6-month wait is up/);
    expect(started.ok === false && started.reason).not.toMatch(/put you back on/);

    const sent = await submit(env, "100", 0, "https://cover", TIMELINE, POLICY, after);
    expect(sent.ok).toBe(false);
  });

  /** Running out costs what dropping out costs, for the same reason. */
  it("charges the six-month wait from the day it closed", async () => {
    const { env } = envWith(
      Object.fromEntries([seed(running({ expiredAt: "2027-01-16T12:00:00.000Z" }))]),
    );
    const soon = await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, new Date("2027-03-01T00:00:00Z"));
    expect(soon.ok).toBe(false);
    expect(soon.ok === false && soon.reason).toMatch(/6-month wait/);

    expect(
      (await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, new Date("2027-07-20T00:00:00Z"))).ok,
    ).toBe(true);
  });

  /** But not for a run nobody was judging. */
  it("charges nothing when the run was practice", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(running({ practiceFrom: 0, expiredAt: "2027-01-16T12:00:00.000Z" })),
      ]),
    );
    expect(
      (await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, new Date("2027-02-01T00:00:00Z"))).ok,
    ).toBe(true);
  });

  it("leaves a finished audition alone, however long ago it finished", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          running({
            rounds: {
              0: zeroPassed(),
              1: { submittedAt: "a", resultSentAt: "b", outcome: "advanced" },
              2: { submittedAt: "c", resultSentAt: "d", outcome: "passed" },
            },
          }),
        ),
      ]),
    );
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2027-06-16T12:00:00Z"))).toEqual(
      quiet,
    );
    expect((await getRecord(env, "100"))!.expiredAt).toBeUndefined();
  });

  /**
   * And invents nothing for a record written before this existed. A deadline
   * somebody was never told about is worse than no deadline.
   */
  it("gives no clock to a record with no registration date", async () => {
    const { env } = envWith(Object.fromEntries([seed(running({ registeredAt: undefined }))]));
    expect(runEndsAt(running({ registeredAt: undefined }), 60)).toBeUndefined();
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2027-06-16T12:00:00Z"))).toEqual(
      quiet,
    );
  });

  /**
   * A director's extra days move the date rather than making a second clock,
   * and they're kept one grant at a time so the total has an audit trail
   * behind it.
   */
  it("counts a director's added days", () => {
    const granted = (...days: number[]) =>
      running({
        runExtensions: days.map((one) => ({
          days: one,
          reason: "injury",
          by: "d1",
          at: "2027-01-10T00:00:00.000Z",
        })),
      });
    expect(runEndsAt(granted(14), 60)).toBe("2027-01-29T00:00:00.000Z");
    expect(runExpired(granted(14), 60, new Date("2027-01-20T00:00:00Z"))).toBe(false);
    // Two grants add up.
    expect(runEndsAt(granted(14, 7), 60)).toBe("2027-02-05T00:00:00.000Z");
  });

  /**
   * `/director diamonds add` is the only door back into a closed run, now that nobody
   * can extend one. It gives them a fresh clock rather than adding days to a
   * date that has gone — somebody being let back in needs days to use.
   */
  it("reopens a closed run through add, with the clock restarted", async () => {
    const { env } = envWith(
      Object.fromEntries([seed(running({ expiredAt: "2027-01-16T12:00:00.000Z" }))]),
    );
    const back = new Date("2027-02-01T00:00:00Z");
    const result = await addEntry(env, "100", "new", 1, TIMELINE, POLICY, back);
    expect(result.ok).toBe(true);

    const stored = (await getRecord(env, "100"))!;
    expect(stored.expiredAt).toBeUndefined();
    expect(stored.registeredAt).toBe(back.toISOString());
    expect(runEndsAt(stored, 60)).toBe("2027-04-02T00:00:00.000Z");
    // And the warning can come round again against the new date.
    expect(stored.runWarnedAt).toBeUndefined();

    // Mid-round, not restarted: they pick up where the clock caught them.
    expect(roundOf(stored, 0).submittedAt).toBe(roundOf(running(), 0).submittedAt);
  });
});

/**
 * An enforcement date landing in the middle of a re-audition.
 *
 * The date asks for a re-audition; somebody mid-re-audition is answering it.
 * Taking the role off them on Jan 1 would be the bot failing to notice its own
 * question being answered — so nothing is reassessed until that audition ends,
 * and then it is reassessed on the spot.
 */
describe("a date that lands mid-audition", () => {
  const renewing = (over: Partial<DiamondsRecord> = {}): DiamondsRecord =>
    dancer({
      memberSince: "2027-11-15T00:00:00.000Z",
      enforcedAt: "2029-01-01T05:00:00.000Z",
      // Registered again in December, with the date eleven days out.
      registeredAt: "2028-12-20T00:00:00.000Z",
      history: [{ rounds: {}, outcome: "passed", finishedAt: "2027-11-15T00:00:00.000Z" }],
      rounds: { 0: { submittedAt: "2028-12-22T00:00:00.000Z" } },
      ...over,
    });

  const ROLE = { "config:role.diamonds": "role-diamonds" };

  it("takes nothing off them on the day itself", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(renewing())]) });
    const theDay = new Date("2029-01-01T12:00:00Z");
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, theDay)).toEqual(quiet);
    expect(removeRole).not.toHaveBeenCalled();
    expect((await getRecord(env, "100"))!.lapsedAt).toBeUndefined();
  });

  /** Nor a fortnight later, while they're still going. */
  it("leaves them alone for as long as the audition is live", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(renewing())]) });
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-01-15T12:00:00Z"))).toEqual(
      quiet,
    );
    expect(removeRole).not.toHaveBeenCalled();
  });

  /** And says nothing about renewing, either — they're doing it. */
  it("sends no renewal notice while it's live", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(renewing())]) });
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2028-12-28T12:00:00Z"))).toEqual(
      quiet,
    );
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });

  /**
   * The deferral ends with the audition, not with a grace period — so a
   * withdrawal puts them straight back in front of a date that has already
   * gone. That's the rule that stops "drop it and keep the role" working.
   */
  it("revokes as soon as they drop it", async () => {
    const { env } = envWith({
      ...ROLE,
      ...Object.fromEntries([seed(renewing({ withdrawnAt: "2029-01-10T00:00:00.000Z" }))]),
    });
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-01-11T12:00:00Z"));
    expect(run.lapsed).toBe(1);
    expect(removeRole).toHaveBeenCalledWith(env, "g-dance", "100", "role-diamonds");
    // The DM names the date it ran to rather than claiming it was today.
    expect(sendDirectMessage.mock.calls[0]![2].content!).toMatch(/ran to <t:\d+:D>/);
  });

  /** Same the moment the two-month clock closes it. */
  it("revokes when the run closes instead", async () => {
    const { env } = envWith({
      ...ROLE,
      ...Object.fromEntries([seed(renewing({ expiredAt: "2029-02-18T00:00:00.000Z" }))]),
    });
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-02-19T12:00:00Z"));
    expect(run.lapsed).toBe(1);
  });

  /** A pass moves the date instead, so there's nothing left to revoke. */
  it("moves the date on a pass, with no gap in between", async () => {
    const { env } = envWith({
      ...ROLE,
      ...Object.fromEntries([
        seed(
          renewing({
            ...sealed,
            document: feedbackSent("2028-12-23T00:00:00.000Z"),
            rounds: {
              0: { submittedAt: "a", resultSentAt: "b", outcome: "passed" },
              1: { submittedAt: "c", resultSentAt: "d", outcome: "advanced" },
              2: {
                submittedAt: "2029-01-05T00:00:00.000Z",
                ballots: {
                  d1: { scores: { technicality: 8, execution: 8, performance: 8, musicality: 8 }, at: "e" },
                  d2: { scores: { technicality: 8, execution: 8, performance: 8, musicality: 8 }, at: "e" },
                },
                feedback: { d1: { text: "Strong all through.", at: "x" } },
              },
            },
          }),
        ),
      ]),
    });

    // Their date has already gone by, and they still have the role.
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2029-01-06T12:00:00Z"));
    expect(sent.ok && sent.outcome).toBe("passed");

    const stored = (await getRecord(env, "100"))!;
    // Passing in January puts them on the next Jan 1, by the usual table.
    expect(stored.enforcedAt).toBe("2030-01-01T05:00:00.000Z");
    expect(await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-01-07T12:00:00Z"))).toEqual(
      quiet,
    );
    expect(removeRole).not.toHaveBeenCalled();
  });

  /** A fail hands them back to a date that has gone, which takes effect at once. */
  it("revokes right after a failed verdict", async () => {
    const { env } = envWith({
      ...ROLE,
      ...Object.fromEntries([
        seed(
          renewing({
            rounds: { 1: { submittedAt: "a", resultSentAt: "2029-01-06T00:00:00.000Z", outcome: "failed" } },
          }),
        ),
      ]),
    });
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2029-01-07T12:00:00Z"));
    expect(run.lapsed).toBe(1);
  });
});

/**
 * The clock measures the dancer's half of the process.
 *
 * Both of these are about the same hole: the 60 days used to include the
 * directors' turnaround, so a submission on day 58 could expire while the only
 * outstanding work was two people watching a video.
 */
describe("whose time the clock is counting", () => {
  const JOINED = "2026-11-16T00:00:00.000Z";

  it("stops once Round 2 is in, however long the review takes", () => {
    const submitted = dancer({
      registeredAt: JOINED,
      document: feedbackSent(),
      rounds: {
        0: zeroPassed(),
        1: { submittedAt: "a", resultSentAt: "b", outcome: "advanced" },
        2: { submittedAt: "2027-01-14T00:00:00.000Z" },
      },
      ...sealed,
    });
    // Day 59 of 60, then two months later. Neither expires: they owe nothing.
    expect(runExpired(submitted, 60, new Date("2027-01-14T12:00:00Z"))).toBe(false);
    expect(runExpired(submitted, 60, new Date("2027-03-14T12:00:00Z"))).toBe(false);
  });

  it("keeps running while the next move is theirs", () => {
    const waiting = dancer({
      registeredAt: JOINED,
      document: feedbackSent(),
      rounds: { 0: zeroPassed(), 1: { assignedPiece: "https://p" } },
      ...sealed,
    });
    expect(runExpired(waiting, 60, new Date("2027-01-16T12:00:00Z"))).toBe(true);
  });

  /**
   * And the directors get told when they're the ones holding it up. Daily
   * rather than once, because unlike every dancer-facing message here this is
   * about work still outstanding — it stops when the list empties.
   */
  it("tells the directors what they owe beyond the promised turnaround", async () => {
    const { env } = envWith(
      Object.fromEntries([
        // Submitted eight days ago against a five-day promise.
        seed(dancer({ discordId: "1", registeredAt: JOINED, rounds: { 0: { submittedAt: "2026-11-20T00:00:00.000Z" } } })),
        // And one from yesterday, which is not late.
        seed(dancer({ discordId: "2", registeredAt: JOINED, rounds: { 0: { submittedAt: "2026-11-27T00:00:00.000Z" } } })),
      ]),
    );
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-28T12:00:00Z"));

    const posts = postToChannelByName.mock.calls.map((call) => call[3] as { content: string; allowed_mentions?: unknown });
    const alert = posts.find((one) => /promise/.test(one.content))!;
    expect(alert.content).toMatch(/Overdue — past the 5 days/);
    expect(alert.content).toContain("<@1>");
    expect(alert.content).not.toContain("<@2>");
    // Names the stake, because the dancer's clock is still running.
    expect(alert.content).toMatch(/counts toward their 60 days/);
  });

  it("pings the directors, never the dancers it lists", async () => {
    const { env } = envWith({
      "config:director_ids": "900000000000000001,900000000000000002",
      ...Object.fromEntries([seed(dancer({ discordId: "1", registeredAt: JOINED, rounds: { 0: { submittedAt: "2026-11-20T15:00:00.000Z" } } }))]),
    });
    postToChannelByName.mockClear();
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-28T15:00:00Z"));
    const alert = postToChannelByName.mock.calls
      .map((call) => call[3] as { content: string; allowed_mentions: { users: string[] } })
      .find((one) => /promise/.test(one.content))!;
    expect(alert.allowed_mentions.users).toEqual(["900000000000000001", "900000000000000002"]);
    expect(alert.content).toMatch(/^<@900000000000000001> <@900000000000000002> — /);
  });

  it("warns the day before and on the day the 5 days run out", async () => {
    const { env } = envWith(
      Object.fromEntries([
        // Four and five calendar days ago, Eastern time — one submitted late
        // at night, which is still that day there.
        seed(dancer({ discordId: "4", registeredAt: JOINED, rounds: { 0: { submittedAt: "2026-11-25T03:30:00.000Z" } } })),
        seed(dancer({ discordId: "5", registeredAt: JOINED, rounds: { 0: { submittedAt: "2026-11-23T15:00:00.000Z" } } })),
      ]),
    );
    postToChannelByName.mockClear();
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-28T12:00:00Z"));
    const alert = postToChannelByName.mock.calls.map((call) => (call[3] as { content: string }).content).find((one) => /promise/.test(one))!;
    expect(alert).toMatch(/Due today[^\n]*\n· <@5>/);
    expect(alert).toMatch(/Due tomorrow[^\n]*\n· <@4>/);
    expect(alert).not.toMatch(/Overdue/);
  });

  it("counts calendar days on the crew's clock, whatever time the job runs", () => {
    // Submitted Monday 6:10pm Eastern. Friday is day 4 and Saturday day 5,
    // whether the job runs in the morning or late afternoon.
    const since = "2026-11-23T23:10:00.000Z";
    for (const run of ["2026-11-27T13:40:00Z", "2026-11-27T22:55:00Z"]) {
      expect(calendarDaysBetween(since, new Date(run), "America/New_York")).toBe(4);
    }
    for (const run of ["2026-11-28T13:40:00Z", "2026-11-28T23:30:00Z"]) {
      expect(calendarDaysBetween(since, new Date(run), "America/New_York")).toBe(5);
    }
    expect(calendarDaysBetween("x", new Date(), "America/New_York")).toBe(0);
  });

  it("posts a long list in pieces, pinging only once", async () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      seed(dancer({ discordId: `1000000000000000${100 + i}`, registeredAt: JOINED, rounds: { 0: { submittedAt: "2026-11-20T15:00:00.000Z" } } })),
    );
    const { env } = envWith(Object.fromEntries(many));
    postToChannelByName.mockClear();
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-28T15:00:00Z"));
    const posts = postToChannelByName.mock.calls
      .map((call) => call[3] as { content: string; allowed_mentions?: { users?: string[] } })
      .filter((one) => /<@1000000000000000\d{3}>/.test(one.content));
    expect(posts.length).toBeGreaterThan(1);
    expect(posts.every((one) => one.content.length <= 2000)).toBe(true);
    expect(posts.slice(1).every((one) => !one.allowed_mentions?.users?.length)).toBe(true);
    for (let i = 0; i < 60; i += 1) expect(posts.some((one) => one.content.includes(`<@1000000000000000${100 + i}>`))).toBe(true);
  });

  it("lists overdue first, then due today, then due tomorrow", () => {
    const text = reviewDeadlineMessage(
      [
        { discordId: "4", round: 1, days: 4 },
        { discordId: "9", round: 0, days: 9 },
        { discordId: "5", round: 2, days: 5 },
      ],
      5,
      60,
    );
    expect(text.indexOf("<@9>")).toBeLessThan(text.indexOf("<@5>"));
    expect(text.indexOf("<@5>")).toBeLessThan(text.indexOf("<@4>"));
  });

  it("says nothing on a morning when nothing is late", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ registeredAt: JOINED, rounds: { 0: { submittedAt: "2026-11-27T00:00:00.000Z" } } })),
      ]),
    );
    postToChannelByName.mockClear();
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-28T12:00:00Z"));
    expect(alertDirectors).not.toHaveBeenCalled();
    expect(postToChannelByName.mock.calls.some((call) => /promise/.test((call[3] as { content: string }).content))).toBe(false);
  });
});

/**
 * Asking for more time, and being answered.
 *
 * The refusals in this process all point at a director, and until this existed
 * there was no way to reach one from inside it — a director could grant days
 * but nobody could ask. Mirrors the trainee pattern: the dancer asks, and the
 * answer is two buttons where the directors already are.
 */
describe("asking for more days", () => {
  const JOINED = "2026-11-16T00:00:00.000Z";

  /** Mid-window, which is when people actually notice they need time. */
  const mid = (over: Partial<DiamondsRecord> = {}): DiamondsRecord =>
    dancer({
      registeredAt: JOINED,
      document: feedbackSent(),
      rounds: {
        0: zeroPassed(),
        1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-19T00:00:00.000Z" },
      },
      ...sealed,
      ...over,
    });

  const now = new Date("2026-11-20T12:00:00Z");

  it("posts the question where the directors are", async () => {
    const { env } = envWith(Object.fromEntries([seed(mid())]));
    const asked = await askForDays(env, "100", 4, "sprained my ankle", POLICY, now);
    expect(asked.ok).toBe(true);

    const posted = postToChannelByName.mock.calls.at(-1)!;
    expect(posted[2]).toBe("audition-review");
    const card = posted[3] as { content: string; components: unknown };
    expect(card.content).toMatch(/asking for 4 more days/);
    expect(card.content).toContain("sprained my ankle");
    expect(card.content).toMatch(/Round 1 window/);
    // Two buttons and nothing else: the one thing on the screen with somebody
    // waiting on an answer.
    expect(JSON.stringify(card.components)).toContain("dia|ask-grant|100");
    expect(JSON.stringify(card.components)).toContain("dia|ask-deny|100");

    // And the message id is kept, so the answer can edit the same message.
    const stored = (await getRecord(env, "100"))!;
    expect(stored.request?.messageId).toBe("msg1");
    expect(stored.request?.round).toBe(1);
  });

  /**
   * No open window, no ask. This is a refusal rather than a fallback to the 60
   * days: the 60 are generous enough that running out of them isn't a timing
   * problem, and somebody who hasn't started has all the time they need.
   */
  it("refuses an ask with no window open, and says why", async () => {
    const { env } = envWith(
      Object.fromEntries([seed(mid({ rounds: { 0: zeroPassed() } }))]),
    );
    const result = await askForDays(env, "100", 7, "exams", POLICY, now);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/no window open/);
    // And points at the one door that can still move it, which isn't theirs.
    expect(result.ok === false && result.reason).toMatch(/a director can give you more of your 60 days/);
    expect((await getRecord(env, "100"))!.request).toBeUndefined();
  });

  it("refuses a second ask while the first is unanswered", async () => {
    const { env } = envWith(Object.fromEntries([seed(mid())]));
    await askForDays(env, "100", 4, "ankle", POLICY, now);
    const again = await askForDays(env, "100", 4, "ankle", POLICY, now);
    expect(again.ok).toBe(false);
    expect(again.ok === false && again.reason).toMatch(/already asked/);
  });

  it("refuses a silly number of days, and an empty reason", async () => {
    const { env } = envWith(Object.fromEntries([seed(mid())]));
    expect((await askForDays(env, "100", 0, "x", POLICY, now)).ok).toBe(false);
    expect((await askForDays(env, "100", 99, "x", POLICY, now)).ok).toBe(false);
    expect((await askForDays(env, "100", 4, "   ", POLICY, now)).ok).toBe(false);
  });

  /**
   * Records nothing when the post fails. A request the directors can't see is
   * worse than one that didn't go through, because the dancer would be waiting
   * on a question nobody has.
   */
  it("records nothing when it can't reach the channel", async () => {
    postToChannelByName.mockRejectedValueOnce(new Error("no such channel"));
    const { env } = envWith(Object.fromEntries([seed(mid())]));
    const result = await askForDays(env, "100", 4, "ankle", POLICY, now);
    expect(result.ok).toBe(false);
    expect((await getRecord(env, "100"))!.request).toBeUndefined();
  });

  it("grants it, extends the window, and edits the question to the answer", async () => {
    const { env } = envWith(Object.fromEntries([seed(mid())]));
    await askForDays(env, "100", 4, "ankle", POLICY, now);
    const answered = await answerAsk(env, "100", "d1", true, "", POLICY, now);
    expect(answered.ok).toBe(true);

    const stored = (await getRecord(env, "100"))!;
    // The grant goes through the same path a director's own extension does.
    expect(roundOf(stored, 1).extension?.days).toBe(4);
    expect(roundOf(stored, 1).extension?.by).toBe("d1");
    expect(stored.request?.granted).toBe(true);

    // The question becomes the outcome, in place, with no buttons left.
    const edited = editMessage.mock.calls.at(-1)!;
    expect(edited[2]).toBe("msg1");
    const card = edited[3] as { content: string; components: unknown[] };
    expect(card.content).toMatch(/Granted by <@d1>/);
    expect(card.components).toEqual([]);
  });

  /**
   * A granted ask never touches the 60 days — only the window. Moving the run
   * stays a director's deliberate act through `/director diamonds extend scope:run`,
   * which nobody can request.
   */
  it("leaves the 60 days alone when it grants", async () => {
    const { env } = envWith(Object.fromEntries([seed(mid())]));
    const before = runEndsAt(mid(), 60);
    await askForDays(env, "100", 4, "ankle", POLICY, now);
    await answerAsk(env, "100", "d1", true, "", POLICY, now);

    const stored = (await getRecord(env, "100"))!;
    expect(stored.runExtensions).toBeUndefined();
    expect(runEndsAt(stored, 60)).toBe(before);
  });

  it("needs a reason to deny, and tells them what it was", async () => {
    const { env } = envWith(Object.fromEntries([seed(mid())]));
    await askForDays(env, "100", 4, "ankle", POLICY, now);

    const blank = await answerAsk(env, "100", "d1", false, "  ", POLICY, now);
    expect(blank.ok).toBe(false);
    expect(blank.ok === false && blank.reason).toMatch(/needs a reason/);

    sendDirectMessage.mockClear();
    const denied = await answerAsk(env, "100", "d1", false, "You've had two already.", POLICY, now);
    expect(denied.ok).toBe(true);
    expect((await getRecord(env, "100"))!.request?.granted).toBe(false);
    // Nothing moved.
    expect(roundOf((await getRecord(env, "100"))!, 1).extension).toBeUndefined();
    expect(sendDirectMessage.mock.calls.at(-1)![2].content!).toContain("You've had two already.");
  });

  it("refuses an answer to a question nobody asked", async () => {
    const { env } = envWith(Object.fromEntries([seed(mid())]));
    const result = await answerAsk(env, "100", "d1", true, "", POLICY, now);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/no open request/);
  });

  /** The panel says it, so the ask doesn't vanish into a channel they can't see. */
  it("shows a pending ask on their own panel, and hides the button", () => {
    const pending = mid({
      request: { days: 4, reason: "ankle", at: now.toISOString(), round: 1 },
    });
    const panel = roundPanel(pending, 1, CTX, now);
    expect(panel.content).toMatch(/You asked for 4 more days/);
    expect(panel.content).toMatch(/still the one that counts/);
    expect(JSON.stringify(panel.components)).not.toContain("dia|ask|me");

    // And offers it when there's nothing pending.
    expect(JSON.stringify(roundPanel(mid(), 1, CTX, now).components)).toContain("dia|ask|me");
  });

  it("shows a denial on their panel rather than only in the DM", () => {
    const refused = mid({
      request: {
        days: 4,
        reason: "ankle",
        at: now.toISOString(),

        round: 1,
        granted: false,
        by: "d1",
        note: "You've had two already.",
      },
    });
    const panel = roundPanel(refused, 1, CTX, now);
    expect(panel.content).toMatch(/was declined/);
    expect(panel.content).toContain("You've had two already.");
  });
});

/**
 * Nothing says the same thing twice, and nothing a dancer reads is a number.
 *
 * Written as assertions about the *whole* message rather than about a phrase,
 * because both of these failed the same way when they failed: a wrapper and the
 * body it wrapped each saying the verdict, and a score reaching a dancer from a
 * surface nobody was looking at.
 */
describe("what a dancer's messages never contain", () => {
  const doc = {
    content: "A good season.",
    strengths: ["clean lines", "good pockets", "committed"],
    growthAreas: ["arms"],
  };
  const now = new Date("2026-11-18T00:00:00Z");

  it("says the Round 0 verdict exactly once, on a pass and on a fail", async () => {
    for (const [verdict, phrase] of [
      ["pass", /through to Round 1/g],
      ["fail", /not to take it through/g],
    ] as const) {
      const { env } = envWith(
        Object.fromEntries([
          seed(
            dancer({
              cohort: "new",
              rounds: {
                0: { submittedAt: "2026-11-16T00:00:00.000Z", ballots: { d1: { verdict, at: "x" }, d2: { verdict, at: "x" } } },
                1: { assignedPiece: "https://piece" },
              },
              ...sealed,
            }),
          ),
        ]),
      );
      await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, now);
      await fileFeedback(env, "100", doc, "d2", TIMELINE, POLICY, now);
      await sendResult(env, "100", DIRECTORS, CTX, POLICY, now);
      const sent = sendDirectMessage.mock.calls.at(-1)![2].content!;
      expect(sent.match(phrase)).toHaveLength(1);
      // And the document underneath carries no verdict of its own.
      expect(sent).toContain("clean lines");
      sendDirectMessage.mockClear();
    }
  });

  it("puts no score in any result, in any round", async () => {
    const scored = (round: Round, extra: Partial<DiamondsRecord> = {}) =>
      dancer({
        ...sealed,
        document: feedbackSent(),
        rounds: {
          0: zeroPassed(),
          ...(round === 2
            ? { 1: { submittedAt: "a", resultSentAt: "b", outcome: "advanced" as const } }
            : {}),
          [round]: {
            assignedPiece: "p",
            submittedAt: "2026-11-20T00:00:00.000Z",
            feedback: { d1: { text: "Arms much better.", at: "x" } },
            ballots:
              round === 1
                ? { d1: { targetScore: 7, at: "x" }, d2: { targetScore: 7, at: "x" } }
                : {
                    d1: { scores: { technicality: 8, execution: 8, performance: 8, musicality: 8 }, at: "x" },
                    d2: { scores: { technicality: 8, execution: 8, performance: 8, musicality: 8 }, at: "x" },
                  },
          },
        },
        ...extra,
      });

    for (const round of [1, 2] as Round[]) {
      const { env } = envWith(Object.fromEntries([seed(scored(round))]));
      const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-22T00:00:00Z"));
      expect(sent.ok).toBe(true);
      const dm = sendDirectMessage.mock.calls.at(-1)![2].content!;
      // No decimals, no x/10, no weighted total — and the note is still there.
      expect(dm).not.toMatch(/\d+\.\d|\/10|Weighted/);
      expect(dm).toContain("Arms much better.");
      sendDirectMessage.mockClear();
    }
  });

  /** And the status panel doesn't list rounds they haven't reached. */
  it("only shows the rounds they've got to", () => {
    const fresh = dancer({ registeredAt: "2026-11-16T00:00:00.000Z", rounds: {} });
    const freshPanel = statusPanel(fresh, 0, CTX, now).content!;
    expect(freshPanel).toContain("Round 0 ·");
    expect(freshPanel).not.toContain("Round 2 ·");

    const done = dancer({
      ...sealed,
      document: feedbackSent(),
      rounds: {
        0: zeroPassed(),
        1: { submittedAt: "a", resultSentAt: "b", outcome: "advanced" },
        2: { assignedPiece: "p" },
      },
    });
    expect(statusPanel(done, 2, CTX, now).content!).toContain("Round 2 ·");
  });
});

/**
 * A dancer with DMs off is invisible to the process from their own side.
 *
 * Everything they'd be told arrives by DM, so they see nothing and assume
 * nothing has happened. The bot can't reach them to say "open your DMs", so the
 * fact has to land where the two people who *can* reach them are looking.
 */
describe("when a dancer's DMs are closed", () => {
  it("tells the directors who, and how they fix it", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            ...sealed,
            document: feedbackSent(),
            rounds: {
              0: zeroPassed(),
              1: {
                assignedPiece: "p",
                submittedAt: "2026-11-20T00:00:00.000Z",
                feedback: { d1: { text: "Arms much better.", at: "x" } },
                ballots: { d1: { targetScore: 7, at: "x" }, d2: { targetScore: 7, at: "x" } },
              },
            },
          }),
        ),
      ]),
    );
    sendDirectMessage.mockResolvedValueOnce(false);

    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-22T00:00:00Z"));
    expect(sent.ok).toBe(false);

    const alert = alertDirectors.mock.calls.at(-1)![1];
    expect(alert).toContain("<@100>");
    expect(alert).toMatch(/Allow direct messages from server members/);
    // The consequence, so nobody assumes the dancer is just slow.
    expect(alert).toMatch(/they can see nothing of their audition/);

    // And nothing is recorded as sent.
    expect(roundOf((await getRecord(env, "100"))!, 1).resultSentAt).toBeUndefined();
  });
});


/**
 * The audit fixes: each one is a sequence that used to go wrong.
 */
describe("audit fixes", () => {
  /**
   * The race as it happens: one director's action reads the record, the other
   * director's whole action lands, then the first one writes. `staleOnce` hands
   * the first read a copy from before the other director acted.
   */
  const staleOnce = (env: Env, before: DiamondsRecord): Env => {
    let served = false;
    const kv = env.KV as unknown as { get: (key: string, type?: string) => Promise<unknown> };
    return {
      ...env,
      KV: {
        ...env.KV,
        get: async (key: string, type?: string) => {
          if (!served && key === `dia:rec:${before.discordId}`) {
            served = true;
            return structuredClone(before);
          }
          return kv.get(key, type);
        },
      },
    } as Env;
  };
  const scoring = () =>
    dancer({
      rounds: {
        0: zeroPassed(),
        1: {
          assignedPiece: "https://piece",
          windowOpenedAt: "2026-11-19T00:00:00.000Z",
          submittedAt: "2026-11-20T00:00:00.000Z",
        },
      },
      ...sealed,
      document: feedbackSent(),
    });
  const doc = {
    content: "A good season.",
    strengths: ["held the front line", "learned fast", "showed up"],
    growthAreas: ["arms"],
  };

  it("counts a granted member's registration as a renewal underway", async () => {
    const { env } = envWith();
    await grantMembership(env, "200", "Jo", "2028-07-01T23:59:00.000Z", new Date("2026-11-20T12:00:00Z"));
    await register(env, "200", "Jo", "returning", undefined, TIMELINE, POLICY, new Date("2027-01-10T00:00:00Z"));
    const stored = (await getRecord(env, "200"))!;
    expect(stored.registeredAt).toBe("2027-01-10T00:00:00.000Z");
    expect(renewalUnderway(stored)).toBe(true);
  });

  it("keeps an expired audition closed", async () => {
    const expired = dancer({
      registeredAt: "2026-09-01T00:00:00.000Z",
      expiredAt: "2026-11-01T00:00:00.000Z",
      rounds: {
        0: zeroPassed(),
        1: { assignedPiece: "https://piece" },
      },
      document: feedbackSent(),
    });
    const { env } = envWith(Object.fromEntries([seed(expired)]));
    const now = new Date("2026-11-20T00:00:00Z");
    expect((await startWindow(env, "100", 1, TIMELINE, POLICY, now)).ok).toBe(false);
    expect((await submit(env, "100", 1, "https://v", TIMELINE, POLICY, now)).ok).toBe(false);
    expect(roundOf((await getRecord(env, "100"))!, 1).windowOpenedAt).toBeUndefined();
  });

  it("won't score an expired audition", async () => {
    const expired = dancer({
      registeredAt: "2026-09-01T00:00:00.000Z",
      expiredAt: "2026-11-01T00:00:00.000Z",
      rounds: { 0: { submittedAt: "2026-09-02T00:00:00.000Z" } },
    });
    const { env } = envWith(Object.fromEntries([seed(expired)]));
    const result = await scoreRound(env, "100", "d1", { verdict: "pass" }, POLICY, new Date("2026-11-20T00:00:00Z"));
    expect(result.ok).toBe(false);
  });

  it("starts a clean run after an expired one, and register stays a status check", async () => {
    const expired = dancer({
      registeredAt: "2026-01-01T00:00:00.000Z",
      expiredAt: "2026-03-02T00:00:00.000Z",
      runWarnedAt: "2026-02-20T00:00:00.000Z",
      rounds: { 0: { submittedAt: "2026-01-02T00:00:00.000Z" } },
    });
    const { env } = envWith(Object.fromEntries([seed(expired)]));
    const later = new Date("2026-11-20T00:00:00Z");
    const first = await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, later);
    expect(first.ok).toBe(true);
    const stored = (await getRecord(env, "100"))!;
    expect(stored.expiredAt).toBeUndefined();
    expect(stored.runWarnedAt).toBeUndefined();
    expect(stored.history).toHaveLength(1);
    expect(stored.history![0]!.expiredAt).toBe("2026-03-02T00:00:00.000Z");

    await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, later);
    expect((await getRecord(env, "100"))!.history).toHaveLength(1);
  });

  it("doesn't let a withdrawn dancer open a window from an old button", async () => {
    const gone = dancer({
      withdrawnAt: "2026-11-19T00:00:00.000Z",
      rounds: { 0: zeroPassed(), 1: { assignedPiece: "https://piece" } },
      document: feedbackSent(),
    });
    const { env } = envWith(Object.fromEntries([seed(gone)]));
    const result = await startWindow(env, "100", 1, TIMELINE, POLICY, new Date("2026-11-20T00:00:00Z"));
    expect(result.ok).toBe(false);
  });

  it("holds Round 1's announcement until Round 0 is decided", async () => {
    const { env } = envWith(
      Object.fromEntries([seed(dancer({ rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z" } } }))]),
    );
    const now = new Date("2026-11-20T00:00:00Z");
    const result = await assignPiece(env, "100", 1, "https://piece", TARGET, TIMELINE, POLICY, now);
    expect(result.ok && result.warning).toMatch(/hasn't been told/);
    expect(sendDirectMessage).not.toHaveBeenCalled();
    expect(roundOf((await getRecord(env, "100"))!, 1).assignedPiece).toBe("https://piece");
  });

  it("keeps both ballots when two directors score at the same moment", async () => {
    const { env } = envWith(Object.fromEntries([seed(scoring())]));
    const now = new Date("2026-11-21T00:00:00Z");
    await scoreRound(env, "100", "d1", { targetScore: 6 }, POLICY, now);
    await scoreRound(staleOnce(env, scoring()), "100", "d2", { targetScore: 7 }, POLICY, now);
    const ballots = roundOf((await getRecord(env, "100"))!, 1).ballots ?? {};
    expect(Object.keys(ballots).sort()).toEqual(["d1", "d2"]);
  });

  it("keeps a note written while the other director was scoring", async () => {
    const { env } = envWith(Object.fromEntries([seed(scoring())]));
    const now = new Date("2026-11-21T00:00:00Z");
    await noteRound(env, "100", "d2", "Cleaner arms.", POLICY, now);
    await scoreRound(staleOnce(env, scoring()), "100", "d1", { targetScore: 6 }, POLICY, now);
    const entry = roundOf((await getRecord(env, "100"))!, 1);
    expect(entry.ballots?.d1).toBeTruthy();
    expect(entry.feedback?.d2?.text).toBe("Cleaner arms.");
  });

  it("won't send Round 0 feedback a second time", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: { 0: { ...zeroPassed(), resultSentAt: "2026-11-18T00:00:00.000Z" } },
            document: feedbackSent(),
          }),
        ),
      ]),
    );
    const result = await fileFeedback(env, "100", doc, "d2", TIMELINE, POLICY, new Date("2026-11-20T00:00:00Z"));
    expect(result.ok).toBe(false);
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });

  it("says plainly that a closed window is closed", async () => {
    const lapsed = dancer({
      rounds: {
        0: zeroPassed(),
        1: { assignedPiece: "https://piece", windowOpenedAt: "2026-11-10T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent(),
    });
    const { env } = envWith(Object.fromEntries([seed(lapsed)]));
    const result = await submit(env, "100", 1, "https://v", TIMELINE, POLICY, new Date("2026-11-20T00:00:00Z"));
    expect(!result.ok && result.reason).toMatch(/has closed/);
    expect(!result.ok && result.reason).not.toMatch(/director can grant/);
  });
});

/**
 * The repair for members who registered to renew before `register` started
 * recording the date.
 */
describe("renewal date repair", () => {
  const ROLE = { "config:role.diamonds": "role-diamonds" };
  /** Granted, then registered under the old code: a Round 0 card, no date. */
  const renewing = (over: Partial<DiamondsRecord> = {}): DiamondsRecord =>
    dancer({
      cohort: "returning",
      memberSince: "2026-11-01T00:00:00.000Z",
      enforcedAt: "2027-01-01T05:00:00.000Z",
      rounds: { 0: { reviewMessageId: "m1", reviewChannelId: "c1" } },
      ...over,
    });
  const AFTER = new Date("2027-01-02T12:00:00Z");

  it("gives them a date, so the lapse waits for their audition", async () => {
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(renewing())]) });
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, AFTER);
    expect(run.lapsed).toBe(0);
    expect(removeRole).not.toHaveBeenCalled();
    expect((await getRecord(env, "100"))!.registeredAt).toBe(AFTER.toISOString());
  });

  it("leaves a granted member who hasn't registered alone", () => {
    expect(needsRenewalDate(renewing({ rounds: {} }))).toBe(false);
  });

  it("leaves anyone who already has a date alone", () => {
    expect(needsRenewalDate(renewing({ registeredAt: "2026-12-01T00:00:00.000Z" }))).toBe(false);
  });

  it("leaves a finished audition alone", () => {
    expect(needsRenewalDate(renewing({ withdrawnAt: "2026-12-01T00:00:00.000Z" }))).toBe(false);
  });
});

describe("asking for time, then submitting anyway", () => {
  it("closes the ask, so the next round can be asked about", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(
          dancer({
            rounds: { 0: zeroPassed(), 1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-24T12:00:00.000Z" } },
            ...sealed,
            document: feedbackSent(),
            request: { days: 2, reason: "ill", at: "2026-11-25T00:00:00.000Z", round: 1 },
          }),
        ),
      ]),
    );
    await submit(env, "100", 1, "https://v", TIMELINE, POLICY, new Date("2026-11-25T12:00:00Z"));
    const stored = (await getRecord(env, "100"))!;
    expect(stored.request?.voidedAt).toBeTruthy();
    const answer = await answerAsk(env, "100", "d1", true, "", POLICY, new Date("2026-11-25T13:00:00Z"));
    expect(answer.ok).toBe(false);
  });
});

describe("the wait after a fail, when practice follows it", () => {
  const failedThenPractised = (over: Partial<DiamondsRecord> = {}) =>
    dancer({
      practiceFrom: 2,
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-11-18T00:00:00.000Z" },
        1: { outcome: "failed", resultSentAt: "2027-01-04T00:00:00.000Z" },
        2: { outcome: "practice", resultSentAt: "2027-02-01T00:00:00.000Z" },
      },
      ...over,
    });

  it("still runs from the fail after the practice is finished", () => {
    expect(retryBlockedUntil(failedThenPractised(), 6)).toBe("2027-07-04T00:00:00.000Z");
  });

  it("still runs from the fail when the practice is dropped", () => {
    const dropped = failedThenPractised({
      withdrawnAt: "2027-02-20T00:00:00.000Z",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-11-18T00:00:00.000Z" },
        1: { outcome: "failed", resultSentAt: "2027-01-04T00:00:00.000Z" },
      },
    });
    expect(retryBlockedUntil(dropped, 6)).toBe("2027-07-04T00:00:00.000Z");
  });
});

describe("one thread per audition", () => {
  it("starts a thread on the first card, and later rounds update that card and ping in its thread", async () => {
    createThreadOnMessage.mockClear();
    const { env } = envWith();
    await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, OPEN);
    expect(createThreadOnMessage).toHaveBeenCalledTimes(1);
    expect((await getRecord(env, "100"))!.reviewThreadId).toBe("thread1");

    const record = (await getRecord(env, "100"))!;
    const { env: later } = envWith(
      Object.fromEntries([
        seed({
          ...record,
          rounds: {
            ...record.rounds,
            0: { ...record.rounds[0]!, ...zeroPassed(), resultSentAt: "2026-11-18T00:00:00.000Z" },
            1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-19T00:00:00.000Z" },
          },
          ...sealed,
          document: feedbackSent(),
        }),
      ]),
    );
    postMessage.mockClear();
    editMessage.mockClear();
    postToChannelByName.mockClear();
    await submit(later, "100", 1, "https://v", TIMELINE, POLICY, new Date("2026-11-20T00:00:00Z"));
    const after = (await getRecord(later, "100"))!;
    // The same card, now showing Round 1 — no second card.
    expect(roundOf(after, 1).reviewMessageId).toBe(roundOf(after, 0).reviewMessageId);
    expect(postToChannelByName).not.toHaveBeenCalled();
    expect(JSON.stringify(editMessage.mock.calls.at(-1))).toContain("Round 1");
    expect(JSON.stringify(editMessage.mock.calls.at(-1))).toContain("Earlier rounds");
    // And the directors hear about it in the thread.
    expect(postMessage).toHaveBeenCalledWith(later, "thread1", expect.objectContaining({ content: expect.stringContaining("Round 1 submission") }));
  });
});

describe("asks left stuck before the fix", () => {
  it("counts as closed once that round's video is in", async () => {
    const { requestPending } = await import("../src/diamonds/audition");
    const stuck = dancer({
      rounds: { 1: { assignedPiece: "https://p", windowOpenedAt: "x", submittedAt: "2026-11-25T00:00:00.000Z" } },
      request: { days: 2, reason: "ill", at: "2026-11-24T00:00:00.000Z", round: 1 },
    });
    expect(requestPending(stuck)).toBe(false);
  });
});

describe("review round two", () => {
  const ROLE = { "config:role.diamonds": "role-diamonds" };

  it("a failed renewal doesn't hold the role past the date by taking practice", async () => {
    const renewing = dancer({
      cohort: "returning",
      memberSince: "2026-01-01T00:00:00.000Z",
      enforcedAt: "2027-01-01T05:00:00.000Z",
      registeredAt: "2026-12-01T00:00:00.000Z",
      practiceFrom: 2,
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-12-05T00:00:00.000Z" },
        1: { outcome: "failed", resultSentAt: "2026-12-20T00:00:00.000Z" },
      },
    });
    expect(renewalUnderway(renewing)).toBe(false);
    const { env } = envWith({ ...ROLE, ...Object.fromEntries([seed(renewing)]) });
    removeRole.mockClear();
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2027-01-02T12:00:00Z"));
    expect(run.lapsed).toBe(1);
    expect(removeRole).toHaveBeenCalled();
  });

  it("the sweep doesn't erase a video submitted while it was messaging", async () => {
    const open = dancer({
      registeredAt: "2026-11-10T00:00:00.000Z",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-11-12T00:00:00.000Z" },
        1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-20T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent(),
    });
    const { env } = envWith(Object.fromEntries([seed(open)]));
    // The dancer submits while the sweep is sending their closing reminder.
    sendDirectMessage.mockImplementationOnce(async () => {
      const now = (await getRecord(env, "100"))!;
      await env.KV.put(
        "dia:rec:100",
        JSON.stringify({
          ...now,
          rounds: { ...now.rounds, 1: { ...now.rounds[1], submittedAt: "2026-11-22T20:00:00.000Z", submissionUrl: "https://v" } },
        }),
      );
      return true;
    });
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-22T12:00:00Z"));
    const entry = roundOf((await getRecord(env, "100"))!, 1);
    expect(entry.submittedAt).toBe("2026-11-22T20:00:00.000Z");
    expect(entry.remindedAt).toBeTruthy();
  });
});

describe("the 60 days and what pauses them", () => {
  const base = {
    registeredAt: "2026-10-01T00:00:00.000Z",
    document: feedbackSent(),
    ...sealed,
  };
  const day61 = new Date("2026-12-01T12:00:00Z");

  it("lets an open window finish past day 60, granted days included", () => {
    const open = dancer({
      ...base,
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-10-05T00:00:00.000Z" },
        1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-27T00:00:00.000Z", extension: { days: 5, reason: "ill", by: "d1", at: "x" } },
      },
    });
    expect(runExpired(open, 60, day61, POLICY.windowDays)).toBe(false);
    expect(runExpired(open, 60, new Date("2026-12-06T12:00:00Z"), POLICY.windowDays)).toBe(true);
  });

  it("doesn't add review time back to the run", () => {
    const decided = dancer({
      ...base,
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-10-05T00:00:00.000Z" },
        1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-01T00:00:00.000Z", submittedAt: "2026-11-02T00:00:00.000Z", resultSentAt: "2026-11-20T00:00:00.000Z", outcome: "advanced" },
      },
    });
    // Registered Oct 1: the run ends Nov 30, however long the review took.
    expect(runEndsAt(decided, 60, new Date("2026-11-21T00:00:00Z"))).toBe("2026-11-30T00:00:00.000Z");
  });

  it("doesn't run out while a submitted round waits on the directors", () => {
    const waiting = dancer({
      ...base,
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-10-05T00:00:00.000Z" },
        1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-25T00:00:00.000Z", submittedAt: "2026-11-27T00:00:00.000Z" },
      },
    });
    expect(runExpired(waiting, 60, day61, POLICY.windowDays)).toBe(false);
  });
});

describe("adding someone back by hand", () => {
  const later = new Date("2027-01-10T00:00:00Z");

  it("gives a withdrawn dancer a fresh 60 days", async () => {
    const gone = dancer({
      registeredAt: "2026-11-01T00:00:00.000Z",
      withdrawnAt: "2026-11-05T00:00:00.000Z",
      rounds: { 0: { submittedAt: "2026-11-02T00:00:00.000Z" } },
    });
    const { env } = envWith(Object.fromEntries([seed(gone)]));
    await addEntry(env, "100", "new", 0, TIMELINE, POLICY, later);
    const stored = (await getRecord(env, "100"))!;
    expect(stored.registeredAt).toBe(later.toISOString());
    expect(runExpired(stored, 60, new Date("2027-01-12T00:00:00Z"), POLICY.windowDays)).toBe(false);
  });

  it("gives a granted member a registration date, so their renewal counts", async () => {
    const member = dancer({
      cohort: "returning",
      memberSince: "2026-01-01T00:00:00.000Z",
      enforcedAt: "2027-01-01T05:00:00.000Z",
    });
    const { env } = envWith(Object.fromEntries([seed(member)]));
    await addEntry(env, "100", "returning", 0, TIMELINE, POLICY, new Date("2026-12-01T00:00:00Z"));
    const stored = (await getRecord(env, "100"))!;
    expect(stored.registeredAt).toBe("2026-12-01T00:00:00.000Z");
    expect(renewalUnderway(stored)).toBe(true);
    expect(roundOf(stored, 0).reviewMessageId).toBeTruthy();
  });
});

describe("Round 2 waits for Round 1's result", () => {
  const inRound1 = () =>
    dancer({
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-11-18T00:00:00.000Z" },
        1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-20T00:00:00.000Z", submittedAt: "2026-11-21T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent(),
    });

  it("saves an early Round 2 piece without telling them", async () => {
    const { env } = envWith(Object.fromEntries([seed(inRound1())]));
    sendDirectMessage.mockClear();
    const result = await assignPiece(env, "100", 2, "https://final", { note: undefined, before: undefined }, TIMELINE, POLICY, new Date("2026-11-22T00:00:00Z"));
    expect(result.ok && result.warning).toMatch(/hasn't been told/);
    expect(sendDirectMessage).not.toHaveBeenCalled();
  });

  it("won't open Round 2 before Round 1 is decided", async () => {
    const early = inRound1();
    early.rounds[2] = { assignedPiece: "https://final" };
    const { env } = envWith(Object.fromEntries([seed(early)]));
    const started = await startWindow(env, "100", 2, TIMELINE, POLICY, new Date("2026-11-22T00:00:00Z"));
    expect(started.ok).toBe(false);
  });
});

describe("status after the audition has finished", () => {
  it("still says where everything stands, with the dates", () => {
    const passed = dancer({
      cohort: "returning",
      memberSince: "2026-11-24T12:00:00.000Z",
      enforcedAt: "2028-01-01T05:00:00.000Z",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-11-01T00:00:00.000Z" },
        1: { outcome: "advanced", resultSentAt: "2026-11-10T00:00:00.000Z" },
        2: { outcome: "passed", resultSentAt: "2026-11-24T12:00:00.000Z" },
      },
    });
    const panel = statusPanel(passed, 0, CTX, new Date("2026-12-01T00:00:00Z"), "You're a Diamond.");
    expect(panel.content).toContain("You're a Diamond.");
    expect(panel.content).toMatch(/Membership · renews by/);
  });
});

describe("passing after a lapse", () => {
  it("starts a membership the sweep will enforce", async () => {
    const lapsedFinalist = dancer({
      cohort: "returning",
      lapsedAt: "2026-11-01T00:00:00.000Z",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-11-05T00:00:00.000Z" },
        1: { outcome: "advanced", resultSentAt: "2026-11-15T00:00:00.000Z" },
        2: {
          assignedPiece: "https://final",
          windowOpenedAt: "2026-11-20T00:00:00.000Z",
          submittedAt: "2026-11-21T00:00:00.000Z",
          ballots: {
            d1: { scores: { technicality: 8, execution: 8, performance: 8, musicality: 8 }, at: "x" },
            d2: { scores: { technicality: 8, execution: 8, performance: 8, musicality: 8 }, at: "x" },
          },
          feedback: { d1: { text: "Lines held.", at: "x" } },
        },
      },
      ...sealed,
      document: feedbackSent(),
    });
    const { env } = envWith(Object.fromEntries([seed(lapsedFinalist)]));
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, new Date("2026-11-24T12:00:00Z"));
    expect(sent.ok && sent.outcome).toBe("passed");
    expect((await getRecord(env, "100"))!.lapsedAt).toBeUndefined();
  });
});

describe("a director extending a window", () => {
  const lapsedR1 = () =>
    dancer({
      cohort: "returning",
      registeredAt: "2026-11-10T00:00:00.000Z",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-11-12T00:00:00.000Z" },
        1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-20T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent(),
    });
  // Closed at 2026-11-23T00:00; a minute later.
  const justAfter = new Date("2026-11-23T00:01:00Z");

  it("reopens a window that closed a minute ago, and tells them", async () => {
    const { env } = envWith(Object.fromEntries([seed(lapsedR1())]));
    sendDirectMessage.mockClear();
    const result = await extendWindow(env, "100", 2, "meant to ask, missed it by a minute", "d1", POLICY, justAfter);
    expect(result.ok && result.round).toBe(1);
    const entry = roundOf((await getRecord(env, "100"))!, 1);
    expect(entry.extension?.days).toBe(2);
    expect(sendDirectMessage).toHaveBeenCalledTimes(1);
    // Open again: they can submit.
    const sent = await submit(env, "100", 1, "https://v", TIMELINE, POLICY, new Date("2026-11-23T12:00:00Z"));
    expect(sent.ok).toBe(true);
  });

  it("won't reopen something too long gone for the days given", async () => {
    const { env } = envWith(Object.fromEntries([seed(lapsedR1())]));
    const late = await extendWindow(env, "100", 1, "late", "d1", POLICY, new Date("2026-11-30T00:00:00Z"));
    expect(late.ok).toBe(false);
  });

  it("won't extend a finished audition", async () => {
    const { env } = envWith(Object.fromEntries([seed({ ...lapsedR1(), withdrawnAt: "2026-11-22T00:00:00.000Z" })]));
    expect((await extendWindow(env, "100", 2, "x", "d1", POLICY, justAfter)).ok).toBe(false);
  });
});

describe("feedback that went missing", () => {
  it("sends Round 0 feedback again, as text only", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ rounds: { 0: { ...zeroPassed(), resultSentAt: "2026-11-18T00:00:00.000Z" } }, document: feedbackSent() })),
      ]),
    );
    sendDirectMessage.mockClear();
    const result = await resendFeedback(env, "100", 0, DIRECTORS);
    expect(result.ok).toBe(true);
    const sent = sendDirectMessage.mock.calls[0]![2];
    expect(sent.content).toMatch(/Round 0 — your feedback, sent again/);
    expect(sent.content).toContain("A good season.");
    expect(sent.components).toBeUndefined();
  });

  it("won't send feedback that hasn't gone out yet", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer({ rounds: { 0: { submittedAt: "x" } } }))]));
    expect((await resendFeedback(env, "100", 0, DIRECTORS)).ok).toBe(false);
  });
});

describe("corrections from the rules review", () => {
  it("gives no time automatically when a 'through' result lands late, and says so", async () => {
    const late = dancer({
      registeredAt: "2026-10-01T00:00:00.000Z",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-10-05T00:00:00.000Z" },
        1: {
          assignedPiece: "https://p",
          windowOpenedAt: "2026-11-25T00:00:00.000Z",
          submittedAt: "2026-11-27T00:00:00.000Z",
          ballots: { d1: { targetScore: 7, at: "x" }, d2: { targetScore: 7, at: "x" } },
          feedback: { d1: { text: "Arms held.", at: "x" } },
        },
      },
      ...sealed,
      document: feedbackSent(),
    });
    const { env } = envWith(Object.fromEntries([seed(late)]));
    const sentAt = new Date("2026-12-03T00:00:00Z");
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, sentAt);
    expect(sent.ok && sent.outcome).toBe("advanced");
    expect(sent.ok && sent.warning).toMatch(/Give them more time before the next daily sweep/);
    const stored = (await getRecord(env, "100"))!;
    expect(stored.runExtensions).toBeUndefined();
    expect(runExpired(stored, 60, new Date("2026-12-04T00:00:00Z"), POLICY.windowDays)).toBe(true);

    // A director extends their 60 days, and they can carry on.
    const extended = await extendRun(env, "100", 10, "late result", "d1", POLICY, sentAt);
    expect(extended.ok).toBe(true);
    expect(runExpired((await getRecord(env, "100"))!, 60, new Date("2026-12-04T00:00:00Z"), POLICY.windowDays)).toBe(false);
  });

  it("locks the cover once a director has called it", async () => {
    const called = dancer({
      rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z", ballots: { d1: { verdict: "pass", at: "x" } } } },
    });
    const { env } = envWith(Object.fromEntries([seed(called)]));
    const swap = await submit(env, "100", 0, "https://other", TIMELINE, POLICY, new Date("2026-11-17T00:00:00Z"));
    expect(swap.ok).toBe(false);
  });

  it("reminds someone sitting on a piece, 10 days after it reached them", async () => {
    const waiting = dancer({
      registeredAt: "2026-11-01T00:00:00.000Z",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-11-10T00:00:00.000Z" },
        1: { assignedPiece: "https://p", assignedAt: "2026-11-05T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent("2026-11-10T00:00:00.000Z"),
    });
    const { env } = envWith(Object.fromEntries([seed(waiting)]));
    sendDirectMessage.mockClear();
    // Assigned Nov 5, but only reached them Nov 10: not yet on Nov 16.
    expect((await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-16T12:00:00Z"))).headsUp).toBe(0);
    expect((await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-20T12:00:00Z"))).headsUp).toBe(1);
    expect(String(sendDirectMessage.mock.calls.at(-1)?.[2]?.content)).toMatch(/your piece is waiting/);
    // Once.
    expect((await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-21T12:00:00Z"))).headsUp).toBe(0);
  });

  it("tells the directors once when a window closes with nothing in", async () => {
    const lapsed = dancer({
      registeredAt: "2026-11-01T00:00:00.000Z",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-11-10T00:00:00.000Z" },
        1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-11T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent(),
    });
    const { env } = envWith(Object.fromEntries([seed(lapsed)]));
    alertDirectors.mockClear();
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-15T12:00:00Z"));
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-16T12:00:00Z"));
    const notes = alertDirectors.mock.calls.filter((call) => /closed with nothing/.test(String(call[1])));
    expect(notes).toHaveLength(1);
  });
});

describe("directors are mentioned on new submissions", () => {
  it("mentions them on a new review card", async () => {
    const { env } = envWith({ "config:director_ids": "900000000000000001,900000000000000002" });
    postToChannelByName.mockClear();
    await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, OPEN);
    const payload = postToChannelByName.mock.calls.at(-1)?.[3] as { content?: string; allowed_mentions?: { users?: string[] } };
    expect(payload.content).toContain("<@900000000000000001>");
    expect(payload.allowed_mentions?.users).toEqual(["900000000000000001", "900000000000000002"]);
  });

  it("says it without pinging while quiet pings are on", async () => {
    const { env } = envWith({
      "config:director_ids": "900000000000000001",
      "config:features.quiet_pings": "true",
    });
    postToChannelByName.mockClear();
    await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, OPEN);
    const payload = postToChannelByName.mock.calls.at(-1)?.[3] as { content?: string; allowed_mentions?: { users?: string[] } };
    expect(payload.content).not.toContain("<@900000000000000001>");
    expect(payload.allowed_mentions?.users).toEqual([]);
  });
});

describe("batch A review fixes", () => {
  it("doesn't remind about Round 2 before the Round 1 result", async () => {
    const early = dancer({
      registeredAt: "2026-11-01T00:00:00.000Z",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-11-05T00:00:00.000Z" },
        1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-06T00:00:00.000Z", submittedAt: "2026-11-07T00:00:00.000Z" },
        2: { assignedPiece: "https://final", assignedAt: "2026-11-08T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent(),
    });
    const { env } = envWith(Object.fromEntries([seed(early)]));
    const run = await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-25T12:00:00Z"));
    expect(run.headsUp).toBe(0);
  });

  it("doesn't note lapsed windows on auditions that have already closed", async () => {
    const closed = dancer({
      registeredAt: "2026-06-01T00:00:00.000Z",
      expiredAt: "2026-08-01T00:00:00.000Z",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-06-05T00:00:00.000Z" },
        1: { assignedPiece: "https://p", windowOpenedAt: "2026-06-10T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent(),
    });
    const { env } = envWith(Object.fromEntries([seed(closed)]));
    alertDirectors.mockClear();
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-25T12:00:00Z"));
    expect(alertDirectors.mock.calls.filter((c) => /closed with nothing/.test(String(c[1])))).toHaveLength(0);
  });

  it("lets practice be taken within the run, with no extra time", async () => {
    const lateFail = dancer({
      registeredAt: "2026-10-01T00:00:00.000Z",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-10-05T00:00:00.000Z" },
        1: { submittedAt: "2026-11-27T00:00:00.000Z", outcome: "failed", resultSentAt: "2026-11-29T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent(),
    });
    const { env } = envWith(Object.fromEntries([seed(lateFail)]));
    const at = new Date("2026-11-29T12:00:00Z");
    expect((await takePractice(env, "100", POLICY, at)).ok).toBe(true);
    expect((await getRecord(env, "100"))!.runExtensions).toBeUndefined();
  });
});

describe("practice after a fail that arrived after the run ended", () => {
  it("is refused until a director gives them more time", async () => {
    const pastEnd = dancer({
      registeredAt: "2026-01-01T00:00:00.000Z",
      rounds: {
        0: { submittedAt: "2026-02-25T00:00:00.000Z", outcome: "failed", resultSentAt: "2026-03-05T00:00:00.000Z" },
      },
      document: feedbackSent("2026-03-05T00:00:00.000Z"),
    });
    const { env } = envWith(Object.fromEntries([seed(pastEnd)]));
    const at = new Date("2026-03-05T12:00:00Z");
    expect((await takePractice(env, "100", POLICY, at)).ok).toBe(false);
  });

  it("can't be taken once the audition was closed for running out", async () => {
    const closed = dancer({
      registeredAt: "2026-01-01T00:00:00.000Z",
      expiredAt: "2026-03-02T00:00:00.000Z",
      rounds: { 0: { submittedAt: "2026-01-02T00:00:00.000Z", outcome: "failed", resultSentAt: "2026-01-05T00:00:00.000Z" } },
    });
    const { env } = envWith(Object.fromEntries([seed(closed)]));
    expect((await takePractice(env, "100", POLICY, new Date("2026-03-05T00:00:00Z"))).ok).toBe(false);
  });
});

describe("the practice offer closes", () => {
  it("can't be picked back up months after an early fail", async () => {
    const early = dancer({
      registeredAt: "2026-01-01T00:00:00.000Z",
      rounds: { 0: { submittedAt: "2026-01-02T00:00:00.000Z", outcome: "failed", resultSentAt: "2026-01-10T00:00:00.000Z" } },
    });
    const { env } = envWith(Object.fromEntries([seed(early)]));
    expect((await takePractice(env, "100", POLICY, new Date("2026-06-01T00:00:00Z"))).ok).toBe(false);
  });
});

describe("practice with no run deadline", () => {
  it("has no cutoff", async () => {
    const undated = dancer({
      rounds: { 0: { submittedAt: "2026-01-02T00:00:00.000Z", outcome: "failed" } },
    });
    const { env } = envWith(Object.fromEntries([seed(undated)]));
    expect((await takePractice(env, "100", POLICY, new Date("2026-06-01T00:00:00Z"))).ok).toBe(true);
  });
});

describe("extending someone's 60 days after they ended", () => {
  it("counts the days from today", async () => {
    const ended = dancer({
      registeredAt: "2026-01-01T00:00:00.000Z",
      rounds: { 0: { ...zeroPassed(), resultSentAt: "2026-03-25T00:00:00.000Z" }, 1: { assignedPiece: "https://p" } },
      ...sealed,
      document: feedbackSent("2026-03-25T00:00:00.000Z"),
    });
    const { env } = envWith(Object.fromEntries([seed(ended)]));
    const now = new Date("2026-03-25T12:00:00Z");
    const extended = await extendRun(env, "100", 14, "late result", "d1", POLICY, now);
    expect(extended.ok).toBe(true);
    expect(new Date(extended.ok ? extended.ends! : "").getTime()).toBeGreaterThanOrEqual(now.getTime() + 14 * 86400000 - 86400000);
    expect(runExpired((await getRecord(env, "100"))!, 60, new Date("2026-03-26T12:00:00Z"), POLICY.windowDays)).toBe(false);
  });
});

describe("the next sweep", () => {
  it("is 13:40 UTC today if that's still ahead, otherwise tomorrow", () => {
    expect(nextSweepUnix(new Date("2026-12-02T10:00:00Z"))).toBe(Date.UTC(2026, 11, 2, 13, 40) / 1000);
    expect(nextSweepUnix(new Date("2026-12-02T15:00:00Z"))).toBe(Date.UTC(2026, 11, 3, 13, 40) / 1000);
  });
});

describe("cards stay current", () => {
  const started = () =>
    dancer({
      registeredAt: "2026-11-21T00:00:00.000Z",
      cohort: "returning",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-11-28T00:00:00.000Z", reviewMessageId: "m0", reviewChannelId: "t0" },
        1: { assignedPiece: "https://p", assignedAt: "2026-11-28T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent("2026-11-28T00:00:00.000Z"),
    });

  it("redraws the card when the dancer starts their window", async () => {
    const { env } = envWith(Object.fromEntries([seed(started())]));
    editMessage.mockClear();
    const result = await startWindow(env, "100", 1, TIMELINE, POLICY, new Date("2026-11-28T10:24:00Z"));
    expect(result.ok).toBe(true);
    expect(editMessage).toHaveBeenCalledWith(env, "t0", "m0", expect.anything());
  });

  it("redraws running auditions' cards in the daily sweep", async () => {
    const { env } = envWith(Object.fromEntries([seed(started())]));
    editMessage.mockClear();
    await runDiamondsSweep(env, TIMELINE, POLICY, new Date("2026-11-30T12:00:00Z"));
    expect(editMessage).toHaveBeenCalledWith(env, "t0", "m0", expect.anything());
  });
});

describe("the review card", () => {
  const passedR0 = (r1: Record<string, unknown>) =>
    dancer({
      cohort: "returning",
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-11-28T00:00:00.000Z", reviewMessageId: "m", reviewChannelId: "c" },
        1: { assignedPiece: "https://p", assignedAt: "2026-11-28T00:00:00.000Z", ...r1 },
      },
      ...sealed,
      document: feedbackSent("2026-11-28T00:00:00.000Z"),
    });
  const own = { content: "x", strengths: ["a", "b", "c"], growthAreas: ["d"], at: "x" };
  const card0 = { reviewMessageId: "m0", reviewChannelId: "c", docs: { a: own, b: own } };
  const opts = { minScores: 2, weights: DEFAULT_WEIGHTS, bar: 7.5, floor: 6, commandChannel: "diamonds-bot", windowDays: 3 };
  const card = (record: DiamondsRecord, now: string) => {
    const payload = reviewCard(record, 0, tally(roundOf(record, 0), 2), settleRound(record, 0, POLICY), { ...opts, now: new Date(now) });
    return (payload.embeds as { title: string; description: string; footer: { text: string } }[])[0]!;
  };

  it("leads with the round", () => {
    const e = card(passedR0({}), "2026-11-29T00:00:00Z");
    expect(e.title).toMatch(/^💎 Round 0 · /);
    expect(e.footer.text).toMatch(/^Round 0 · /);
  });

  it("says where the dancer is now on their newest card", () => {
    expect(card(passedR0({}), "2026-11-29T00:00:00Z").description).toMatch(/Round 1\*\* piece is up.*not started/);
    expect(card(passedR0({ windowOpenedAt: "2026-11-29T00:00:00.000Z" }), "2026-11-30T00:00:00Z").description).toMatch(/Round 1\*\* window open/);
    expect(card(passedR0({ windowOpenedAt: "2026-11-20T00:00:00.000Z" }), "2026-11-30T00:00:00Z").description).toMatch(/window closed with nothing in/);
  });

  it("leaves the Now line to the newest card only", () => {
    const later = passedR0({ windowOpenedAt: "2026-11-29T00:00:00.000Z", reviewMessageId: "m1", reviewChannelId: "c" });
    expect(card(later, "2026-11-30T00:00:00Z").description).not.toMatch(/\*\*Now:\*\*/);
  });

  it("says out loud when Round 0 is split, and that nothing goes out", () => {
    const split = dancer({
      cohort: "new",
      rounds: { 0: { submissionUrl: "https://c", submittedAt: "2026-11-20T00:00:00.000Z", ballots: { a: { verdict: "pass", at: "x" }, b: { verdict: "fail", at: "x" } }, ...card0 } },
      ...sealed,
      document: { content: "x", strengths: ["a", "b", "c"], growthAreas: [], writtenBy: "a", submittedAt: "x" },
    });
    expect(card(split, "2026-11-29T00:00:00Z").description).toMatch(/Discussing — one pass, one fail.*final call/s);
  });

  it("says what a passed Round 0 is waiting on before it sends", () => {
    const held = dancer({
      cohort: "new",
      rounds: { 0: { submissionUrl: "https://c", submittedAt: "2026-11-20T00:00:00.000Z", ballots: { a: { verdict: "pass", at: "x" }, b: { verdict: "pass", at: "x" } }, ...card0 } },
      ...sealed,
      document: { content: "x", strengths: ["a", "b", "c"], growthAreas: [], writtenBy: "a", submittedAt: "x" },
    });
    expect(card(held, "2026-11-29T00:00:00Z").description).toMatch(/Put their Round 1 piece up next/);
  });

  it("doesn't call a returning Diamond's Round 0 video missing", () => {
    const back = dancer({ cohort: "returning", rounds: { 0: card0 }, ...sealed });
    const payload = reviewCard(back, 0, tally(roundOf(back, 0), 2), undefined, { ...opts, now: new Date("2026-11-29T00:00:00Z") });
    const fields = (payload.embeds as { fields: { name: string; value: string }[] }[])[0]!.fields;
    expect(fields.find((f) => f.name === "Video")!.value).toMatch(/None needed/);
    expect(fields.some((f) => f.name === "Submitted")).toBe(false);
  });

  it("calls a practice round practice, not a fail", () => {
    const practice = dancer({
      cohort: "new",
      practiceFrom: 0,
      rounds: { 0: { submissionUrl: "https://c", submittedAt: "2026-11-20T00:00:00.000Z", ...card0 } },
      ...sealed,
      document: { content: "x", strengths: ["a", "b", "c"], growthAreas: [], writtenBy: "a", submittedAt: "x" },
    });
    const d = card(practice, "2026-11-29T00:00:00Z").description;
    expect(d).toMatch(/Practice/);
    expect(d).not.toMatch(/Not through/);
  });

  it("puts Review & send on Round 0 only once it's ready", () => {
    const zero = (r0: Record<string, unknown>, r1: Record<string, unknown> = {}) =>
      dancer({
        cohort: "new",
        rounds: { 0: { submissionUrl: "https://c", submittedAt: "2026-11-20T00:00:00.000Z", ballots: { a: { verdict: "pass", at: "x" }, b: { verdict: "pass", at: "x" } }, ...card0, ...r0 }, 1: r1 },
        ...sealed,
        document: { content: "x", strengths: ["a", "b", "c"], growthAreas: [], writtenBy: "a", submittedAt: "x" },
      });
    const labels = (record: DiamondsRecord) =>
      JSON.stringify(reviewCard(record, 0, tally(roundOf(record, 0), 2), settleRound(record, 0, POLICY), { ...opts, now: new Date("2026-11-29T00:00:00Z") }).components);
    // A pass waits for the piece.
    expect(labels(zero({}))).not.toContain("Review & send");
    expect(labels(zero({}, { assignedPiece: "https://p" }))).toContain("Review & send");
    // A fail doesn't.
    expect(labels(zero({ ballots: { a: { verdict: "fail", at: "x" }, b: { verdict: "fail", at: "x" } } }))).toContain("Review & send");
    // A split never.
    expect(labels(zero({ ballots: { a: { verdict: "pass", at: "x" }, b: { verdict: "fail", at: "x" } } }, { assignedPiece: "https://p" }))).not.toContain("Review & send");
  });

  it("offers a Put Round 1 piece up button on a pass with no piece, and says what you agreed", () => {
    const zero = (r0: Record<string, unknown>, r1: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
      dancer({
        cohort: "new",
        rounds: { 0: { submissionUrl: "https://c", submittedAt: "2026-11-20T00:00:00.000Z", ballots: { a: { verdict: "pass", at: "x" }, b: { verdict: "pass", at: "x" } }, ...card0, ...r0 }, 1: r1 },
        ...extra,
      });
    const render = (record: DiamondsRecord) =>
      reviewCard(record, 0, tally(roundOf(record, 0), 2), settleRound(record, 0, POLICY), { ...opts, now: new Date("2026-11-29T00:00:00Z") });
    const pass = render(zero({}));
    expect(JSON.stringify(pass.components)).toContain("dia|piece|100");
    expect(JSON.stringify(pass.embeds)).toMatch(/Both voted \*\*Pass\*\*/);
    expect(JSON.stringify(pass.embeds)).not.toMatch(/Pass or fail/);
    expect(JSON.stringify(pass.embeds)).toMatch(/Putting it up doesn't send anything/);
    // Not once it's up, not on a fail, not before both calls, not on an open split.
    expect(JSON.stringify(render(zero({}, { assignedPiece: "https://p" })).components)).not.toContain("dia|piece|");
    expect(JSON.stringify(render(zero({ ballots: { a: { verdict: "fail", at: "x" }, b: { verdict: "fail", at: "x" } } })).components)).not.toContain("dia|piece|");
    expect(JSON.stringify(render(zero({ ballots: { a: { verdict: "pass", at: "x" } } })).components)).not.toContain("dia|piece|");
    const split = zero({ ballots: { a: { verdict: "pass", at: "x" }, b: { verdict: "fail", at: "x" } } });
    expect(JSON.stringify(render(split).components)).not.toContain("dia|piece|");
    expect(JSON.stringify(render(split).embeds)).toMatch(/Pass or fail/);
    // A split settled as a pass gets it too.
    const settled = zero({ ballots: { a: { verdict: "pass", at: "x" }, b: { verdict: "fail", at: "x" } }, finalCall: { verdict: "pass", by: "a", at: "x" } });
    expect(JSON.stringify(render(settled).components)).toContain("dia|piece|100");
  });

  it("says when the audition closed for running out of time", () => {
    const gone = { ...passedR0({}), expiredAt: "2026-12-01T00:00:00.000Z" } as DiamondsRecord;
    expect(card(gone, "2026-12-02T00:00:00Z").description).toMatch(/time ran out/);
  });
});

describe("sending Round 0", () => {
  it("only sends what was read back", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ cohort: "new", rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z", ballots: { d1: { verdict: "fail", at: "x" }, d2: { verdict: "fail", at: "x" } } } }, ...sealed })),
      ]),
    );
    const doc = { content: "Good season.", strengths: ["a", "b", "c"], growthAreas: ["d"] };
    await fileFeedback(env, "100", doc, "d1", TIMELINE, POLICY, OPEN);
    await fileFeedback(env, "100", doc, "d2", TIMELINE, POLICY, OPEN);
    const read = roundZeroDigest((await getRecord(env, "100"))!, POLICY);

    // The feedback is rewritten after the read-back.
    await fileFeedback(env, "100", { ...doc, content: "Rewritten." }, "d2", TIMELINE, POLICY, OPEN);
    const stale = await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN, { round: 0, digest: read });
    expect(!stale.ok && stale.reason).toMatch(/Out of date/);
    expect(sendDirectMessage).not.toHaveBeenCalled();

    const fresh = roundZeroDigest((await getRecord(env, "100"))!, POLICY);
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN, { round: 0, digest: fresh });
    expect(sent.ok && sent.outcome).toBe("failed");
    expect(sendDirectMessage.mock.calls[0]![2].content!).toContain("Rewritten.");
  });

  it("can't be sent twice", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ cohort: "new", rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z", ballots: { d1: { verdict: "fail", at: "x" }, d2: { verdict: "fail", at: "x" } } } }, ...sealed })),
      ]),
    );
    await fileFeedback(env, "100", { content: "x", strengths: ["a", "b", "c"], growthAreas: ["d"] }, "d1", TIMELINE, POLICY, OPEN);
    await fileFeedback(env, "100", { content: "x", strengths: ["a", "b", "c"], growthAreas: ["d"] }, "d2", TIMELINE, POLICY, OPEN);
    expect((await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN)).ok).toBe(true);
    expect((await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN)).ok).toBe(false);
    expect(sendDirectMessage).toHaveBeenCalledTimes(1);
  });
});

describe("passing Round 1 anyway", () => {
  const missed = (extra: Record<string, unknown> = {}) =>
    dancer({
      rounds: {
        0: zeroPassed(),
        1: {
          assignedPiece: "https://piece",
          windowOpenedAt: "2026-11-18T00:00:00.000Z",
          submittedAt: "2026-11-19T00:00:00.000Z",
          submissionUrl: "https://after",
          reviewMessageId: "msg1",
          reviewChannelId: "chan1",
          feedback: { d1: { text: "Arms still collapse.", at: "x" } },
          ballots: {
            d1: { targetScore: 2, at: "2026-11-19T00:00:00.000Z" },
            d2: { targetScore: 2, at: "2026-11-19T00:00:00.000Z" },
          },
          ...extra,
        },
      },
      ...sealed,
      document: feedbackSent(),
    });

  it("moves a missed standard on to Round 2, and says so in the message", async () => {
    const { env } = envWith(Object.fromEntries([seed(missed())]));
    expect(settleRound((await getRecord(env, "100"))!, 1, POLICY)?.outcome).toBe("failed");

    const set = await setPassAnyway(env, "100", "d1", true, POLICY, OPEN);
    expect(set.ok).toBe(true);
    expect(sendDirectMessage).not.toHaveBeenCalled();
    const settled = settleRound((await getRecord(env, "100"))!, 1, POLICY)!;
    expect(settled.outcome).toBe("advanced");
    expect(settled.passedAnyway).toBe(true);

    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    expect(sent.ok && sent.outcome).toBe("advanced");
    const said = sendDirectMessage.mock.calls[0]![2].content!;
    expect(said).toMatch(/through to Round 2/);
    expect(said).toMatch(/didn't quite meet the standard/);
  });

  it("stops applying if anyone rescores", async () => {
    const { env } = envWith(Object.fromEntries([seed(missed())]));
    await setPassAnyway(env, "100", "d1", true, POLICY, OPEN);
    await scoreRound(env, "100", "d2", { targetScore: 3 }, POLICY, OPEN);
    expect(settleRound((await getRecord(env, "100"))!, 1, POLICY)?.outcome).toBe("failed");
  });

  it("doesn't come back when a rescore lands on the same score", async () => {
    const { env } = envWith(Object.fromEntries([seed(missed())]));
    await setPassAnyway(env, "100", "d1", true, POLICY, OPEN);
    await scoreRound(env, "100", "d2", { targetScore: 3 }, POLICY, OPEN);
    await scoreRound(env, "100", "d2", { targetScore: 2 }, POLICY, OPEN);
    const record = (await getRecord(env, "100"))!;
    expect(roundOf(record, 1).passAnyway).toBeUndefined();
    expect(settleRound(record, 1, POLICY)?.outcome).toBe("failed");
  });

  it("isn't stamped on a result that advanced on its own merits", async () => {
    const { env } = envWith(Object.fromEntries([seed(missed({ passAnyway: { by: "d1", at: "x", after: 9 }, ballots: { d1: { targetScore: 9, at: "x" }, d2: { targetScore: 9, at: "x" } } }))]));
    // Can still be undone even though the score now meets the standard.
    expect((await setPassAnyway(env, "100", "d1", false, POLICY, OPEN)).ok).toBe(true);
    await setPassAnyway(env, "100", "d1", true, POLICY, OPEN); // refused: met
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    const record = (await getRecord(env, "100"))!;
    expect(settleRound(record, 1, POLICY)?.passedAnyway).toBeUndefined();
    expect(sendDirectMessage.mock.calls[0]![2].content!).not.toMatch(/didn't quite meet the standard/);
  });

  it("makes an earlier read-back stale when it's set or undone", async () => {
    const { env } = envWith(Object.fromEntries([seed(missed())]));
    const notes = "Arms still collapse.";
    const read = readBackDigest(1, "failed", notes);
    await setPassAnyway(env, "100", "d1", true, POLICY, OPEN);
    const stale = await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN, { round: 1, digest: read });
    expect(!stale.ok && stale.reason).toMatch(/Out of date/);
    const fresh = readBackDigest(1, "advanced-anyway", notes);
    expect((await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN, { round: 1, digest: fresh })).ok).toBe(true);
  });

  it("can be undone before sending", async () => {
    const { env } = envWith(Object.fromEntries([seed(missed())]));
    await setPassAnyway(env, "100", "d1", true, POLICY, OPEN);
    await setPassAnyway(env, "100", "d2", false, POLICY, OPEN);
    expect(settleRound((await getRecord(env, "100"))!, 1, POLICY)?.outcome).toBe("failed");
  });

  it("refuses when the standard was met, or the result has gone", async () => {
    const met = missed({ ballots: { d1: { targetScore: 9, at: "x" }, d2: { targetScore: 9, at: "x" } } });
    const { env } = envWith(Object.fromEntries([seed(met)]));
    const r = await setPassAnyway(env, "100", "d1", true, POLICY, OPEN);
    expect(!r.ok && r.reason).toMatch(/met the standard/);

    const { env: env2 } = envWith(Object.fromEntries([seed(missed())]));
    await sendResult(env2, "100", DIRECTORS, CTX, POLICY, OPEN);
    const late = await setPassAnyway(env2, "100", "d1", true, POLICY, OPEN);
    expect(late.ok).toBe(false);
  });

  it("puts Pass anyway on the card only when the standard was missed", () => {
    const opts = { minScores: 2, weights: DEFAULT_WEIGHTS, bar: 7.5, floor: 6, commandChannel: "diamonds-bot", windowDays: 3 };
    const buttons = (record: DiamondsRecord) =>
      JSON.stringify(reviewCard(record, 1, tally(roundOf(record, 1), 2), settleRound(record, 1, POLICY), opts).components);
    expect(buttons(missed())).toContain("Pass anyway");
    expect(buttons(missed({ passAnyway: { by: "d1", at: "x", after: 2 } }))).toContain("Undo pass anyway");
    expect(buttons(missed({ ballots: { d1: { targetScore: 9, at: "x" }, d2: { targetScore: 9, at: "x" } } }))).not.toContain("Pass anyway");
  });
});

describe("the piece we sent, on the review card", () => {
  const opts = { minScores: 2, weights: DEFAULT_WEIGHTS, bar: 7.5, floor: 6, commandChannel: "diamonds-bot", windowDays: 3 };
  const fields = (record: DiamondsRecord, round: 0 | 1 | 2) =>
    (reviewCard(record, round, tally(roundOf(record, round), 2), undefined, opts).embeds![0] as {
      fields: { name: string; value: string }[];
    }).fields;

  it("shows the assigned piece above their video in Rounds 1 and 2", () => {
    for (const round of [1, 2] as const) {
      const record = dancer({
        rounds: { [round]: { assignedPiece: "https://piece", submittedAt: "2026-11-19T00:00:00.000Z", submissionUrl: "https://after" } },
      } as Partial<DiamondsRecord>);
      const names = fields(record, round).map((f) => f.name);
      expect(fields(record, round).find((f) => f.name === "Piece we sent them")!.value).toBe("https://piece");
      expect(names.indexOf("Piece we sent them")).toBe(names.indexOf("Their video") - 1);
    }
  });

  it("leaves the line off for Round 0 and for older records with no piece saved", () => {
    const zero = dancer({ rounds: { 0: { submissionUrl: "https://mine" } } } as Partial<DiamondsRecord>);
    expect(fields(zero, 0).map((f) => f.name)).not.toContain("Piece we sent them");
    const old = dancer({ rounds: { 1: { submissionUrl: "https://after" } } } as Partial<DiamondsRecord>);
    expect(fields(old, 1).map((f) => f.name)).not.toContain("Piece we sent them");
  });
});

describe("wording review fixes", () => {
  it("thanks a returning Diamond for their season, not for sending something", () => {
    // Feedback only for returning members: thanked, and no pass or fail wording.
    expect(feedbackArrived("doc", 3, true).content).toMatch(/Thanks for this season\./);
    expect(feedbackArrived("doc", 3, true).content).not.toMatch(/you're through|through to Round|\bpass|\bfail/i);
    expect(feedbackArrived("doc", 3).content).toMatch(/Thanks for sending this in\./);
    expect(feedbackRefused("doc", 3, { returning: true }).content).toMatch(/Thanks for this season\./);
  });

  it("tells someone through Round 1 they're waiting on the group piece, not a review", () => {
    const through = dancer({
      rounds: {
        0: zeroPassed(),
        1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-18T00:00:00.000Z", submittedAt: "2026-11-19T00:00:00.000Z", outcome: "advanced", resultSentAt: "2026-11-20T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent(),
    });
    const text = roundPanel(through, 2, CTX, OPEN).content!;
    expect(text).toMatch(/Waiting on the Round 2 piece/);
    expect(text).not.toMatch(/being reviewed/);
  });

  it("tells a Round 0 fail when they can audition again", () => {
    expect(feedbackRefused("doc", 3, { again: "<t:1:D>" }).content).toMatch(/audition again from <t:1:D>/);
  });
});


describe("Round 0, written by each director", () => {
  const own = (content: string) => ({ content, strengths: ["a", "b", "c"], growthAreas: ["arms"] });
  const decided = (verdicts: ["pass" | "fail", "pass" | "fail"], extra: Record<string, unknown> = {}) =>
    dancer({
      cohort: "new",
      reviewThreadId: "thread1",
      rounds: {
        0: {
          submittedAt: "2026-11-16T00:00:00.000Z",
          ballots: {
            d1: { verdict: verdicts[0], at: "2026-11-18T00:00:00.000Z" },
            d2: { verdict: verdicts[1], at: "2026-11-18T00:00:00.000Z" },
          },
          ...extra,
        },
        1: { assignedPiece: "https://piece" },
      },
      ...sealed,
    });

  it("is ready with one director's feedback, and sends both when both wrote", async () => {
    const { env } = envWith(Object.fromEntries([seed(decided(["pass", "pass"]))]));
    const first = await fileFeedback(env, "100", own("From d1."), "d1", TIMELINE, POLICY, OPEN);
    expect(first.ok && first.warning).toMatch(/Review & send/);

    await fileFeedback(env, "100", own("From d2."), "d2", TIMELINE, POLICY, OPEN);
    expect((await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN)).ok).toBe(true);
    const sent = sendDirectMessage.mock.calls[0]![2].content!;
    expect(sent).toContain("From d1.");
    expect(sent).toContain("From d2.");
    // Each director's lists (written the old way) stay with their own words.
    expect(sent.indexOf("From d1.")).toBeLessThan(sent.indexOf("What you brought"));
    expect(sent.indexOf("From d2.")).toBeGreaterThan(sent.indexOf("What you brought"));
  });

  it("rewriting your own leaves the other director's alone", async () => {
    const { env } = envWith(Object.fromEntries([seed(decided(["pass", "pass"]))]));
    await fileFeedback(env, "100", own("From d1."), "d1", TIMELINE, POLICY, OPEN);
    await fileFeedback(env, "100", own("From d2."), "d2", TIMELINE, POLICY, OPEN);
    await fileFeedback(env, "100", own("d1 again."), "d1", TIMELINE, POLICY, OPEN);
    const docs = roundOf((await getRecord(env, "100"))!, 0).docs!;
    expect(docs.d1!.content).toBe("d1 again.");
    expect(docs.d2!.content).toBe("From d2.");
  });

  it("decides a split only after both have talked in the thread", async () => {
    const { env } = envWith(Object.fromEntries([seed(decided(["pass", "fail"]))]));
    await fileFeedback(env, "100", own("From d1."), "d1", TIMELINE, POLICY, OPEN);
    await fileFeedback(env, "100", own("From d2."), "d2", TIMELINE, POLICY, OPEN);
    expect((await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN)).ok).toBe(false);

    authorsSince.mockResolvedValueOnce(new Set(["d1"]));
    const quiet = await setFinalCall(env, "100", "d1", "pass", POLICY, OPEN);
    expect(!quiet.ok && quiet.reason).toMatch(/haven't seen <@d2>/);

    const called = await setFinalCall(env, "100", "d2", "pass", POLICY, OPEN);
    expect(called.ok).toBe(true);
    expect(settleRound((await getRecord(env, "100"))!, 0, POLICY)?.outcome).toBe("passed");
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    expect(sent.ok && sent.outcome).toBe("passed");
  });

  it("drops the final call if either of them changes their vote", async () => {
    const { env } = envWith(Object.fromEntries([seed(decided(["pass", "fail"]))]));
    await setFinalCall(env, "100", "d1", "fail", POLICY, OPEN);
    await scoreRound(env, "100", "d1", { verdict: "fail" }, POLICY, OPEN);
    await scoreRound(env, "100", "d1", { verdict: "pass" }, POLICY, OPEN);
    expect(roundOf((await getRecord(env, "100"))!, 0).finalCall).toBeUndefined();
    expect(settleRound((await getRecord(env, "100"))!, 0, POLICY)).toBeUndefined();
  });

  it("lets a record from before this change finish with its one shared document", async () => {
    // Written by d1 under the old way; both called it. Nothing more owed.
    const legacy = decided(["pass", "pass"]);
    legacy.document = { content: "Shared.", strengths: ["a", "b", "c"], growthAreas: ["arms"], writtenBy: "d1", submittedAt: "x" };
    const { env } = envWith(Object.fromEntries([seed(legacy)]));
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    expect(sent.ok && sent.outcome).toBe("passed");
    expect(sendDirectMessage.mock.calls[0]![2].content!).toContain("Shared.");
  });

  it("sends a practice Round 0 with one director's feedback", async () => {
    const practice = dancer({
      cohort: "new",
      practiceFrom: 0,
      rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z", submissionUrl: "https://c" }, 1: { assignedPiece: "https://p" } },
      ...sealed,
    });
    const { env } = envWith(Object.fromEntries([seed(practice)]));
    await fileFeedback(env, "100", own("From d1."), "d1", TIMELINE, POLICY, OPEN);
    expect((await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN)).ok).toBe(true);
  });

  it("refuses a final call when there's no split", async () => {
    const { env } = envWith(Object.fromEntries([seed(decided(["pass", "pass"]))]));
    const r = await setFinalCall(env, "100", "d1", "fail", POLICY, OPEN);
    expect(!r.ok && r.reason).toMatch(/no split/);
  });
});

describe("Review & send", () => {
  it("sends what was in the box, and resends exactly that", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ cohort: "new", rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z", ballots: { d1: { verdict: "fail", at: "x" }, d2: { verdict: "fail", at: "x" } } } }, ...sealed })),
      ]),
    );
    await fileFeedback(env, "100", { content: "Mine.", strengths: ["a", "b", "c"], growthAreas: ["d"] }, "d1", TIMELINE, POLICY, OPEN);
    const digest = roundZeroDigest((await getRecord(env, "100"))!, POLICY);
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN, { round: 0, digest }, "Edited into one voice.");
    expect(sent.ok).toBe(true);
    expect(sendDirectMessage.mock.calls[0]![2].content).toBe("Edited into one voice.");
    // Its practice button still comes with it.
    expect(JSON.stringify(sendDirectMessage.mock.calls[0]![2].components)).toContain("dia|practice|me");

    await resendFeedback(env, "100", 0, DIRECTORS);
    expect(sendDirectMessage.mock.calls[1]![2].content).toContain("Edited into one voice.");
  });

  it("won't open the form on a message too long for it", () => {
    const form = sendForm("dia|send-form|x", "x".repeat(4001));
    expect(form.ok).toBe(false);
    expect(sendForm("dia|send-form|x", "short").ok).toBe(true);
  });
});

describe("small fixes from the wording review", () => {
  it("tells a practice dancer their Round 0 feedback has been sent", () => {
    const practice = dancer({
      practiceFrom: 0,
      rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z", outcome: "practice", resultSentAt: "2026-11-18T00:00:00.000Z" } },
      ...sealed,
      document: feedbackSent(),
    });
    const text = statusPanel(practice, 1, CTX, OPEN).content!;
    expect(text).toMatch(/Round 0 · practice — feedback sent/);
    expect(text).not.toMatch(/waiting on your feedback/);
  });

  it("runs a practice Round 0 like a normal one, with no pass or fail", async () => {
    const practice = dancer({
      practiceFrom: 0,
      rounds: { 0: { submittedAt: "2026-11-16T00:00:00.000Z", submissionUrl: "https://c", reviewMessageId: "m", reviewChannelId: "c" } },
      ...sealed,
    });
    const buttons = JSON.stringify(
      reviewCard(practice, 0, tally(roundOf(practice, 0), 2), undefined, { minScores: 2, weights: DEFAULT_WEIGHTS, bar: 7.5, floor: 6, commandChannel: "diamonds-bot" }).components,
    );
    expect(buttons).not.toContain("dia|verdict");
    expect(buttons).toContain("dia|doc|100");
    const { env } = envWith(Object.fromEntries([seed(practice)]));
    const vote = await scoreRound(env, "100", "d1", { verdict: "pass" }, POLICY, OPEN);
    expect(!vote.ok && vote.reason).toMatch(/practice — no pass or fail/);
  });

  it("shows when a window closes as a Discord date, not a raw timestamp", async () => {
    const { env } = envWith(
      Object.fromEntries([
        seed(dancer({ rounds: { 0: zeroPassed(), 1: { assignedPiece: "https://p", windowOpenedAt: OPEN.toISOString() } }, ...sealed, document: feedbackSent() })),
      ]),
    );
    const r = await startWindow(env, "100", 1, TIMELINE, POLICY, OPEN);
    expect(!r.ok && r.reason).toMatch(/closes <t:\d+:F>/);
  });
});

describe("one card per dancer", () => {
  const atRound1 = (extra: Record<string, unknown> = {}) =>
    dancer({
      rounds: {
        0: { ...zeroPassed(), resultSentAt: "2026-11-18T00:00:00.000Z", reviewMessageId: "card0", reviewChannelId: "review" },
        1: { assignedPiece: "https://p", windowOpenedAt: "2026-11-19T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent(),
      ...extra,
    });

  it("starts a thread on the card for a dancer from before threads were kept", async () => {
    createThreadOnMessage.mockClear();
    const { env } = envWith(Object.fromEntries([seed(atRound1())]));
    await submit(env, "100", 1, "https://v", TIMELINE, POLICY, new Date("2026-11-20T00:00:00Z"));
    expect(createThreadOnMessage).toHaveBeenCalledWith(env, "review", "card0", expect.any(String));
    const after = (await getRecord(env, "100"))!;
    expect(after.reviewThreadId).toBe("thread1");
    expect(roundOf(after, 1).reviewMessageId).toBe("card0");
  });

  it("keeps the card it has when Discord just has a hiccup", async () => {
    const { DiscordError } = await import("../src/discord/rest");
    editMessage.mockRejectedValueOnce(new DiscordError(429, "rate limited"));
    postToChannelByName.mockClear();
    const { env } = envWith(Object.fromEntries([seed(atRound1({ reviewThreadId: "t0" }))]));
    await submit(env, "100", 1, "https://v", TIMELINE, POLICY, new Date("2026-11-20T00:00:00Z"));
    expect(postToChannelByName).not.toHaveBeenCalled();
    expect(roundOf((await getRecord(env, "100"))!, 1).reviewMessageId).toBe("card0");
  });

  it("finds a thread it never recorded: the one on the card", async () => {
    createThreadOnMessage.mockRejectedValueOnce(new Error("thread already exists"));
    const { env } = envWith(Object.fromEntries([seed(atRound1())]));
    await submit(env, "100", 1, "https://v", TIMELINE, POLICY, new Date("2026-11-20T00:00:00Z"));
    expect((await getRecord(env, "100"))!.reviewThreadId).toBe("card0");
    expect(postMessage).toHaveBeenCalledWith(env, "card0", expect.anything());
  });

  it("posts a fresh card if the old one has gone", async () => {
    const { DiscordError } = await import("../src/discord/rest");
    editMessage.mockRejectedValueOnce(new DiscordError(404, "Unknown Message"));
    postToChannelByName.mockClear();
    const { env } = envWith(Object.fromEntries([seed(atRound1({ reviewThreadId: "t0" }))]));
    await submit(env, "100", 1, "https://v", TIMELINE, POLICY, new Date("2026-11-20T00:00:00Z"));
    expect(roundOf((await getRecord(env, "100"))!, 1).reviewMessageId).not.toBe("card0");
  });
});

describe("who a Diamonds card pings", () => {
  it("mentions only the directors with the Diamond Director role", async () => {
    postToChannelByName.mockClear();
    memberRoles.mockImplementation(async (_env, _guild, userId) => (userId === "111" ? ["role-dd"] : []));
    const { env } = envWith({ "config:director_ids": "111,222", "config:role.diamonds_director": "role-dd" });
    await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, OPEN);
    const posted = postToChannelByName.mock.calls.at(-1)![3] as { content: string; allowed_mentions: { users: string[] } };
    expect(posted.content).toContain("<@111>");
    expect(posted.content).not.toContain("<@222>");
    expect(posted.allowed_mentions.users).toEqual(["111"]);
    memberRoles.mockImplementation(async () => []);
  });

  it("mentions every director when no Diamond Director role is set", async () => {
    postToChannelByName.mockClear();
    const { env } = envWith({ "config:director_ids": "111,222" });
    await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, OPEN);
    const posted = postToChannelByName.mock.calls.at(-1)![3] as { content: string };
    expect(posted.content).toContain("<@111>");
    expect(posted.content).toContain("<@222>");
  });
});

describe("the Round 2 group piece goes with a Round 1 pass", () => {
  const passedR1 = () =>
    dancer({
      rounds: {
        0: zeroPassed(),
        1: {
          assignedPiece: "https://piece",
          windowOpenedAt: "2026-11-18T00:00:00.000Z",
          submittedAt: "2026-11-19T00:00:00.000Z",
          submissionUrl: "https://after",
          feedback: { d1: { text: "Arms much better.", at: "x" } },
          ballots: {
            d1: { targetScore: 8, at: "2026-11-19T00:00:00.000Z" },
            d2: { targetScore: 8, at: "2026-11-19T00:00:00.000Z" },
          },
        },
      },
      ...sealed,
      document: feedbackSent(),
    });

  it("carries the piece and its Start button when the group piece is up", async () => {
    const { env } = envWith(Object.fromEntries([seed(passedR1())]));
    await assignToAll(env, 2, "https://group-piece", TIMELINE, POLICY, OPEN);
    sendDirectMessage.mockClear();
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    expect(sent.ok).toBe(true);
    // One message, not two.
    expect(sendDirectMessage).toHaveBeenCalledTimes(1);
    const dm = sendDirectMessage.mock.calls[0]![2];
    expect(dm.content).toMatch(/it's ready for you/);
    expect(JSON.stringify(dm.components)).toContain("dia|start|2");
    expect(roundOf((await getRecord(env, "100"))!, 2).assignedPiece).toBe("https://group-piece");
  });

  it("says when it goes up when there isn't one yet", async () => {
    const { env } = envWith(Object.fromEntries([seed(passedR1())]));
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    const dm = sendDirectMessage.mock.calls[0]![2];
    expect(dm.content).toMatch(/each January and July/);
    expect(JSON.stringify(dm.components ?? [])).not.toContain("dia|start|2");
  });

  it("refuses a read-back from before the group piece went up", async () => {
    const { env } = envWith(Object.fromEntries([seed(passedR1())]));
    const settled = settleRound((await getRecord(env, "100"))!, 1, POLICY)!;
    const before = resultDigest((await getRecord(env, "100"))!, 1, settled, "Arms much better.", null);
    await assignToAll(env, 2, "https://group-piece", TIMELINE, POLICY, OPEN);
    const r = await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN, { round: 1, digest: before });
    expect(!r.ok && r.reason).toMatch(/Out of date/);
  });
});

describe("a group piece put up before the bot remembered it", () => {
  it("is found from the dancers who already have it", async () => {
    const waiting = dancer({
      discordId: "200",
      rounds: {
        0: zeroPassed(),
        1: { assignedPiece: "x", submittedAt: "2026-11-10T00:00:00.000Z", outcome: "advanced", resultSentAt: "2026-11-12T00:00:00.000Z" },
        2: { assignedPiece: "https://january-piece", assignedAt: "2026-11-12T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent(),
    });
    const { env } = envWith(Object.fromEntries([seed(waiting)]));
    expect((await currentGroupPiece(env))?.link).toBe("https://january-piece");
  });
});

describe("the section to learn, and Round 2's rubric", () => {
  const throughR1 = () =>
    dancer({
      rounds: {
        0: zeroPassed(),
        1: { assignedPiece: "x", windowOpenedAt: "2026-11-09T00:00:00.000Z", submittedAt: "2026-11-10T00:00:00.000Z", outcome: "advanced", resultSentAt: "2026-11-12T00:00:00.000Z" },
      },
      ...sealed,
      document: feedbackSent(),
    });

  it("shows the section with the piece once they start, and the rubric for Round 2", async () => {
    const { env } = envWith(Object.fromEntries([seed(throughR1())]));
    await assignToAll(env, 2, "https://group", TIMELINE, POLICY, OPEN, "0:45–1:30");
    const record = (await getRecord(env, "100"))!;
    expect(roundOf(record, 2).section).toBe("0:45–1:30");
    expect((await currentGroupPiece(env))?.section).toBe("0:45–1:30");

    const ready = roundPanel(record, 2, CTX, OPEN).content!;
    expect(ready).toMatch(/What Round 2 is scored on/);
    expect(ready).toMatch(/Musicality & Timing/);
    expect(ready).not.toMatch(/%|weight/i);

    await startWindow(env, "100", 2, TIMELINE, POLICY, OPEN);
    const open = roundPanel((await getRecord(env, "100"))!, 2, CTX, OPEN).content!;
    expect(open).toMatch(/\*\*Learn:\*\* 0:45–1:30/);
  });

  it("puts the section on a per-person piece too", async () => {
    const { env } = envWith(Object.fromEntries([seed(throughR1())]));
    const r = await assignPiece(env, "100", 2, "https://piece", { note: undefined, before: undefined }, TIMELINE, POLICY, OPEN, "the second chorus");
    expect(r.ok ? "ok" : r.reason).toBe("ok");
    expect(roundOf((await getRecord(env, "100"))!, 2).section).toBe("the second chorus");
  });
});

describe("assign-all remembers when", () => {
  it("records when the group piece went up, and which one it replaced", async () => {
    const { env } = envWith();
    const first = await assignToAll(env, 2, "https://january", TIMELINE, POLICY, new Date("2027-01-01T12:00:00Z"));
    expect(first.previous).toBeNull();
    const second = await assignToAll(env, 2, "https://july", TIMELINE, POLICY, new Date("2027-07-01T12:00:00Z"));
    expect(second.previous).toEqual({ link: "https://january", at: "2027-01-01T12:00:00.000Z" });
    expect(await currentGroupPiece(env)).toEqual({ link: "https://july", at: "2027-07-01T12:00:00.000Z" });
  });
});

describe("switching practice to a real audition", () => {
  const practising = (r0: Record<string, unknown> = {}) =>
    dancer({
      practiceFrom: 0,
      reviewThreadId: "thread1",
      rounds: { 0: { submittedAt: "2026-11-30T00:00:00.000Z", submissionUrl: "https://cover", reviewMessageId: "m", reviewChannelId: "c", ...r0 } },
      ...sealed,
    });

  it("makes Round 0 a normal call, keeps the cover, tells them, and records it", async () => {
    const { env } = envWith(Object.fromEntries([seed(practising())]));
    postMessage.mockClear();
    const r = await switchToReal(env, "100", "d1", "Registered as practice by mistake", "You're on a real audition now.", POLICY, OPEN);
    expect(r.ok).toBe(true);
    const after = (await getRecord(env, "100"))!;
    expect(after.practiceFrom).toBeUndefined();
    expect(roundOf(after, 0).submissionUrl).toBe("https://cover");
    expect(after.changes?.[0]).toMatchObject({ by: "d1", action: "practice → real audition" });
    expect(sendDirectMessage.mock.calls.at(-1)![2].content).toBe("You're on a real audition now.");
    expect(postMessage).toHaveBeenCalledWith(env, "thread1", expect.anything());
    // Now it can be voted on.
    expect((await scoreRound(env, "100", "d1", { verdict: "pass" }, POLICY, OPEN)).ok).toBe(true);
  });

  it("can't be undone by the dancer re-registering with practice ticked", async () => {
    const { env } = envWith(Object.fromEntries([seed(practising())]));
    await switchToReal(env, "100", "d1", "by mistake", "msg", POLICY, OPEN);
    const r = await register(env, "100", "Ada", "new", COVER, TIMELINE, POLICY, OPEN, true);
    expect(!r.ok && r.reason).toMatch(/ask a director/);
    expect((await getRecord(env, "100"))!.practiceFrom).toBeUndefined();
  });

  it("refuses once their practice feedback has gone, or if they aren't practising", async () => {
    const { env } = envWith(Object.fromEntries([seed(practising({ resultSentAt: "2026-12-01T00:00:00.000Z", outcome: "practice" }))]));
    const sent = await switchToReal(env, "100", "d1", "why", "msg", POLICY, OPEN);
    expect(!sent.ok && sent.reason).toMatch(/already been sent/);
    const { env: env2 } = envWith(Object.fromEntries([seed(dancer({ ...sealed }))]));
    const not = await switchToReal(env2, "100", "d1", "why", "msg", POLICY, OPEN);
    expect(!not.ok && not.reason).toMatch(/aren't practising/);
  });
});

describe("undoing a sent result", () => {
  const sentR1 = (outcome: "advanced" | "failed", extra: Record<string, unknown> = {}) =>
    dancer({
      reviewThreadId: "thread1",
      rounds: {
        0: zeroPassed(),
        1: {
          assignedPiece: "https://piece",
          windowOpenedAt: "2026-11-18T00:00:00.000Z",
          submittedAt: "2026-11-19T00:00:00.000Z",
          feedback: { d1: { text: "Notes.", at: "x" } },
          ballots: { d1: { targetScore: 8, at: "x" }, d2: { targetScore: 8, at: "x" } },
          outcome,
          resultSentAt: "2026-11-20T00:00:00.000Z",
          sentText: "the old message",
        },
      },
      ...sealed,
      document: feedbackSent(),
      ...extra,
    });

  it("puts the round back to decided-not-sent, keeping votes and feedback, and cancels practice taken after a fail", async () => {
    const { env } = envWith(Object.fromEntries([seed(sentR1("failed", { practiceFrom: 2 }))]));
    postMessage.mockClear();
    const r = await undoResult(env, "100", 1, "d1", "wrong call", "Please disregard that.", POLICY, OPEN);
    expect(r.ok).toBe(true);
    const after = (await getRecord(env, "100"))!;
    const one = roundOf(after, 1);
    expect(one.resultSentAt).toBeUndefined();
    expect(one.outcome).toBeUndefined();
    expect(one.ballots?.d1).toBeDefined();
    expect(one.feedback?.d1?.text).toBe("Notes.");
    expect(after.practiceFrom).toBeUndefined();
    expect(after.changes?.at(-1)?.action).toBe("undid the Round 1 result");
    expect(sendDirectMessage.mock.calls.at(-1)![2].content).toBe("Please disregard that.");
    expect(postMessage).toHaveBeenCalledWith(env, "thread1", expect.anything());
    // It can be sent again.
    expect(roundToScore(after, POLICY.minScores)).toBe(1);
  });

  it("refuses once they've started the next round", async () => {
    const started = sentR1("advanced");
    started.rounds[2] = { assignedPiece: "https://g", windowOpenedAt: "2026-11-21T00:00:00.000Z" };
    const { env } = envWith(Object.fromEntries([seed(started)]));
    const r = await undoResult(env, "100", 1, "d1", "why", "msg", POLICY, OPEN);
    expect(!r.ok && r.reason).toMatch(/already started Round 2/);
  });

  const passedR2 = (two: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    dancer({
      rounds: {
        0: zeroPassed(),
        1: { outcome: "advanced", resultSentAt: "2026-11-20T00:00:00.000Z", submittedAt: "x" },
        2: { submittedAt: "x", outcome: "passed", resultSentAt: "2026-11-25T00:00:00.000Z", ...two },
      },
      ...sealed,
      document: feedbackSent(),
      memberSince: "2026-11-25T00:00:00.000Z",
      enforcedAt: "2028-01-01T00:00:00.000Z",
      ...extra,
    });

  it("undoing a first Round 2 pass takes off the role it added and the date it set", async () => {
    removeRole.mockClear();
    const first = passedR2({ membershipChange: { setDate: true, roleAdded: true, before: {} } });
    const { env } = envWith({ ...Object.fromEntries([seed(first)]), "config:role.diamonds": "role-d" });
    expect((await undoResult(env, "100", 2, "d1", "why", "msg", POLICY, OPEN)).ok).toBe(true);
    const after = (await getRecord(env, "100"))!;
    expect(after.memberSince).toBeUndefined();
    expect(after.enforcedAt).toBeUndefined();
    expect(removeRole).toHaveBeenCalled();
  });

  it("undoing a renewal puts the old date back and leaves the role they already had", async () => {
    removeRole.mockClear();
    const renewal = passedR2({
      membershipChange: { setDate: true, roleAdded: false, before: { memberSince: "2025-06-01T00:00:00.000Z", enforcedAt: "2027-01-01T00:00:00.000Z" } },
    });
    const { env } = envWith({ ...Object.fromEntries([seed(renewal)]), "config:role.diamonds": "role-d" });
    await undoResult(env, "100", 2, "d1", "why", "msg", POLICY, OPEN);
    expect((await getRecord(env, "100"))!.enforcedAt).toBe("2027-01-01T00:00:00.000Z");
    expect(removeRole).not.toHaveBeenCalled();
  });

  it("leaves a director's membership alone", async () => {
    removeRole.mockClear();
    const director = passedR2({ membershipChange: { setDate: false, roleAdded: false, before: {} } }, { memberSince: "2024-01-01T00:00:00.000Z", enforcedAt: undefined });
    const { env } = envWith(Object.fromEntries([seed(director)]));
    await undoResult(env, "100", 2, "d1", "why", "msg", POLICY, OPEN);
    expect((await getRecord(env, "100"))!.memberSince).toBe("2024-01-01T00:00:00.000Z");
    expect(removeRole).not.toHaveBeenCalled();
  });

  it("refuses a pass sent before it kept track, rather than guess", async () => {
    const { env } = envWith(Object.fromEntries([seed(passedR2({}))]));
    const r = await undoResult(env, "100", 2, "d1", "why", "msg", POLICY, OPEN);
    expect(!r.ok && r.reason).toMatch(/before the bot kept track/);
  });

  it("a Round 2 pass records what it changed", async () => {
    const ready = dancer({
      rounds: {
        0: zeroPassed(),
        1: { outcome: "advanced", resultSentAt: "2026-11-20T00:00:00.000Z", submittedAt: "x" },
        2: {
          submittedAt: "2026-11-24T00:00:00.000Z",
          feedback: { d1: { text: "Lovely.", at: "x" } },
          ballots: {
            d1: { scores: { technicality: 9, execution: 9, performance: 9, musicality: 9 }, at: "x" },
            d2: { scores: { technicality: 9, execution: 9, performance: 9, musicality: 9 }, at: "x" },
          },
        },
      },
      ...sealed,
      document: feedbackSent(),
      memberSince: "2025-06-01T00:00:00.000Z",
      enforcedAt: "2027-01-01T00:00:00.000Z",
    });
    const { env } = envWith(Object.fromEntries([seed(ready)]));
    expect((await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN)).ok).toBe(true);
    const change = roundOf((await getRecord(env, "100"))!, 2).membershipChange!;
    expect(change.setDate).toBe(true);
    expect(change.before.enforcedAt).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("resetting a round", () => {
  const midRound1 = (extra: Record<string, unknown> = {}) =>
    dancer({
      reviewThreadId: "thread1",
      rounds: {
        0: zeroPassed(),
        1: {
          assignedPiece: "https://piece",
          assignedAt: "2026-11-15T00:00:00.000Z",
          section: "0:30–1:00",
          windowOpenedAt: "2026-11-18T00:00:00.000Z",
          extension: { days: 2, reason: "r", by: "d1", at: "x" },
          submittedAt: "2026-11-19T00:00:00.000Z",
          submissionUrl: "https://broken",
          ballots: { d1: { targetScore: 7, at: "x" } },
          feedback: { d1: { text: "Couldn't open it.", at: "x" } },
          reviewMessageId: "card",
          reviewChannelId: "c",
        },
      },
      request: { days: 2, reason: "ill", at: "x", round: 1 },
      ...sealed,
      document: feedbackSent(),
      ...extra,
    });

  it("clears the attempt, keeps the piece and card, and hands back a Start button", async () => {
    const { env } = envWith(Object.fromEntries([seed(midRound1())]));
    postMessage.mockClear();
    const r = await resetRound(env, "100", 1, "d1", "broken link", "Do it again.", POLICY, OPEN);
    expect(r.ok).toBe(true);
    const after = (await getRecord(env, "100"))!;
    const one = roundOf(after, 1);
    expect(one).toEqual({
      assignedPiece: "https://piece",
      assignedAt: "2026-11-15T00:00:00.000Z",
      section: "0:30–1:00",
      reviewMessageId: "card",
      reviewChannelId: "c",
      // Handed back today, so the "haven't started yet" reminders count from now.
      startHeadsUpAt: OPEN.toISOString(),
    });
    expect(after.request).toBeUndefined();
    expect(after.registeredAt).toBe(midRound1().registeredAt);
    const dm = sendDirectMessage.mock.calls.at(-1)![2];
    expect(dm.content).toBe("Do it again.");
    expect(JSON.stringify(dm.components)).toContain("dia|start|1");
    expect(postMessage).toHaveBeenCalledWith(env, "thread1", expect.anything());
    // They can start again.
    expect((await startWindow(env, "100", 1, TIMELINE, POLICY, OPEN)).ok).toBe(true);
  });

  it("swaps the piece in the same step when given one", async () => {
    const { env } = envWith(Object.fromEntries([seed(midRound1())]));
    await resetRound(env, "100", 1, "d1", "wrong piece", "New piece.", POLICY, OPEN, { link: "https://new", section: "1:00–1:30" });
    const one = roundOf((await getRecord(env, "100"))!, 1);
    expect(one.assignedPiece).toBe("https://new");
    expect(one.section).toBe("1:00–1:30");
  });

  it("asks a newcomer for a new cover when Round 0 is reset", async () => {
    const r0 = dancer({ rounds: { 0: { submittedAt: "2026-11-15T00:00:00.000Z", submissionUrl: "https://broken", ballots: { d1: { verdict: "pass", at: "x" } } } }, ...sealed });
    const { env } = envWith(Object.fromEntries([seed(r0)]));
    expect((await resetRound(env, "100", 0, "d1", "broken", "Send a new cover.", POLICY, OPEN)).ok).toBe(true);
    const zero = roundOf((await getRecord(env, "100"))!, 0);
    expect(zero.submittedAt).toBeUndefined();
    expect(zero.ballots).toBeUndefined();
    const sent = JSON.stringify(sendDirectMessage.mock.calls.at(-1)![2].components ?? []);
    expect(sent).not.toContain("dia|start");
    // The new cover goes in from the DM itself, not from a pinned post.
    expect(sent).toContain("dia|submit|me");
    expect(sent).toContain("Submit my cover");
  });

  it("counts a reset Round 0 as handed back today, so no reminder fires the next morning", async () => {
    const r0 = dancer({ registeredAt: "2026-11-01T00:00:00.000Z", rounds: { 0: { submittedAt: "2026-11-15T00:00:00.000Z", submissionUrl: "https://broken" } }, ...sealed });
    const { env } = envWith(Object.fromEntries([seed(r0)]));
    expect((await resetRound(env, "100", 0, "d1", "broken", "Send a new cover.", POLICY, OPEN)).ok).toBe(true);
    expect(roundOf((await getRecord(env, "100"))!, 0).startNudgedAt).toBe(OPEN.toISOString());
  });

  it("refuses near the end of their 60 days, until they're given more time", async () => {
    // Registered 58 days before OPEN: 2 days left, less than a 3-day window.
    const late = midRound1({ registeredAt: "2026-09-21T00:00:00.000Z" });
    const { env } = envWith(Object.fromEntries([seed(late)]));
    const r = await resetRound(env, "100", 1, "d1", "why", "msg", POLICY, OPEN);
    expect(!r.ok && r.reason).toMatch(/Give them more time first/);
    expect(roundOf((await getRecord(env, "100"))!, 1).submittedAt).toBeDefined();
    const extended = midRound1({ registeredAt: "2026-09-21T00:00:00.000Z", runExtensions: [{ days: 10, reason: "r", by: "d1", at: "x" }] });
    const { env: env2 } = envWith(Object.fromEntries([seed(extended)]));
    expect((await resetRound(env2, "100", 1, "d1", "why", "msg", POLICY, OPEN)).ok).toBe(true);
  });

  it("refuses after the result is sent, and when there's nothing to reset", async () => {
    const sent = midRound1();
    sent.rounds[1] = { ...sent.rounds[1]!, outcome: "advanced", resultSentAt: "2026-11-20T00:00:00.000Z" };
    const { env } = envWith(Object.fromEntries([seed(sent)]));
    const r = await resetRound(env, "100", 1, "d1", "why", "msg", POLICY, OPEN);
    expect(!r.ok && r.reason).toMatch(/Undo it first/);
    const { env: env2 } = envWith(Object.fromEntries([seed(dancer({ rounds: { 0: zeroPassed(), 1: { assignedPiece: "x" } }, ...sealed, document: feedbackSent() }))]));
    const n = await resetRound(env2, "100", 1, "d1", "why", "msg", POLICY, OPEN);
    expect(!n.ok && n.reason).toMatch(/nothing to reset/);
  });
});

describe("Round 0 feedback is one open box", () => {
  it("sends the box as written, with no empty headings", () => {
    expect(feedbackMessage("Strong lines. Work on your arms.", [], [])).toBe("Strong lines. Work on your arms.");
    // Feedback written the old way keeps its two lists.
    expect(feedbackMessage("Text.", ["a"], ["b"])).toMatch(/What you brought[\s\S]*Where to grow/);
  });

  it("saves feedback with no lists, and it goes out as written", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer({ rounds: { 0: { ...bothPass() }, 1: { assignedPiece: "https://piece" } }, ...sealed }))]));
    const box = { content: "You were sharp all season. Next: finish your arms.", strengths: [], growthAreas: [] };
    expect((await fileFeedback(env, "100", box, "d1", TIMELINE, POLICY, OPEN)).ok).toBe(true);
    sendDirectMessage.mockClear();
    expect((await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN)).ok).toBe(true);
    const dm = sendDirectMessage.mock.calls.at(-1)![2].content!;
    expect(dm).toContain("You were sharp all season. Next: finish your arms.");
    expect(dm).not.toMatch(/What you brought|Where to grow/);
  });
});

describe("the one-box form", () => {
  const old = { content: "Old paragraph.", strengths: ["a", "b", "c"], growthAreas: ["arms"] };
  const box = (modal: unknown) => (modal as { data: { custom_id: string; components: { components: { label: string; value?: string; custom_id: string }[] }[] } }).data;

  it("has exactly one box", () => {
    const data = box(feedbackModal("100000000000000001", "new"));
    expect(data.components).toHaveLength(1);
    expect(data.components[0]!.components[0]!.label.length).toBeLessThanOrEqual(45);
  });

  it("opens feedback written the old way with its lists folded in", () => {
    const data = box(feedbackModal("100000000000000001", "returning", old));
    const value = data.components[0]!.components[0]!.value!;
    expect(value).toMatch(/Old paragraph\.[\s\S]*What you brought[\s\S]*· a[\s\S]*Where to grow[\s\S]*· arms/);
    expect(data.custom_id).toBe("dia|doc-save|100000000000000001");
  });

  it("opens long old feedback as text alone, and marks the save to keep its lists", () => {
    const long = { ...old, content: "x".repeat(3990) };
    const data = box(feedbackModal("100000000000000001", "returning", long));
    const input = data.components[0]!.components[0]!;
    expect(input.value).toBe(long.content);
    expect(input.label).toMatch(/lists are kept/);
    expect(data.custom_id).toBe("dia|doc-save|100000000000000001:keep");
  });

  it("puts one director's old lists with their words, before the next director's box", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer({ rounds: { 0: { ...bothPass() }, 1: { assignedPiece: "https://piece" } }, ...sealed }))]));
    await fileFeedback(env, "100", old, "d1", TIMELINE, POLICY, OPEN);
    await fileFeedback(env, "100", { content: "New box from d2.", strengths: [], growthAreas: [] }, "d2", TIMELINE, POLICY, new Date(OPEN.getTime() + 60_000));
    sendDirectMessage.mockClear();
    await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    const dm = sendDirectMessage.mock.calls.at(-1)![2].content!;
    expect(dm.indexOf("Where to grow")).toBeLessThan(dm.indexOf("New box from d2."));
  });
});

describe("a returning Diamond's Round 0 is feedback only", () => {
  const own = { content: "A strong season.", strengths: ["a", "b", "c"], growthAreas: ["arms"] };
  const opts = { minScores: 2, weights: DEFAULT_WEIGHTS, bar: 7.5, floor: 6, commandChannel: "diamonds-bot", windowDays: 3 };
  const back = (r0: Record<string, unknown> = {}, r1: Record<string, unknown> = {}) =>
    dancer({ cohort: "returning", rounds: { 0: { reviewMessageId: "m0", reviewChannelId: "c", ...r0 }, 1: r1 } });
  const render = (record: DiamondsRecord) => {
    const card = reviewCard(record, 0, tally(roundOf(record, 0), 2), settleRound(record, 0, POLICY), { ...opts, now: new Date("2026-11-29T00:00:00Z") });
    return { buttons: JSON.stringify(card.components), text: JSON.stringify(card.embeds) };
  };

  it("shows no Pass, Fail or Read feedback — just Your feedback, then the piece, then Review & send", () => {
    const empty = render(back());
    expect(empty.buttons).not.toMatch(/dia\|verdict|dia\|docs|dia\|final|dia\|piece\||Review & send/);
    expect(empty.buttons).toContain("dia|doc|100");
    expect(empty.text).toMatch(/feedback only, no pass or fail/);

    const written = render(back({ docs: { d1: own } }));
    expect(written.buttons).toContain("dia|piece|100");
    expect(written.buttons).not.toMatch(/Review & send|dia\|docs/);

    const ready = render(back({ docs: { d1: own } }, { assignedPiece: "https://p" }));
    expect(ready.buttons).toContain("Review & send");
    expect(ready.buttons).not.toContain("dia|piece|");
  });

  it("never tells a director or the dancer about a call", () => {
    const written = back({ docs: { d1: own } });
    const held = documentReady(written, 2);
    expect(!held.ok && held.reason).toMatch(/Put Round 1 piece up/);
    expect(!held.ok && held.reason).not.toMatch(/called it/);
    expect(statusPanel(written, 0, CTX, OPEN).content).not.toMatch(/the call|passed/);
    expect(render(written).text).not.toMatch(/ballots|Through to Round 1/);
  });

    it("refuses a pass or fail vote", async () => {
    const { env } = envWith(Object.fromEntries([seed(back())]));
    const r = await scoreRound(env, "100", "d1", { verdict: "fail" }, POLICY, OPEN);
    expect(!r.ok && r.reason).toMatch(/feedback only/);
  });

  it("goes through even with Fail votes cast before this rule, with no pass or fail wording", async () => {
    const old = back(
      { ballots: { d1: { verdict: "fail", at: "x" }, d2: { verdict: "fail", at: "x" } }, docs: { d1: own } },
      { assignedPiece: "https://piece" },
    );
    const { env } = envWith(Object.fromEntries([seed({ ...old, ...sealed })]));
    sendDirectMessage.mockClear();
    const sent = await sendResult(env, "100", DIRECTORS, CTX, POLICY, OPEN);
    expect(sent.ok).toBe(true);
    const dm = sendDirectMessage.mock.calls.at(-1)![2];
    expect(dm.content).toMatch(/your feedback/);
    expect(dm.content).not.toMatch(/not to take it through|you're through/i);
    expect(JSON.stringify(dm.components)).toContain("dia|start|1");
    expect(roundOf((await getRecord(env, "100"))!, 0).outcome).toBe("passed");
  });
});

describe("the directors' copy of what a dancer was sent", () => {
  const LOG_ON = { "config:features.diamonds_dm_log": "true" };
  const copies = (thread: string) =>
    postMessage.mock.calls
      .filter((call) => call[1] === thread)
      .map((call) => call[2] as { content: string; components?: unknown; allowed_mentions?: { parse: string[] } });

  beforeEach(() => {
    postMessage.mockClear();
    createThreadOnMessage.mockClear();
  });

  it("does nothing while the switch is off", async () => {
    const { env } = envWith(Object.fromEntries([seed(dancer({ reviewThreadId: "t9" }))]));
    await grantMembership(env, "100", "Ada", "2028-07-01T23:59:00.000Z", OPEN);
    expect(sendDirectMessage).toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("copies a DM into their thread, quoted, with nobody pinged", async () => {
    const { env } = envWith({ ...LOG_ON, ...Object.fromEntries([seed(dancer({ reviewThreadId: "t9" }))]) });
    await grantMembership(env, "100", "Ada", "2028-07-01T23:59:00.000Z", OPEN);
    const [copy] = copies("t9");
    expect(copy!.content).toMatch(/^📨 \*\*Sent to <@100> by DM:\*\*\n> 💎/);
    expect(copy!.allowed_mentions).toEqual({ parse: [] });
    expect(postToChannelByName).not.toHaveBeenCalled();
  });

  it("says so when the DM didn't arrive", async () => {
    sendDirectMessage.mockResolvedValue(false);
    const { env } = envWith({ ...LOG_ON, ...Object.fromEntries([seed(dancer({ reviewThreadId: "t9" }))]) });
    await grantMembership(env, "100", "Ada", "2028-07-01T23:59:00.000Z", OPEN);
    expect(copies("t9")[0]!.content).toContain("Didn't reach <@100>");
  });

  it("starts a thread for someone who has none, and their card goes into it later", async () => {
    postToChannelByName.mockClear();
    const { env, store } = envWith(LOG_ON);
    await grantMembership(env, "200", "Jo", "2028-07-01T23:59:00.000Z", OPEN);
    const starter = postToChannelByName.mock.calls.at(-1)!;
    expect(starter[2]).toBe("audition-review");
    expect((starter[3] as { allowed_mentions: { parse: string[] } }).allowed_mentions).toEqual({ parse: [] });
    expect(createThreadOnMessage).toHaveBeenCalledTimes(1);
    // Kept beside the record, never written onto it: the grant's own fields stand.
    expect(JSON.parse(store.get("diamonds:logthread:200")!)).toEqual({ thread: "thread1", audition: 1 });
    expect((await getRecord(env, "200"))!.enforcedAt).toBe("2028-07-01T23:59:00.000Z");
    expect(copies("thread1")[0]!.content).toContain("Sent to <@200> by DM");

    // A second message goes into the same thread.
    await grantMembership(env, "200", "Jo", "2028-08-01T23:59:00.000Z", OPEN);
    expect(createThreadOnMessage).toHaveBeenCalledTimes(1);
    expect(copies("thread1")).toHaveLength(2);

    // Registering puts the Round 0 card into that same thread, not a new one.
    postToChannelByName.mockClear();
    const result = await register(env, "200", "Jo", "returning", undefined, TIMELINE, POLICY, OPEN);
    expect(result.ok).toBe(true);
    expect(createThreadOnMessage).toHaveBeenCalledTimes(1);
    expect(postToChannelByName).not.toHaveBeenCalled();
    expect((await getRecord(env, "200"))!.reviewThreadId).toBe("thread1");
  });

  it("starts the thread on an older card that never had one recorded", async () => {
    postToChannelByName.mockClear();
    const { env } = envWith({
      ...LOG_ON,
      ...Object.fromEntries([seed(dancer({ rounds: { 0: { reviewMessageId: "card0", reviewChannelId: "review" } } }))]),
    });
    await grantMembership(env, "100", "Ada", "2028-07-01T23:59:00.000Z", OPEN);
    expect(createThreadOnMessage).toHaveBeenCalledWith(env, "review", "card0", expect.any(String));
    expect(postToChannelByName).not.toHaveBeenCalled();
    expect(copies("thread1")).toHaveLength(1);
  });

  it("posts loose in the channel when the thread refuses it", async () => {
    postToChannelByName.mockClear();
    postMessage.mockRejectedValueOnce(new Error("thread locked"));
    const { env } = envWith({ ...LOG_ON, ...Object.fromEntries([seed(dancer({ reviewThreadId: "t9" }))]) });
    await grantMembership(env, "100", "Ada", "2028-07-01T23:59:00.000Z", OPEN);
    const loose = postToChannelByName.mock.calls.at(-1)!;
    expect(loose[2]).toBe("audition-review");
    expect((loose[3] as { content: string }).content).toContain("Sent to <@100>");
  });

  it("never costs the DM when the copy fails", async () => {
    postMessage.mockRejectedValueOnce(new Error("thread locked"));
    postToChannelByName.mockRejectedValueOnce(new Error("channel gone"));
    const { env } = envWith({ ...LOG_ON, ...Object.fromEntries([seed(dancer({ reviewThreadId: "t9" }))]) });
    const result = await grantMembership(env, "100", "Ada", "2028-07-01T23:59:00.000Z", OPEN);
    expect(result.ok).toBe(true);
  });
});

describe("the copies switch in /director diamonds config", () => {
  it("reads back off until it's turned on", async () => {
    const { env, store } = envWith();
    expect((await inspectDiamondsConfig(env)).copiesMessages).toBe(false);
    store.set("config:features.diamonds_dm_log", "true");
    expect((await inspectDiamondsConfig(env)).copiesMessages).toBe(true);
  });
});
