/** The welcome DM for new dance leaders: who gets it, once, and what it says. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { LEADER_GUIDELINES_URL, WELCOME_RUN_MAX, welcomeStatus, leaderHolders, parseWelcomed, pickNewLeaders, welcomeTagText, welcomeText } from "../src/dances/leaderWelcome";
import { LAST_KEY, ON_AT_KEY, ROLES_KEY, WELCOMED_KEY, leaderWelcomeStatus, runLeaderWelcomeTickRecorded, runLeaderWelcomeTick, switchLeaderWelcome } from "../src/dances/leaderWelcomeFlow";
import type { Env } from "../src/env";

const roles = { leader: "L", trial: "T" };

describe("who holds a leader role", () => {
  it("finds both roles, Dance Leader winning, bots left out", () => {
    const held = leaderHolders(
      [
        { user: { id: "1" }, roles: ["L"] },
        { user: { id: "2" }, roles: ["T"] },
        { user: { id: "3" }, roles: ["L", "T"] },
        { user: { id: "4", bot: true }, roles: ["L"] },
        { user: { id: "5" }, roles: ["x"] },
      ],
      roles,
    );
    expect([...held.entries()]).toEqual([
      ["1", "leader"],
      ["2", "trial"],
      ["3", "leader"],
    ]);
  });

  it("works with only one role set", () => {
    expect([...leaderHolders([{ user: { id: "1" }, roles: ["L"] }], { leader: null, trial: "T" }).keys()]).toEqual([]);
  });
});

describe("who to welcome", () => {
  it("welcomes only people not on the list, and drops whoever lost both roles", () => {
    const holders = new Map([["1", "leader" as const], ["2", "trial" as const]]);
    const { welcome, keep, dropped, held } = pickNewLeaders(holders, ["1", "9"]);
    expect(welcome).toEqual([{ id: "2", kind: "trial" }]);
    expect(dropped).toEqual(["9"]);
    expect(held).toBe(false);
    expect(keep).toEqual(["1", "2"]);
  });

  it("welcomes someone again once they've lost the role and got it back", () => {
    const off = pickNewLeaders(new Map([["6", "leader" as const]]), ["5", "6"]);
    expect(off.keep).toEqual(["6"]);
    expect(pickNewLeaders(new Map([["5", "leader" as const]]), off.keep).welcome).toEqual([{ id: "5", kind: "leader" }]);
  });

  it("doesn't welcome a Trial Leader again when they become a Dance Leader", () => {
    const r = pickNewLeaders(new Map([["2", "leader" as const]]), ["2"]);
    expect(r.welcome).toEqual([]);
    expect(r.keep).toEqual(["2"]);
  });

  it("a director testing alone (the only leader) is dropped and welcomed again", () => {
    expect(pickNewLeaders(new Map(), ["7"]).keep).toEqual([]);
  });

  it("forgets nobody when nobody at all holds a role (a bad read, not removals)", () => {
    const list = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"];
    const r = pickNewLeaders(new Map(), list);
    expect(r.held).toBe(true);
    expect(r.dropped).toEqual([]);
    expect(r.keep).toEqual([...list].sort());
    // Many real removals at once still count.
    expect(pickNewLeaders(new Map([["10", "leader" as const]]), list).dropped).toHaveLength(9);
  });

  it("sends at most a few per run; the rest wait", () => {
    const holders = new Map(Array.from({ length: WELCOME_RUN_MAX + 3 }, (_, i) => [String(100 + i), "leader" as const]));
    const first = pickNewLeaders(holders, []);
    expect(first.welcome).toHaveLength(WELCOME_RUN_MAX);
    expect(pickNewLeaders(holders, first.keep).welcome).toHaveLength(3);
  });

  it("tells a missing record from an empty one", () => {
    expect(parseWelcomed(null)).toBeNull();
    expect(parseWelcomed("")).toEqual([]);
    expect(parseWelcomed("12345, junk,67890")).toEqual(["12345", "67890"]);
  });
});

describe("the note", () => {
  it("links the guidelines and the pinned post, and names the role", () => {
    const text = welcomeText("leader", "https://discord.com/channels/g/c/m", "dance-leader-bot");
    expect(text).toContain("you're now a Dance Leader");
    expect(text).toContain(LEADER_GUIDELINES_URL);
    expect(text).toContain("pinned post in #dance-leader-bot: https://discord.com/channels/g/c/m");
    expect(text).not.toContain("supporting leader");
    // Alina's wording (Dec 23): where studio booking is explained.
    expect(text).toContain("Information on booking studios can be found here: <#1585082124724084776>");
    expect(text).not.toMatch(/\/dance/);
  });

  it("tells a Trial Leader about the supporting leader, and copes with no post link", () => {
    const text = welcomeText("trial", null, "dance-leader-bot");
    expect(text).toContain("you're now a Trial Leader");
    expect(text).toContain("supporting leader");
    expect(text).toContain("Make sure to add them in the form when starting a dance.");
    expect(text).toContain("pinned post in #dance-leader-bot.");
  });

  it("tags the person when it goes in the channel", () => {
    expect(welcomeTagText("42", "leader", null, "dance-leader-bot")).toMatch(/^<@42> /);
  });
});

/* The timer and the switch, with Discord faked. */

