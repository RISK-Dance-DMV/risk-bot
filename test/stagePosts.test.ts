/**
 * Stage posts (Alina, Dec 23): when a dance's card moves to another stage, the
 * new stage and its Next line are posted in the leader thread, without a ping.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rest = vi.hoisted(() => ({
  posts: [] as { channel: string; content?: string; allowed_mentions?: unknown }[],
  postMessage: vi.fn(async (_e: unknown, channel: string, payload: { content?: string; allowed_mentions?: unknown }) => {
    rest.posts.push({ channel, ...payload });
    return { id: "m1" };
  }),
}));
vi.mock("../src/discord/rest", () => rest);

import { stageChangePayload } from "../src/dances/dance";
import { noteStageChange } from "../src/dances/danceFlow";
import type { DanceRecord } from "../src/dances/dance";
import type { Env } from "../src/env";

function envWith(on: boolean): Env {
  const kv = new Map<string, string>([["config:features.dance_stage_posts", on ? "true" : "false"]]);
  return {
    KV: {
      get: async (k: string) => kv.get(k) ?? null,
      put: async (k: string, v: string) => void kv.set(k, v),
    },
  } as never;
}

const dance = { id: "d1", threadId: "thread-1", leaderId: "100" } as DanceRecord;

describe("stage posts", () => {
  beforeEach(() => {
    rest.posts.length = 0;
  });

  it("says the new stage and the card's Next line, pointing to the panel, and pings nobody", () => {
    const p = stageChangePayload("Scheduling", "Next: <@100>, schedule in <#9> and log booked studios in the booking sheet. Lock the lineup once dancers confirm.");
    expect(p.content).toBe(
      [
        "📍 **Now: 📅 Scheduling**",
        "**Next:** <@100>, schedule in <#9> and log booked studios in the booking sheet. Lock the lineup once dancers confirm.",
        "-# Every step is in the pinned control panel at the top of this thread.",
      ].join("\n"),
    );
    expect(p.allowed_mentions).toEqual({ parse: [] });
  });

  it("drops 'in the thread (below)', since the post is in the thread", () => {
    expect(stageChangePayload("Lineup", "Next: <@100>, pick your dancers in the thread below.").content).toContain("**Next:** <@100>, pick your dancers.");
    expect(stageChangePayload("Lineup", "Next: <@100>, press **Create channel & post lineup** in the thread.").content).toContain(
      "press **Create channel & post lineup**.",
    );
    expect(stageChangePayload("Final check", "Confirmed by <@1>. Next: <@100>, press **Finish dance** in the thread (or drag the channel).").content).toContain(
      "Confirmed by <@1>. **Next:** <@100>, press **Finish dance** (or drag the channel).",
    );
  });

  it("uses a Diamonds set's own stage emoji", () => {
    expect(stageChangePayload("Roles", "Next: log every booked studio.").content).toContain("📍 **Now: 🎭 Roles**");
  });

  it("only remembers the first stage, then posts each change once, back as well as forwards", async () => {
    const env = envWith(true);
    expect(await noteStageChange(env, dance, "Sign-ups", "Next: waiting.")).toBe(false);
    expect(await noteStageChange(env, dance, "Sign-ups", "Next: waiting.")).toBe(false);
    expect(await noteStageChange(env, dance, "Lineup", "Next: pick.")).toBe(true);
    expect(await noteStageChange(env, dance, "Lineup", "Next: approve.")).toBe(false);
    expect(await noteStageChange(env, dance, "Sign-ups", "Next: waiting.")).toBe(true);
    expect(rest.posts.map((p) => [p.channel, p.content?.split("\n")[0]])).toEqual([
      ["thread-1", "📍 **Now: 👯 Lineup**"],
      ["thread-1", "📍 **Now: 📝 Sign-ups**"],
    ]);
  });

  it("does nothing while switched off, or without a leader thread", async () => {
    const off = envWith(false);
    expect(await noteStageChange(off, dance, "Sign-ups", "x")).toBe(false);
    expect(await noteStageChange(off, dance, "Lineup", "x")).toBe(false);
    const on = envWith(true);
    const noThread = { ...dance, threadId: undefined } as DanceRecord;
    expect(await noteStageChange(on, noThread, "Sign-ups", "x")).toBe(false);
    expect(await noteStageChange(on, noThread, "Lineup", "x")).toBe(false);
    expect(rest.posts).toEqual([]);
  });
});
