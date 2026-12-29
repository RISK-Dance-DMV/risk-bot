/**
 * The Diamonds intensive reminder (flag diamonds_intensive_reminder): on the
 * 15th of every odd month, once, a ping in #directors-bot-confirmation to book
 * the intensive two months on.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { postToChannelByName } = vi.hoisted(() => ({
  postToChannelByName: vi.fn(async (..._args: unknown[]) => ({ id: "m1", channelId: "c1" })),
}));

vi.mock("../src/discord/rest", () => ({ postToChannelByName }));

import { intensiveMonth, intensiveReminderText, runIntensiveReminder } from "../src/diamonds/intensives";
import type { Env } from "../src/env";

function envWith(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  const env = {
    GUILD_COMMUNITY_ID: "community",
    CH_DIRECTORS_CONFIRMATION: "directors-bot-confirmation",
    KV: {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string) => void store.set(key, value),
    },
  } as unknown as Env;
  return { env, store };
}

const ON = { "config:features.diamonds_intensive_reminder": "true" };
const JUDGES = {
  "config:features.director_roles": "true",
  "config:diamonds_judge_ids.from_role": "111,222",
};

function posted(): { content: string; allowed_mentions: { parse: string[]; users?: string[] } } {
  const calls = postToChannelByName.mock.calls;
  return calls[calls.length - 1]![3] as never;
}

beforeEach(() => {
  postToChannelByName.mockReset();
  postToChannelByName.mockResolvedValue({ id: "m1", channelId: "c1" });
});

describe("the intensive reminder", () => {
  it("says nothing while switched off (the default)", async () => {
    const { env } = envWith();
    expect(await runIntensiveReminder(env, new Date("2027-01-15T13:40:00Z"))).toEqual({ skipped: "flag_off" });
    expect(postToChannelByName).not.toHaveBeenCalled();
  });

  it("posts on the 15th of each odd month, naming the intensive two months on", async () => {
    for (const [day, month] of [
      ["2027-01-15T13:40:00Z", "March"],
      ["2027-03-15T13:40:00Z", "May"],
      ["2027-05-15T13:40:00Z", "July"],
      ["2027-07-15T13:40:00Z", "September"],
      ["2027-09-15T13:40:00Z", "November"],
      ["2027-11-15T13:40:00Z", "January"],
    ] as const) {
      const { env } = envWith(ON);
      const result = await runIntensiveReminder(env, new Date(day));
      expect(result.reminded).toBe(day.slice(0, 7));
      expect(posted().content).toContain(`The ${month} intensive is about 6 weeks away`);
      expect(postToChannelByName.mock.calls.at(-1)![1]).toBe("community");
      expect(postToChannelByName.mock.calls.at(-1)![2]).toBe("directors-bot-confirmation");
    }
  });

  it("stays quiet on other days, and in even months", async () => {
    for (const day of ["2027-01-14T13:40:00Z", "2027-02-15T13:40:00Z", "2027-01-23T13:40:00Z", "2026-12-28T13:40:00Z"]) {
      const { env } = envWith(ON);
      expect(await runIntensiveReminder(env, new Date(day))).toEqual({});
    }
    expect(postToChannelByName).not.toHaveBeenCalled();
  });

  it("goes out once, and still goes out late within the week", async () => {
    const { env } = envWith(ON);
    expect((await runIntensiveReminder(env, new Date("2027-01-17T13:40:00Z"))).reminded).toBe("2027-01");
    expect(await runIntensiveReminder(env, new Date("2027-01-18T13:40:00Z"))).toEqual({});
    expect(postToChannelByName).toHaveBeenCalledTimes(1);
  });

  it("pings the Diamonds Director role's holders, and nobody else", async () => {
    const { env } = envWith({ ...ON, ...JUDGES });
    await runIntensiveReminder(env, new Date("2027-01-15T13:40:00Z"));
    expect(posted().content).toContain("<@111> <@222>");
    expect(posted().allowed_mentions).toEqual({ parse: [], users: ["111", "222"] });
  });

  it("posts without a ping when the role's holders aren't known", async () => {
    const { env } = envWith(ON);
    await runIntensiveReminder(env, new Date("2027-01-15T13:40:00Z"));
    expect(posted().content).not.toContain("<@");
    expect(posted().allowed_mentions).toEqual({ parse: [], users: [] });
  });

  it("tries again tomorrow when the post fails", async () => {
    const { env, store } = envWith(ON);
    postToChannelByName.mockRejectedValueOnce(new Error("Discord down"));
    await expect(runIntensiveReminder(env, new Date("2027-01-15T13:40:00Z"))).rejects.toThrow("Discord down");
    expect(store.has("diamonds:intensive-reminder:2027-01")).toBe(false);
    expect((await runIntensiveReminder(env, new Date("2027-01-16T13:40:00Z"))).reminded).toBe("2027-01");
  });

  it("words", () => {
    expect(intensiveMonth("2027-11")).toBe("January");
    expect(intensiveReminderText("2027-01", ["1"])).toBe(
      "💎 <@1> **The March intensive is about 6 weeks away. Time to book it.**\n" +
        "Book the studio and confirm the guest teacher, then tell the Diamonds the date.",
    );
  });
});