function fakeEnv(kv: Record<string, string>): { env: Env; store: Map<string, string> } {
  const store = new Map(Object.entries(kv));
  const env = {
    GUILD_DANCE_ID: "G",
    CH_DANCE_LEADER_BOT: "dance-leader-bot",
    GUILD_COMMUNITY_ID: "community",
    CH_DIRECTORS_CONFIRMATION: "directors",
    DISCORD_BOT_TOKEN: "x",
    KV: {
      get: async (k: string, opts?: unknown) => {
        const v = store.get(k) ?? null;
        return opts === "json" && v ? JSON.parse(v) : v;
      },
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
    },
  } as unknown as Env;
  return { env, store };
}

const base = {
  "config:features.dances": "true",
  "config:role.dance_leader": "11111",
  "config:role.trial_leader": "22222",
  "pinned:dance-start": JSON.stringify({ channelId: "C", messageId: "M" }),
};

function fakeDiscord(members: unknown[], dmOpen = true) {
  const sent: { path: string; body: any }[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (url.includes("/members?")) return new Response(JSON.stringify(members));
    if (url.endsWith("/users/@me/channels")) return dmOpen ? new Response(JSON.stringify({ id: `dm-${body.recipient_id}` })) : new Response("no", { status: 403 });
    if (url.includes("/channels/") && url.endsWith("/messages")) {
      sent.push({ path: url, body });
      return new Response(JSON.stringify({ id: "msg" }));
    }
    if (url.includes("/guilds/G/channels")) return new Response(JSON.stringify([{ id: "C", name: "dance-leader-bot", type: 0 }]));
    return new Response("{}");
  });
  return sent;
}

afterEach(() => vi.unstubAllGlobals());

