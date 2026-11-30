/**
 * Sending a trainee's result: only what was read back, and only once.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rest = vi.hoisted(() => ({
  dms: 0,
  sendDirectMessage: vi.fn(async () => {
    rest.dms++;
    return true;
  }),
  postToChannelByName: vi.fn(async () => ({ id: "m", channelId: "c" })),
  postMessage: vi.fn(async () => ({ id: "m" })),
  editMessage: vi.fn(async () => {}),
  archiveThread: vi.fn(async () => {}),
  createThreadOnMessage: vi.fn(async () => "t"),
  addRole: vi.fn(async () => {}),
  removeRole: vi.fn(async () => {}),
  memberRoles: vi.fn(async () => [] as string[]),
}));
vi.mock("../src/discord/rest", () => rest);

import { composeFeedback, reviewPlacement } from "../src/trainees/review";
import { getAudition, resultDigest, sendReviewResult } from "../src/trainees/auditionFlow";
import type { AuditionRecord } from "../src/trainees/audition";
import type { Env } from "../src/env";

const D1 = "900000000000000001";
const D2 = "900000000000000002";

function envWith(extra: Record<string, string> = {}) {
  const store = new Map<string, string>([
    ["config:director_ids", `${D1},${D2}`],
    ["config:role.hearts", "111"],
    ["config:trainee_min_votes", "2"],
    ...Object.entries(extra),
  ]);
  return {
    KV: {
      get: async (k: string, t?: string) => {
        const raw = store.get(k);
        if (raw === undefined) return null;
        return t === "json" ? JSON.parse(raw) : raw;
      },
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
      list: async () => ({ keys: [], list_complete: true }),
    },
    GUILD_DANCE_ID: "g",
    CH_TRAINEE_BOT: "trainee-bot",
    CH_COACHES_CONFIRMATION: "coaches",
  } as unknown as Env;
}

const audition = (): AuditionRecord => ({
  auditionId: "abcdef01",
  discordId: "100000000000000001",
  proposedOn: "2026-11-01T00:00:00.000Z",
  targetSubunit: "Hearts",
  song: "S",
  songLink: "https://s",
  timestamp: "",
  proposalStatus: "approved",
  approvedOn: "2026-11-02T00:00:00.000Z",
  dueOn: "2026-11-09T00:00:00.000Z",
  submittedOn: "2026-11-05T00:00:00.000Z",
  submissionUrl: "https://v",
  decision: {
    ballots: { [D1]: ["Hearts"], [D2]: ["Hearts"] },
    feedback: { [D1]: { text: "Clean lines.", at: "2026-11-06T00:00:00.000Z" } },
  },
});

/** The digest the form would carry if opened now. */
const digestOf = (a: AuditionRecord) =>
  resultDigest(reviewPlacement(a.decision!, 2) ?? [], composeFeedback(a.decision!, [D1, D2]));

beforeEach(() => {
  rest.dms = 0;
  rest.addRole.mockClear();
});

describe("sending a trainee's result", () => {
  it("sends what was read back", async () => {
    const env = envWith({ "aud:rec:abcdef01": JSON.stringify(audition()) });
    const sent = await sendReviewResult(env, "abcdef01", D1, "Well done.", digestOf(audition()));
    expect(sent.ok).toBe(true);
    expect((await getAudition(env, "abcdef01"))?.result).toBe("pass");
  });

  it("refuses when the feedback moved after the read-back", async () => {
    const read = digestOf(audition());
    const moved = audition();
    moved.decision!.feedback[D2] = { text: "Watch the arms.", at: "2026-11-07T00:00:00.000Z" };
    const env = envWith({ "aud:rec:abcdef01": JSON.stringify(moved) });
    const sent = await sendReviewResult(env, "abcdef01", D1, "Well done.", read);
    expect(sent.ok).toBe(false);
    expect(!sent.ok && sent.reason).toMatch(/Out of date — nothing was sent/);
    expect(rest.addRole).not.toHaveBeenCalled();
    expect(rest.dms).toBe(0);
  });

  it("refuses a second send while the first is going", async () => {
    const env = envWith({
      "aud:rec:abcdef01": JSON.stringify(audition()),
      "sending:aud:abcdef01": "x",
    });
    const sent = await sendReviewResult(env, "abcdef01", D1, "Well done.", digestOf(audition()));
    expect(sent.ok).toBe(false);
    expect(rest.dms).toBe(0);
  });
});

describe("the send marker", () => {
  it("never turns a sent result into a failure when clearing it is refused", async () => {
    const env = envWith({ "aud:rec:abcdef01": JSON.stringify(audition()) });
    (env.KV as unknown as { delete: () => Promise<void> }).delete = async () => {
      throw new Error("KV PUT failed: 429 Too Many Requests");
    };
    const sent = await sendReviewResult(env, "abcdef01", D1, "Well done.", digestOf(audition()));
    expect(sent.ok).toBe(true);
  });
});
