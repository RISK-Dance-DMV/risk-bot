/**
 * The quarterly reminder to members (flag member_reminder): a draft for the
 * directors on the 1st of January, April, July and October, posted to members
 * only when a director presses Post it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rest = vi.hoisted(() => ({
  postToChannelByName: vi.fn(async (..._a: unknown[]) => ({ id: "draft1", channelId: "dirs" })),
  postMessage: vi.fn(async (..._a: unknown[]) => ({ id: "out1" })),
  editMessage: vi.fn(async (..._a: unknown[]) => {}),
  editOriginalResponse: vi.fn(async (..._a: unknown[]) => {}),
  resolveChannelId: vi.fn(async (_env: unknown, guild: string, name: string) => {
    const known: Record<string, string> = { "700000001:diamonds-bot": "111", "community:m-and-m-chat": "222" };
    const id = known[`${guild}:${name}`];
    if (!id) throw new Error("no such channel");
    return id;
  }),
}));
vi.mock("../src/discord/rest", () => rest);

import {
  channelNames,
  DEFAULT_REMINDER_TEXT,
  linkChannels,
  mentionFor,
  parseReminderCustomId,
  reminderCustomId,
} from "../src/reminders/quarterly";
import { handleDirectorReminder, renderForMembers, routeReminderInteraction, runMemberReminder } from "../src/reminders/quarterlyFlow";
import type { Env } from "../src/env";
import type { Interaction } from "../src/discord/types";

function envWith(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  const env = {
    GUILD_COMMUNITY_ID: "community",
    GUILD_DANCE_ID: "700000001",
    CH_DIRECTORS_CONFIRMATION: "directors-bot-confirmation",
    KV: {
      get: async (key: string, type?: string) => {
        const v = store.get(key) ?? null;
        return type === "json" && v ? JSON.parse(v) : v;
      },
      put: async (key: string, value: string) => void store.set(key, value),
      delete: async (key: string) => void store.delete(key),
    },
  } as unknown as Env;
  return { env, store };
}

const ON = { "config:features.member_reminder": "true", "config:director_ids": "900000001", "config:member_reminder.channel": "members" };

function ctx() {
  const waits: Promise<unknown>[] = [];
  return { c: { waitUntil: (p: Promise<unknown>) => void waits.push(p) } as unknown as ExecutionContext, done: () => Promise.all(waits) };
}

function press(customId: string, userId = "900000001", extra: Partial<Interaction> = {}): Interaction {
  return { id: "i", type: 3, token: "t", application_id: "app", member: { user: { id: userId } }, data: { custom_id: customId }, ...extra } as unknown as Interaction;
}

/** The draft the job posted, as Discord hands it back on a button press. */
function draftMessage(): Partial<Interaction> {
  const payload = rest.postToChannelByName.mock.calls.at(-1)![3] as { content: string; components: unknown[] };
  return { channel_id: "dirs", message: { id: "draft1", content: payload.content, components: payload.components as never } };
}

beforeEach(() => {
  for (const f of Object.values(rest)) f.mockClear();
});

