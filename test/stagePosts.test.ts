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
import { deadlineTagPayload } from "../src/dances/lineup";
import { finalCheckPayload } from "../src/dances/finish";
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

  it("the deadline tag and the final check open with the stage only while stage posts are on", () => {
    const d = { name: "Genie", test: true, leaderId: "1", coLeaderIds: [] };
    expect(deadlineTagPayload(d, 3, "", true).content!.split("\n")[0]).toBe("📍 **Now: 👯 Lineup**");
    expect(deadlineTagPayload(d, 3, "").content).not.toContain("📍");
    const cast = { danceId: "d", pool: ["1"], final: ["1"], names: {}, pays: {}, updatedAt: "" };
    expect(finalCheckPayload(d, cast, null, null, "", false, true).content!.split("\n")[0]).toBe("📍 **Now: ✅ Final check**");
    expect(finalCheckPayload(d, cast, null, null, "").content).not.toContain("📍");
  });

  it("uses a Diamonds set's own stage emoji", () => {
    expect(stageChangePayload("Roles", "Next: log every booked studio.").content).toContain("📍 **Now: 🎭 Roles**");
  });

  it("drops the panel footer once the dance is done", () => {
    expect(stageChangePayload("Done", "Cancelled by <@1>.").content).toBe("📍 **Now: 🎬 Done**\nCancelled by <@1>.");
  });

  const at = (s: number) => ({ now: new Date(Date.UTC(2027, 0, 1, 12, 0, s)) });
  const fresh = (s: number) => ({ fresh: true, ...at(s) });
  const stale = (s: number) => ({ fresh: false, ...at(s) });
  const firstLines = () => rest.posts.map((p) => [p.channel, p.content?.split("\n")[0]]);

  it("only remembers the first stage, then posts each change once", async () => {
    const env = envWith(true);
    expect(await noteStageChange(env, dance, "Sign-ups", "Next: waiting.", stale(0))).toBe(false);
    expect(await noteStageChange(env, dance, "Sign-ups", "Next: waiting.", stale(1))).toBe(false);
    expect(await noteStageChange(env, dance, "Lineup", "Next: pick.", stale(2))).toBe(true);
    expect(await noteStageChange(env, dance, "Lineup", "Next: approve.", stale(3))).toBe(false);
    expect(await noteStageChange(env, dance, "Scheduling", "Next: schedule.", fresh(4))).toBe(true);
    expect(firstLines()).toEqual([
      ["thread-1", "📍 **Now: 👯 Lineup**"],
      ["thread-1", "📍 **Now: 📅 Scheduling**"],
    ]);
  });

  it("posts a step back only when the refresh carried what was just written", async () => {
    const env = envWith(true);
    await noteStageChange(env, dance, "Lock", "x", fresh(0));
    // Switching a step's flag off redraws every dance a stage back: nothing posted.
    expect(await noteStageChange(env, dance, "Scheduling", "x", stale(200))).toBe(false);
    // Undo, carrying the cast just written.
    expect(await noteStageChange(env, dance, "Scheduling", "x", fresh(300))).toBe(true);
    expect(firstLines()).toEqual([["thread-1", "📍 **Now: 📅 Scheduling**"]]);
  });

  it("ignores refreshes that read older data for 90 seconds after a press changed the stage", async () => {
    const env = envWith(true);
    await noteStageChange(env, dance, "Scheduling", "x", fresh(0));
    // Lock lineup, then the button's own refresh, which read the cast from before the lock.
    expect(await noteStageChange(env, dance, "Lock", "x", fresh(10))).toBe(true);
    expect(await noteStageChange(env, dance, "Scheduling", "x", stale(11))).toBe(false);
    expect(await noteStageChange(env, dance, "Lock", "x", stale(20))).toBe(false);
    // A cancel just after, read late by a sign-up's refresh: still ignored. (Done itself is said by the cancel note.)
    await noteStageChange(env, dance, "Done", "x", fresh(30));
    expect(await noteStageChange(env, dance, "Lock", "x", stale(60))).toBe(false);
    expect(await noteStageChange(env, dance, "Done", "x", stale(200))).toBe(false);
    expect(firstLines().map((l) => l[1])).toEqual(["📍 **Now: 🔒 Lock**"]);
  });

  it("posts nothing for a dance's Final check and Done, or when the message just sent says the stage (Alina, Dec 23)", async () => {
    const env = envWith(true);
    await noteStageChange(env, dance, "Sign-ups", "x", fresh(0));
    // The deadline tag opens with "Now: Lineup", so the refresh after it is silent.
    expect(await noteStageChange(env, dance, "Lineup", "x", { ...fresh(1), silent: true })).toBe(false);
    expect(await noteStageChange(env, dance, "Lineup", "x", fresh(2))).toBe(false);
    await noteStageChange(env, dance, "Lock", "x", fresh(3));
    // The final check message and the Finish or Cancel note open with the stage themselves.
    expect(await noteStageChange(env, dance, "Final check", "x", fresh(4))).toBe(false);
    expect(await noteStageChange(env, dance, "Done", "x", fresh(5))).toBe(false);
    expect(firstLines().map((l) => l[1])).toEqual(["📍 **Now: 🔒 Lock**"]);
    // A Diamonds set still gets its own Done post.
    const set = { ...dance, id: "s1", diamonds: { openTo: "anyone" } } as DanceRecord;
    await noteStageChange(env, set, "Roles", "x", fresh(10));
    expect(await noteStageChange(env, set, "Done", "x", fresh(11))).toBe(true);
  });

  it("does nothing while switched off, or without a leader thread", async () => {
    const off = envWith(false);
    expect(await noteStageChange(off, dance, "Sign-ups", "x", fresh(0))).toBe(false);
    expect(await noteStageChange(off, dance, "Lineup", "x", fresh(1))).toBe(false);
    const on = envWith(true);
    const noThread = { ...dance, threadId: undefined } as DanceRecord;
    expect(await noteStageChange(on, noThread, "Sign-ups", "x", fresh(0))).toBe(false);
    expect(await noteStageChange(on, noThread, "Lineup", "x", fresh(1))).toBe(false);
    expect(rest.posts).toEqual([]);
  });
});
