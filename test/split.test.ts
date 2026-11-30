import { afterEach, describe, expect, it, vi } from "vitest";
import { sendDirectMessage } from "../src/discord/rest";
import { MESSAGE_LIMIT, splitContent, splitPayload } from "../src/discord/split";
import type { Env } from "../src/env";

/** Two directors' notes, long enough together to blow the limit. */
const paragraph = (label: string) =>
  `**${label}:** ` + "Details are what make this one sharp. ".repeat(20).trim();
const longFeedback = [
  paragraph("Strengths"),
  paragraph("What to work on"),
  paragraph("Rude"),
  paragraph("GGWB"),
  paragraph("90s Love"),
  paragraph("Nxde"),
].join("\n\n");

describe("splitContent", () => {
  it("leaves text that fits alone", () => {
    expect(splitContent("hello")).toEqual(["hello"]);
    expect(splitContent("")).toEqual([""]);
    expect(splitContent("x".repeat(MESSAGE_LIMIT))).toHaveLength(1);
  });

  it("keeps every part under the limit and loses no words", () => {
    expect(longFeedback.length).toBeGreaterThan(MESSAGE_LIMIT * 2);
    const parts = splitContent(longFeedback);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(MESSAGE_LIMIT);
    const words = (s: string) => s.split(/\s+/).filter(Boolean);
    expect(words(parts.join(" "))).toEqual(words(longFeedback));
  });

  it("cuts at a blank line when there is one", () => {
    const parts = splitContent(longFeedback);
    for (const part of parts.slice(1)) expect(part.startsWith("**")).toBe(true);
  });

  it("falls back to a line, a space, then a hard cut", () => {
    expect(splitContent("aaaa\nbbbb", 6)).toEqual(["aaaa", "bbbb"]);
    expect(splitContent("aaaa bbbb", 6)).toEqual(["aaaa", "bbbb"]);
    expect(splitContent("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
  });
});

describe("splitPayload", () => {
  it("returns a short payload untouched", () => {
    const payload = { content: "hi", components: [{ type: 1 }] };
    expect(splitPayload(payload)).toEqual([payload]);
  });

  it("puts buttons only under the last part", () => {
    const components = [{ type: 1, components: [] }];
    const parts = splitPayload({
      content: longFeedback,
      components,
      allowed_mentions: { parse: [] },
    });
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts.slice(0, -1)) {
      expect(part.components).toBeUndefined();
      expect(part.allowed_mentions).toEqual({ parse: [] });
    }
    expect(parts.at(-1)?.components).toBe(components);
  });
});

describe("sendDirectMessage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends long content as several messages, in order", async () => {
    const posted: { content?: string; components?: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.endsWith("/users/@me/channels")) {
          return new Response(JSON.stringify({ id: "dm-channel" }));
        }
        const body = JSON.parse(String(init.body));
        if (String(body.content ?? "").length > MESSAGE_LIMIT) {
          return new Response('{"code":50035}', { status: 400 });
        }
        posted.push(body);
        return new Response(JSON.stringify({ id: String(posted.length) }));
      }),
    );

    const components = [{ type: 1, components: [] }];
    const ok = await sendDirectMessage({ DISCORD_BOT_TOKEN: "t" } as Env, "123", {
      content: longFeedback,
      components,
    });

    expect(ok).toBe(true);
    expect(posted.length).toBeGreaterThan(1);
    expect(posted.map((p) => p.content).join("\n\n")).toBe(longFeedback);
    expect(posted.at(-1)?.components).toEqual(components);
    expect(posted[0]?.components).toBeUndefined();
  });
});