describe("switching on and the 15-minute check", () => {
  const people = [
    { user: { id: "100001" }, roles: ["11111"] },
    { user: { id: "100002" }, roles: ["22222"] },
  ];

  it("does nothing while switched off", async () => {
    const { env, store } = fakeEnv(base);
    const sent = fakeDiscord(people);
    expect(await runLeaderWelcomeTick(env)).toMatchObject({ welcomed: 0, tagged: 0, failed: 0 });
    expect(sent).toEqual([]);
    expect(store.has(WELCOMED_KEY)).toBe(false);
  });

  it("switching on welcomes nobody who already has a role; the next new leader gets one DM", async () => {
    const { env, store } = fakeEnv(base);
    const sent = fakeDiscord(people);
    const r = await switchLeaderWelcome(env, true);
    expect(r.ok).toBe(true);
    expect(store.get(WELCOMED_KEY)).toBe("100001,100002");
    expect(await runLeaderWelcomeTick(env)).toMatchObject({ welcomed: 0, tagged: 0, failed: 0 });
    expect(sent).toEqual([]);

    const sent2 = fakeDiscord([...people, { user: { id: "100003" }, roles: ["22222"] }]);
    const later = Date.now() + 3 * 60_000;
    expect(await runLeaderWelcomeTick(env, later)).toMatchObject({ welcomed: 1, tagged: 0, failed: 0 });
    expect(sent2).toHaveLength(1);
    expect(sent2[0]!.path).toContain("/channels/dm-100003/messages");
    expect(sent2[0]!.body.content).toContain("Trial Leader");
    expect(sent2[0]!.body.content).toContain("https://discord.com/channels/G/C/M");
    expect(await runLeaderWelcomeTick(env, later)).toMatchObject({ welcomed: 0, tagged: 0, failed: 0 });
  });

  it("waits two minutes after switching on, so a stale list can't welcome people just noted", async () => {
    const { env } = fakeEnv({ ...base, "config:features.dance_leader_welcome": "true", [WELCOMED_KEY]: "", [ROLES_KEY]: "11111,22222", [ON_AT_KEY]: "1000000" });
    const sent = fakeDiscord(people);
    expect(await runLeaderWelcomeTick(env, 1000000 + 60_000)).toMatchObject({ welcomed: 0, tagged: 0, failed: 0 });
    expect(sent).toEqual([]);
    expect(await runLeaderWelcomeTick(env, 1000000 + 3 * 60_000)).toMatchObject({ welcomed: 2, tagged: 0, failed: 0 });
  });

  it("notes, not welcomes, a role's holders when a director points the role somewhere new", async () => {
    const { env, store } = fakeEnv({ ...base, "config:features.dance_leader_welcome": "true", [WELCOMED_KEY]: "100001", [ROLES_KEY]: "11111,99999" });
    const sent = fakeDiscord(people);
    expect((await runLeaderWelcomeTick(env)).baseline).toBe(2);
    expect(sent).toEqual([]);
    expect(store.get(WELCOMED_KEY)).toBe("100001,100002");
    expect(store.get(ROLES_KEY)).toBe("11111,22222");
  });

  it("a leader whose role is off during a run gets the DM again when it's back", async () => {
    const { env, store } = fakeEnv({ ...base, "config:features.dance_leader_welcome": "true", [WELCOMED_KEY]: "100001,100002", [ROLES_KEY]: "11111,22222" });
    fakeDiscord([people[1]]);
    expect((await runLeaderWelcomeTick(env)).dropped).toBe(1);
    expect(store.get(WELCOMED_KEY)).toBe("100002");
    const sent = fakeDiscord(people);
    expect(await runLeaderWelcomeTick(env)).toMatchObject({ welcomed: 1 });
    expect(sent[0]!.path).toContain("/channels/dm-100001/messages");
  });

  it("sends nothing when a Trial Leader is made a Dance Leader", async () => {
    const { env } = fakeEnv({ ...base, "config:features.dance_leader_welcome": "true", [WELCOMED_KEY]: "100001,100002", [ROLES_KEY]: "11111,22222" });
    const sent = fakeDiscord([people[0], { user: { id: "100002" }, roles: ["11111"] }]);
    expect(await runLeaderWelcomeTick(env)).toMatchObject({ welcomed: 0, tagged: 0, failed: 0 });
    expect(sent).toEqual([]);
  });

  it("with no record at all, notes everyone and sends nothing", async () => {
    const { env, store } = fakeEnv({ ...base, "config:features.dance_leader_welcome": "true" });
    const sent = fakeDiscord(people);
    expect((await runLeaderWelcomeTick(env)).baseline).toBe(2);
    expect(sent).toEqual([]);
    expect(store.get(WELCOMED_KEY)).toBe("100001,100002");
  });

  it("tags someone in #dance-leader-bot when their DMs are closed", async () => {
    const { env } = fakeEnv({ ...base, "config:features.dance_leader_welcome": "true", [WELCOMED_KEY]: "100001", [ROLES_KEY]: "11111,22222" });
    const sent = fakeDiscord(people, false);
    expect(await runLeaderWelcomeTick(env)).toMatchObject({ welcomed: 0, tagged: 1, failed: 0 });
    expect(sent[0]!.path).toContain("/channels/C/messages");
    expect(sent[0]!.body.content).toMatch(/^<@100002> /);
    expect(sent[0]!.body.allowed_mentions).toEqual({ parse: [], users: ["100002"] });
  });

  it("won't switch on without both roles set", async () => {
    const { env, store } = fakeEnv({ "config:features.dances": "true", "config:role.dance_leader": "11111" });
    fakeDiscord(people);
    expect((await switchLeaderWelcome(env, true)).ok).toBe(false);
    expect(store.get("config:features.dance_leader_welcome")).toBeUndefined();
  });
});

