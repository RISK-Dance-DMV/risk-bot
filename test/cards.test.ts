import { beforeEach, describe, expect, it, vi } from "vitest";

const rest = vi.hoisted(() => ({
  postMessage: vi.fn(async (_env: unknown, _channel: string, _payload: unknown) => ({ id: "in-thread" })),
  postToChannelByName: vi.fn(async (_env: unknown, _guild: string, _name: string, _payload: unknown) => ({
    id: "card",
    channelId: "channel",
  })),
  createThreadOnMessage: vi.fn(async (_env: unknown, _channel: string, _message: string, _name: string) => "new-thread"),
}));
vi.mock("../src/discord/rest", () => rest);

import { postCard } from "../src/discord/cards";
import type { Env } from "../src/env";

const env = {} as Env;
const where = { guildId: "g", channel: "audition-review", threadName: "Ada · Diamonds" };

beforeEach(() => {
  rest.postMessage.mockClear();
  rest.postToChannelByName.mockClear();
  rest.createThreadOnMessage.mockClear();
});

describe("a card with a thread under it", () => {
  it("goes into the person's thread when they have one", async () => {
    const posted = await postCard(env, { ...where, thread: "their-thread" }, { content: "x" });
    expect(posted).toEqual({ id: "in-thread", channelId: "their-thread", threadId: "their-thread" });
    expect(rest.postToChannelByName).not.toHaveBeenCalled();
  });

  it("starts a thread on a fresh card when they don't", async () => {
    const posted = await postCard(env, where, { content: "x" });
    expect(posted).toEqual({ id: "card", channelId: "channel", threadId: "new-thread" });
    expect(rest.createThreadOnMessage).toHaveBeenCalledWith(env, "channel", "card", "Ada · Diamonds");
  });

  it("falls back to a fresh card and thread when their thread is gone", async () => {
    rest.postMessage.mockRejectedValueOnce(new Error("Unknown Channel"));
    const posted = await postCard(env, { ...where, thread: "deleted" }, { content: "x" });
    expect(posted.threadId).toBe("new-thread");
  });

  it("keeps the card when the thread can't be started", async () => {
    rest.createThreadOnMessage.mockRejectedValueOnce(new Error("Missing Permissions"));
    const posted = await postCard(env, where, { content: "x" });
    expect(posted).toEqual({ id: "card", channelId: "channel" });
  });

  it("says so when the card itself can't be posted", async () => {
    rest.postToChannelByName.mockRejectedValueOnce(new Error("Missing Access"));
    await expect(postCard(env, where, { content: "x" })).rejects.toThrow("Missing Access");
  });
});