describe("the words", () => {
  it("Alina's draft names the three things and stays under Discord's limit with the header", () => {
    expect(DEFAULT_REMINDER_TEXT).toContain("Interested in leading a dance?");
    expect(DEFAULT_REMINDER_TEXT).toContain("at least 2 Majors/Diamonds projects");
    expect(DEFAULT_REMINDER_TEXT).toContain("Interested in becoming a Diamond?");
    expect(DEFAULT_REMINDER_TEXT).toContain("Media & Marketing (M&M)");
    expect(DEFAULT_REMINDER_TEXT.length).toBeLessThan(1800);
    // The Guidelines link goes to the doc, not the form.
    expect(DEFAULT_REMINDER_TEXT).toMatch(/\[Dance Leader Guidelines\]\(https:\/\/docs\.google\.com\/document\//);
  });

  it("finds #channel-names, but not headings, existing links, URL fragments or code", () => {
    expect(channelNames("## Hi\nIn #diamonds-bot and #m-and-m-chat, again #diamonds-bot, not <#123>")).toEqual(["diamonds-bot", "m-and-m-chat"]);
    expect(channelNames("https://x.com/#foo edit#gid=1 ?#q `#code` #1st")).toEqual([]);
  });

  it("a nudge still comes for a draft made late in the week", async () => {
    const { env } = envWith(ON);
    expect((await runMemberReminder(env, new Date("2027-04-06T13:43:00Z"))).drafted).toBe("2027-04");
    expect(await runMemberReminder(env, new Date("2027-04-09T13:43:00Z"))).toEqual({ nudged: "2027-04" });
    // But no new draft once the week is over.
    const fresh = envWith(ON);
    expect(await runMemberReminder(fresh.env, new Date("2027-04-09T13:43:00Z"))).toEqual({});
  });

  it("links the channels it found and leaves the rest as typed", () => {
    expect(linkChannels("see #diamonds-bot and #nowhere", new Map([["diamonds-bot", "111"]]))).toBe("see <#111> and #nowhere");
  });

  it("tags a role, @everyone, or nobody", () => {
    expect(mentionFor(undefined, ["dance"])).toEqual({ prefix: "", allowed: { parse: [] } });
    expect(mentionFor("dance", ["dance"])).toEqual({ prefix: "@everyone\n", allowed: { parse: ["everyone"] } });
    expect(mentionFor("555", ["dance"])).toEqual({ prefix: "<@&555>\n", allowed: { parse: [], roles: ["555"] } });
  });

  it("button ids round-trip", () => {
    expect(parseReminderCustomId(reminderCustomId("post", "2027-04"))).toEqual({ action: "post", occurrence: "2027-04" });
    expect(parseReminderCustomId("pin|edit|x")).toBeNull();
  });

  it("members get the channels as links, across both servers", async () => {
    const { env } = envWith();
    const { content, allowed } = await renderForMembers(env, DEFAULT_REMINDER_TEXT);
    expect(content).toContain("<#111>");
    expect(content).toContain("<#222>");
    expect(allowed).toEqual({ parse: [] });
  });
});

describe("the morning job", () => {
  it("does nothing while switched off (the default)", async () => {
    const { env } = envWith();
    expect(await runMemberReminder(env, new Date("2027-01-01T13:43:00Z"))).toEqual({ skipped: "flag_off" });
    expect(rest.postToChannelByName).not.toHaveBeenCalled();
  });

  it("drafts on the 1st of January, April, July and October, for directors only", async () => {
    for (const day of ["2027-01-01", "2027-04-01", "2027-07-01", "2027-10-01"]) {
      const { env } = envWith(ON);
      expect((await runMemberReminder(env, new Date(`${day}T13:43:00Z`))).drafted).toBe(day.slice(0, 7));
      const [, guild, channel, payload] = rest.postToChannelByName.mock.calls.at(-1)! as [unknown, string, string, { content: string; components: unknown[] }];
      expect([guild, channel]).toEqual(["community", "directors-bot-confirmation"]);
      expect(payload.content).toContain("press **Post it** to post it in <#members>");
      expect(JSON.stringify(payload.components)).toContain("qrem|post|");
    }
    // Nothing went to members.
    expect(rest.postMessage).not.toHaveBeenCalled();
  });

  it("stays quiet in other months and on other days", async () => {
    for (const day of ["2027-02-01", "2027-03-01", "2026-12-31", "2027-04-09"]) {
      const { env } = envWith(ON);
      expect(await runMemberReminder(env, new Date(`${day}T13:43:00Z`))).toEqual({});
    }
    expect(rest.postToChannelByName).not.toHaveBeenCalled();
  });

  it("drafts once, nudges once 3 days on, and never posts to members by itself", async () => {
    const { env } = envWith(ON);
    await runMemberReminder(env, new Date("2027-04-01T13:43:00Z"));
    expect(await runMemberReminder(env, new Date("2027-04-02T13:43:00Z"))).toEqual({});
    expect(await runMemberReminder(env, new Date("2027-04-04T13:43:00Z"))).toEqual({ nudged: "2027-04" });
    expect(await runMemberReminder(env, new Date("2027-04-05T13:43:00Z"))).toEqual({});
    expect(rest.postToChannelByName).toHaveBeenCalledTimes(1);
    expect(rest.postMessage).toHaveBeenCalledTimes(1);
    expect(rest.postMessage.mock.calls[0]![1]).toBe("dirs");
  });

  it("no nudge once a director posted it", async () => {
    const { env, store } = envWith(ON);
    await runMemberReminder(env, new Date("2027-04-01T13:43:00Z"));
    const rec = JSON.parse(store.get("reminder:quarterly:2027-04")!);
    store.set("reminder:quarterly:2027-04", JSON.stringify({ ...rec, postedAt: "2027-04-01T15:00:00Z", postedBy: "900000001" }));
    expect(await runMemberReminder(env, new Date("2027-04-04T13:43:00Z"))).toEqual({});
  });
});

describe("Post it and Edit the words", () => {
  it("only directors can press them", async () => {
    const { env } = envWith(ON);
    const { c } = ctx();
    const res = await routeReminderInteraction(env, press(reminderCustomId("post", "2027-04"), "someone"), c)!;
    expect(JSON.stringify(await res.json())).toContain("Only directors");
    expect(rest.postMessage).not.toHaveBeenCalled();
  });

  it("Post it posts to members once, and the draft loses its buttons", async () => {
    const { env, store } = envWith(ON);
    await runMemberReminder(env, new Date("2027-04-01T13:43:00Z"));
    const { c, done } = ctx();
    await routeReminderInteraction(env, press(reminderCustomId("post", "2027-04"), "900000001", draftMessage()), c)!;
    await done();
    expect(rest.postMessage).toHaveBeenCalledTimes(1);
    const [, channel, payload] = rest.postMessage.mock.calls[0]! as [unknown, string, { content: string }];
    expect(channel).toBe("members");
    expect(payload.content).toContain("Looking for more ways to grow in RISK?");
    expect(JSON.parse(store.get("reminder:quarterly:2027-04")!).postedBy).toBe("900000001");
    const last = rest.editMessage.mock.calls.at(-1)! as [unknown, string, string, { content: string; components: unknown[] }];
    expect(last[3].components).toEqual([]);
    expect(last[3].content).toContain("Posted in <#members> by <@900000001>");

    const again = ctx();
    const res = await routeReminderInteraction(env, press(reminderCustomId("post", "2027-04")), again.c)!;
    await again.done();
    expect(JSON.stringify(await res.json())).toContain("Already posted");
    expect(rest.postMessage).toHaveBeenCalledTimes(1);
  });

  it("Post it with no channel set says so and posts nothing", async () => {
    const { env } = envWith({ "config:features.member_reminder": "true", "config:director_ids": "900000001" });
    const { c } = ctx();
    const res = await routeReminderInteraction(env, press(reminderCustomId("post", "2027-04")), c)!;
    expect(JSON.stringify(await res.json())).toContain("No channel is set");
    expect(rest.postMessage).not.toHaveBeenCalled();
  });

  it("Edit the words opens the form with the current words; saving keeps them and updates the draft", async () => {
    const { env, store } = envWith(ON);
    await runMemberReminder(env, new Date("2027-04-01T13:43:00Z"));
    const { c } = ctx();
    const modal = (await (await routeReminderInteraction(env, press(reminderCustomId("edit", "2027-04"), "900000001", draftMessage()), c)!).json()) as { type: number; data: unknown };
    expect(modal.type).toBe(9);
    expect(JSON.stringify(modal.data)).toContain("Looking for more ways");

    const submit = press(reminderCustomId("save", "2027-04"), "900000001", {
      type: 5,
      ...draftMessage(),
      data: { custom_id: reminderCustomId("save", "2027-04"), components: [{ component: { custom_id: "text", value: "New words in #diamonds-bot" } }] },
    } as never);
    const saved = (await (await routeReminderInteraction(env, submit, c)!).json()) as { type: number; data: { content: string; components: unknown[] } };
    // The draft is redrawn in the same answer.
    expect(saved.type).toBe(7);
    expect(saved.data.content).toContain("New words in #diamonds-bot");
    expect(saved.data.components).toHaveLength(1);
    expect(store.get("config:member_reminder.text")).toBe("New words in #diamonds-bot");
    expect(rest.postMessage).not.toHaveBeenCalled();
  });

  it("Post it sends the words the director read on the draft, even if KV says otherwise", async () => {
    const { env, store } = envWith(ON);
    await runMemberReminder(env, new Date("2027-04-01T13:43:00Z"));
    const read = draftMessage();
    store.set("config:member_reminder.text", "Someone else's newer words");
    const { c, done } = ctx();
    await routeReminderInteraction(env, press(reminderCustomId("post", "2027-04"), "900000001", read), c)!;
    await done();
    const [, , payload] = rest.postMessage.mock.calls[0]! as [unknown, string, { content: string }];
    expect(payload.content).toContain("Looking for more ways to grow in RISK?");
    expect(payload.content).not.toContain("newer words");
  });

  it("the draft says who will be tagged", async () => {
    const { env } = envWith({ ...ON, "config:member_reminder.role": "700000001" });
    await runMemberReminder(env, new Date("2027-04-01T13:43:00Z"));
    expect(draftMessage().message!.content).toContain("tagging @everyone");
  });

  it("saving after someone posted keeps the words for next time and puts no buttons back", async () => {
    const { env, store } = envWith(ON);
    const { c } = ctx();
    const submit = press(reminderCustomId("save", "2027-04"), "900000001", {
      type: 5,
      channel_id: "dirs",
      message: { id: "draft1", content: "✅ **Posted**\n───\nold", components: [] },
      data: { custom_id: reminderCustomId("save", "2027-04"), components: [{ component: { custom_id: "text", value: "Later words" } }] },
    } as never);
    const res = (await (await routeReminderInteraction(env, submit, c)!).json()) as { type: number; data: { content: string } };
    expect(res.type).toBe(4);
    expect(res.data.content).toContain("already posted");
    expect(store.get("config:member_reminder.text")).toBe("Later words");
  });

  it("Post it does nothing while switched off", async () => {
    const { env } = envWith({ ...ON, "config:features.member_reminder": "false" });
    const { c } = ctx();
    const res = await routeReminderInteraction(env, press(reminderCustomId("post", "2027-04")), c)!;
    expect(JSON.stringify(await res.json())).toContain("switched off");
    expect(rest.postMessage).not.toHaveBeenCalled();
  });

  it("an early post counts for the quarter it's close to: no January draft or nudge after a Dec 30 post", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-30T20:00:00Z"));
    try {
      const { env, store } = envWith(ON);
      const { c, done } = ctx();
      await handleDirectorReminder(env, press("", "900000001"), c, [{ name: "draft_now", value: true }]);
      await done();
      const occurrence = [...store.keys()].find((k) => k.startsWith("reminder:quarterly:now-"))!.split(":")[2]!;
      const post = ctx();
      await routeReminderInteraction(env, press(reminderCustomId("post", occurrence), "900000001", draftMessage()), post.c)!;
      await post.done();
      expect(JSON.parse(store.get("reminder:quarterly:2027-01")!).postedBy).toBe("900000001");
      rest.postToChannelByName.mockClear();
      rest.postMessage.mockClear();
      expect(await runMemberReminder(env, new Date("2027-01-01T13:43:00Z"))).toEqual({});
      expect(await runMemberReminder(env, new Date("2027-01-04T13:43:00Z"))).toEqual({});
      expect(rest.postToChannelByName).not.toHaveBeenCalled();
      expect(rest.postMessage).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("/director reminder", () => {
  it("switches on, sets the channel and tag, and can draft now", async () => {
    const { env, store } = envWith({ "config:director_ids": "900000001" });
    const { c, done } = ctx();
    await handleDirectorReminder(env, press("", "900000001"), c, [
      { name: "switched_on", value: true },
      { name: "channel", value: "98765" },
      { name: "mention_role", value: "700000001" },
      { name: "draft_now", value: true },
    ]);
    await done();
    expect(store.get("config:features.member_reminder")).toBe("true");
    expect(store.get("config:member_reminder.channel")).toBe("98765");
    expect(store.get("config:member_reminder.role")).toBe("700000001");
    expect(rest.postToChannelByName).toHaveBeenCalledTimes(1);
    const reply = (rest.editOriginalResponse.mock.calls.at(-1)![3] as { content: string }).content;
    expect(reply).toContain("**Tags:** @everyone");
    expect(reply).toContain("<#98765>");
  });

  it("refuses non-directors", async () => {
    const { env } = envWith({ "config:director_ids": "900000001" });
    const { c } = ctx();
    const res = await handleDirectorReminder(env, press("", "x"), c, [{ name: "switched_on", value: true }]);
    expect(JSON.stringify(await res.json())).toContain("for directors");
  });
});