describe("seeing that it works", () => {
  const people = [
    { user: { id: "100001" }, roles: ["11111"] },
    { user: { id: "100002" }, roles: ["22222"] },
  ];

  it("switching on sends the director a preview copy", async () => {
    const { env } = fakeEnv(base);
    const sent = fakeDiscord(people);
    const r = await switchLeaderWelcome(env, true, "100009");
    expect(r.line).toContain("preview copy is in your DMs");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.path).toContain("/channels/dm-100009/messages");
    expect(sent[0]!.body.content).toMatch(/^\*Preview/);
    expect(sent[0]!.body.content).toContain(LEADER_GUIDELINES_URL);
  });

  it("keeps what the last check did, and /dance setup shows it", async () => {
    const { env, store } = fakeEnv({ ...base, "config:features.dance_leader_welcome": "true", [WELCOMED_KEY]: "100001", [ROLES_KEY]: "11111,22222" });
    fakeDiscord(people);
    const now = Date.now();
    await runLeaderWelcomeTickRecorded(env, now);
    expect(JSON.parse(store.get(LAST_KEY)!)).toEqual({ at: now, welcomed: ["100002"] });
    const status = (await leaderWelcomeStatus(env, "100001", now + 5 * 60_000))!;
    expect(status.ok).toBe(true);
    expect(status.line).toContain("Last check: 5 min ago, welcomed <@100002>.");
    expect(status.line).toContain("2 people already welcomed.");
    expect(status.line).toContain("You're one of them");
  });

  it("shows nothing in /dance setup while it's off", async () => {
    const { env } = fakeEnv(base);
    expect(await leaderWelcomeStatus(env, null)).toBeNull();
  });

  it("a failing check is kept, and posted to directors once, not every run", async () => {
    const { env, store } = fakeEnv({ ...base, "config:features.dance_leader_welcome": "true", [WELCOMED_KEY]: "100001", [ROLES_KEY]: "11111,22222", "chan:community:directors": "D" });
    const posts: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/members?")) return new Response("Missing Access", { status: 403 });
      if (url.endsWith("/messages")) posts.push(JSON.parse(String(init!.body)).content);
      if (url.includes("/channels")) return new Response(JSON.stringify([{ id: "D", name: "directors", type: 0 }]));
      return new Response(JSON.stringify({ id: "m" }));
    });
    const r = await runLeaderWelcomeTickRecorded(env);
    expect(r.error).toMatch(/403/);
    expect(JSON.parse(store.get(LAST_KEY)!).error).toMatch(/403/);
    const alerts = posts.length;
    expect(alerts).toBe(1);
    await runLeaderWelcomeTickRecorded(env);
    expect(posts.length).toBe(alerts);
    expect((await leaderWelcomeStatus(env, null))!.line).toMatch(/failed: .*403/);
  });

  it("an uneventful check is written at most hourly", async () => {
    const { env, store } = fakeEnv({ ...base, "config:features.dance_leader_welcome": "true", [WELCOMED_KEY]: "100001,100002", [ROLES_KEY]: "11111,22222" });
    fakeDiscord(people);
    const t = 10_000_000;
    await runLeaderWelcomeTickRecorded(env, t);
    await runLeaderWelcomeTickRecorded(env, t + 15 * 60_000);
    expect(JSON.parse(store.get(LAST_KEY)!).at).toBe(t);
    await runLeaderWelcomeTickRecorded(env, t + 61 * 60_000);
    expect(JSON.parse(store.get(LAST_KEY)!).at).toBe(t + 61 * 60_000);
    expect(welcomeStatus({ on: true, last: { at: t }, listed: 2, callerListed: false, now: t + 61 * 60_000 })).toContain("61 min ago, nobody new");
  });
});
