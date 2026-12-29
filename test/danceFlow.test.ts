/**
 * Dance leader tools, step 1, end to end through the handlers: /dance setup,
 * /dance new → Post, then dancers signing up and paying and directors
 * confirming, in a random order, with nothing lost.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rest = vi.hoisted(() => {
  let n = 0;
  const posts: { channel: string; payload: { content?: string; components?: unknown[] } }[] = [];
  const edits = new Map<string, { content?: string }>();
  return {
    posts,
    edits,
    originals: [] as { content?: string; components?: unknown[] }[],
    threadMembers: [] as string[],
    pins: [] as string[],
    files: [] as string[],
    resolveChannelId: vi.fn(async (_e: unknown, _g: string, name: string) => `ch-${name}`),
    postToChannelByName: vi.fn(async (_e: unknown, _g: string, name: string, payload: { content?: string }) => {
      posts.push({ channel: name, payload });
      return { id: `m${++n}`, channelId: `ch-${name}` };
    }),
    postMessage: vi.fn(async (_e: unknown, channel: string, payload: { content?: string }) => {
      const id = `m${++n}`;
      posts.push({ channel, payload, id } as never);
      return { id };
    }),
    postMessageWithFileFrom: vi.fn(async (_e: unknown, channel: string, payload: { content?: string }, file: { url: string }) => {
      posts.push({ channel, payload });
      rest.files.push(file.url);
      return { id: `m${++n}` };
    }),
    listGuildMembers: vi.fn(async () => [
      { user: { id: "200", username: "mimi.x" }, nick: "𝓜𝓲𝓶𝓲 🌸" },
      { user: { id: "201", username: "aneesa" }, nick: "Seto Kaiba" },
    ]),
    renamed: [] as string[],
    renameChannel: vi.fn(async (_e: unknown, id: string, name: string) => void rest.renamed.push(`${id}:${name}`)),
    editMessage: vi.fn(async (_e: unknown, channel: string, id: string, payload: { content?: string }) => {
      edits.set(`${channel}/${id}`, payload);
    }),
    createPrivateThread: vi.fn(async () => "leader-thread"),
    createThreadOnMessage: vi.fn(async () => "signup-thread"),
    addThreadMember: vi.fn(async (_e: unknown, _t: string, id: string) => void rest.threadMembers.push(id)),
    removedMembers: [] as string[],
    removeThreadMember: vi.fn(async (_e: unknown, _t: string, id: string) => void rest.removedMembers.push(id)),
    pinMessage: vi.fn(async (_e: unknown, _c: string, id: string) => void rest.pins.push(id)),
    /** Pinned button posts: messages someone deleted, and the ones the bot took down. */
    gone: new Set<string>(),
    deleted: [] as string[],
    getMessage: vi.fn(async (_e: unknown, _c: string, id: string) => {
      if (rest.gone.has(id)) throw new rest.DiscordError(404, "Unknown Message");
      return { id };
    }),
    deleteMessage: vi.fn(async (_e: unknown, _c: string, id: string) => void rest.deleted.push(id)),
    /** What the channel's pins show: every pinned post not deleted. */
    listPins: vi.fn(async () =>
      (rest.posts as { id?: string; payload: { components?: unknown[] } }[])
        .map((p) => ({ id: p.id ?? "", components: p.payload.components }))
        .filter((m) => rest.pins.includes(m.id) && !rest.gone.has(m.id) && !rest.deleted.includes(m.id)),
    ),
    reactors: vi.fn(async (_e: unknown, _c: string, _m: string, emoji: string) => (emoji === "🔥" ? ["301", "302"] : ["302", "303"])),
    listGuildChannels: vi.fn(async (_e: unknown, guild: string) => guild === "community" ? [{ id: "9", name: "💰member-deposits", type: 0 }] : [
      { id: "1", name: "🤖dance-leader-bot", type: 0 },
      { id: "3", name: "test・dance・coordination", type: 0 },
      { id: "4", name: "✅ Confirming・Dances", type: 4 },
      { id: "5", name: "🔒 Confirmed・Dances", type: 4 },
      { id: "8", name: "🏁 Finished・Dances", type: 4 },
      { id: "6", name: "💃 Active・Dances", type: 4 },
      { id: "7", name: "📣 Promoting・Dances", type: 4 },
      { id: "15", name: "🎤perf-opportunities", type: 15 },
      // Step 7: dance channels, in whichever category a test put them.
      ...[...rest.parents].map(([id, parent]) => ({ id, name: id, type: 0, parent_id: parent })),
    ]),
    /** Step 8: DMs, by user. */
    dms: [] as { user: string; payload: { content?: string; components?: unknown[] } }[],
    closedDms: new Set<string>(),
    sendDirectMessage: vi.fn(async (_e: unknown, user: string, payload: { content?: string }) => {
      if (rest.closedDms.has(user)) return false;
      rest.dms.push({ user, payload });
      return true;
    }),
    /** Step 7: channel id → category id, as the server shows it. */
    parents: new Map<string, string>(),
    deletedRoles: [] as string[],
    deleteRole: vi.fn(async (_e: unknown, _g: string, role: string) => void rest.deletedRoles.push(role)),
    editOriginalResponse: vi.fn(async (_e: unknown, _a: string, _t: string, payload: { content?: string }) => {
      rest.originals.push(payload);
    }),
    followUp: vi.fn(async (_e: unknown, _a: string, _t: string, payload: { content?: string }) => {
      rest.originals.push(payload);
    }),
    memberName: vi.fn(async (_e: unknown, _g: string, id: string) => `Member ${id}`),
    reactionUsers: vi.fn(async (_e: unknown, _c: string, _m: string, emoji: string) =>
      emoji === "🔥"
        ? [{ id: "301", name: "Reacted One", bot: false }, { id: "999", name: "Some Bot", bot: true }]
        : [{ id: "200", name: "Dancer", bot: false }],
    ),
    created: [] as { name: string; parent: string }[],
    roles: [] as string[],
    roleOps: [] as string[],
    moves: [] as string[],
    createRole: vi.fn(async (_e: unknown, _g: string, name: string) => {
      rest.roles.push(name);
      return `role-${rest.roles.length}`;
    }),
    /** Who holds each role, as the server would show it. */
    holders: new Map<string, Set<string>>(),
    addRole: vi.fn(async (_e: unknown, _g: string, user: string, role: string) => {
      rest.roleOps.push(`+${user}`);
      rest.holders.set(role, new Set([...(rest.holders.get(role) ?? []), user]));
    }),
    removeRole: vi.fn(async (_e: unknown, _g: string, user: string, role: string) => {
      rest.roleOps.push(`-${user}`);
      rest.holders.get(role)?.delete(user);
    }),
    /** Diamonds sets: the #perf-opportunities posts the bot can see, and what it did to them. */
    channels: new Map<string, { id: string; name: string; type: number; guild_id?: string; thread_metadata?: { archived?: boolean; locked?: boolean } }>(),
    unarchived: [] as string[],
    forumPosts: [] as { forum: string; name: string; payload: { content?: string } }[],
    getChannel: vi.fn(async (_e: unknown, id: string) => {
      const c = rest.channels.get(id);
      if (!c) throw Object.assign(new Error("Unknown Channel"), { status: 404 });
      return c;
    }),
    unarchiveThread: vi.fn(async (_e: unknown, id: string) => void rest.unarchived.push(id)),
    createForumPost: vi.fn(async (_e: unknown, forum: string, name: string, payload: { content?: string }) => {
      rest.forumPosts.push({ forum, name, payload });
      return { id: `post-${rest.forumPosts.length}` };
    }),
    DiscordError: class extends Error {
      constructor(public status: number, body: string) {
        super(body);
      }
    },
    moveChannel: vi.fn(async (_e: unknown, channel: string, parent: string) => {
      rest.moves.push(`${channel}>${parent}`);
      if (rest.parents.has(channel)) rest.parents.set(channel, parent);
    }),
    createTextChannel: vi.fn(async (_e: unknown, _g: string, name: string, parent: string) => {
      rest.created.push({ name, parent });
      return { id: `new-${name}`, name };
    }),
  };
});
vi.mock("../src/discord/rest", () => rest);

/** Step 4: the booking sheet and the calendar, through Apps Script. */
const apps = vi.hoisted(() => ({
  tabs: [] as { tab: string; rows: string[][] }[],
  syncs: [] as { calendarName: string; from: string; until: string; events: { key: string; title: string; startsAt: string; colorId: string }[] }[],
  readBookings: vi.fn(async () => ({ tabs: apps.tabs })),
  syncDanceCalendar: vi.fn(async (_e: unknown, params: never) => {
    apps.syncs.push(params);
    return { created: 1, updated: 0, deleted: 0, more: false };
  }),
  /** Step 5: when2dance, tab → "M/D" → column and coloured rows. */
  w2d: new Map<string, Record<string, { c: number; r: string }>>(),
  w2dReads: [] as { dates: string[]; tabs?: string[] }[],
  owners: new Map<string, string>(),
  createWhen2danceTab: vi.fn(async (_e: unknown, params: { names: string[]; userId: string }) => {
    const mine = [...apps.owners].find(([, u]) => u === params.userId)?.[0];
    if (mine) return { tab: mine, gid: 77, made: false, names: [...apps.w2d.keys()] };
    const name = params.names.find((n) => ![...apps.w2d.keys()].some((t) => t.toLowerCase() === n.toLowerCase()));
    if (!name) return { tab: null, gid: 0, made: false, names: [...apps.w2d.keys()] };
    apps.w2d.set(name, {});
    apps.owners.set(name, params.userId);
    return { tab: name, gid: 77, made: true, names: [...apps.w2d.keys()] };
  }),
  /** Step 6: the Venmo emails Gmail hands over. */
  venmo: [] as { id: string; date: string; subject: string; body: string }[],
  readVenmo: vi.fn(async () => ({ emails: apps.venmo })),
  readWhen2dance: vi.fn(async (_e: unknown, params: { dates: string[]; tabs?: string[] }) => {
    apps.w2dReads.push(params);
    const names = [...apps.w2d.keys()];
    const tabs = names
      .filter((t) => !params.tabs || params.tabs.includes(t))
      .map((t) => ({
        tab: t,
        days: Object.fromEntries(Object.entries(apps.w2d.get(t)!).filter(([d]) => params.dates.includes(d))),
      }));
    return { names, tabs, more: false };
  }),
}));
vi.mock("../src/appsScript", () => apps);

import { handleDanceAutocomplete, handleDanceCommand, routeDanceInteraction } from "../src/dances/danceHandlers";
import { routeStartInteraction } from "../src/dances/startFormFlow";
import { startCustomId } from "../src/dances/startForm";
import { keepPinnedPosts, routePinnedInteraction } from "../src/pinnedPosts";
import { danceCustomId, panelPayload, ZELLE_UPLOAD_ID } from "../src/dances/dance";
import { getCast, getDance, getLineup, getSignup, listSignups, refreshDance } from "../src/dances/danceFlow";
import { danceCounts, loadPastDances } from "../src/dances/lineupFlow";
import { runDancesDaily } from "../src/dances/lineupFlow";
import { bookingsMorning, runBookingsTick } from "../src/dances/bookingsFlow";
import { runWhen2danceTick } from "../src/dances/when2danceFlow";
import { routeVenmoInteraction, runVenmoTick } from "../src/dances/venmoFlow";
import { finishDiagnosis, runFinishTick } from "../src/dances/finishFlow";
import { getCredit, moneyMorning } from "../src/dances/moneyFlow";
import type { Env } from "../src/env";
import type { Interaction } from "../src/discord/types";

const DIRECTOR = "111";
const LEADER = "100";
const ROLE_LEADER = "900000001";
const AD = "120000001";

function makeEnv() {
  const store = new Map<string, string>([
    ["config:features.dances", "true"],
    ["config:director_ids", DIRECTOR],
  ]);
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
    GUILD_COMMUNITY_ID: "community",
    GUILD_COMMUNITY_NAME: "RISK Community",
    CH_DANCE_LEADER_BOT: "dance-leader-bot",
    CH_MEMBER_DEPOSITS: "member-deposits",
    CH_DANCE_COORDINATION: "dance-coordination",
    CH_DANCE_COORDINATION_TEST: "test-dance-coordination",
  };
  return env as unknown as Env & { store: Map<string, string> };
}

/** Runs waitUntil work before returning, so tests read settled state. */
function makeCtx() {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext,
    settle: async () => {
      while (pending.length) await pending.shift();
    },
  };
}

const member = (id: string, roles: string[] = []) => ({ user: { id, username: `u${id}` }, roles });

function command(sub: string, options: { name: string; type: number; value: unknown }[], who = member(LEADER, [ROLE_LEADER]), channel = "ch-dance-leader-bot"): Interaction {
  return {
    id: "i",
    type: 2,
    token: "t",
    application_id: "a",
    channel_id: channel,
    member: who,
    data: { name: "dance", options: [{ name: sub, type: 1, options: options as never }] },
  } as Interaction;
}

function press(customId: string, who: ReturnType<typeof member>, extra: Partial<Interaction["data"]> = {}): Interaction {
  return { id: "i", type: 3, token: "t", application_id: "a", member: who, data: { custom_id: customId, ...extra } } as Interaction;
}

async function body(res: Response) {
  return (await res.json()) as { type: number; data?: { content?: string; components?: unknown[] } };
}

const NEW = [
  { name: "name", type: 3, value: "Genie" },
  { name: "dump_link", type: 3, value: "https://discord.com/channels/1/2/3" },
  { name: "deadline", type: 3, value: "2099-01-09" },
  { name: "starts", type: 3, value: "2099-01-10" },
  { name: "ends", type: 3, value: "2099-02-22" },
  { name: "deposit", type: 4, value: 25 },
  { name: "paying_dancers", type: 4, value: 8 },
];

async function setUp(env: Env, test = true) {
  const { ctx, settle } = makeCtx();
  await handleDanceCommand(
    env,
    command(
      "setup",
      [
        { name: "test_mode", type: 5, value: test },
        { name: "dance_leader_role", type: 8, value: ROLE_LEADER },
        { name: "artistic_director", type: 6, value: AD },
        { name: "when2dance_link", type: 3, value: "https://docs.google.com/w2d" },
      ],
      member(DIRECTOR),
      "anywhere",
    ),
    ctx,
  );
  await settle();
}

async function startDance(env: Env, options: { name: string; type: number; value: unknown }[] = NEW): Promise<string> {
  const { ctx, settle } = makeCtx();
  const preview = await body(await handleDanceCommand(env, command("new", options), ctx));
  expect(preview.data?.content).toContain("Here is a preview of what will be posted");
  const postId = JSON.stringify(preview.data?.components).match(/dance\|post\|([a-z0-9-]+)/)![1]!;
  const res = await body((await routeDanceInteraction(env, press(danceCustomId("post", postId), member(LEADER, [ROLE_LEADER])), ctx))!);
  expect(res.data?.content).toBe("Posting…");
  await settle();
  return postId;
}

beforeEach(() => {
  rest.posts.length = 0;
  rest.edits.clear();
  rest.originals.length = 0;
  rest.threadMembers.length = 0;
  rest.removedMembers.length = 0;
  rest.renamed.length = 0;
  rest.pins.length = 0;
  rest.gone.clear();
  rest.deleted.length = 0;
  rest.files.length = 0;
  rest.created.length = 0;
  rest.roles.length = 0;
  rest.roleOps.length = 0;
  rest.moves.length = 0;
  rest.parents.clear();
  rest.deletedRoles.length = 0;
  rest.dms.length = 0;
  rest.closedDms.clear();
  rest.holders.clear();
  rest.channels.clear();
  rest.unarchived.length = 0;
  rest.forumPosts.length = 0;
  apps.tabs = [];
  apps.syncs.length = 0;
  apps.w2d.clear();
  apps.w2dReads.length = 0;
  apps.owners.clear();
});

describe("/dance setup", () => {
  it("is for directors, and reports what it found", async () => {
    const env = makeEnv();
    const { ctx } = makeCtx();
    const refused = await body(await handleDanceCommand(env, command("setup", [], member(LEADER, [ROLE_LEADER])), ctx));
    expect(refused.data?.content).toContain("for directors");

    await setUp(env);
    const report = rest.originals.at(-1)!.content!;
    expect(report).toContain("🧪 Test mode is on");
    expect(report).toContain("✅ #dance-leader-bot found (#🤖dance-leader-bot).");
    expect(report).toContain("✅ #member-deposits found in RISK Community (#💰member-deposits).");
    expect(report).toContain("✅ #test-dance-coordination found (#test・dance・coordination).");
    expect(report).toContain("✅ All five dance categories found.");
    expect(report).not.toMatch(/not found: Confirming/);
    expect(env.store.get("config:role.dance_leader")).toBe(ROLE_LEADER);
  });
});

describe("/dance setup switched_on", () => {
  it("lets a director turn the tools on and off from Discord", async () => {
    const env = makeEnv();
    env.store.delete("config:features.dances");
    const { ctx, settle } = makeCtx();
    await handleDanceCommand(env, command("setup", [{ name: "switched_on", type: 5, value: true }], member(DIRECTOR), "x"), ctx);
    await settle();
    expect(env.store.get("config:features.dances")).toBe("true");
    expect(rest.originals.at(-1)!.content).toContain("✅ Dance tools are switched on");
    await handleDanceCommand(env, command("setup", [{ name: "switched_on", type: 5, value: false }], member(DIRECTOR), "x"), ctx);
    await settle();
    expect(env.store.get("config:features.dances")).toBe("false");
    const refused = await body(await handleDanceCommand(env, command("setup", [{ name: "switched_on", type: 5, value: true }], member(LEADER)), ctx));
    expect(refused.data?.content).toContain("for directors");
  });
});

describe("/dance new deposit suggestions", () => {
  it("answer with the estimate for the paying dancers typed so far", async () => {
    const res = await body(
      await handleDanceAutocomplete({
        id: "i",
        type: 4,
        token: "t",
        application_id: "a",
        data: {
          name: "dance",
          options: [
            {
              name: "new",
              type: 1,
              options: [
                { name: "paying_dancers", type: 4, value: 6 },
                { name: "deposit", type: 4, value: "15", focused: true },
              ],
            },
          ],
        },
      } as Interaction),
    );
    expect(res.type).toBe(8);
    expect((res.data as { choices: { name: string }[] }).choices[0]!.name).toBe(
      "$15 each · $90 total for 6 dancers · about 1 studio practice",
    );
  });
});

describe("/dance new", () => {
  it("takes today as the deadline in the evening, by the group's own day", async () => {
    const env = makeEnv();
    await setUp(env);
    const { ctx } = makeCtx();
    // 9 PM on Jan 9 in New York is already Jan 10 in UTC.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-01-10T02:00:00Z"));
    try {
      const opts = NEW.map((o) => (o.name === "deadline" ? { ...o, value: "2027-01-09" } : o.name === "starts" ? { ...o, value: "2027-01-10" } : o.name === "ends" ? { ...o, value: "2027-02-22" } : o));
      const res = await body(await handleDanceCommand(env, command("new", opts), ctx));
      expect(res.data?.content).toContain("Here is a preview of what will be posted");
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses while switched off, outside the channel, and for non-leaders", async () => {
    const env = makeEnv();
    await setUp(env);
    const { ctx } = makeCtx();
    expect((await body(await handleDanceCommand(env, command("new", NEW, member("5")), ctx))).data?.content).toContain("Dance Leaders");
    expect((await body(await handleDanceCommand(env, command("new", NEW, member(LEADER, [ROLE_LEADER]), "elsewhere"), ctx))).data?.content).toContain("Use this in");
    env.store.set("config:features.dances", "false");
    expect((await body(await handleDanceCommand(env, command("new", NEW), ctx))).data?.content).toContain("switched off");
  });

  it("with leader_threads on, every director is added to a real dance's leader thread, quietly; a test dance leaves them out", async () => {
    const env = makeEnv();
    await setUp(env, false);
    env.store.set("config:director_ids", `${DIRECTOR},112`);
    env.store.set("config:features.dance_thread_directors", "true");
    const id = await startDance(env);
    expect(rest.threadMembers.sort()).toEqual([LEADER, DIRECTOR, "112", AD].sort());
    // The welcome tags the leader and the AD, not the directors.
    const d = (await getDance(env, id))!;
    const welcome = rest.posts.find((p) => p.channel === d.threadId && p.payload.content?.includes("private thread (DMs are fine too) for"))!;
    expect(welcome.payload.content).not.toContain("<@112>");

    rest.threadMembers.length = 0;
    const testEnv = makeEnv();
    await setUp(testEnv, true);
    testEnv.store.set("config:features.dance_thread_directors", "true");
    await startDance(testEnv);
    expect(rest.threadMembers).toEqual([LEADER]);
  });

  it("posts nothing until Post, then the card, the private thread with a pinned panel, and the sign-ups", async () => {
    const env = makeEnv();
    await setUp(env);
    const { ctx } = makeCtx();
    await handleDanceCommand(env, command("new", NEW), ctx);
    expect(rest.posts).toHaveLength(0);

    const id = await startDance(env);
    const dance = (await getDance(env, id))!;
    expect(dance.name).toBe("test-Genie");
    expect(dance.stage).toBe("signups");
    // A test dance leaves the AD out of the thread.
    expect(rest.threadMembers).toEqual([LEADER]);
    expect(rest.pins).toEqual([dance.panel!.messageId]);
    const signup = rest.posts.find((p) => p.channel === "test-dance-coordination")!;
    expect(signup.payload.content).toContain("## test-Genie 🧪 (test dance)\nSign-ups are open");
    // A test dance lists who reacted without pinging them.
    const tag = rest.posts.find((p) => p.channel === "signup-thread")!;
    expect(tag.payload.content).toContain("<@301> <@302> <@303>");
    expect((tag.payload as { allowed_mentions?: unknown }).allowed_mentions).toEqual({ parse: [] });
    expect(rest.originals.at(-1)!.content).toContain("Posted **test-Genie**");
  });

  it("uses_when2dance: no is saved on the dance; the post leaves when2dance and the deposit to Sign up either way", async () => {
    const env = makeEnv();
    await setUp(env);
    const off = (await getDance(env, await startDance(env, [...NEW, { name: "uses_when2dance", type: 5, value: false }])))!;
    expect(off.noWhen2dance).toBe(true);
    const offPost = rest.posts.find((p) => p.channel === "test-dance-coordination")!;
    expect(offPost.payload.content).not.toContain("when2dance");
    expect(offPost.payload.content).toContain("Press the **Sign up** button to show interest.");

    rest.posts.length = 0;
    const on = (await getDance(env, await startDance(env)))!;
    expect(on.noWhen2dance).toBeUndefined();
    expect(rest.posts.find((p) => p.channel === "test-dance-coordination")!.payload.content).not.toContain("Venmo");
  });

  it("a second Post press doesn't post twice", async () => {
    const env = makeEnv();
    await setUp(env, false);
    const id = await startDance(env);
    const { ctx } = makeCtx();
    const again = await body((await routeDanceInteraction(env, press(danceCustomId("post", id), member(LEADER)), ctx))!);
    expect(again.data?.content).toContain("already been posted");
    expect(rest.posts.filter((p) => p.channel === "dance-coordination")).toHaveLength(1);
  });

  it("the sign-ups go where the preview said, even if test mode changes before Post", async () => {
    const env = makeEnv();
    await setUp(env, true);
    const { ctx, settle } = makeCtx();
    const preview = await body(await handleDanceCommand(env, command("new", NEW), ctx));
    const id = JSON.stringify(preview.data?.components).match(/dance\|post\|([a-z0-9-]+)/)![1]!;
    env.store.set("config:dances.test", "false");
    await routeDanceInteraction(env, press(danceCustomId("post", id), member(LEADER)), ctx);
    await settle();
    expect(rest.posts.some((p) => p.channel === "test-dance-coordination")).toBe(true);
    expect(rest.posts.some((p) => p.channel === "dance-coordination")).toBe(false);
  });

  it("a second Post while the first is still posting is refused", async () => {
    const env = makeEnv();
    await setUp(env);
    const { ctx } = makeCtx();
    const preview = await body(await handleDanceCommand(env, command("new", NEW), ctx));
    const id = JSON.stringify(preview.data?.components).match(/dance\|post\|([a-z0-9-]+)/)![1]!;
    await routeDanceInteraction(env, press(danceCustomId("post", id), member(LEADER)), ctx);
    const second = await body((await routeDanceInteraction(env, press(danceCustomId("post", id), member(LEADER)), ctx))!);
    expect(second.data?.content).toContain("being posted already");
  });

  it("only the leader or a director can post the draft", async () => {
    const env = makeEnv();
    await setUp(env);
    const { ctx } = makeCtx();
    const preview = await body(await handleDanceCommand(env, command("new", NEW), ctx));
    const id = JSON.stringify(preview.data?.components).match(/dance\|post\|([a-z0-9-]+)/)![1]!;
    const res = await body((await routeDanceInteraction(env, press(danceCustomId("post", id), member("5")), ctx))!);
    expect(res.data?.content).toContain("Only the leader");
  });
});

describe("sign-ups and deposits", () => {
  it("a dancer signs up, ticks when2dance, pays by Zelle with a screenshot, and a director confirms", async () => {
    const env = makeEnv();
    await setUp(env);
    const id = await startDance(env);
    const dancer = member("200");
    const { ctx, settle } = makeCtx();

    const view = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), dancer), ctx))!);
    expect(view.data?.content).toContain("Fill in Jan 10 to Feb 22");
    await routeDanceInteraction(env, press(danceCustomId("dates", id), dancer), ctx);
    const zelleForm = await body((await routeDanceInteraction(env, press(danceCustomId("zelle", id), dancer), ctx))!);
    expect(zelleForm.type).toBe(9);

    await routeDanceInteraction(
      env,
      press(danceCustomId("zelle-save", id), dancer, {
        components: [{ component: { custom_id: ZELLE_UPLOAD_ID, values: ["att1"] } }],
        resolved: { attachments: { att1: { id: "att1", filename: "z.png", url: "https://cdn/z.png" } } },
      }),
      ctx,
    );
    await settle();
    expect(rest.files).toEqual(["https://cdn/z.png"]);
    // #member-deposits is in the community server.
    expect(rest.resolveChannelId).toHaveBeenCalledWith(expect.anything(), "community", "member-deposits");
    const check = rest.posts.find((p) => p.channel === "ch-member-deposits")!;
    expect(check.payload.content).toContain("paid the **$25** deposit for **test-Genie** by Zelle");

    // Not a director: refused.
    const refused = await body((await routeDanceInteraction(env, press(danceCustomId("recv", id, "200"), member("5")), ctx))!);
    expect(refused.data?.content).toContain("Only directors");

    await routeDanceInteraction(env, press(danceCustomId("recv", id, "200"), member(DIRECTOR)), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("was received, confirmed by <@111>");

    const dance = (await getDance(env, id))!;
    const panel = rest.edits.get(`${dance.panel!.channelId}/${dance.panel!.messageId}`)!;
    expect(panel.content).toContain("• <@200> ✅");
  });

  it("a Zelle form with no file is refused", async () => {
    const env = makeEnv();
    await setUp(env);
    const id = await startDance(env);
    const { ctx } = makeCtx();
    const res = await body((await routeDanceInteraction(env, press(danceCustomId("zelle-save", id), member("200"), { components: [] }), ctx))!);
    expect(res.data?.content).toContain("didn't come through");
  });

  it("dancers and directors in any order: every action lands, nothing is lost", async () => {
    for (let seed = 1; seed <= 40; seed++) {
      let s = seed;
      const rand = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
      const env = makeEnv();
      await setUp(env, false);
      const id = await startDance(env);
      const dancers = ["201", "202", "203", "204"];
      const expected = new Map(dancers.map((d) => [d, { signed: false, dates: false, paid: false, received: false }]));
      const { ctx, settle } = makeCtx();
      for (let step = 0; step < 30; step++) {
        const d = dancers[Math.floor(rand() * dancers.length)]!;
        const e = expected.get(d)!;
        const pick = Math.floor(rand() * 4);
        if (pick === 0) {
          await routeDanceInteraction(env, press(danceCustomId("signup", id), member(d)), ctx);
          e.signed = true;
        } else if (pick === 1) {
          await routeDanceInteraction(env, press(danceCustomId("dates", id), member(d)), ctx);
          e.signed = e.dates = true;
        } else if (pick === 2) {
          await routeDanceInteraction(env, press(danceCustomId("venmo", id), member(d)), ctx);
          e.signed = true;
          // Venmo claims go to #member-deposits in the community server.
          if (!e.received) e.paid = true;
        } else {
          await routeDanceInteraction(env, press(danceCustomId("recv", id, d), member(DIRECTOR)), ctx);
          e.received = true;
        }
        if (rand() < 0.5) await settle();
      }
      await settle();
      const views = await listSignups(env, id);
      for (const [d, e] of expected) {
        const v = views.find((x) => x.signup.userId === d);
        expect(!!v, `seed ${seed} ${d} signed up`).toBe(e.signed);
        if (!v) continue;
        expect(!!v.signup.datesAt, `seed ${seed} ${d} dates`).toBe(e.dates);
        expect(!!v.receipt, `seed ${seed} ${d} received`).toBe(e.received);
        if (e.paid) expect(v.signup.paid?.method, `seed ${seed} ${d} paid`).toBe("venmo");
      }
    }
  });
});

describe("step 2: the lineup", () => {
  function lineupOn(env: Env & { store: Map<string, string> }) {
    env.store.set("config:features.dance_lineup", "true");
  }

  /** The dropdowns as the person last saw them, so a select can be pressed. */
  function lastPicker() {
    const p = [...rest.originals].reverse().find((o) => JSON.stringify(o.components ?? []).includes("picksel"))!;
    return p.components as { components: { custom_id: string; options: { value: string; label: string; default?: boolean }[] }[] }[];
  }

  async function signUp(env: Env, id: string, who: string) {
    const { ctx, settle } = makeCtx();
    await routeDanceInteraction(env, press(danceCustomId("signup", id), member(who)), ctx);
    await settle();
  }

  it("is hidden while switched off: the panel looks like step 1 and the buttons refuse", async () => {
    const env = makeEnv();
    await setUp(env);
    const id = await startDance(env);
    const dance = (await getDance(env, id))!;
    const panel = rest.posts.find((p) => p.channel === "leader-thread")!;
    expect(panel.payload.components).toEqual([]);
    expect(panel.payload.content).toContain("comes in the next bot update");
    const { ctx } = makeCtx();
    const res = await body((await routeDanceInteraction(env, press(danceCustomId("pick", id), member(LEADER)), ctx))!);
    expect(res.data?.content).toContain("switched off");
    expect(dance.stage).toBe("signups");
  });

  it("pick, talk to the AD, approve, create the channel: start to end", async () => {
    const env = makeEnv();
    lineupOn(env);
    await setUp(env);
    const id = await startDance(env);
    await signUp(env, id, "200");
    const { ctx, settle } = makeCtx();

    // The panel has Pick dancers from the start.
    const firstPanel = rest.posts.find((p) => p.channel === "leader-thread")!;
    expect(JSON.stringify(firstPanel.payload.components)).toContain(`dance|pick|${id}`);

    // A dancer can't open the picker.
    const refused = await body((await routeDanceInteraction(env, press(danceCustomId("pick", id), member("200")), ctx))!);
    expect(refused.data?.content).toContain("Only this dance's leaders");

    await routeDanceInteraction(env, press(danceCustomId("pick", id), member(LEADER)), ctx);
    await settle();
    let menus = lastPicker();
    const options = menus[0]!.components[0]!.options;
    // Signed up first, then reacted; bots left out.
    expect(options.map((o) => o.value)).toEqual(["200", "301"]);

    // A select without the message it came from is refused, not guessed.
    const blind = await body((await routeDanceInteraction(env, press(menus[0]!.components[0]!.custom_id, member(LEADER), { values: ["200"] }), ctx))!);
    expect(blind.data?.content).toContain("Couldn't read that list");

    // Tick both.
    // The select needs the message it was on.
    const sel = { ...press(menus[0]!.components[0]!.custom_id, member(LEADER), { values: ["200", "301"] }), message: { components: menus } } as Interaction;
    await routeDanceInteraction(env, sel, ctx);
    await settle();
    expect((await getLineup(env, id))!.picked).toEqual(["200", "301"]);
    menus = lastPicker();
    expect(menus[0]!.components[0]!.options.every((o) => o.default)).toBe(true);

    // Talk: posted in the thread, tagging the AD. The press itself says nothing privately.
    const before = rest.originals.length;
    const talkRes = await body((await routeDanceInteraction(env, press(danceCustomId("talk", id), member(LEADER)), ctx))!);
    await settle();
    expect(talkRes.type).toBe(6);
    expect(rest.originals.length).toBe(before);
    const talk = rest.posts.filter((p) => p.channel === "leader-thread").at(-1)!;
    // A test dance: a placeholder instead of tagging the AD, and no pings.
    expect(talk.payload.content).toContain(`**@Artistic Director** (not tagged on test dances): <@${LEADER}> would like to talk over`);
    expect((talk.payload as { allowed_mentions?: unknown }).allowed_mentions).toEqual({ parse: [] });
    // No button of its own: it points back to the control panel, where Approve lineup is.
    expect(talk.payload.components ?? []).toEqual([]);
    expect(talk.payload.content).toContain("Go to the control panel");

    // The leader can't approve their own lineup, even as a director-ish role.
    const self = await body((await routeDanceInteraction(env, press(danceCustomId("approve", id), member(LEADER)), ctx))!);
    expect(self.data?.content).toContain("can't approve their own lineup");

    // Create channel before approval: refused.
    await routeDanceInteraction(env, press(danceCustomId("channel", id), member(LEADER)), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("needs approving first");

    await routeDanceInteraction(env, press(danceCustomId("approve", id), member(DIRECTOR)), ctx);
    await settle();
    const approved = rest.posts.filter((p) => p.channel === "leader-thread").at(-1)!;
    expect(approved.payload.content).toContain("was approved by <@111>");
    // The talk message has no button to strip (Approve is on the control panel).
    const stripped = () => [...rest.edits.entries()].filter(([k, v]) => k.startsWith("leader-thread/") && JSON.stringify(v) === JSON.stringify({ components: [] })).length;
    expect(stripped()).toBe(0);

    // Changing the picks after approval needs a new approval.
    const unpick = { ...press(menus[0]!.components[0]!.custom_id, member(AD), { values: ["200"] }), message: { components: menus } } as Interaction;
    await routeDanceInteraction(env, unpick, ctx);
    await settle();
    await routeDanceInteraction(env, press(danceCustomId("channel", id), member(LEADER)), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("needs approving first");
    await routeDanceInteraction(env, press(danceCustomId("approve", id), member(AD)), ctx);
    await settle();

    await routeDanceInteraction(env, press(danceCustomId("channel", id), member(LEADER)), ctx);
    await settle();
    expect(rest.created).toEqual([{ name: "test-genie", parent: "4" }]);
    // Tagging messages carry no buttons now, so there's nothing to strip.
    expect(stripped()).toBe(0);
    const post = rest.posts.find((p) => p.channel === "new-test-genie")!;
    expect(post.payload.content).toContain("<@200>");
    expect(post.payload.content).not.toContain("<@301>");
    // A test dance pings nobody.
    expect((post.payload as { allowed_mentions?: unknown }).allowed_mentions).toEqual({ parse: [] });

    expect(rest.createTextChannel).toHaveBeenLastCalledWith(expect.anything(), "g", "test-genie", "4", `RISK dance ${id}`);

    // A second press doesn't make a second channel.
    await routeDanceInteraction(env, press(danceCustomId("channel", id), member(LEADER)), ctx);
    await settle();
    expect(rest.created).toHaveLength(1);

    // Pick after the channel: told, not silently ignored.
    const late = await body((await routeDanceInteraction(env, press(danceCustomId("pick", id), member(LEADER)), ctx))!);
    expect(late.data?.content).toContain("already posted in <#new-test-genie>");

    const dance = (await getDance(env, id))!;
    const card = rest.edits.get(`${dance.card!.channelId}/${dance.card!.messageId}`)!;
    expect(card.content).toContain("**👉 📅 Scheduling**");
    expect(card.content).toContain("<#new-test-genie>");
    const panel = rest.edits.get(`${dance.panel!.channelId}/${dance.panel!.messageId}`)! as { content?: string; components?: unknown[] };
    expect(panel.content).toContain("Posted in <#new-test-genie>");
    expect(panel.components).toEqual([]);
  });

  it("the morning job: the earlier reminder 3 days before, only with dance_early_reminder on", async () => {
    const env = makeEnv();
    lineupOn(env);
    await setUp(env);
    const id = await startDance(env);
    await signUp(env, id, "200");
    expect(await runDancesDaily(env, new Date("2099-01-06T13:40:00Z"))).toMatchObject({ earlyReminders: 0 });
    env.store.set("config:features.dance_early_reminder", "true");
    expect(await runDancesDaily(env, new Date("2099-01-06T13:40:00Z"))).toMatchObject({ earlyReminders: 1, reminders: 0 });
    const early = rest.posts.filter((p) => p.channel === "signup-thread").at(-1)!;
    expect(early.payload.content).toContain("deadline is in 3 days");
    expect(early.payload.content).toContain("<@200>: when2dance, deposit");
    expect(await runDancesDaily(env, new Date("2099-01-06T15:00:00Z"))).toMatchObject({ earlyReminders: 0 });
    expect(await runDancesDaily(env, new Date("2099-01-07T13:40:00Z"))).toMatchObject({ earlyReminders: 0, reminders: 0 });
    // The day-before one still goes out.
    expect(await runDancesDaily(env, new Date("2099-01-08T13:40:00Z"))).toMatchObject({ earlyReminders: 0, reminders: 1 });
    expect(rest.posts.filter((p) => p.channel === "signup-thread").at(-1)!.payload.content).toContain("deadline is tomorrow");
    expect((await getDance(env, id))!.deadline).toBe("2099-01-09");
  });

  it("the morning job: reminder the day before, the deadline tag, and the AD nudge after a day", async () => {
    const env = makeEnv();
    lineupOn(env);
    await setUp(env);
    const id = await startDance(env);
    await signUp(env, id, "200");
    const dance = (await getDance(env, id))!;

    // Two days before: nothing.
    expect(await runDancesDaily(env, new Date("2099-01-07T13:40:00Z"))).toMatchObject({ reminders: 0, deadlineTags: 0 });
    // The day before: the sign-up thread lists who still has something to do.
    expect(await runDancesDaily(env, new Date("2099-01-08T13:40:00Z"))).toMatchObject({ reminders: 1 });
    const reminder = rest.posts.filter((p) => p.channel === "signup-thread").at(-1)!;
    expect(reminder.payload.content).toContain("deadline is tomorrow");
    expect(reminder.payload.content).toContain("<@200>: when2dance, deposit");
    // Run twice the same day: no second reminder.
    expect(await runDancesDaily(env, new Date("2099-01-08T15:00:00Z"))).toMatchObject({ reminders: 0 });

    // The day after the deadline: the leader is tagged with Pick dancers, once.
    expect(await runDancesDaily(env, new Date("2099-01-10T13:40:00Z"))).toMatchObject({ deadlineTags: 1 });
    const tag = rest.posts.filter((p) => p.channel === dance.threadId).at(-1)!;
    expect(tag.payload.content).toContain("sign-up deadline has passed");
    expect(tag.payload.components ?? []).toEqual([]);
    expect(tag.payload.content).toContain("**Pick dancers** on your control panel");
    expect(await runDancesDaily(env, new Date("2099-01-11T13:40:00Z"))).toMatchObject({ deadlineTags: 0 });

    // Sent to the AD, not approved a day later: one nudge.
    env.store.set(
      `dance-lineup:${id}`,
      JSON.stringify({ danceId: id, picked: ["200"], names: {}, updatedAt: "", updatedBy: LEADER, sentToAdAt: "2099-01-11T10:00:00Z" }),
    );
    expect(await runDancesDaily(env, new Date("2099-01-11T20:00:00Z"))).toMatchObject({ nudges: 0 });
    expect(await runDancesDaily(env, new Date("2099-01-12T13:40:00Z"))).toMatchObject({ nudges: 1 });
    expect(rest.posts.filter((p) => p.channel === dance.threadId).at(-1)!.payload.content).toContain("waiting a day for approval");
    expect(await runDancesDaily(env, new Date("2099-01-13T13:40:00Z"))).toMatchObject({ nudges: 0 });
  });

  it("a second Create channel that got past the claim reuses the first channel, and the lineup is posted once", async () => {
    const env = makeEnv();
    lineupOn(env);
    await setUp(env, false);
    const id = await startDance(env);
    env.store.set(
      `dance-lineup:${id}`,
      JSON.stringify({ danceId: id, picked: ["200"], names: {}, updatedAt: "", updatedBy: LEADER, approved: { by: DIRECTOR, at: "", picked: ["200"] } }),
    );
    // The first press made the channel but its save hasn't landed yet.
    rest.listGuildChannels.mockResolvedValueOnce([
      { id: "4", name: "✅ Confirming・Dances", type: 4 },
      { id: "made", name: "genie", type: 0, topic: `RISK dance ${id}` } as never,
    ]);
    const { ctx, settle } = makeCtx();
    await routeDanceInteraction(env, press(danceCustomId("channel", id), member(LEADER)), ctx);
    await settle();
    expect(rest.created).toHaveLength(0);
    expect((await getLineup(env, id))!.channel!.id).toBe("made");
    expect(rest.posts.filter((p) => p.channel === "made")).toHaveLength(1);
    // A real dance pings the picked dancers and the leaders, and tags the AD.
    expect((rest.posts.find((p) => p.channel === "made")!.payload as { allowed_mentions?: unknown }).allowed_mentions).toEqual({ parse: [], users: ["200"] });
  });

  it("switching step 2 on from /dance setup redraws dances already posted", async () => {
    const env = makeEnv();
    await setUp(env);
    const id = await startDance(env);
    const { ctx, settle } = makeCtx();
    await handleDanceCommand(env, command("setup", [{ name: "lineup_switched_on", type: 5, value: true }], member(DIRECTOR), "anywhere"), ctx);
    await settle();
    const dance = (await getDance(env, id))!;
    const panel = rest.edits.get(`${dance.panel!.channelId}/${dance.panel!.messageId}`)! as { components?: unknown[] };
    expect(JSON.stringify(panel.components)).toContain(`dance|pick|${id}`);
    await handleDanceCommand(env, command("setup", [{ name: "lineup_switched_on", type: 5, value: false }], member(DIRECTOR), "anywhere"), ctx);
    await settle();
    expect((rest.edits.get(`${dance.panel!.channelId}/${dance.panel!.messageId}`)! as { components?: unknown[] }).components).toEqual([]);
  });

  it("approving keeps picks made since the approver's screen loaded", async () => {
    const env = makeEnv();
    lineupOn(env);
    await setUp(env);
    const id = await startDance(env);
    env.store.set(
      `dance-lineup:${id}`,
      JSON.stringify({ danceId: id, picked: ["200", "201"], names: {}, updatedAt: "", updatedBy: LEADER, sentToAdAt: "x" }),
    );
    const { ctx, settle } = makeCtx();
    await routeDanceInteraction(env, press(danceCustomId("approve", id), member(DIRECTOR)), ctx);
    await settle();
    const after = (await getLineup(env, id))!;
    expect(after.picked).toEqual(["200", "201"]);
    expect(after.approved!.picked).toEqual(["200", "201"]);
  });

  it("leaders, the AD and directors in any order: one channel at most, only for an approved lineup", async () => {
    for (let seed = 1; seed <= 30; seed++) {
      let x = seed;
      const rand = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
      const env = makeEnv();
      lineupOn(env);
      await setUp(env, seed % 2 === 0);
      const id = await startDance(env);
      rest.created.length = 0;
      rest.posts.length = 0;
      const { ctx, settle } = makeCtx();
      await routeDanceInteraction(env, press(danceCustomId("signup", id), member("200")), ctx);
      await settle();
      const menu = [{ components: [{ custom_id: danceCustomId("picksel", id, "0"), options: [{ value: "200", label: "Dancer" }, { value: "301", label: "R" }] }] }];
      let approvedWhenMade: boolean | null = null;
      for (let step = 0; step < 15; step++) {
        const r = Math.floor(rand() * 4);
        const who = member([LEADER, AD, DIRECTOR][Math.floor(rand() * 3)]!);
        if (r === 0) {
          const values = ["200", "301"].filter(() => rand() < 0.6);
          await routeDanceInteraction(env, { ...press(danceCustomId("picksel", id, "0"), who, { values }), message: { components: menu } } as Interaction, ctx);
        } else if (r === 1) {
          await routeDanceInteraction(env, press(danceCustomId("talk", id), who), ctx);
        } else if (r === 2) {
          await routeDanceInteraction(env, press(danceCustomId("approve", id), who), ctx);
        } else {
          const before = await getLineup(env, id);
          const had = rest.created.length;
          await routeDanceInteraction(env, press(danceCustomId("channel", id), who), ctx);
          await settle();
          if (rest.created.length > had) {
            approvedWhenMade =
              !!before?.approved && [...before.approved.picked].sort().join() === [...before.picked].sort().join() && before.picked.length > 0;
          }
        }
        await settle();
      }
      if (process.env.LINEUP_STATS) console.log("made", seed, rest.created.length);
      expect(rest.created.length, `seed ${seed}`).toBeLessThanOrEqual(1);
      if (rest.created.length) expect(approvedWhenMade, `seed ${seed}`).toBe(true);
      const final = await getLineup(env, id);
      if (final?.channel) expect(rest.posts.filter((p) => p.channel === `new-${final.channel!.name}`), `seed ${seed}`).toHaveLength(1);
    }
  });

  it("a dance started with its deadline already passed posts the passed wording, marked so a redraw keeps it", async () => {
    const env = makeEnv();
    await setUp(env);
    const id = await startDance(env, NEW.map((o) => (o.name === "deadline" ? { ...o, value: "2020-01-09" } : o)));
    const post = rest.posts.find((p) => p.payload.content?.includes("sign up here"));
    expect(post?.payload.content).toContain("has passed the deadline, but you can still sign up here");
    expect(post?.payload.content).not.toContain("Sign-ups are open until");
    expect(JSON.parse(env.store.get(`dance-jobs:${id}`) ?? "{}").postClosedAt).toBeTruthy();
  });

  it("with step 2 off, the morning job only changes the sign-up post after the deadline", async () => {
    const env = makeEnv();
    env.store.delete("config:features.dance_lineup");
    await setUp(env);
    const id = await startDance(env);
    const dance = JSON.parse(env.store.get(`dance:${id}`)!);
    const after = new Date(`${dance.deadline}T13:40:00Z`);
    after.setUTCDate(after.getUTCDate() + 1);
    const out = await runDancesDaily(env, after);
    expect(out).toMatchObject({ postsClosed: 1, deadlineTags: 0, nudges: 0 });
    expect([...rest.edits.values()].some((p) => p.content?.includes("has passed the deadline"))).toBe(true);
    expect(await runDancesDaily(env, after)).toMatchObject({ postsClosed: 0 });
  });
});

describe("step 3: scheduling and lock", () => {
  /** A dance with its channel made and an approved lineup of 200 and 201. */
  async function scheduled(test = true) {
    const env = makeEnv();
    env.store.set("config:features.dance_lineup", "true");
    env.store.set("config:features.dance_lock", "true");
    await setUp(env, test);
    const id = await startDance(env);
    const { ctx, settle } = makeCtx();
    for (const d of ["200", "201", "202"]) {
      await routeDanceInteraction(env, press(danceCustomId("signup", id), member(d)), ctx);
      await settle();
    }
    // 202 paid and was received but isn't picked.
    await routeDanceInteraction(env, press(danceCustomId("venmo", id), member("202")), ctx);
    await routeDanceInteraction(env, press(danceCustomId("recv", id, "202"), member(DIRECTOR)), ctx);
    await settle();
    env.store.set(
      `dance-lineup:${id}`,
      JSON.stringify({
        danceId: id, picked: ["200", "201"], names: { "200": "Ann", "201": "Bo" }, updatedAt: "", updatedBy: LEADER,
        approved: { by: DIRECTOR, at: "", picked: ["200", "201"] },
      }),
    );
    await routeDanceInteraction(env, press(danceCustomId("channel", id), member(LEADER)), ctx);
    await settle();
    return { env, id, ctx, settle, dance: (await getDance(env, id))! };
  }

  const panelOf = (dance: { panel?: { channelId: string; messageId: string } }) =>
    rest.edits.get(`${dance.panel!.channelId}/${dance.panel!.messageId}`)! as { content?: string; components?: unknown[] };

  it("the panel becomes the scheduling panel once the channel is made", async () => {
    const { dance } = await scheduled();
    const panel = panelOf(dance);
    expect(panel.content).toContain("## 📅 Scheduling in <#new-test-genie>");
    expect(panel.content).toContain("# 🎛️ test-Genie: control panel");
    expect(panel.content).toContain("<#1585082124724084776>");
    expect(panel.content).toContain("👉 **What to do now: scheduling**");
    expect(panel.content).toContain("1️⃣ **Pick times** most dancers can make on when2dance.");
    expect(panel.content).toContain("**Final dancers (2)**: <@200>, <@201>");
    const ids = JSON.stringify(panel.components);
    for (const a of ["lock", "final", "add", "adjust", "cancel"]) expect(ids).toContain(`dance|${a}|`);
    // No booking sheet link set: no link button.
    expect(ids).not.toContain("Booking sheet");
  });

  it("with the booking sheet link set, the panel has a Booking sheet button and the card links it", async () => {
    const { env, dance } = await scheduled();
    env.store.set("config:dances.booking_url", "https://docs.google.com/spreadsheets/d/abc/edit");
    await refreshDance(env, dance);
    expect(JSON.stringify(panelOf(dance).components)).toContain('"url":"https://docs.google.com/spreadsheets/d/abc/edit"');
    const card = rest.edits.get(`${dance.card!.channelId}/${dance.card!.messageId}`)! as { content?: string };
    expect(card.content).toContain("[booking sheet](https://docs.google.com/spreadsheets/d/abc/edit)");
  });

  it("only leaders and directors can use it", async () => {
    const { env, id, ctx } = await scheduled();
    const res = await body((await routeDanceInteraction(env, press(danceCustomId("lockyes", id), member("200")), ctx))!);
    expect(res.data?.content).toContain("Only this dance's leaders and directors");
  });

  it("untick, add a replacement, adjust a payment, then lock: role, move, post and deposits owed", async () => {
    const { env, id, ctx, settle, dance } = await scheduled();
    // Untick 201.
    await routeDanceInteraction(env, press(danceCustomId("final", id), member(LEADER), { values: ["200"] }), ctx);
    await settle();
    expect(rest.posts.filter((p) => p.channel === dance.threadId).at(-1)!.payload.content).toContain("Bo removed");
    // Add 300 from anywhere in the server.
    await routeDanceInteraction(
      env,
      press(danceCustomId("addsel", id), member(LEADER), {
        values: ["300"],
        resolved: { users: { "300": { id: "300", username: "cy" } }, members: { "300": { nick: "Cy" } } },
      }),
      ctx,
    );
    await settle();
    // 300 pays $0.
    const modal = await body((await routeDanceInteraction(env, press(danceCustomId("adjsel", id), member(LEADER), { values: ["300"] }), ctx))!);
    expect(modal.type).toBe(9);
    const bad = await body((await routeDanceInteraction(env, press(danceCustomId("adjsave", id, "300"), member(LEADER), { components: [{ components: [{ custom_id: "amount", value: "lots" }] }] }), ctx))!);
    expect(bad.data?.content).toContain("Type an amount");
    await routeDanceInteraction(env, press(danceCustomId("adjsave", id, "300"), member(LEADER), { components: [{ components: [{ custom_id: "amount", value: "0" }] }] }), ctx);
    await settle();
    expect(panelOf(dance).content).toContain("Pays differently: <@300> $0");
    // No role changes before the lock.
    expect(rest.roleOps).toEqual([]);

    await routeDanceInteraction(env, press(danceCustomId("lockyes", id), member(LEADER)), ctx);
    await settle();
    expect(rest.roles).toEqual(["test-Genie"]);
    expect(rest.roleOps.sort()).toEqual(["+200", "+300"]);
    expect(rest.moves).toEqual(["new-test-genie>5"]);
    const locked = rest.posts.find((p) => p.channel === "new-test-genie" && p.payload.content?.includes("lineup locked"))!;
    expect((locked.payload as { allowed_mentions?: unknown }).allowed_mentions).toEqual({ parse: [] });
    const owed = rest.posts.filter((p) => p.channel === "ch-member-deposits").at(-1)!;
    expect(owed.payload.content).toContain("weren't picked");
    expect(owed.payload.content).toContain("<@202>): $25, received");
    expect(owed.payload.content).not.toContain("<@201>");
    expect(panelOf(dance).content).toContain("## 🔒 Locked by");
    expect(JSON.stringify(panelOf(dance).components)).not.toContain("dance|lock|");
    const card = rest.edits.get(`${dance.card!.channelId}/${dance.card!.messageId}`)!;
    expect(card.content).toContain("**👉 🔒 Lock**");
    expect(card.content).toContain("When you have filmed, a director moves the channel to Promoting Dances and the bot takes it from there.\n📁 **Channel category:** Confirmed Dances");
    expect(card.content).toContain("enjoy your rehearsals and have a great dance!");

    // A second Lock is refused; no second role.
    await routeDanceInteraction(env, press(danceCustomId("lockyes", id), member(LEADER)), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("already locked");
    expect(rest.roles).toHaveLength(1);

    // After the lock, the role follows Final dancers at once.
    rest.roleOps.length = 0;
    await routeDanceInteraction(env, press(danceCustomId("final", id), member(LEADER), { values: ["200", "201"] }), ctx);
    await settle();
    expect(rest.roleOps.sort()).toEqual(["+201", "-300"]);

    // Cancel is refused after the lock.
    await routeDanceInteraction(env, press(danceCustomId("cancelyes", id), member(LEADER)), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("can't be cancelled");
  });

  it("Lock asks first: nothing happens until Yes, lock the lineup", async () => {
    const { env, id, ctx, settle } = await scheduled();
    const ask = await body((await routeDanceInteraction(env, press(danceCustomId("lock", id), member(LEADER)), ctx))!);
    expect(ask.type).toBe(4);
    expect((ask.data as { flags?: number }).flags).toBe(64);
    expect(ask.data?.content).toContain("Lock the **test-Genie** lineup?");
    expect(ask.data?.content).toContain("#member-deposits");
    expect(JSON.stringify(ask.data?.components)).toContain(danceCustomId("lockyes", id));
    await settle();
    expect(rest.roles).toEqual([]);
    expect(rest.posts.filter((p) => p.payload.content?.includes("lineup locked"))).toHaveLength(0);
    // Yes: the confirm message itself shows the result.
    await routeDanceInteraction(env, press(danceCustomId("lockyes", id), member(LEADER)), ctx);
    await settle();
    expect(rest.roles).toHaveLength(1);
    expect(rest.originals.at(-1)!.content).toContain("Locked");
  });

  it("two Lock presses at the same moment make one role and one post", async () => {
    const { env, id, ctx, settle } = await scheduled();
    const first = await body((await routeDanceInteraction(env, press(danceCustomId("lockyes", id), member(LEADER)), ctx))!);
    // The confirm's button comes off at once and says it's locking.
    expect(first.type).toBe(7);
    expect(first.data?.components).toEqual([]);
    expect(first.data?.content).toBe("🔒 Locking…");
    await routeDanceInteraction(env, press(danceCustomId("lockyes", id), member(DIRECTOR)), ctx);
    await settle();
    expect(rest.roles).toHaveLength(1);
    expect(rest.posts.filter((p) => p.payload.content?.includes("lineup locked"))).toHaveLength(1);
  });

  it("an untick while Lock is running is refused, and Cancel waits too", async () => {
    const { env, id, ctx, settle } = await scheduled();
    const raw = JSON.parse(env.store.get(`dance-cast:${id}`) ?? "null") ?? {
      danceId: id, pool: ["200", "201"], final: ["200", "201"], names: {}, pays: {}, updatedAt: "",
    };
    env.store.set(`dance-cast:${id}`, JSON.stringify({ ...raw, lockingAt: new Date().toISOString() }));
    await routeDanceInteraction(env, press(danceCustomId("final", id), member(LEADER), { values: ["200"] }), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("being locked right now");
    await routeDanceInteraction(env, press(danceCustomId("cancelyes", id), member(LEADER)), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("being locked right now");
    expect(JSON.parse(env.store.get(`dance-cast:${id}`)!).final).toEqual(["200", "201"]);
  });

  it("cancel before the lock: channel to Finished Dances, every deposit owed back, no role", async () => {
    const { env, id, ctx, settle, dance } = await scheduled();
    const confirm = await body((await routeDanceInteraction(env, press(danceCustomId("cancel", id), member(DIRECTOR)), ctx))!);
    expect(JSON.stringify(confirm.data?.components)).toContain(`dance|cancelyes|${id}`);
    await routeDanceInteraction(env, press(danceCustomId("cancelyes", id), member(DIRECTOR)), ctx);
    await settle();
    expect(rest.moves).toEqual(["new-test-genie>8"]);
    expect(rest.posts.filter((p) => p.channel === "ch-member-deposits").at(-1)!.payload.content).toContain("was cancelled");
    expect(rest.roles).toEqual([]);
    expect(panelOf(dance).content).toContain("Cancelled");
    expect(panelOf(dance).components).toEqual([]);
  });

  it("leaders and directors in any order: once locked, the role is on exactly the final dancers", async () => {
    let exercised = 0;
    for (let seed = 1; seed <= 25; seed++) {
      let x = seed;
      const rand = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
      const { env, id, ctx, settle } = await scheduled(seed % 2 === 0);
      rest.roleOps.length = 0;
      const holders = new Set<string>();
      for (let step = 0; step < 14; step++) {
        const r = Math.floor(rand() * 5);
        const who = member(rand() < 0.5 ? LEADER : DIRECTOR);
        if (r === 0 || r === 1) {
          const values = ["200", "201", "300"].filter(() => rand() < 0.6);
          await routeDanceInteraction(env, press(danceCustomId("final", id), who, { values }), ctx);
        } else if (r === 2) {
          await routeDanceInteraction(
            env,
            press(danceCustomId("addsel", id), who, { values: ["300"], resolved: { users: { "300": { id: "300", username: "cy" } } } }),
            ctx,
          );
        } else if (r === 3) {
          await routeDanceInteraction(env, press(danceCustomId("lockyes", id), who), ctx);
        } else if (rand() < 0.2) {
          await routeDanceInteraction(env, press(danceCustomId("cancelyes", id), who), ctx);
        }
        await settle();
      }
      for (const op of rest.roleOps) (op[0] === "+" ? holders.add(op.slice(1)) : holders.delete(op.slice(1)));
      const raw = env.store.get(`dance-cast:${id}`);
      const cast = raw ? JSON.parse(raw) : null;
      if (process.env.LOCK_STATS) console.log("locked", seed, !!cast?.locked, !!cast?.cancelled);
      if (cast?.locked) expect([...holders].sort(), `seed ${seed}`).toEqual([...cast.final].sort());
      else expect(holders.size, `seed ${seed}`).toBe(0);
      expect(rest.roles.length, `seed ${seed}`).toBeLessThanOrEqual(1);
      rest.roles.length = 0;
    }
  });

  it("the morning job: schedule reminder two days after the channel, then lock nudges, the AD from day 3", async () => {
    const { env, dance } = await scheduled(false);
    const thread = () => rest.posts.filter((p) => p.channel === dance.threadId).map((p) => p.payload.content ?? "");
    const lineup = (await getLineup(env, dance.id))!;
    const madeOn = lineup.channel!.at.slice(0, 10);
    const day = (iso: string, n: number) => {
      const d = new Date(`${iso}T13:40:00Z`);
      d.setUTCDate(d.getUTCDate() + n);
      return d;
    };
    expect(await runDancesDaily(env, day(madeOn, 1))).toMatchObject({ scheduleReminders: 0 });
    expect(await runDancesDaily(env, day(madeOn, 2))).toMatchObject({ scheduleReminders: 1 });
    expect(thread().at(-1)).toContain("how's scheduling going");
    expect(await runDancesDaily(env, day(madeOn, 3))).toMatchObject({ scheduleReminders: 0 });

    // Rehearsals start 2099-01-10 (the dance's start date until the booking sheet is read).
    expect(await runDancesDaily(env, new Date("2099-01-10T13:40:00Z"))).toMatchObject({ lockNudges: 1 });
    expect(thread().at(-1)).toContain("lineup isn't locked yet");
    expect(thread().at(-1)).not.toContain(`<@${AD}>`);
    expect(await runDancesDaily(env, new Date("2099-01-10T18:00:00Z"))).toMatchObject({ lockNudges: 0 });
    expect(await runDancesDaily(env, new Date("2099-01-12T13:40:00Z"))).toMatchObject({ lockNudges: 1 });
    expect(thread().at(-1)).toContain(`(and <@${AD}>)`);

    // Dance counts: a locked, real dance counts for its final dancers; test dances and this dance don't.
    expect((await danceCounts(env, "other", new Date("2099-01-12T13:40:00Z")))?.size ?? 0).toBe(0);
    // The nudge points back to the control panel; Lock is pressed there.
    const nudge = rest.posts.filter((p) => p.channel === dance.threadId).at(-1)!;
    expect(nudge.payload.components ?? []).toEqual([]);
    expect(nudge.payload.content).toContain("deposit refunds are held back from those not in the lineup");
    expect(nudge.payload.content).toContain("Go to your control panel");
    const { ctx, settle } = makeCtx();
    await routeDanceInteraction(env, press(danceCustomId("lockyes", dance.id), member(LEADER)), ctx);
    await settle();
    expect((await getCast(env, dance.id))?.locked).toBeTruthy();
    // Locked just now (real time), so counted from now and gone 7 months on.
    const lockedAt = Date.parse((await getCast(env, dance.id))!.locked!.at);
    expect((await danceCounts(env, "other", new Date(lockedAt + 1000)))?.get("200")).toBe(1);
    expect((await danceCounts(env, dance.id, new Date(lockedAt + 1000)))?.get("200")).toBeUndefined();
    expect((await danceCounts(env, "other", new Date(lockedAt + 210 * 24 * 3600e3)))?.get("200")).toBeUndefined();
  });
  describe("step 4: the booking sheet", () => {
    const HEADER = ["Paid", "Dance", "Leader", "Date", "Start Time", "End Time", "Studio & Room", "Cost"];
    const sheet = (rows: string[][]) => {
      apps.tabs = [{ tab: "Studio Bookings - Winter 2099", rows: [HEADER, ...rows] }];
    };
    const NOW = new Date("2099-01-05T13:40:00Z");

    async function withSheet(test = true, posts = true) {
      const s = await scheduled(test);
      s.env.store.set("config:features.dance_calendar", "true");
      if (posts) s.env.store.set("config:features.dance_schedule_posts", "true");
      s.env.store.set("config:dances.booking_url", "https://docs.google.com/spreadsheets/d/abc/edit");
      return s;
    }

    it("is off until switched on: no sheet read, no cost on the panel", async () => {
      const { env, dance } = await scheduled();
      sheet([["", dance.name, "Mia", "1/12/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "60"]]);
      expect(await runBookingsTick(env, NOW)).toEqual({ skipped: "switched off" });
      expect(await bookingsMorning(env, NOW)).toMatchObject({ posted: 0, baselines: 0 });
      expect(apps.readBookings).not.toHaveBeenCalledWith(expect.anything(), "https://docs.google.com/spreadsheets/d/abc/edit");
      expect(panelOf(dance).content).not.toContain("Cost");
    });

    it("the 15-minute check: the cost on the panel, one over-budget tag, and the calendar", async () => {
      const { env, dance } = await withSheet();
      sheet([
        ["", dance.name, "Mia", "1/12/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "60"],
        ["", "Loco", "Lianna", "1/13/2099", "7:30", "9:30", "DX - DX Lab 3", "48"],
      ]);
      const r = await runBookingsTick(env, NOW);
      expect(r).toMatchObject({ rows: 2, changed: 1, overBudget: 1 });
      // Two final dancers × $25 = $50.
      expect(panelOf(dance).content).toContain("Studios booked so far (from the booking sheet): **$60** · Deposits cover: **$50** ($25 × 2 paying dancers) · ⚠ $10 over");
      const thread = rest.posts.filter((p) => p.channel === dance.threadId).map((p) => p.payload.content ?? "");
      expect(thread.at(-1)).toContain("now cost **$60**, more than the **$50**");
      const sync = apps.syncs.at(-1)!;
      expect(sync.calendarName).toBe("RISK Calendar");
      expect(sync.events.map((e) => e.title)).toEqual([`${dance.name} rehearsal · Dance Loft (test)`, "Loco rehearsal · Dance Exchange"]);
      expect(new Set(sync.events.map((e) => e.colorId)).size).toBe(2);
      // Each carries its dance's name, so Apps Script can leave off one already put on by hand.
      expect(sync.events.map((e) => (e as { dance?: string }).dance)).toEqual([dance.name, "Loco"]);
      // 7 PM in New York is midnight UTC.
      expect(sync.events[0]!.startsAt).toBe("2099-01-13T00:00:00.000Z");
      // A second check with nothing new tags nobody again.
      rest.posts.length = 0;
      expect(await runBookingsTick(env, NOW)).toMatchObject({ changed: 0, overBudget: 0 });
      expect(rest.posts).toEqual([]);
    });

    it("a sheet that reads as empty changes nothing: panels, calendar and dancers are left alone", async () => {
      const { env, dance } = await withSheet(false);
      sheet([["", dance.name, "Mia", "1/12/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "30"]]);
      await runBookingsTick(env, NOW);
      await bookingsMorning(env, NOW);
      apps.syncs.length = 0;
      rest.posts.length = 0;
      sheet([]);
      expect(await runBookingsTick(env, NOW)).toMatchObject({ rows: 0 });
      expect(apps.syncs).toEqual([]);
      expect(panelOf(dance).content).toContain("Studios booked so far (from the booking sheet): **$30** · Deposits cover: **$50**");
      await expect(bookingsMorning(env, new Date("2099-01-06T13:40:00Z"))).rejects.toThrow("read as empty");
      expect(rest.posts).toEqual([]);
    });

    it("a renamed header stops everything until it's back", async () => {
      const { env, dance } = await withSheet(false);
      sheet([["", dance.name, "Mia", "1/12/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "30"]]);
      await runBookingsTick(env, NOW);
      apps.tabs = [
        ...apps.tabs,
        { tab: "Spring 2099", rows: [["Dance", "Date", "Time"], [dance.name, "2/1/2099", "7pm"]] },
      ];
      apps.syncs.length = 0;
      await expect(runBookingsTick(env, NOW)).rejects.toThrow('"Spring 2099"');
      expect(apps.syncs).toEqual([]);
    });

    it("rows too far ahead aren't sent to the calendar (they'd be made again every run)", async () => {
      const { env, dance } = await withSheet();
      sheet([
        ["", dance.name, "Mia", "1/12/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "30"],
        ["", dance.name, "Mia", "1/12/2101", "7:00 PM", "9:00 PM", "DL - Studio 4", "30"],
      ]);
      await runBookingsTick(env, NOW);
      expect(apps.syncs.at(-1)!.events).toHaveLength(1);
    });

    it("a dance whose channel is made after step 4 is on gets its first rehearsals posted", async () => {
      const env = makeEnv();
      env.store.set("config:features.dance_lineup", "true");
      env.store.set("config:features.dance_lock", "true");
      env.store.set("config:features.dance_calendar", "true");
      env.store.set("config:features.dance_schedule_posts", "true");
      env.store.set("config:dances.calendar_on_at", "2000-01-01T00:00:00.000Z");
      env.store.set("config:dances.booking_url", "https://docs.google.com/spreadsheets/d/abc/edit");
      await setUp(env, false);
      const id = await startDance(env);
      env.store.set(
        `dance-lineup:${id}`,
        JSON.stringify({ danceId: id, picked: ["200"], names: { "200": "Ann" }, updatedAt: "", updatedBy: LEADER, approved: { by: DIRECTOR, at: "", picked: ["200"] } }),
      );
      const { ctx, settle } = makeCtx();
      await routeDanceInteraction(env, press(danceCustomId("channel", id), member(LEADER)), ctx);
      await settle();
      const dance = (await getDance(env, id))!;
      sheet([["", dance.name, "Mia", "1/12/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "30"]]);
      // The morning job holds edits from the last 8 hours.
      expect(await bookingsMorning(env, NOW)).toMatchObject({ posted: 0, waiting: 1 });
      expect(await bookingsMorning(env, new Date(NOW.getTime() + 24 * 3600e3))).toMatchObject({ posted: 1, baselines: 0 });
      const channel = (await getLineup(env, id))!.channel!.id;
      expect(rest.posts.filter((p) => p.channel === channel).at(-1)!.payload.content).toContain("New rehearsal: **Mon Jan 12 7-9pm Dance Loft Studio 4**");
    });

    it("while a row of the dance can't be read, its changes wait", async () => {
      const { env, dance } = await withSheet(false);
      const good = ["", dance.name, "Mia", "1/12/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "30"];
      sheet([good, ["", dance.name, "Mia", "1/14/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "30"]]);
      await bookingsMorning(env, NOW);
      rest.posts.length = 0;
      sheet([good, ["", dance.name, "Mia", "Someday", "7:00 PM", "9:00 PM", "DL - Studio 4", "30"]]);
      expect(await bookingsMorning(env, new Date("2099-01-06T13:40:00Z"))).toMatchObject({ posted: 0, waiting: 1 });
      expect(rest.posts).toEqual([]);
      sheet([good, ["", dance.name, "Mia", "1/14/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "30"]]);
      expect(await bookingsMorning(env, new Date("2099-01-07T13:40:00Z"))).toMatchObject({ posted: 0, waiting: 0 });
    });

    it("an unreadable row of this dance is pointed out on the panel", async () => {
      const { env, dance } = await withSheet();
      sheet([
        ["", dance.name, "Mia", "Someday", "7:00 PM", "9:00 PM", "DL - Studio 4", "60"],
        ["", "Loco", "Lianna", "1/13/2099", "7:30", "9:30", "DX - DX Lab 3", "48"],
      ]);
      await runBookingsTick(env, NOW);
      expect(panelOf(dance).content).toContain("couldn't read the date or time in booking sheet Studio Bookings - Winter 2099 row 2 (date)");
    });

    it("the morning: notes the schedule first, then posts a move, and never one that was undone", async () => {
      const { env, dance } = await withSheet(false);
      const channel = (await getLineup(env, dance.id))!.channel!.id;
      const inChannel = () => rest.posts.filter((p) => p.channel === channel);
      rest.posts.length = 0;
      const jan12 = ["", dance.name, "Mia", "1/12/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "20"];
      sheet([jan12]);
      expect(await bookingsMorning(env, NOW)).toMatchObject({ posted: 0, baselines: 1 });
      expect(inChannel()).toEqual([]);

      // Moved and moved back before the morning: nothing to say.
      sheet([["", dance.name, "Mia", "1/14/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "20"]]);
      await runBookingsTick(env, NOW);
      sheet([jan12]);
      expect(await bookingsMorning(env, new Date("2099-01-06T13:40:00Z"))).toMatchObject({ posted: 0, baselines: 0 });

      // Moved for real: posted once, tagging the final dancers. An edit from the last
      // 12 hours waits for the next morning.
      sheet([["", dance.name, "Mia", "1/14/2099", "6:00 PM", "8:30 PM", "DX - DX Lab 3", "20"]]);
      await runBookingsTick(env, new Date("2099-01-07T07:00:00Z"));
      expect(await bookingsMorning(env, new Date("2099-01-07T13:00:00Z"))).toMatchObject({ posted: 0, waiting: 1 });
      expect(await bookingsMorning(env, new Date("2099-01-07T15:40:00Z"))).toMatchObject({ posted: 1, baselines: 0 });
      const post = inChannel().at(-1)!.payload as { content: string; allowed_mentions: unknown };
      expect(post.content).toContain("<@200> <@201>");
      expect(post.content).toContain("Rehearsal moved: Mon Jan 12 7-9pm Dance Loft Studio 4 → **Wed Jan 14 6-8:30pm Dance Exchange DX Lab 3**");
      expect(post.allowed_mentions).toEqual({ parse: [], users: ["200", "201"] });
      expect(await bookingsMorning(env, new Date("2099-01-08T13:40:00Z"))).toMatchObject({ posted: 0, baselines: 0 });
    });

    it("with schedule posts off (the default), the morning posts nothing, and switching them on later posts nothing old", async () => {
      const { env, dance } = await withSheet(false, false);
      const channel = (await getLineup(env, dance.id))!.channel!.id;
      const inChannel = () => rest.posts.filter((p) => p.channel === channel);
      rest.posts.length = 0;
      sheet([["", dance.name, "Mia", "1/12/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "20"]]);
      expect(await bookingsMorning(env, NOW)).toMatchObject({ posted: 0, baselines: 1 });
      // A free space typed by hand, at the same time: a change, but not posted.
      sheet([["", dance.name, "Mia", "1/12/2099", "7:00 PM", "9:00 PM", "Katzen", "0"]]);
      await runBookingsTick(env, new Date("2099-01-06T01:00:00Z"));
      expect(await bookingsMorning(env, new Date("2099-01-06T13:40:00Z"))).toMatchObject({ posted: 0 });
      expect(inChannel()).toEqual([]);
      // Switched on: the change already noted isn't posted.
      env.store.set("config:features.dance_schedule_posts", "true");
      expect(await bookingsMorning(env, new Date("2099-01-07T13:40:00Z"))).toMatchObject({ posted: 0 });
      expect(inChannel()).toEqual([]);
      // A new change after that is posted.
      sheet([["", dance.name, "Mia", "1/13/2099", "7:00 PM", "9:00 PM", "Katzen", "0"]]);
      await runBookingsTick(env, new Date("2099-01-08T01:00:00Z"));
      expect(await bookingsMorning(env, new Date("2099-01-08T13:40:00Z"))).toMatchObject({ posted: 1 });
      expect(inChannel().at(-1)!.payload.content).toContain("Rehearsal moved: Mon Jan 12 7-9pm Katzen → **Tue Jan 13 7-9pm Katzen**");
    });

    it("after the lock, changes tag the dance role; the lock nudges start on the first booked rehearsal", async () => {
      const { env, id, ctx, settle, dance } = await withSheet(false);
      const thread = () => rest.posts.filter((p) => p.channel === dance.threadId).map((p) => p.payload.content ?? "");
      // Booked before the dance's own start date (2099-01-10).
      sheet([["", dance.name, "Mia", "1/8/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "20"]]);
      await bookingsMorning(env, NOW);
      expect(await runDancesDaily(env, new Date("2099-01-08T13:40:00Z"))).toMatchObject({ lockNudges: 1 });
      expect(thread().at(-1)).toContain("lineup isn't locked yet");

      await routeDanceInteraction(env, press(danceCustomId("lockyes", id), member(LEADER)), ctx);
      await settle();
      expect(panelOf(dance).content).toContain("## 🔒 Locked by");
      expect(panelOf(dance).content).toContain("Studios booked so far (from the booking sheet): **$20** · Deposits cover: **$50**");
      sheet([
        ["", dance.name, "Mia", "1/8/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "20"],
        ["", dance.name, "Mia", "1/15/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "20"],
      ]);
      await runBookingsTick(env, new Date("2099-01-08T20:00:00Z"));
      expect(await bookingsMorning(env, new Date("2099-01-09T13:40:00Z"))).toMatchObject({ posted: 1, baselines: 0 });
      const channel = (await getLineup(env, dance.id))!.channel!.id;
      const post = rest.posts.filter((p) => p.channel === channel).at(-1)!.payload as { content: string; allowed_mentions: unknown };
      expect(post.content).toContain("<@&role-1>");
      expect(post.content).toContain("New rehearsal: **Thu Jan 15 7-9pm Dance Loft Studio 4**");
      expect(post.allowed_mentions).toEqual({ parse: [], roles: ["role-1"] });
    });

    it("sheet edits, checks and mornings in any order: a morning posts exactly when the schedule differs from what dancers were told", async () => {
      for (let seed = 1; seed <= 20; seed++) {
        let x = seed;
        const rand = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
        const { env, dance } = await withSheet(false);
        const channel = (await getLineup(env, dance.id))!.channel!.id;
        const days = ["1/20/2099", "1/21/2099", "1/22/2099", "1/23/2099"];
        let current: string[][] = [];
        // Another dance's row, so the sheet never reads as empty.
        const other = ["", "Loco", "Lianna", "1/13/2099", "7:30", "9:30", "DX - DX Lab 3", "48"];
        sheet([other]);
        let told: string | null = null;
        // What the bot last read, and when it changed: the morning holds edits under 8 hours old.
        let seen = JSON.stringify([]);
        let seenAt = 0;
        let day = 5;
        const key = () => JSON.stringify([...current].map((c) => `${c[3]}${c[4]}${c[6]}`).sort());
        for (let step = 0; step < 25; step++) {
          const r = rand();
          if (r < 0.5) {
            // A leader edits the sheet: add, remove or move a row.
            const k = Math.floor(rand() * 3);
            if (k === 0 || current.length === 0) current = [...current, ["", dance.name, "Mia", days[Math.floor(rand() * 4)]!, "7:00 PM", "9:00 PM", "DL - Studio 4", "20"]];
            else if (k === 1) current = current.slice(1);
            else current = [["", dance.name, "Mia", days[Math.floor(rand() * 4)]!, "6:00 PM", "8:00 PM", "DX - DX Lab 3", "20"], ...current.slice(1)];
            sheet([other, ...current]);
          } else if (r < 0.7) {
            const at = new Date(`2099-01-${String(day).padStart(2, "0")}T15:00:00Z`);
            await runBookingsTick(env, at);
            if (key() !== seen) [seen, seenAt] = [key(), at.getTime()];
          } else {
            const before = rest.posts.filter((p) => p.channel === channel).length;
            day++;
            const at = new Date(`2099-01-${String(day).padStart(2, "0")}T13:40:00Z`);
            const res = await bookingsMorning(env, at);
            const posted = rest.posts.filter((p) => p.channel === channel).length - before;
            if (key() !== seen) [seen, seenAt] = [key(), at.getTime()];
            if (told === null) {
              // Scheduling before step 4 came on: the first morning only notes where things stand.
              expect(res.baselines).toBe(1);
              expect(posted).toBe(0);
              told = seen;
            } else if (seen === told) {
              expect(posted).toBe(0);
            } else if (at.getTime() - seenAt < 8 * 3600e3) {
              expect(posted).toBe(0);
            } else {
              expect(posted).toBe(1);
              told = seen;
            }
          }
        }
      }
    });

    it("switching it on from /dance setup reads the sheet and shows the cost", async () => {
      const { env, dance } = await scheduled();
      env.store.set("config:dances.booking_url", "https://docs.google.com/spreadsheets/d/abc/edit");
      sheet([["", dance.name, "Mia", "1/12/2099", "7:00 PM", "9:00 PM", "DL - Studio 4", "30"]]);
      const { ctx, settle } = makeCtx();
      await handleDanceCommand(env, command("setup", [{ name: "calendar_switched_on", type: 5, value: true }], member(DIRECTOR), "anywhere"), ctx);
      await settle();
      expect(rest.originals.at(-1)!.content).toContain("Read 1 booked rehearsal from the booking sheet");
      expect(panelOf(dance).content).toContain("Studios booked so far (from the booking sheet): **$30** · Deposits cover: **$50**");
      await handleDanceCommand(env, command("setup", [{ name: "calendar_switched_on", type: 5, value: false }], member(DIRECTOR), "anywhere"), ctx);
      await settle();
      expect(panelOf(dance).content).not.toContain("Cost");
    });
  });
});

describe("step 5: the automatic when2dance check", () => {
  /** A tab with every day of Jan and Feb 2099 in its own column, nothing coloured. */
  function blankTab(): Record<string, { c: number; r: string }> {
    const days: Record<string, { c: number; r: string }> = {};
    let c = 2;
    for (const [m, n] of [[1, 31], [2, 28]] as const) for (let d = 1; d <= n; d++) days[`${m}/${d}`] = { c: c++, r: "" };
    return days;
  }
  const MIMI = "201";
  const mimi = () => ({ ...member(MIMI), nick: "Mimi Glass" });

  async function switchOn(env: Env & { store: Map<string, string> }) {
    const { ctx, settle } = makeCtx();
    await handleDanceCommand(env, command("setup", [{ name: "when2dance_switched_on", type: 5, value: true }], member(DIRECTOR), "anywhere"), ctx);
    await settle();
    return rest.originals.at(-1)!.content!;
  }

  async function view(env: Env, id: string, who = mimi()) {
    const { ctx, settle } = makeCtx();
    const res = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), who as never), ctx))!);
    await settle();
    return res;
  }

  async function tap(env: Env, customId: string, who = mimi(), extra: Partial<Interaction["data"]> = {}) {
    const { ctx, settle } = makeCtx();
    const res = await body((await routeDanceInteraction(env, press(customId, who as never, extra), ctx))!);
    await settle();
    return res;
  }

  const dates = async (env: Env & { store: Map<string, string> }, id: string, user = MIMI) => env.store.get(`dance-dates:${id}:${user}`);

  it("changes nothing while switched off", async () => {
    const env = makeEnv();
    await setUp(env);
    apps.w2d.set("Mimi", blankTab());
    const id = await startDance(env);
    expect(apps.readWhen2dance).not.toHaveBeenCalled();
    const v = await view(env, id);
    expect(JSON.stringify(v.data?.components)).toContain("I've filled in when2dance");
    expect(JSON.stringify(v.data?.components)).not.toContain("w2dtab");
    expect(await runWhen2danceTick(env)).toEqual({ skipped: "switched off" });
  });

  it("ticks a dancer once their tab changes in the dance's dates, not for old highlights", async () => {
    const env = makeEnv();
    await setUp(env);
    const tab = blankTab();
    tab["1/15"] = { c: tab["1/15"]!.c, r: "4,5,6" }; // filled in long ago
    apps.w2d.set("Mimi", tab);
    apps.w2d.set("Mimi Old", blankTab());
    apps.w2d.set("Carter", blankTab());
    const report = await switchOn(env);
    expect(report).toContain("✅ The automatic when2dance check (step 5) is on. Found 3 people's tabs");

    const id = await startDance(env);
    expect([...env.store.keys()].filter((k) => k.startsWith(`dance-w2d-base:${id}:`))).toHaveLength(3);

    // The bot guesses the tab from their name; they confirm it.
    const first = await view(env, id);
    expect(first.data?.content).toContain("Is **Mimi** your tab?");
    expect(JSON.stringify(first.data?.components)).toContain("Yes, Mimi is my tab");
    expect(JSON.stringify(first.data?.components)).toContain("Carter");
    const saved = await tap(env, danceCustomId("w2dyes", id));
    expect(saved.data?.content).toContain("on your [when2dance](https://docs.google.com/w2d) tab (**Mimi**)");
    expect(saved.data?.content).toContain("ticks by itself");
    expect(env.store.get(`w2d-tab:${MIMI}`)).toContain('"Mimi"');

    // Nothing changed: no tick. The old highlight on 1/15 doesn't count.
    expect(await runWhen2danceTick(env)).toMatchObject({ waiting: 1, ticked: 0 });
    expect(await dates(env, id)).toBeUndefined();

    // A change outside the dance's dates doesn't count either.
    tab["1/2"] = { c: tab["1/2"]!.c, r: "7" };
    expect(await runWhen2danceTick(env)).toMatchObject({ ticked: 0 });

    // A change inside does, and the panel shows it.
    tab["2/3"] = { c: tab["2/3"]!.c, r: "8,9" };
    expect(await runWhen2danceTick(env)).toMatchObject({ ticked: 1 });
    expect(await dates(env, id)).toContain('"by":"bot"');
    const after = await view(env, id);
    expect(after.data?.content).toContain("✅ **1. when2dance**\nFill in Jan 10 to Feb 22");
    expect(JSON.stringify(after.data?.components)).not.toContain("w2dtab");

    // Once ticked, the tab isn't read again for this dance.
    apps.w2dReads.length = 0;
    expect(await runWhen2danceTick(env)).toMatchObject({ waiting: 0 });
    expect(apps.w2dReads.at(-1)?.tabs).toEqual([]);
  });

  it("Edit dance with new dates: ticks come off, the filled-in are tagged in the sign-up thread, and the check reads every tab afresh", async () => {
    const env = makeEnv();
    env.store.set("config:features.dance_deposit_edit", "true");
    await setUp(env);
    const tab = blankTab();
    apps.w2d.set("Mimi", tab);
    apps.w2d.set("Carter", blankTab());
    await switchOn(env);
    const id = await startDance(env);
    await view(env, id);
    await tap(env, danceCustomId("w2dyes", id));
    tab["2/3"] = { c: tab["2/3"]!.c, r: "8,9" };
    expect(await runWhen2danceTick(env)).toMatchObject({ ticked: 1 });

    rest.posts.length = 0;
    const form = (fields: Record<string, string | string[]>) => ({
      components: Object.entries(fields).map(([custom_id, v]) => ({ type: 18, component: Array.isArray(v) ? { custom_id, values: v } : { custom_id, value: v } })),
    });
    await tap(env, danceCustomId("ed1", id), member(LEADER) as never, form({ name: "Genie", deadline: ["2099-01-09"], dates: "Feb 1 2099 to Feb 20 2099", cast: "8" }) as never);
    expect(await dates(env, id)).toBeUndefined();
    const dance = (await getDance(env, id))!;
    const recheck = rest.posts.find((p) => p.channel === dance.signupPost!.threadId)!;
    expect(recheck.payload.content).toContain("🧪 Test dance, so nobody is pinged. 📅 **test-Genie** has new rehearsal dates: **Feb 1 to Feb 20**.");
    expect(recheck.payload.content).toContain("<@201>: you'd already filled in when2dance");
    expect((recheck.payload as { allowed_mentions?: unknown }).allowed_mentions).toEqual({ parse: [] });

    // Read afresh: the highlight already on 2/3 counts, though nothing changed and any_highlight is off.
    expect(await runWhen2danceTick(env)).toMatchObject({ ticked: 1 });
    expect(await dates(env, id)).toContain('"by":"bot"');
  });

  it("with when2dance_any_highlight, an old highlight in the dance's dates ticks it, and the up-to-date button is gone", async () => {
    const env = makeEnv();
    await setUp(env);
    const tab = blankTab();
    tab["1/15"] = { c: tab["1/15"]!.c, r: "4,5,6" }; // filled in long ago
    apps.w2d.set("Mimi", tab);
    apps.w2d.set("Carter", blankTab());
    await switchOn(env);
    env.store.set("config:features.dance_w2d_any_highlight", "true");
    const id = await startDance(env);
    const saved = await tap(env, danceCustomId("w2dyes", id));
    expect(JSON.stringify(saved.data?.components)).not.toContain("already up to date");
    expect(saved.data?.content).toContain("if you've already highlighted them, there's nothing more to do");
    expect(await runWhen2danceTick(env)).toMatchObject({ waiting: 1, ticked: 1 });
    expect(await dates(env, id)).toContain('"by":"bot"');
  });

  it("with when2dance_any_highlight, an empty tab, or highlights only outside the dates, doesn't tick", async () => {
    const env = makeEnv();
    await setUp(env);
    const tab = blankTab();
    tab["1/2"] = { c: tab["1/2"]!.c, r: "7" };
    apps.w2d.set("Mimi", tab);
    await switchOn(env);
    env.store.set("config:features.dance_w2d_any_highlight", "true");
    const id = await startDance(env);
    await tap(env, danceCustomId("w2dyes", id));
    expect(await runWhen2danceTick(env)).toMatchObject({ ticked: 0 });
    tab["2/3"] = { c: tab["2/3"]!.c, r: "8" };
    expect(await runWhen2danceTick(env)).toMatchObject({ ticked: 1 });
  });

  it("starts again without ticking when the sheet rolls over to a new month", async () => {
    const env = makeEnv();
    await setUp(env);
    const tab = blankTab();
    apps.w2d.set("Mimi", tab);
    await switchOn(env);
    const id = await startDance(env);
    await tap(env, danceCustomId("w2dyes", id));
    // Every date moves one column left, and its highlights with it.
    for (const d of Object.keys(tab)) tab[d] = { c: tab[d]!.c - 1, r: d === "2/1" ? "3" : "" };
    expect(await runWhen2danceTick(env)).toMatchObject({ moved: 1, ticked: 0 });
    tab["2/2"] = { c: tab["2/2"]!.c, r: "5" };
    expect(await runWhen2danceTick(env)).toMatchObject({ ticked: 1 });
  });

  it("lets a dancer pick another tab, press already up to date, or wait for a tab made later", async () => {
    const env = makeEnv();
    await setUp(env);
    apps.w2d.set("Mimi", blankTab());
    await switchOn(env);
    const id = await startDance(env);

    // Not my tab → the dropdown; picking a tab nobody has is refused.
    await tap(env, danceCustomId("w2dyes", id));
    const choosing = await tap(env, danceCustomId("w2dchange", id));
    expect(choosing.data?.content).toContain("Which tab is yours?");
    expect(JSON.stringify(choosing.data?.components)).toContain(danceCustomId("w2dtab", id, "0"));
    const refused = await tap(env, danceCustomId("w2dtab", id, "0"), mimi(), { values: ["Nobody"] });
    expect(refused.data?.content).toContain("Couldn't find that tab");

    // A tab made after the dance was posted: the list picks it up at the next
    // check, and it has no old highlights, so what she filled in counts.
    apps.w2d.set("Mimi G", blankTab());
    apps.w2d.get("Mimi G")!["1/20"] = { c: 21, r: "4" };
    await runWhen2danceTick(env);
    await tap(env, danceCustomId("w2dtab", id, "0"), mimi(), { values: ["Mimi G"] });
    expect(env.store.get(`w2d-tab:${MIMI}`)).toContain('"Mimi G"');
    expect(await runWhen2danceTick(env)).toMatchObject({ ticked: 1 });
    expect(await dates(env, id)).toBeDefined();
  });

  it("asks again when a saved tab is renamed, and counts from the first look at a tab missed at posting", async () => {
    const env = makeEnv();
    await setUp(env);
    apps.w2d.set("Mimi", blankTab());
    await switchOn(env);
    const id = await startDance(env);
    const yes = await view(env, id);
    const yesId = JSON.stringify(yes.data?.components).match(/dance\|w2dyes\|[^"]+/)![0];
    expect(yesId).toBe(danceCustomId("w2dyes", id, "Mimi"));
    await tap(env, yesId);

    // Renamed: her saved tab is gone, so she's asked to pick again.
    apps.w2d.set("Mimi G", apps.w2d.get("Mimi")!);
    apps.w2d.delete("Mimi");
    await runWhen2danceTick(env);
    const again = await view(env, id);
    expect(again.data?.content).toContain("Your tab **Mimi** isn't on the sheet any more");
    expect(JSON.stringify(again.data?.components)).toContain("w2dtab");

    // "Mimi G" existed (as Mimi) when the dance was posted but under another
    // name, so the bot hadn't noted it: changes count from its first look.
    apps.w2d.get("Mimi G")!["1/12"] = { c: 13, r: "5" };
    await tap(env, danceCustomId("w2dtab", id, "0"), mimi(), { values: ["Mimi G"] });
    env.store.set(`dance-w2d-names:${id}`, JSON.stringify(["Mimi G"])); // as if it had been there under this name
    expect(await runWhen2danceTick(env)).toMatchObject({ baselines: 1, ticked: 0 });
    apps.w2d.get("Mimi G")!["1/13"] = { c: 14, r: "5" };
    expect(await runWhen2danceTick(env)).toMatchObject({ ticked: 1 });

    // The panel shows the tick straight away.
    const panel = [...rest.edits.entries()].filter(([k]) => k.startsWith("leader-thread/")).at(-1)![1].content!;
    expect(panel).toContain(`<@${MIMI}>: deposit`);
    expect(panel).not.toContain(`<@${MIMI}>: when2dance`);
  });

  it("notes a month that appears on the sheet as it is, then counts colouring in it", async () => {
    const env = makeEnv();
    await setUp(env);
    const tab = blankTab();
    for (const d of Object.keys(tab)) if (d.startsWith("2/")) delete tab[d]; // February isn't on the sheet yet
    apps.w2d.set("Mimi", tab);
    await switchOn(env);
    const id = await startDance(env);
    await tap(env, danceCustomId("w2dyes", id, "Mimi"));
    // February appears, with colours carried over: not her doing.
    for (let d = 1; d <= 28; d++) tab[`2/${d}`] = { c: 40 + d, r: d === 3 ? "9" : "" };
    expect(await runWhen2danceTick(env)).toMatchObject({ ticked: 0 });
    tab["2/4"] = { c: 44, r: "6" };
    expect(await runWhen2danceTick(env)).toMatchObject({ ticked: 1 });
  });

  it("dancers confirming tabs, editing, pressing and the check in any order: ticks exactly when they should", async () => {
    const seeds = Number(process.env.FUZZ_SEEDS ?? 30);
    for (let seed = 1; seed <= seeds; seed++) {
      let x = seed;
      const rand = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
      const env = makeEnv();
      await setUp(env, seed % 2 === 0);
      const names = { "201": "Ann", "202": "Bo", "203": "Cy" } as Record<string, string>;
      for (const n of Object.values(names)) apps.w2d.set(n, blankTab());
      await switchOn(env);
      const id = await startDance(env);
      const model = new Map(Object.keys(names).map((d) => [d, { signed: false, tab: false, changed: false, done: false }]));
      for (let step = 0; step < 25; step++) {
        const d = Object.keys(names)[Math.floor(rand() * 3)]!;
        const who = { ...member(d), nick: names[d]! };
        const m = model.get(d)!;
        const pick = Math.floor(rand() * 6);
        if (pick === 0) {
          await view(env, id, who);
          m.signed = true;
        } else if (pick === 1) {
          await tap(env, danceCustomId("w2dyes", id), who);
          m.signed = m.tab = true;
        } else if (pick === 2) {
          // An edit in the dance's dates: a new row coloured each time, so it always differs.
          const day = apps.w2d.get(names[d]!)!["1/" + (10 + Math.floor(rand() * 20))]!;
          day.r = day.r ? `${day.r},${step + 3}` : String(step + 3);
          m.changed = true;
        } else if (pick === 3) {
          // Outside the dates: never counts.
          const day = apps.w2d.get(names[d]!)!["1/" + (1 + Math.floor(rand() * 8))]!;
          day.r = day.r ? `${day.r},${step + 3}` : String(step + 3);
        } else if (pick === 4) {
          await tap(env, danceCustomId("dates", id), who);
          m.signed = m.done = true;
        } else {
          await runWhen2danceTick(env);
          for (const mm of model.values()) if (mm.signed && mm.tab && mm.changed) mm.done = true;
        }
      }
      const views = await listSignups(env, id);
      for (const [d, m] of model) {
        const v = views.find((y) => y.signup.userId === d);
        expect(!!v, `seed ${seed} ${d} signed`).toBe(m.signed);
        if (v) expect(!!v.signup.datesAt, `seed ${seed} ${d} ticked`).toBe(m.done);
      }
    }
  });

  it("works for someone whose name matches no tab, and for a dance with no when2dance", async () => {
    const env = makeEnv();
    await setUp(env);
    apps.w2d.set("Carter", blankTab());
    await switchOn(env);
    const id = await startDance(env);
    const v = await view(env, id, { ...member("202"), nick: "Zed" } as never);
    expect(v.data?.content).toContain("Which tab is yours?");
    expect(JSON.stringify(v.data?.components)).not.toContain("w2dyes");

    // No tab yet: Make my tab copies TEMPLATE under her first name and links it.
    expect(JSON.stringify(v.data?.components)).toContain(danceCustomId("w2dmake", id));
    const zed = { ...member("202"), nick: "Zed Q" } as never;
    const made = await tap(env, danceCustomId("w2dmake", id), zed);
    expect(made.type).toBe(6);
    expect(apps.createWhen2danceTab).toHaveBeenLastCalledWith(expect.anything(), { spreadsheet: "https://docs.google.com/w2d", names: ["Zed", "Zed Q"], userId: "202" });
    expect(env.store.get("w2d-tab:202")).toContain('"Zed"');
    expect(rest.originals.at(-1)!.content).toContain("Made your when2dance tab, **Zed**: [open it](https://docs.google.com/w2d#gid=77)");
    // Made after posting, so anything she colours in counts.
    apps.w2d.get("Zed")!["1/15"] = { c: 16, r: "4" };
    expect(await runWhen2danceTick(env)).toMatchObject({ ticked: 1 });
    // Someone else whose first name is already a tab gets their whole name; a third Zed with no other name is told.
    await tap(env, danceCustomId("w2dmake", id), { ...member("203"), nick: "Zed Two" } as never);
    expect(env.store.get("w2d-tab:203")).toContain('"Zed Two"');
    await tap(env, danceCustomId("w2dmake", id), { ...member("204"), nick: "zed" } as never);
    expect(rest.originals.at(-1)!.content).toContain("There are already tabs called **zed**");
    expect(env.store.get("w2d-tab:204")).toBeUndefined();
    // Pressing again after a press the bot gave up waiting on gives back the same tab.
    env.store.delete("w2d-tab:202");
    await tap(env, danceCustomId("w2dmake", id), zed);
    expect(rest.originals.at(-1)!.content).toContain("Found the tab made for you, **Zed**");
    const emoji = await tap(env, danceCustomId("w2dmake", id), { ...member("205"), nick: "🌸" } as never);
    expect(emoji.data?.content).toContain("can't be used as a tab name");

    const noW2d = await startDance(env, [...NEW.filter((o) => o.name !== "name"), { name: "name", type: 3, value: "Loco" }, { name: "uses_when2dance", type: 5, value: false }]);
    const v2 = await view(env, noW2d);
    expect(JSON.stringify(v2.data?.components ?? [])).not.toContain("w2d");
  });
});

describe("past dances in the dance counts", () => {
  it("loading matches names to members, and they count for 6 months after their month", async () => {
    const env = makeEnv();
    const { loaded, unmatched } = await loadPastDances(env, new Date("2026-12-22T00:00:00Z"));
    expect(loaded.dances.find((d) => d.dance === "Hypnotize")?.userIds).toEqual(["200"]);
    expect(unmatched).toContain("Ivy (La Vie en Rose, 2.0, Odd Eye, Hypnotize)");
    // Mimi: La Vie en Rose, 2.0 (June), Cliche, Odd Eye, GGWB, Hypnotize.
    expect((await danceCounts(env, "x", new Date("2026-12-22T00:00:00Z")))?.get("200")).toBe(6);
    // By late June 2027 only Hypnotize (December) is left.
    expect((await danceCounts(env, "x", new Date("2027-06-20T00:00:00Z")))?.get("200")).toBe(1);
    // Seto Kaiba: La Vie en Rose, First, Diamonds.
    expect((await danceCounts(env, "x", new Date("2026-12-22T00:00:00Z")))?.get("201")).toBe(3);
  });
});

describe("step 6: Venmo", () => {
  const email = (id: string, payer: string, dollars: number, note: string) => ({
    id,
    date: "2026-12-21T20:00:00Z",
    subject: `${payer} paid you $${dollars}.00`,
    body: `${payer} paid you\n\n$\n${dollars}\n00\n${note}\n\nSee transaction\nTransaction ID\n${id.toUpperCase()}XYZ123\n`,
  });
  const deposits = () => rest.posts.filter((p) => p.channel === "member-deposits");

  async function venmoDance(test = false) {
    const env = makeEnv();
    env.store.set("config:features.dance_venmo", "true");
    await setUp(env, test);
    const id = await startDance(env);
    const dance = (await getDance(env, id))!;
    const { ctx, settle } = makeCtx();
    for (const d of ["200", "201"]) {
      await routeDanceInteraction(env, press(danceCustomId("signup", id), member(d)), ctx);
      await settle();
    }
    apps.venmo = [];
    rest.posts.length = 0;
    return { env, id, dance, ctx, settle };
  }

  it("off by default: nothing is read", async () => {
    const env = makeEnv();
    expect(await runVenmoTick(env)).toEqual({ skipped: "switched off" });
  });

  it("ticks a matching payment once, says so in #member-deposits, and the sign-up post tells dancers it's automatic", async () => {
    const { env, id, dance } = await venmoDance();
    apps.venmo = [email("a1", "u200", 25, dance.name)];
    expect(await runVenmoTick(env)).toMatchObject({ ticked: 1, asked: 0 });
    const views = await listSignups(env, id);
    expect(views.find((v) => v.signup.userId === "200")?.receipt).toMatchObject({ by: "venmo", venmo: { cents: 2500, payer: "u200" } });
    expect(deposits().at(-1)!.payload.content).toContain("Ticked <@200>'s **Genie** deposit");
    // Read again on the next check: already handled.
    expect(await runVenmoTick(env)).toMatchObject({ ticked: 0, asked: 0 });
    expect(deposits()).toHaveLength(1);
  });

  it("an unmatched payment asks the directors; picking the dance, then who paid, ticks it and remembers the name", async () => {
    const { env, id, dance, ctx, settle } = await venmoDance();
    apps.venmo = [email("b1", "Jo Smith", 25, "for the dance")];
    expect(await runVenmoTick(env)).toMatchObject({ ticked: 0, asked: 1 });
    const ask = deposits().at(-1)!.payload;
    expect(ask.content).toContain(`doesn't name an open dance`);
    const pid = JSON.stringify(ask.components).match(/venmo\|dance\|([^"|]+)/)![1]!;

    // Only directors.
    const notDirector = await body((await routeVenmoInteraction(env, press(`venmo|dance|${pid}`, member("200"), { values: [id] }), ctx))!);
    expect(notDirector.data?.content).toContain("Only directors");

    await routeVenmoInteraction(env, press(`venmo|dance|${pid}`, member(DIRECTOR), { values: [id] }), ctx);
    await settle();
    expect(JSON.stringify(rest.originals.at(-1)?.components)).toContain(`venmo|who|${pid}|${id}`);
    const who = await body((await routeVenmoInteraction(env, press(`venmo|who|${pid}|${id}`, member(DIRECTOR), { values: ["201"] }), ctx))!);
    expect(who.type).toBe(6);
    await settle();
    expect(rest.originals.at(-1)?.content).toContain(`Ticked <@201>'s **${dance.name}** deposit, picked by <@${DIRECTOR}>`);
    // Sorted out: a second pick is refused.
    const again = await body((await routeVenmoInteraction(env, press(`venmo|skip|${pid}`, member(DIRECTOR)), ctx))!);
    expect(again.data?.content).toContain("already sorted");
    expect((await listSignups(env, id)).find((v) => v.signup.userId === "201")?.receipt).toMatchObject({ by: DIRECTOR });
    expect(env.store.get("venmo-name:josmith")).toBe("201");
  });

  it("short payments and second payments are asked about, not ticked", async () => {
    const { env, dance } = await venmoDance();
    apps.venmo = [email("c1", "u200", 10, dance.name)];
    await runVenmoTick(env);
    expect(deposits().at(-1)!.payload.content).toContain("it's $10, but the deposit is $25");
    apps.venmo = [email("c2", "u201", 25, dance.name), email("c3", "u201", 25, dance.name)];
    expect(await runVenmoTick(env)).toMatchObject({ ticked: 1, asked: 1 });
    expect(deposits().at(-1)!.payload.content).toContain("already received");
  });

  it("random payments and checks: each email is handled exactly once, and only a full payment from a signed-up name ticks", async () => {
    const seeds = Number(process.env.FUZZ_SEEDS ?? 15);
    for (let seed = 1; seed <= seeds; seed++) {
      let x = seed;
      const rand = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
      const { env, id, dance } = await venmoDance();
      const sent: ReturnType<typeof email>[] = [];
      const ticked = new Set<string>();
      let n = 0;
      for (let step = 0; step < 20; step++) {
        const r = rand();
        if (r < 0.5) {
          const payer = ["u200", "u201", "Jo Smith"][Math.floor(rand() * 3)]!;
          const dollars = rand() < 0.8 ? 25 : 10;
          const note = rand() < 0.8 ? dance.name : "studio";
          sent.push(email(`f${seed}x${n++}`, payer, dollars, note));
        } else {
          apps.venmo = [...sent].reverse();
          await runVenmoTick(env);
          // Exactly one post per email seen so far.
          expect(deposits()).toHaveLength(sent.length);
          for (const e of sent) {
            const payer = e.subject.split(" paid")[0]!;
            const full = e.subject.includes("$25") && e.body.includes(dance.name);
            const who = payer === "u200" ? "200" : payer === "u201" ? "201" : null;
            if (full && who && !ticked.has(who)) ticked.add(who);
          }
          const receipts = (await listSignups(env, id)).filter((v) => v.receipt).map((v) => v.signup.userId).sort();
          expect(receipts).toEqual([...ticked].sort());
        }
      }
    }
  });

  it("Sign up loses Paid by Venmo; a test dance has Simulate Venmo payment, which only ever matches test dances", async () => {
    const { env, id, dance, ctx, settle } = await venmoDance(true);
    const view = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), member("200")), ctx))!);
    expect(JSON.stringify(view.data?.components)).not.toContain("Paid by Venmo");
    expect(JSON.stringify(view.data?.components)).toContain(danceCustomId("vmsim", id));
    const modal = await body((await routeDanceInteraction(env, press(danceCustomId("vmsim", id), member("200")), ctx))!);
    expect(modal.type).toBe(9);
    const field = (custom_id: string, value: string) => ({ type: 1, components: [{ type: 4, custom_id, value }] });
    const res = await body(
      (await routeDanceInteraction(
        env,
        press(danceCustomId("vmsimsave", id), member("200"), { components: [field("payer", "u200"), field("amount", "25"), field("note", dance.name)] as never }),
        ctx,
      ))!,
    );
    expect(res.type).toBe(5);
    await settle();
    expect(rest.originals.at(-1)?.content).toContain("ticked <@200>'s deposit");
    expect((await listSignups(env, id)).find((v) => v.signup.userId === "200")?.receipt).toMatchObject({ by: "venmo" });
  });
});


describe("step 7: Active, the final check, and finishing", () => {
  /** A locked test dance (Ann 200 and Bo 201) whose channel sits in Confirmed Dances. */
  async function locked(opts: { finishOn?: boolean } = {}) {
    const env = makeEnv();
    env.store.set("config:features.dance_lineup", "true");
    env.store.set("config:features.dance_lock", "true");
    if (opts.finishOn !== false) env.store.set("config:features.dance_finish", "true");
    await setUp(env);
    const id = await startDance(env);
    const { ctx, settle } = makeCtx();
    env.store.set(
      `dance-lineup:${id}`,
      JSON.stringify({
        danceId: id, picked: ["200", "201"], names: { "200": "Ann", "201": "Bo" }, updatedAt: "", updatedBy: LEADER,
        approved: { by: DIRECTOR, at: "", picked: ["200", "201"] },
      }),
    );
    await routeDanceInteraction(env, press(danceCustomId("channel", id), member(LEADER)), ctx);
    await settle();
    await routeDanceInteraction(env, press(danceCustomId("lockyes", id), member(LEADER)), ctx);
    await settle();
    rest.parents.set("new-test-genie", "5");
    rest.moves.length = 0;
    return { env, id, ctx, settle, dance: (await getDance(env, id))! };
  }

  const panelOf = (dance: { panel?: { channelId: string; messageId: string } }) =>
    rest.edits.get(`${dance.panel!.channelId}/${dance.panel!.messageId}`)! as { content?: string; components?: { components: { custom_id?: string; disabled?: boolean }[] }[] };
  const cardOf = (dance: { card?: { channelId: string; messageId: string } }) => rest.edits.get(`${dance.card!.channelId}/${dance.card!.messageId}`)!;
  const threadPosts = (dance: { threadId?: string }) => rest.posts.filter((p) => p.channel === dance.threadId);
  const castOf = (env: { store: Map<string, string> }, id: string) => JSON.parse(env.store.get(`dance-cast:${id}`)!);

  it("is off by default: nothing is read or moved", async () => {
    const { env } = await locked({ finishOn: false });
    rest.parents.set("new-test-genie", "7");
    expect(await runFinishTick(env)).toEqual({ skipped: "switched off" });
    expect(rest.moves).toEqual([]);
  });

  it("a dance already in Finished when it's switched on is left alone; one already in Promoting gets its check", async () => {
    const { env, dance } = await locked();
    rest.parents.set("new-test-genie", "8");
    expect(await runFinishTick(env)).toMatchObject({ bounced: 0, finished: 0 });
    await runFinishTick(env);
    expect(rest.moves).toEqual([]);
    expect(rest.deletedRoles).toEqual([]);
    rest.parents.set("new-test-genie", "7");
    expect(await runFinishTick(env)).toMatchObject({ checks: 1 });
    expect(threadPosts(dance).at(-1)!.payload.content).toContain("moved to Promoting");
  });

  it("a final check that couldn't be posted is tried again next time", async () => {
    const { env, id } = await locked();
    rest.parents.set("new-test-genie", "7");
    rest.postMessage.mockRejectedValueOnce(new Error("Discord 500"));
    expect((await runFinishTick(env)).failed).toHaveLength(1);
    expect(castOf(env, id).finalCheck.failed).toBe(true);
    expect(await runFinishTick(env)).toMatchObject({ checks: 1 });
  });

  it("moves to Active on the first rehearsal day, once, and not before", async () => {
    const { env, id } = await locked();
    env.store.set("config:features.dance_calendar", "true");
    const snap = (date: string) => JSON.stringify({ danceId: id, rehearsals: [{ date, start: "14:00", end: "16:30", studio: "DL - Studio 4", cost: 60 }], cost: 60, readAt: "" });
    env.store.set(`dance-bookings:${id}`, snap("2099-01-10"));
    await runFinishTick(env, new Date("2099-01-09T15:00:00Z"));
    expect(rest.moves).toEqual([]);
    await runFinishTick(env, new Date("2099-01-10T15:00:00Z"));
    expect(rest.moves).toEqual(["new-test-genie>6"]);
    // The card follows: it names Active Dances now.
    const dance = JSON.parse(env.store.get(`dance:${id}`)!);
    expect((rest.edits.get(`${dance.card!.channelId}/${dance.card!.messageId}`) as { content?: string }).content).toContain("📁 **Channel category:** Active Dances");
    // Dragged back by hand: the bot leaves it.
    rest.parents.set("new-test-genie", "5");
    await runFinishTick(env, new Date("2099-01-11T15:00:00Z"));
    expect(rest.moves).toEqual(["new-test-genie>6"]);
  });

  it("/dance setup's diagnosis says why a dance hasn't moved to Active", async () => {
    const { env, id } = await locked();
    const lines = async (now: string) => (await finishDiagnosis(env, new Date(now))).map((l) => l.line).join("\n");
    expect(await lines("2099-01-09T15:00:00Z")).toContain("calendar (step 4) is off");
    env.store.set("config:features.dance_calendar", "true");
    expect(await lines("2099-01-09T15:00:00Z")).toContain("hasn't read any booking sheet rows");
    env.store.set(`dance-bookings:${id}`, JSON.stringify({ danceId: id, rehearsals: [{ date: "2099-01-10", start: "14:00", end: "16:30", studio: "DL - Studio 4", cost: 60 }], cost: 60, readAt: "2099-01-09T00:00:00Z" }));
    expect(await lines("2099-01-09T15:00:00Z")).toContain("first rehearsal day, 2099-01-10");
    expect(await lines("2099-01-10T15:00:00Z")).toContain("moves to Active at the next 15-minute check");
    expect(await lines("2099-01-10T15:00:00Z")).toContain("hasn't run since this update");
    rest.moveChannel.mockRejectedValueOnce(new Error("Missing Permissions"));
    await runFinishTick(env, new Date("2099-01-10T15:00:00Z"));
    expect(await lines("2099-01-10T15:05:00Z")).toContain("hit a problem: test-Genie: Missing Permissions");
    await runFinishTick(env, new Date("2099-01-10T15:00:00Z"));
    expect(await lines("2099-01-10T15:05:00Z")).toContain("ran 5 min ago");
    rest.parents.set("new-test-genie", "5");
    expect(await lines("2099-01-11T15:00:00Z")).toContain("already moved it to Active once");
    rest.parents.set("new-test-genie", "7");
    await runFinishTick(env, new Date("2099-01-11T15:00:00Z"));
    rest.parents.set("new-test-genie", "5");
    expect(await lines("2099-01-12T15:00:00Z")).toContain("already reached Promoting once");
    rest.parents.set("new-test-genie", "8");
    expect(await lines("2099-01-12T15:00:00Z")).toContain("Finishes at the next check if confirmed");
    env.store.set(`dance-cast:${id}`, JSON.stringify({ ...castOf(env, id), seenIn: "finished" }));
    expect(await lines("2099-01-12T15:00:00Z")).toContain("leaving this one alone");
    expect((await finishDiagnosis(env, new Date(), { dance_finish: false })).map((l) => l.line).join()).toContain("finish_switched_on");
  });

  it("Promoting → final check; Finished too early → back to Promoting; confirm; Finish dance deletes the role", async () => {
    const { env, id, ctx, settle, dance } = await locked();
    env.store.set("config:features.dance_calendar", "true");
    env.store.set(`dance-bookings:${id}`, JSON.stringify({ danceId: id, rehearsals: [{ date: "2099-01-10", start: "14:00", end: "16:30", studio: "DL - Studio 4", cost: 145 }], cost: 145, readAt: "" }));
    // Finish is refused before the final check.
    await routeDanceInteraction(env, press(danceCustomId("finishyes", id), member(LEADER)), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("Confirm the final dancers");

    rest.parents.set("new-test-genie", "7");
    expect(await runFinishTick(env)).toMatchObject({ checks: 1 });
    const check = threadPosts(dance).at(-1)!;
    expect(check.payload.content).toContain("**test-Genie** moved to Promoting");
    expect(check.payload.content).toContain("**Final dancers (2)**: <@200>, <@201>");
    expect(check.payload.content).toContain("Sat Jan 10 2-4:30pm Dance Loft Studio 4 · $145");
    expect(check.payload.content).not.toContain("YouTube");
    // The confirm button is on the control panel, not on this message.
    expect(JSON.stringify(check.payload.components ?? [])).not.toContain("dance|confirm|");
    expect(check.payload.content).toContain("on your control panel");
    // A test dance tags nobody.
    expect((check.payload as { allowed_mentions?: unknown }).allowed_mentions).toEqual({ parse: [] });
    expect(cardOf(dance).content).toContain("**👉 ✅ Final check**");
    const finishBtn = panelOf(dance).components!.flatMap((r) => r.components).find((c) => c.custom_id === `dance|finish|${id}`)!;
    expect(finishBtn.disabled).toBe(true);
    // Only once.
    const before = rest.posts.length;
    await runFinishTick(env);
    expect(rest.posts.length).toBe(before);

    // Dragged to Finished before confirming: moved back, leader told again.
    rest.parents.set("new-test-genie", "8");
    expect(await runFinishTick(env)).toMatchObject({ bounced: 1 });
    expect(rest.moves.at(-1)).toBe("new-test-genie>7");
    expect(threadPosts(dance).at(-1)!.payload.content).toContain("before the final check, so the bot moved it back to Promoting");
    expect(rest.deletedRoles).toEqual([]);

    // Confirm, then a change to Final dancers needs confirming again.
    await routeDanceInteraction(env, press(danceCustomId("confirm", id), member(LEADER)), ctx);
    await settle();
    expect(castOf(env, id).confirmed.final).toEqual(["200", "201"]);
    expect(threadPosts(dance).at(-1)!.payload.content).toContain("confirmed the final dancers (2) and booked studios ($145)");
    await routeDanceInteraction(env, press(danceCustomId("final", id), member(LEADER), { values: ["200"] }), ctx);
    await settle();
    expect(castOf(env, id).confirmed).toBeUndefined();
    expect(rest.originals.at(-1)!.content).toContain("needs confirming again");
    // The same ticks again change nothing, so a confirmation stays.
    await routeDanceInteraction(env, press(danceCustomId("confirm", id), member(LEADER)), ctx);
    await settle();
    await routeDanceInteraction(env, press(danceCustomId("final", id), member(LEADER), { values: ["200"] }), ctx);
    await settle();
    expect(castOf(env, id).confirmed.final).toEqual(["200"]);
    expect(panelOf(dance).components!.flatMap((r) => r.components).find((c) => c.custom_id === `dance|finish|${id}`)!.disabled).toBeUndefined();

    const counts = (await danceCounts(env, "other", new Date()))!;
    expect(counts.get("200")).toBeUndefined(); // test dances never count
    // Finish dance asks first, then deletes the role and moves the channel.
    const ask = await body((await routeDanceInteraction(env, press(danceCustomId("finish", id), member(LEADER)), ctx))!);
    expect(JSON.stringify(ask.data?.components)).toContain(`dance|finishyes|${id}`);
    await routeDanceInteraction(env, press(danceCustomId("finishyes", id), member(LEADER)), ctx);
    await settle();
    expect(rest.deletedRoles).toEqual(["role-1"]);
    expect(rest.moves.at(-1)).toBe("new-test-genie>8");
    expect(threadPosts(dance).at(-1)!.payload.content).toContain("is finished");
    expect(cardOf(dance).content).toContain("**👉 🎬 Done**");
    expect(panelOf(dance).content).toContain("## 🎬 Finished");
    expect(panelOf(dance).components).toEqual([]);
    // Nothing changes after.
    await routeDanceInteraction(env, press(danceCustomId("final", id), member(LEADER), { values: ["200", "201"] }), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("finished");
    expect(await runFinishTick(env)).toMatchObject({ finished: 0 });
    expect(rest.deletedRoles).toHaveLength(1);
  });

  it("dragged to Finished once confirmed: finished, without moving it again", async () => {
    const { env, id, ctx, settle, dance } = await locked();
    rest.parents.set("new-test-genie", "7");
    await runFinishTick(env);
    // No booking sheet read: the check says to look by hand.
    expect(threadPosts(dance).at(-1)!.payload.content).toContain("hasn't read the booking sheet");
    await routeDanceInteraction(env, press(danceCustomId("confirm", id), member(DIRECTOR)), ctx);
    await settle();
    rest.parents.set("new-test-genie", "8");
    rest.moves.length = 0;
    expect(await runFinishTick(env)).toMatchObject({ finished: 1 });
    expect(rest.moves).toEqual([]);
    expect(rest.deletedRoles).toEqual(["role-1"]);
    expect(castOf(env, id).finished.by).toBe("channel");
  });

  it("a non-test dance counts its final dancers, as confirmed", async () => {
    const env = makeEnv();
    env.store.set("config:features.dance_lineup", "true");
    env.store.set("config:features.dance_lock", "true");
    env.store.set("config:features.dance_finish", "true");
    await setUp(env, false);
    const id = await startDance(env);
    env.store.set(`dance-cast:${id}`, JSON.stringify({
      danceId: id, pool: ["200", "201"], final: ["200"], names: {}, pays: {}, updatedAt: "",
      locked: { by: LEADER, at: new Date().toISOString() }, finalCheck: { at: "" }, confirmed: { by: LEADER, at: "", final: ["200"] },
    }));
    const counts = (await danceCounts(env, "other", new Date()))!;
    expect(counts.get("200")).toBe(1);
    expect(counts.get("201")).toBeUndefined();
  });

  it("drags, presses and checks in any order: the role goes only once a confirmed dance is finished", async () => {
    for (let seed = 1; seed <= 30; seed++) {
      let x = seed;
      const rand = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
      const { env, id, ctx, settle } = await locked();
      for (let step = 0; step < 16; step++) {
        const r = Math.floor(rand() * 6);
        const who = member(rand() < 0.5 ? LEADER : DIRECTOR);
        if (r === 0) rest.parents.set("new-test-genie", ["5", "6", "7", "8"][Math.floor(rand() * 4)]!);
        else if (r === 1) await runFinishTick(env);
        else if (r === 2) await routeDanceInteraction(env, press(danceCustomId("confirm", id), who), ctx);
        else if (r === 3) await routeDanceInteraction(env, press(danceCustomId("final", id), who, { values: ["200", "201"].filter(() => rand() < 0.7) }), ctx);
        else if (r === 4) await routeDanceInteraction(env, press(danceCustomId("finishyes", id), who), ctx);
        else await runFinishTick(env);
        await settle();
        const cast = castOf(env, id);
        if (cast.finished) expect(cast.confirmed, `seed ${seed}`).toBeTruthy();
        if (cast.confirmed) expect(cast.finalCheck, `seed ${seed}`).toBeTruthy();
        expect(rest.deletedRoles.length, `seed ${seed}`).toBe(cast.finished ? 1 : 0);
      }
      if (process.env.FINISH_STATS) {
        const c = castOf(env, id);
        console.log("finish", seed, !!c.finalCheck, !!c.confirmed, !!c.finished);
      }
      rest.deletedRoles.length = 0;
    }
  });
});


describe("step 8: settling the money", () => {
  /** A $25 test dance: 200, 201 and 202 signed up and paid (received); 200 and 201 picked; locked; channel in Confirmed. */
  async function lockedWithMoney() {
    const env = makeEnv();
    for (const f of ["dance_lineup", "dance_lock", "dance_finish", "dance_money", "dance_calendar"]) env.store.set(`config:features.${f}`, "true");
    await setUp(env);
    const id = await startDance(env);
    const { ctx, settle } = makeCtx();
    for (const d of ["200", "201", "202"]) {
      await routeDanceInteraction(env, press(danceCustomId("signup", id), member(d)), ctx);
      await routeDanceInteraction(env, press(danceCustomId("venmo", id), member(d)), ctx);
      await routeDanceInteraction(env, press(danceCustomId("recv", id, d), member(DIRECTOR)), ctx);
      await settle();
    }
    env.store.set(
      `dance-lineup:${id}`,
      JSON.stringify({
        danceId: id, picked: ["200", "201"], names: { "200": "Ann", "201": "Bo" }, updatedAt: "", updatedBy: LEADER,
        approved: { by: DIRECTOR, at: "", picked: ["200", "201"] },
      }),
    );
    await routeDanceInteraction(env, press(danceCustomId("channel", id), member(LEADER)), ctx);
    await settle();
    await routeDanceInteraction(env, press(danceCustomId("lockyes", id), member(LEADER)), ctx);
    await settle();
    rest.parents.set("new-test-genie", "5");
    return { env, id, ctx, settle, dance: (await getDance(env, id))! };
  }

  const threadPosts = (dance: { threadId?: string }) => rest.posts.filter((p) => p.channel === dance.threadId);
  const deposits = () => rest.posts.filter((p) => p.channel === "ch-member-deposits");
  const buttonIds = (payload: { components?: unknown[] }) => [...JSON.stringify(payload.components ?? []).matchAll(/"custom_id":"([^"]+)"/g)].map((m) => m[1]!);
  const dmPress = (customId: string, user: string) =>
    ({ id: "i", type: 3, token: "t", application_id: "a", channel_id: `dm-${user}`, message: { id: `dmmsg-${user}` }, user: { id: user, username: `u${user}` }, data: { custom_id: customId } }) as unknown as Interaction;
  const setCost = (env: { store: Map<string, string> }, id: string, cost: number) =>
    env.store.set(`dance-bookings:${id}`, JSON.stringify({ danceId: id, rehearsals: [{ date: "2099-01-10", start: "14:00", end: "16:30", studio: "DL - Studio 4", cost }], cost, readAt: "" }));

  async function finish(env: Env & { store: Map<string, string> }, id: string, ctx: ExecutionContext, settle: () => Promise<void>) {
    rest.parents.set("new-test-genie", "7");
    await runFinishTick(env);
    await routeDanceInteraction(env, press(danceCustomId("confirm", id), member(LEADER)), ctx);
    await settle();
    await routeDanceInteraction(env, press(danceCustomId("finishyes", id), member(LEADER)), ctx);
    await settle();
  }

  it("is off by default: nothing runs, and Lock lists deposits to note down as before", async () => {
    expect(await moneyMorning(makeEnv())).toEqual({ skipped: "switched off" });
    const env = makeEnv();
    env.store.set("config:features.dance_lineup", "true");
    env.store.set("config:features.dance_lock", "true");
    await setUp(env);
    const id = await startDance(env);
    const { ctx, settle } = makeCtx();
    await routeDanceInteraction(env, press(danceCustomId("signup", id), member("202")), ctx);
    await routeDanceInteraction(env, press(danceCustomId("venmo", id), member("202")), ctx);
    await routeDanceInteraction(env, press(danceCustomId("recv", id, "202"), member(DIRECTOR)), ctx);
    env.store.set(`dance-lineup:${id}`, JSON.stringify({ danceId: id, picked: ["200"], names: {}, updatedAt: "", updatedBy: LEADER, approved: { by: DIRECTOR, at: "", picked: ["200"] } }));
    await routeDanceInteraction(env, press(danceCustomId("channel", id), member(LEADER)), ctx);
    await settle();
    await routeDanceInteraction(env, press(danceCustomId("lockyes", id), member(LEADER)), ctx);
    await settle();
    expect(deposits().at(-1)!.payload.content).toContain("note these down");
  });

  it("not picked: a table for a director, nothing to dancers until Send; then the dancer chooses credit", async () => {
    const { env, id, ctx, settle } = await lockedWithMoney();
    const table = deposits().at(-1)!;
    expect(table.payload.content).toContain("weren't picked");
    expect(table.payload.content).toContain("<@202>): $25, paid by Venmo");
    expect(table.payload.content).toContain("**Read this first.**");
    expect(rest.dms).toEqual([]);
    const send = buttonIds(table.payload).find((c) => c.startsWith("money|send|"))!;
    // Only directors.
    const { routeMoneyInteraction } = await import("../src/dances/moneyFlow");
    const res = await body((await routeMoneyInteraction(env, press(send, member(LEADER)), ctx))!);
    expect(res.data?.content).toContain("Only directors");
    await routeMoneyInteraction(env, press(send, member(DIRECTOR)), ctx);
    await settle();
    expect(rest.dms.map((d) => d.user)).toEqual(["202"]);
    expect(rest.dms[0]!.payload.content).toContain("You weren't picked for **test-Genie**");
    // A second Send changes nothing.
    await routeMoneyInteraction(env, press(send, member(DIRECTOR)), ctx);
    await settle();
    expect(rest.dms).toHaveLength(1);
    const credit = buttonIds(rest.dms[0]!.payload).find((c) => c.startsWith("money|credit|"))!;
    await routeMoneyInteraction(env, dmPress(credit, "202"), ctx);
    await settle();
    expect(rest.edits.get("dm-202/dmmsg-202")!.content).toContain("$25 is kept as credit");
    // Pressing Refund after choosing keeps the first choice.
    const refund = buttonIds(rest.dms[0]!.payload).find((c) => c.startsWith("money|refund|"))!;
    await routeMoneyInteraction(env, dmPress(refund, "202"), ctx);
    await settle();
    expect((await getCredit(env, "202")).map((e) => e.cents)).toEqual([2500]);
    expect(deposits().some((p) => p.payload.content?.includes("Refund to send"))).toBe(false);
    void id;
  });

  it("at Finish: shares from the booking sheet; numbers that moved are refused; refund with Sent; credit after 7 days", async () => {
    const { env, id, ctx, settle, dance } = await lockedWithMoney();
    setCost(env, id, 30);
    await finish(env, id, ctx, settle);
    expect(threadPosts(dance).at(-1)!.payload.content).toContain("director checks them");
    const table = deposits().at(-1)!;
    expect(table.payload.content).toContain("Studios came to $30");
    expect(table.payload.content).toContain("Ann (<@200>): paid $25, share $15, gets back **$10**");
    const send = buttonIds(table.payload).find((c) => c.startsWith("money|send|"))!;
    const { routeMoneyInteraction } = await import("../src/dances/moneyFlow");
    // The sheet changes after the table was posted: refused, and redrawn.
    setCost(env, id, 40);
    await routeMoneyInteraction(env, press(send, member(DIRECTOR)), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("numbers changed");
    expect(rest.dms).toEqual([]);
    const newTable = [...rest.edits.entries()].filter(([k]) => k.startsWith("ch-member-deposits/")).at(-1)![1] as { content?: string; components?: unknown[] };
    expect(newTable.content).toContain("share $20, gets back **$5**");
    const send2 = buttonIds(newTable).find((c) => c.startsWith("money|send|"))!;
    rest.closedDms.add("201");
    await routeMoneyInteraction(env, press(send2, member(DIRECTOR)), ctx);
    await settle();
    expect(rest.dms.map((d) => d.user)).toEqual(["200"]);
    expect(rest.dms[0]!.payload.content).toContain("your share is $20. $5 of your $25 deposit is left");
    expect(rest.originals.at(-1)!.content).toContain("Couldn't DM <@201>");
    // 200 asks for a refund: a line with Sent.
    await routeMoneyInteraction(env, dmPress(buttonIds(rest.dms[0]!.payload).find((c) => c.startsWith("money|refund|"))!, "200"), ctx);
    await settle();
    const toSend = deposits().at(-1)!;
    expect(toSend.payload.content).toContain("**Refund to send:** Ann (<@200>) $5 from test-Genie. They paid by Venmo.");
    const sent = buttonIds(toSend.payload).find((c) => c.startsWith("money|sent|"))!;
    expect((await body((await routeMoneyInteraction(env, press(sent, member("200")), ctx))!)).data?.content).toContain("Only directors");
    await routeMoneyInteraction(env, { ...press(sent, member(DIRECTOR)), channel_id: "ch-member-deposits", message: { id: "refundmsg" } } as unknown as Interaction, ctx);
    await settle();
    expect(rest.dms.at(-1)).toMatchObject({ user: "200" });
    expect(rest.dms.at(-1)!.payload.content).toContain("$5 refund from **test-Genie** is on its way");
    expect(rest.edits.get("ch-member-deposits/refundmsg")!.content).toContain("Sent by <@111>");
    // 201 never answered (couldn't be DMed): credit after 7 days.
    expect(await moneyMorning(env, new Date(Date.now() + 6 * 24 * 3600e3))).toMatchObject({ timedOut: 0 });
    expect(await moneyMorning(env, new Date(Date.now() + 8 * 24 * 3600e3))).toMatchObject({ timedOut: 1 });
    expect((await getCredit(env, "201")).map((e) => e.cents)).toEqual([500]);
    expect(await getCredit(env, "200")).toEqual([]);
    expect(await moneyMorning(env, new Date(Date.now() + 9 * 24 * 3600e3))).toMatchObject({ timedOut: 0 });
  });

  it("credit at the next sign-up: covers the deposit, or part of it and Venmo expects the rest", async () => {
    const env = makeEnv();
    for (const f of ["dance_money", "dance_venmo"]) env.store.set(`config:features.${f}`, "true");
    await setUp(env);
    env.store.set("dance-credit:202:final:old", JSON.stringify({ id: "final:old", danceId: "old", danceName: "Old", cents: 3000, at: "", test: true }));
    env.store.set("dance-credit:203:final:old", JSON.stringify({ id: "final:old", danceId: "old", danceName: "Old", cents: 1000, at: "", test: true }));
    // Real credit doesn't count toward a test dance.
    env.store.set("dance-credit:203:final:real", JSON.stringify({ id: "final:real", danceId: "real", danceName: "Real", cents: 5000, at: "" }));
    const id = await startDance(env);
    const { ctx, settle } = makeCtx();
    const view = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), member("202")), ctx))!);
    expect(view.data?.content).toContain("You have $30 credit, which covers this deposit");
    const used = await body((await routeDanceInteraction(env, press(danceCustomId("usecredit", id), member("202")), ctx))!);
    await settle();
    expect(used.data?.content).toContain("Paid with your credit ✔");
    expect((await getCredit(env, "202")).reduce((s, e) => s + e.cents, 0)).toBe(500);
    expect((await getCredit(env, "202")).find((e) => e.id === `use:${id}`)!.test).toBe(true);
    // Twice: refused.
    expect((await body((await routeDanceInteraction(env, press(danceCustomId("usecredit", id), member("202")), ctx))!)).data?.content).toContain("already received");
    // Part of it: pay the other $15, and a $15 Venmo ticks it.
    await routeDanceInteraction(env, press(danceCustomId("signup", id), member("203")), ctx);
    const part = await body((await routeDanceInteraction(env, press(danceCustomId("usecredit", id), member("203")), ctx))!);
    expect(part.data?.content).toContain("$10 of your credit is used here, so pay the other $15");
    await settle();
    apps.venmo = [{ id: "v1", date: new Date().toISOString(), subject: "u203 paid you $15.00", body: "u203 paid you\n$\n15\n00\ntest-Genie\nSee transaction\nTransaction ID\nAAA111BBB\n" }];
    await runVenmoTick(env);
    const views = await listSignups(env, id);
    expect(views.find((v) => v.signup.userId === "203")!.receipt?.by).toBe("venmo");
    apps.venmo = [];
  });

  it("Monday: a summary of deposits in, refunds still to send and credits held", async () => {
    const env = makeEnv();
    env.store.set("config:features.dance_money", "true");
    env.store.set("dance-credit:202:x", JSON.stringify({ id: "x", danceId: "d", danceName: "D", cents: 1250, at: "" }));
    env.store.set("dance-credit:202:y", JSON.stringify({ id: "y", danceId: "t", danceName: "T", cents: 900, at: "", test: true }));
    const monday = new Date("2099-01-05T15:00:00Z"); // a Monday
    expect(await moneyMorning(env, monday)).toMatchObject({ summary: true });
    expect(deposits().at(-1)!.payload.content).toContain("Credits held: 1 people ($12.50)");
    expect(await moneyMorning(env, monday)).toMatchObject({ summary: false });
    expect(await moneyMorning(env, new Date("2099-01-06T15:00:00Z"))).toMatchObject({ summary: false });
  });

  it("directors and dancers in any order: each dancer is asked once, and gets a refund or credit, never both", async () => {
    const { routeMoneyInteraction } = await import("../src/dances/moneyFlow");
    for (let seed = 1; seed <= 20; seed++) {
      let x = seed;
      const rand = () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
      rest.dms.length = 0;
      rest.posts.length = 0;
      const { env, id, ctx, settle } = await lockedWithMoney();
      setCost(env, id, Math.floor(rand() * 60));
      await finish(env, id, ctx, settle);
      for (let step = 0; step < 14; step++) {
        const r = Math.floor(rand() * 5);
        const tableIds = [...rest.edits.values(), ...deposits().map((p) => p.payload)].flatMap((p) => buttonIds(p as { components?: unknown[] }));
        if (r === 0) {
          const send = tableIds.filter((c) => c.startsWith("money|send|"));
          if (send.length) await routeMoneyInteraction(env, press(send[Math.floor(rand() * send.length)]!, member(DIRECTOR)), ctx);
        } else if (r === 1 || r === 2) {
          const dm = rest.dms[Math.floor(rand() * rest.dms.length)];
          const ids = dm ? buttonIds(dm.payload).filter((c) => c.startsWith("money|refund|") || c.startsWith("money|credit|")) : [];
          if (dm && ids.length) await routeMoneyInteraction(env, dmPress(ids[Math.floor(rand() * ids.length)]!, dm.user), ctx);
        } else if (r === 3) {
          const sent = tableIds.filter((c) => c.startsWith("money|sent|"));
          if (sent.length) await routeMoneyInteraction(env, press(sent[0]!, member(DIRECTOR)), ctx);
        } else {
          await moneyMorning(env, new Date(Date.now() + Math.floor(rand() * 10) * 24 * 3600e3));
        }
        await settle();
      }
      // 202 wasn't picked; 200 and 201 danced: each has one table, so one ask at most.
      for (const u of ["200", "201", "202"]) {
        const asked = rest.dms.filter((d) => d.user === u && d.payload.content?.includes("Would you like it back")).length;
        expect(asked, `seed ${seed} ${u}`).toBeLessThanOrEqual(1);
        const credit = (await getCredit(env, u)).filter((e) => e.cents > 0).length;
        const refunds = rest.posts.filter((p) => p.payload.content?.includes("Refund to send") && p.payload.content.includes(`<@${u}>`)).length;
        expect(credit + refunds, `seed ${seed} ${u}`).toBeLessThanOrEqual(1);
        if (process.env.MONEY_STATS) console.log("money", seed, u, asked, credit, refunds);
      }
    }
  });
});


describe("Diamonds sets", () => {
  const DIAMOND_ROLE = "777000001";
  const POST = "555000001";
  const GUILD = "136442194980";
  /** The link check compares the guild, so these tests use a real-looking one. */
  const setEnv = () => Object.assign(makeEnv(), { GUILD_DANCE_ID: GUILD });
  const diamond = (id: string) => member(id, [DIAMOND_ROLE]);
  const SET = [
    { name: "name", type: 3, value: "INFINITE" },
    { name: "deadline", type: 3, value: "2099-01-09" },
    { name: "starts", type: 3, value: "2099-01-10" },
    { name: "ends", type: 3, value: "2099-03-14" },
    { name: "deposit", type: 4, value: 30 },
    { name: "signup_post", type: 3, value: `https://discord.com/channels/${GUILD}/${POST}` },
  ];
  const buttonIds = (payload: { components?: unknown[]; content?: string } | undefined) => [...JSON.stringify(payload?.components ?? []).matchAll(/"custom_id":"([^"]+)"/g)].map((m) => m[1]!);
  const panelOf = async (env: Env, id: string) => {
    const dance = (await getDance(env, id))!;
    return (
      rest.edits.get(`${dance.panel!.channelId}/${dance.panel!.messageId}`) ??
      rest.posts.filter((p) => p.channel === dance.panel!.channelId && p.payload.content?.includes(": control panel")).at(0)!.payload
    );
  };
  /** A press on a dropdown of the panel, carrying the dropdown as Discord sends it back. */
  const pick = (customId: string, who: ReturnType<typeof member>, shown: string[], values: string[]) =>
    ({
      ...press(customId, who, { values }),
      message: { id: "x", components: [{ type: 1, components: [{ type: 3, custom_id: customId, options: shown.map((v) => ({ label: v, value: v })) }] }] },
    }) as unknown as Interaction;

  /** As if the set role was made a few minutes ago. */
  const backdateRole = (env: { store: Map<string, string> }, id: string) => {
    const raw = env.store.get(`dance-cast:${id}`);
    if (!raw) return;
    const cast = JSON.parse(raw);
    if (cast.locked) cast.locked.at = new Date(Date.now() - 5 * 60e3).toISOString();
    env.store.set(`dance-cast:${id}`, JSON.stringify(cast));
  };

  async function started(options = SET, opts: { anyone?: boolean } = {}) {
    const env = setEnv();
    env.store.set("config:features.dance_diamonds", "true");
    env.store.set("config:role.diamonds", DIAMOND_ROLE);
    await setUp(env);
    rest.channels.set(POST, { id: POST, name: "Comp season", type: 11, guild_id: "g", thread_metadata: { archived: true } });
    const { ctx, settle } = makeCtx();
    const all = opts.anyone ? [...options, { name: "open_to", type: 3, value: "anyone" }] : options;
    const preview = await body(await handleDanceCommand(env, command("diamonds", all, member(DIRECTOR)), ctx));
    expect(preview.data?.content).toContain("Diamonds set");
    const id = JSON.stringify(preview.data?.components).match(/dance\|post\|([a-z0-9-]+)/)![1]!;
    await routeDanceInteraction(env, press(danceCustomId("post", id), member(DIRECTOR)), ctx);
    await settle();
    return { env, id, ctx, settle };
  }

  it("is switched off by default, and only directors can start one", async () => {
    const env = setEnv();
    env.store.set("config:role.diamonds", DIAMOND_ROLE);
    await setUp(env);
    const { ctx } = makeCtx();
    expect((await body(await handleDanceCommand(env, command("diamonds", SET, member(DIRECTOR)), ctx))).data?.content).toContain("switched off");
    env.store.set("config:features.dance_diamonds", "true");
    expect((await body(await handleDanceCommand(env, command("diamonds", SET), ctx))).data?.content).toContain("Only directors");
  });

  it("over 25 sign-ups: a second Final dancers list, and someone on it can be unticked", async () => {
    const { env, id, ctx, settle } = await started(SET, { anyone: true });
    const people = Array.from({ length: 30 }, (_, i) => String(400 + i));
    for (const p of people) await routeDanceInteraction(env, press(danceCustomId("signup", id), member(p)), ctx);
    await settle();
    const panel = await panelOf(env, id);
    const second = danceCustomId("final", id, "p2");
    expect(buttonIds(panel)).toContain(danceCustomId("final", id));
    expect(buttonIds(panel)).toContain(second);
    const page2 = people.slice(25);
    await routeDanceInteraction(env, pick(second, member(DIRECTOR), page2, page2.filter((p) => p !== "427")), ctx);
    await settle();
    const cast = (await getCast(env, id))!;
    expect(cast.final).toHaveLength(29);
    expect(cast.final).not.toContain("427");
  });

  it("two songs added one after the other both stay, and Finish deletes both roles", async () => {
    const { env, id, ctx, settle } = await started();
    await routeDanceInteraction(env, press(danceCustomId("signup", id), diamond("200")), ctx);
    await settle();
    await routeDanceInteraction(env, press(danceCustomId("lock", id), member(DIRECTOR)), ctx);
    await settle();
    for (const name of ["Bad", "Chaser"]) {
      const form = { ...press(danceCustomId("songnew", id), member(DIRECTOR)), type: 5 } as Interaction;
      (form.data as { components?: unknown }).components = [{ type: 1, components: [{ type: 4, custom_id: "song", value: name }] }];
      await routeDanceInteraction(env, form, ctx);
    }
    await settle();
    expect([...env.store.keys()].filter((k) => k.startsWith(`dance-song:${id}:`))).toHaveLength(2);
    expect((await panelOf(env, id)).content).toContain("Chaser");
    await routeDanceInteraction(env, press(danceCustomId("fcheck", id), member(DIRECTOR)), ctx);
    await settle();
    await routeDanceInteraction(env, press(danceCustomId("confirm", id), member(DIRECTOR)), ctx);
    await settle();
    await routeDanceInteraction(env, press(danceCustomId("finishyes", id), member(DIRECTOR)), ctx);
    await settle();
    expect(rest.deletedRoles.sort()).toEqual(["role-1", "role-2", "role-3"]);
  });

  it("Cancel: a prompt opened before the role was made is refused after; a set with nothing booked gives everything back", async () => {
    const { env, id, ctx, settle } = await started();
    for (const f of ["dance_money", "dance_calendar"]) env.store.set(`config:features.${f}`, "true");
    await routeDanceInteraction(env, press(danceCustomId("signup", id), diamond("200")), ctx);
    await routeDanceInteraction(env, press(danceCustomId("venmo", id), diamond("200")), ctx);
    await routeDanceInteraction(env, press(danceCustomId("recv", id, "200"), member(DIRECTOR)), ctx);
    await settle();
    const ask = await body((await routeDanceInteraction(env, press(danceCustomId("cancel", id), member(DIRECTOR)), ctx))!);
    const yes = buttonIds(ask.data).find((c) => c.startsWith("dance|cancelyes|"))!;
    expect(yes).toBe(danceCustomId("cancelyes", id, "open"));
    await routeDanceInteraction(env, press(danceCustomId("lock", id), member(DIRECTOR)), ctx);
    await settle();
    backdateRole(env, id);
    await routeDanceInteraction(env, press(yes, member(DIRECTOR)), ctx);
    await settle();
    expect((await getCast(env, id))!.cancelled).toBeUndefined();
    expect(rest.originals.at(-1)?.content).toContain("Press Cancel dance again");
    // No booking-sheet rows for it: $0 of studios, the whole deposit back.
    await routeDanceInteraction(env, press(danceCustomId("cancelyes", id, "made"), member(DIRECTOR)), ctx);
    await settle();
    expect((await getCast(env, id))!.cancelled).toBeTruthy();
    const table = rest.posts.filter((p) => p.channel === "ch-member-deposits").at(-1)!.payload.content!;
    expect(table).toContain("Studios already booked came to $0");
    expect(table).toContain("gets back **$30**");
  });

  it("Cancel after the role is made: asks first, deletes the set and song roles, and splits booked studios like Finish", async () => {
    const { env, id, ctx, settle } = await started();
    for (const f of ["dance_money", "dance_calendar"]) env.store.set(`config:features.${f}`, "true");
    for (const d of ["200", "201", "202"]) {
      await routeDanceInteraction(env, press(danceCustomId("signup", id), diamond(d)), ctx);
      await routeDanceInteraction(env, press(danceCustomId("venmo", id), diamond(d)), ctx);
      await routeDanceInteraction(env, press(danceCustomId("recv", id, d), member(DIRECTOR)), ctx);
      await settle();
    }
    await routeDanceInteraction(env, press(danceCustomId("lock", id), member(DIRECTOR)), ctx);
    await settle();
    const form = { ...press(danceCustomId("songnew", id), member(DIRECTOR)), type: 5 } as Interaction;
    (form.data as { components?: unknown }).components = [{ type: 1, components: [{ type: 4, custom_id: "song", value: "Bad" }] }];
    await routeDanceInteraction(env, form, ctx);
    await settle();
    expect(buttonIds(await panelOf(env, id))).toContain(danceCustomId("cancel", id));
    // Right after the role is made, Lock is still finishing: Cancel waits.
    await routeDanceInteraction(env, press(danceCustomId("cancelyes", id, "made"), member(DIRECTOR)), ctx);
    await settle();
    expect((await getCast(env, id))!.cancelled).toBeUndefined();
    backdateRole(env, id);
    env.store.set(`dance-bookings:${id}`, JSON.stringify({ danceId: id, rehearsals: [{ date: "2099-01-10", start: "14:00", end: "16:30", studio: "DL - Studio 4", cost: 30 }], cost: 30, readAt: "" }));
    const ask = await body((await routeDanceInteraction(env, press(danceCustomId("cancel", id), member(DIRECTOR)), ctx))!);
    expect(ask.data?.content).toContain("set and song roles are deleted");
    expect(ask.data?.content).toContain("shared by the final dancers");
    const yes = buttonIds(ask.data).find((c) => c.startsWith("dance|cancelyes|"))!;
    expect(yes).toBe(danceCustomId("cancelyes", id, "made"));
    await routeDanceInteraction(env, press(yes, member(DIRECTOR)), ctx);
    await settle();
    const cast = (await getCast(env, id))!;
    expect(cast.cancelled?.by).toBe(DIRECTOR);
    expect(rest.deletedRoles.sort()).toEqual(["role-1", "role-2"]);
    expect((await panelOf(env, id)).content).toContain("Cancelled by");
    expect(buttonIds(await panelOf(env, id))).toEqual([]);
    const table = rest.posts.filter((p) => p.channel === "ch-member-deposits").at(-1)!.payload.content!;
    expect(table).toContain("was cancelled after its role was made");
    expect(table).toContain("share $10, gets back **$20**");
    // Nobody gets credit or a dance count for it, and it can't be finished or cancelled again.
    const { danceCounts } = await import("../src/dances/lineupFlow");
    expect((await danceCounts(env, "other", new Date()))!.size).toBe(0);
    await routeDanceInteraction(env, press(danceCustomId("cancelyes", id), member(DIRECTOR)), ctx);
    await routeDanceInteraction(env, press(danceCustomId("finishyes", id), member(DIRECTOR)), ctx);
    await settle();
    expect(rest.deletedRoles).toHaveLength(2);
  });

  it("refuses a locked post, a post the bot can't see, and Diamonds-only with no Diamond role set", async () => {
    const env = setEnv();
    env.store.set("config:features.dance_diamonds", "true");
    await setUp(env);
    const { ctx } = makeCtx();
    const say = async (opts = SET) => (await body(await handleDanceCommand(env, command("diamonds", opts, member(DIRECTOR)), ctx))).data?.content ?? "";
    expect(await say()).toContain("Diamond role isn't set");
    env.store.set("config:role.diamonds", DIAMOND_ROLE);
    expect(await say()).toContain("Couldn't open that post");
    rest.channels.set(POST, { id: POST, name: "Comp", type: 11, thread_metadata: { locked: true } });
    expect(await say()).toContain("locked");
    expect(await say([...SET.filter((o) => o.name !== "signup_post"), { name: "signup_post", type: 3, value: "not a link" }])).toContain("link");
  });

  it("posts in the given post (reopened), with no AD, no sign-up thread and no lineup buttons", async () => {
    const { env, id } = await started();
    const dance = (await getDance(env, id))!;
    expect(dance.diamonds).toEqual({ openTo: "diamonds", postChannelId: POST });
    expect(rest.unarchived).toEqual([POST]);
    const signup = rest.posts.find((p) => p.channel === POST)!;
    expect(signup.payload.content).toContain("open to Diamonds");
    expect(dance.signupPost).toEqual({ channelId: POST, messageId: expect.any(String) });
    expect(rest.threadMembers).toEqual([DIRECTOR]);
    expect(rest.forumPosts).toHaveLength(0);
    const panel = await panelOf(env, id);
    expect(buttonIds(panel)).toContain(danceCustomId("lock", id));
    expect(buttonIds(panel)).not.toContain(danceCustomId("pick", id));
    expect(panel.content).toContain("Create dance role");
    const card = rest.edits.get(`${dance.card!.channelId}/${dance.card!.messageId}`)!;
    expect(card.content).toContain("Diamonds set");
    expect(card.content).toContain("Roles");
  });

  it("with no post given, makes a new #perf-opportunities post titled with the set", async () => {
    const env = setEnv();
    env.store.set("config:features.dance_diamonds", "true");
    env.store.set("config:role.diamonds", DIAMOND_ROLE);
    await setUp(env, false);
    const { ctx, settle } = makeCtx();
    const preview = await body(await handleDanceCommand(env, command("diamonds", SET.filter((o) => o.name !== "signup_post"), member(DIRECTOR)), ctx));
    expect(preview.data?.content).toContain("a new post in #perf-opportunities");
    const id = JSON.stringify(preview.data?.components).match(/dance\|post\|([a-z0-9-]+)/)![1]!;
    await routeDanceInteraction(env, press(danceCustomId("post", id), member(DIRECTOR)), ctx);
    await settle();
    expect(rest.forumPosts).toEqual([{ forum: "15", name: "INFINITE", payload: expect.objectContaining({ content: expect.stringContaining("INFINITE") }) }]);
    expect((await getDance(env, id))!.signupPost).toEqual({ channelId: "post-1", messageId: "post-1" });
  });

  it("Edit dance on a set (flag dance_deposit_edit): basics with its deposit, extras with who can sign up; the post doesn't move", async () => {
    const { env, id, ctx, settle } = await started();
    env.store.set("config:features.dance_deposit_edit", "true");
    const form = (fields: Record<string, string | string[]>) => ({
      components: Object.entries(fields).map(([custom_id, v]) => ({ type: 18, component: Array.isArray(v) ? { custom_id, values: v } : { custom_id, value: v } })),
    });
    await routeDanceInteraction(env, press(danceCustomId("edit", id), member(DIRECTOR)), ctx);
    await settle();
    const chooser = rest.originals.at(-1)!;
    expect(chooser.content).toContain("**Dance basics:** the set's name, sign-up deadline, dates and deposit.");
    expect(buttonIds(chooser)).toEqual([danceCustomId("edbasics", id), danceCustomId("edextras", id)]);
    const modal = JSON.stringify(await body((await routeDanceInteraction(env, press(danceCustomId("edbasics", id), member(DIRECTOR)), ctx))!));
    expect(modal).toContain("Deposit per dancer");
    expect(modal).not.toContain("#perf-opportunities post");

    const before = (await getDance(env, id))!;
    rest.renamed.length = 0;
    await routeDanceInteraction(env, press(danceCustomId("ed1", id), member(DIRECTOR), form({ name: "STELLAR", deadline: ["2099-01-09"], dates: "Jan 10 2099 to Mar 14 2099", deposit: ["20"] }) as never), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("✅ Saved.");
    let saved = (await getDance(env, id))!;
    expect([saved.name.replace(/^test-/, ""), saved.deposit, saved.diamonds]).toEqual(["STELLAR", 20, { openTo: "diamonds", postChannelId: POST }]);
    expect(rest.edits.get(`${POST}/${before.signupPost!.messageId}`)!.content).toContain("STELLAR");
    // The post a director linked keeps its own name; the leader thread is renamed.
    expect(rest.renamed).toEqual([`${saved.threadId}:${saved.name} · leader thread`]);

    env.store.delete(`dance-edited:${id}`);
    const extras = JSON.stringify(await body((await routeDanceInteraction(env, press(danceCustomId("edextras", id), member(DIRECTOR)), ctx))!));
    expect(extras).toContain("Who can sign up?");
    rest.threadMembers.length = 0;
    await routeDanceInteraction(env, press(danceCustomId("ed2", id), member(DIRECTOR), form({ opento: "anyone", coleads: ["150"], w2d: "no" }) as never), ctx);
    await settle();
    saved = (await getDance(env, id))!;
    expect([saved.diamonds, saved.coLeaderIds, saved.noWhen2dance]).toEqual([{ openTo: "anyone", postChannelId: POST }, ["150"], true]);
    expect(rest.threadMembers).toEqual(["150"]);
    // A set's co-leaders aren't signed up for it.
    expect(await getSignup(env, id, "150")).toBeNull();
    expect(rest.originals.at(-1)!.content).toContain("**Who can sign up:** Diamonds only → anyone in the dance server");
    expect(rest.edits.get(`${POST}/${before.signupPost!.messageId}`)!.content).toContain("open to anyone");
    // Someone without the Diamond role can sign up now.
    const yes = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), member("300")), ctx))!);
    expect(yes.data?.content).not.toContain("for Diamonds");
  });

  it("Edit dance renames a set's own #perf-opportunities post, and is refused once the set's role is made", async () => {
    const env = setEnv();
    env.store.set("config:features.dance_diamonds", "true");
    env.store.set("config:features.dance_deposit_edit", "true");
    env.store.set("config:role.diamonds", DIAMOND_ROLE);
    await setUp(env, false);
    const { ctx, settle } = makeCtx();
    const preview = await body(await handleDanceCommand(env, command("diamonds", SET.filter((o) => o.name !== "signup_post"), member(DIRECTOR)), ctx));
    const id = JSON.stringify(preview.data?.components).match(/dance\|post\|([a-z0-9-]+)/)![1]!;
    await routeDanceInteraction(env, press(danceCustomId("post", id), member(DIRECTOR)), ctx);
    await settle();
    expect(buttonIds(await panelOf(env, id))).toContain(danceCustomId("edit", id));
    rest.renamed.length = 0;
    await handleDanceCommand(env, command("edit", [{ name: "dance", type: 3, value: id }, { name: "name", type: 3, value: "STELLAR" }], member(DIRECTOR)), ctx);
    await settle();
    expect(rest.renamed).toContain("post-1:STELLAR");
    // A set has no artist.
    env.store.delete(`dance-edited:${id}`);
    const res = await body(await handleDanceCommand(env, command("edit", [{ name: "dance", type: 3, value: id }, { name: "artist", type: 3, value: "SNSD" }], member(DIRECTOR)), ctx));
    expect(res.data?.content).toContain("A Diamonds set has no `artist`");
    const { editRefusal } = await import("../src/dances/danceEdit");
    const state = { channel: false, locked: true, cancelled: false, views: [], creditUsed: {} };
    expect(editRefusal((await getDance(env, id))!, { leader: true, director: true }, state)).toContain("The set's dance role is already made");
  });

  it("Diamonds-only: someone without the role can't sign up; a director can; open to anyone lets everyone in", async () => {
    const { env, id, ctx, settle } = await started();
    const no = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), member("300")), ctx))!);
    expect(no.data?.content).toContain("for Diamonds");
    const yes = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), diamond("200")), ctx))!);
    expect(yes.data?.content).not.toContain("for Diamonds");
    await routeDanceInteraction(env, press(danceCustomId("signup", id), member(DIRECTOR)), ctx);
    await settle();
    expect((await listSignups(env, id)).map((v) => v.signup.userId).sort()).toEqual([DIRECTOR, "200"].sort());

    const open = await started(SET, { anyone: true });
    const any = await body((await routeDanceInteraction(open.env, press(danceCustomId("signup", open.id), member("300")), open.ctx))!);
    expect(any.data?.content).not.toContain("for Diamonds");
  });

  it("Diamonds-only: someone keeping the role only for a set they're in can't sign up for a new one", async () => {
    const { env, id, ctx } = await started();
    await env.KV.put("dia:rec:201", JSON.stringify({ discordId: "201", cohort: "returning", rounds: {}, enforcedAt: "2020-01-01T05:00:00.000Z", setHold: { at: "2020-01-01T13:40:00.000Z", sets: ["Wings"] } }));
    // A hold left on a membership that has since moved on (a pass) holds nothing back.
    await env.KV.put("dia:rec:202", JSON.stringify({ discordId: "202", cohort: "returning", rounds: {}, enforcedAt: "2099-01-01T05:00:00.000Z", setHold: { at: "2020-01-01T13:40:00.000Z", sets: ["Wings"] } }));
    const moved = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), diamond("202")), ctx))!);
    expect(moved.data?.content).not.toContain("keeping the role only");
    const held = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), diamond("201")), ctx))!);
    expect(held.data?.content).toContain("keeping the role only until your current set is finished");
    const member_ = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), diamond("200")), ctx))!);
    expect(member_.data?.content).not.toContain("keeping the role only");
  });

  it("untick, Create dance role, a late sign-up, songs, a drop-out, final check and finish", async () => {
    const { env, id, ctx, settle } = await started();
    for (const d of ["200", "201", "202"]) await routeDanceInteraction(env, press(danceCustomId("signup", d === "202" ? id : id), diamond(d)), ctx);
    await settle();
    // Everyone who signed up starts ticked; 202 isn't dancing.
    await routeDanceInteraction(env, pick(danceCustomId("final", id), member(DIRECTOR), ["200", "201", "202"], ["200", "201"]), ctx);
    await settle();
    expect((await getCast(env, id))!.final).toEqual(["200", "201"]);
    // Create dance role.
    const made = await body((await routeDanceInteraction(env, press(danceCustomId("lock", id), member(DIRECTOR)), ctx))!);
    expect(made.data?.content).toContain("Making the role");
    await settle();
    expect(rest.roles).toEqual(["test-INFINITE"]);
    expect([...rest.holders.get("role-1")!].sort()).toEqual(["200", "201"]);
    expect(rest.moves).toEqual([]);
    expect(rest.posts.some((p) => p.payload.content?.includes("made the <@&role-1> role"))).toBe(true);

    // A late sign-up comes in unticked, and doesn't get the role by themselves.
    await routeDanceInteraction(env, press(danceCustomId("signup", id), diamond("203")), ctx);
    await settle();
    let panel = await panelOf(env, id);
    expect(panel.content).toContain("Signed up since the role was made");
    expect(rest.holders.get("role-1")!.has("203")).toBe(false);
    // Ticking them gives them the role.
    await routeDanceInteraction(env, pick(danceCustomId("final", id), member(DIRECTOR), ["200", "201", "202", "203"], ["200", "201", "203"]), ctx);
    await settle();
    expect([...rest.holders.get("role-1")!].sort()).toEqual(["200", "201", "203"]);

    // Add a song: a modal, then the role and the picker.
    const modal = await body((await routeDanceInteraction(env, press(danceCustomId("songadd", id), member(DIRECTOR)), ctx))!);
    expect(modal.type).toBe(9);
    const form = { ...press(danceCustomId("songnew", id), member(DIRECTOR)), type: 5 } as Interaction;
    (form.data as { components?: unknown }).components = [{ type: 1, components: [{ type: 4, custom_id: "song", value: " Bad " }] }];
    await routeDanceInteraction(env, form, ctx);
    await settle();
    expect(rest.roles).toEqual(["test-INFINITE", "test-INFINITE · Bad"]);
    const picker = rest.originals.at(-1)!;
    const songSel = buttonIds(picker).find((c) => c.startsWith(`dance|songsel|${id}|`))!;
    expect(songSel).toBeTruthy();
    await routeDanceInteraction(env, pick(songSel, member(DIRECTOR), ["200", "201", "203"], ["200", "203"]), ctx);
    await settle();
    expect([...rest.holders.get("role-2")!].sort()).toEqual(["200", "203"]);
    panel = await panelOf(env, id);
    expect(panel.content).toContain("**Bad** (2)");
    // The same name again is refused, and makes no role.
    (form.data as { components?: unknown }).components = [{ type: 1, components: [{ type: 4, custom_id: "song", value: "bad" }] }];
    await routeDanceInteraction(env, form, ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("already has a song called");
    expect(rest.roles).toHaveLength(2);

    // 203 drops out: off the set role and the song role.
    await routeDanceInteraction(env, pick(danceCustomId("final", id), member(DIRECTOR), ["200", "201", "202", "203"], ["200", "201"]), ctx);
    await settle();
    expect([...rest.holders.get("role-1")!].sort()).toEqual(["200", "201"]);
    expect([...rest.holders.get("role-2")!]).toEqual(["200"]);

    // Only leaders and directors use the panel.
    const refused = await body((await routeDanceInteraction(env, press(danceCustomId("fcheck", id), diamond("200")), ctx))!);
    expect(refused.data?.content).toContain("leaders and directors");

    // Final check, confirm, finish: every role deleted.
    await routeDanceInteraction(env, press(danceCustomId("fcheck", id), member(DIRECTOR)), ctx);
    await settle();
    panel = await panelOf(env, id);
    expect(buttonIds(panel)).toContain(danceCustomId("confirm", id));
    expect(panel.content).not.toContain("YouTube");
    await routeDanceInteraction(env, press(danceCustomId("confirm", id), member(DIRECTOR)), ctx);
    await settle();
    await routeDanceInteraction(env, press(danceCustomId("finishyes", id), member(DIRECTOR)), ctx);
    await settle();
    expect(rest.deletedRoles.sort()).toEqual(["role-1", "role-2"]);
    expect((await getCast(env, id))!.finished).toBeTruthy();
    expect((await getCast(env, id))!.confirmed!.final).toEqual(["200", "201"]);
  });

  it("the morning job and the step 7 diagnosis leave a set alone", async () => {
    const { env, id, ctx, settle } = await started();
    env.store.set("config:features.dance_lineup", "true");
    env.store.set("config:features.dance_lock", "true");
    env.store.set("config:features.dance_finish", "true");
    await routeDanceInteraction(env, press(danceCustomId("signup", id), diamond("200")), ctx);
    await routeDanceInteraction(env, press(danceCustomId("lock", id), member(DIRECTOR)), ctx);
    await settle();
    const before = rest.posts.length;
    await runDancesDaily(env, new Date("2099-01-12T14:00:00Z"));
    expect(rest.posts.length).toBe(before);
    expect((await finishDiagnosis(env)).some((l) => l.line.includes("INFINITE"))).toBe(false);
    // The Majors lineup buttons refuse on a set.
    const pickRes = await body((await routeDanceInteraction(env, press(danceCustomId("pick", id), member(DIRECTOR)), ctx))!);
    expect(pickRes.data?.content).toContain("doesn't use this");
  });

  it("directors and dancers in any order: the set role is on exactly the final dancers, song roles only on final dancers in the song", async () => {
    let exercised = 0;
    let cancelled = 0;
    let cancelledMade = 0;
    for (let seed = 1; seed <= 25; seed++) {
      let x = seed;
      const rand = (n: number) => ((x = (x * 1103515245 + 12345) % 2147483648), (x >>> 16) % n);
      rest.holders.clear();
      rest.roles.length = 0;
      const { env, id, ctx, settle } = await started();
      const people = ["200", "201", "202", "203", "204"];
      let songSel: string | null = null;
      for (let step = 0; step < 30; step++) {
        const who = people[rand(people.length)]!;
        const cast = await getCast(env, id);
        const pool = cast ? cast.pool : (await listSignups(env, id)).map((v) => v.signup.userId);
        const some = pool.filter(() => rand(2) === 0);
        switch (rand(6)) {
          case 0:
            await routeDanceInteraction(env, press(danceCustomId("signup", id), diamond(who)), ctx);
            break;
          case 1:
            await routeDanceInteraction(env, pick(danceCustomId("final", id), member(DIRECTOR), pool, some), ctx);
            break;
          case 2:
            await routeDanceInteraction(env, press(danceCustomId("lock", id), member(DIRECTOR)), ctx);
            break;
          case 3: {
            const form = { ...press(danceCustomId("songnew", id), member(DIRECTOR)), type: 5 } as Interaction;
            (form.data as { components?: unknown }).components = [{ type: 1, components: [{ type: 4, custom_id: "song", value: `Song ${rand(3)}` }] }];
            await routeDanceInteraction(env, form, ctx);
            await settle();
            songSel = buttonIds(rest.originals.at(-1)).find((c) => c.startsWith(`dance|songsel|${id}|`)) ?? songSel;
            break;
          }
          case 4:
            if (songSel && cast?.locked) await routeDanceInteraction(env, pick(songSel, member(DIRECTOR), cast.final, cast.final.filter(() => rand(2) === 0)), ctx);
            break;
          default:
            // Now and then the set falls through.
            if (rand(6) === 0) backdateRole(env, id);
            if (rand(6) === 0) await routeDanceInteraction(env, press(danceCustomId("cancelyes", id), member(DIRECTOR)), ctx);
            else await routeDanceInteraction(env, press(danceCustomId("add", id), member(DIRECTOR)), ctx);
        }
        await settle();
      }
      const cast = (await getCast(env, id)) ?? null;
      const songs = [...env.store].filter(([k]) => k.startsWith(`dance-song:${id}:`)).map(([, v]) => JSON.parse(v) as { roleId: string; members: string[] });
      if (cast?.cancelled) {
        // Cancelled: every role it made is gone, and nothing was made after.
        const made = [cast.roleId, ...songs.map((x) => x.roleId)].filter(Boolean);
        for (const role of made) expect(rest.deletedRoles).toContain(role);
        cancelled++;
        if (cast.locked) cancelledMade++;
        continue;
      }
      if (cast?.locked && cast.roleId) {
        expect([...(rest.holders.get(cast.roleId) ?? [])].sort()).toEqual([...cast.final].sort());
      }
      for (const song of songs) {
        expect([...(rest.holders.get(song.roleId) ?? [])].sort()).toEqual([...song.members].sort());
        for (const m of song.members) expect(cast?.final).toContain(m);
      }
      if (cast?.locked && songs.some((x) => x.members.length)) exercised++;
    }
    // The sequences really reached songs with dancers in them.
    expect(exercised).toBeGreaterThan(3);
    expect(cancelled).toBeGreaterThan(0);
    expect(cancelledMade).toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------------------- */
/* Start a dance as a form                                                     */
/* -------------------------------------------------------------------------- */

/** A form submitted: each answer in a label, as Discord sends them. */
function submit(customId: string, who: ReturnType<typeof member>, answers: Record<string, string | string[]>): Interaction {
  return {
    id: "i",
    type: 5,
    token: "t",
    application_id: "a",
    member: who,
    data: {
      custom_id: customId,
      components: Object.entries(answers).map(([id, v]) => ({ type: 18, component: Array.isArray(v) ? { custom_id: id, values: v } : { custom_id: id, value: v } })),
    },
  } as unknown as Interaction;
}

const PAGE1 = { name: "Genie", deadline: ["2099-01-09"], dates: "Jan 10 2099 to Feb 22 2099", cast: "8" };

/** The deposit picked in the step after page 1 (a dropdown in the message). */
function pickDeposit(arg: string, who: ReturnType<typeof member>, amount: string): Interaction {
  return press(startCustomId("dep", arg), who, { values: [amount] } as Partial<Interaction["data"]>);
}

/** The deposit step's own id, off its dropdown. */
function depositStep(res: { data?: { components?: unknown[] } }): string {
  return JSON.stringify(res.data?.components).match(/dstart\|dep\|([^"]+)/)![1]!;
}

async function startByForm(env: Env, who = member(LEADER, [ROLE_LEADER]), answers: Record<string, string | string[]> = PAGE1, deposit = "25") {
  const go = await body((await routeStartInteraction(env, press(startCustomId("go"), who)))!);
  expect(go.type).toBe(9);
  let res = await body((await routeStartInteraction(env, submit(startCustomId("p1n", "majors"), who, answers)))!);
  if (JSON.stringify(res.data?.components ?? []).includes("dstart|dep|new")) {
    // Nothing is saved until the deposit is picked.
    res = await body((await routeStartInteraction(env, pickDeposit(depositStep(res), who, deposit)))!);
  }
  const id = JSON.stringify(res.data?.components).match(/dance\|discard\|([a-z0-9-]+)/)?.[1];
  return { res, id };
}

async function switchForm(env: Env, on: boolean) {
  const { ctx, settle } = makeCtx();
  await handleDanceCommand(env, command("setup", [{ name: "start_button_switched_on", type: 5, value: on }], member(DIRECTOR), "anywhere"), ctx);
  await settle();
  return rest.originals.at(-1)!;
}

describe("Start a dance form", () => {
  it("is off until a director switches it on, which posts and pins the button once", async () => {
    const env = makeEnv();
    await setUp(env);
    const off = await body((await routeStartInteraction(env, press(startCustomId("go"), member(LEADER, [ROLE_LEADER]))))!);
    expect(off.data?.content).toContain("switched off");

    const report = await switchForm(env, true);
    expect(report.content).toContain("The Start a dance button is on, pinned in");
    expect(JSON.stringify(report.components)).toContain("pin|edit|dance-start");
    const pinned = rest.posts.filter((p) => JSON.stringify(p.payload.components).includes("dstart|go"));
    expect(pinned).toHaveLength(1);
    expect(rest.pins).toHaveLength(1);

    // Running setup again doesn't post a second one.
    await switchForm(env, true);
    expect(rest.posts.filter((p) => JSON.stringify(p.payload.components).includes("dstart|go"))).toHaveLength(1);
  });

  it("puts the post back on the timer if someone deletes it, and takes it down when switched off", async () => {
    const env = makeEnv();
    await setUp(env);
    await switchForm(env, true);
    const first = rest.pins[0]!;
    await keepPinnedPosts(env);
    expect(rest.pins).toHaveLength(1);
    rest.gone.add(first);
    await keepPinnedPosts(env);
    expect(rest.pins).toHaveLength(2);

    const second = rest.pins[1]!;
    await switchForm(env, false);
    expect(rest.deleted).toEqual([second]);
    await keepPinnedPosts(env);
    expect(rest.pins).toHaveLength(2);
  });

  it("a director changes the post's words, and a re-post keeps them", async () => {
    const env = makeEnv();
    await setUp(env);
    await switchForm(env, true);
    const leader = await body((await routePinnedInteraction(env, press("pin|edit|dance-start", member(LEADER, [ROLE_LEADER]))))!);
    expect(leader.data?.content).toContain("Only directors");
    const form = await body((await routePinnedInteraction(env, press("pin|edit|dance-start", member(DIRECTOR))))!);
    expect(form.type).toBe(9);
    expect(JSON.stringify(form)).toContain("Starting a dance?");
    const saved = await body((await routePinnedInteraction(env, submit("pin|save|dance-start", member(DIRECTOR), { text: "Leaders: start here!" })))!);
    expect(saved.data?.content).toContain("Saved");
    expect([...rest.edits.values()].at(-1)?.content).toBe("Leaders: start here!");

    rest.gone.add(rest.pins[0]!);
    await keepPinnedPosts(env);
    expect(rest.posts.at(-1)!.payload.content).toBe("Leaders: start here!");
  });

  it("page 1 gives a preview that posts like /dance new; page 2 adds the optional answers", async () => {
    const env = makeEnv();
    await setUp(env);
    await switchForm(env, true);
    const { res, id } = await startByForm(env);
    expect(res.data?.content).toContain("Here is a preview of what will be posted");
    expect(JSON.stringify(res.data?.components)).toContain(startCustomId("details", id!));
    const draft = (await getDance(env, id!))!;

    // Edit details asks which page, in place of the preview, with a way back.
    const chooser = await body((await routeStartInteraction(env, press(startCustomId("details", id!), member(LEADER, [ROLE_LEADER]))))!);
    expect(chooser.type).toBe(7);
    expect(chooser.data?.content).toContain("**Extras:** when2dance, co-leaders, supporting leader, dance dump post and artist.");
    const ids = JSON.stringify(chooser.data?.components);
    for (const a of ["edit", "more", "back"]) expect(ids).toContain(startCustomId(a as never, id!));
    expect(draft).toMatchObject({ name: "test-Genie", deadline: "2099-01-09", startsOn: "2099-01-10", endsOn: "2099-02-22", deposit: 25, castSize: 8, coLeaderIds: [] });

    // Page 2 opens with what's there, and saves what's given.
    const more = await body((await routeStartInteraction(env, press(startCustomId("more", id!), member(LEADER, [ROLE_LEADER]))))!);
    expect(more.type).toBe(9);
    const upd = await body(
      (await routeStartInteraction(
        env,
        submit(startCustomId("p2", id!), member(LEADER, [ROLE_LEADER]), { artist: "SNSD", coleads: ["150", "151"], support: [], w2d: "no", dump: "" }),
      ))!,
    );
    expect(upd.type).toBe(7);
    expect(await getDance(env, id!)).toMatchObject({ artist: "SNSD", coLeaderIds: ["150", "151"], noWhen2dance: true, castSize: 8 });

    // Edit keeps page 2's answers, then asks the deposit again with their own number of dancers.
    const step = await body((await routeStartInteraction(env, submit(startCustomId("p1e", id!), member(LEADER, [ROLE_LEADER]), { ...PAGE1, cast: "6" })))!);
    expect(step.type).toBe(7);
    expect(step.data?.content).toContain("your 6 dancers");
    expect(JSON.stringify(step.data?.components)).toContain("6 dancers: $150 total");
    expect((await getDance(env, id!))?.castSize).toBe(8);
    expect(JSON.stringify(step.data?.components)).toContain(`dstart|back|${id}`);
    const stranger = await body((await routeStartInteraction(env, pickDeposit(depositStep(step), member("101", [ROLE_LEADER]), "30")))!);
    expect(stranger.data?.content).toContain("Only the leader who started this");
    await routeStartInteraction(env, pickDeposit(depositStep(step), member(LEADER, [ROLE_LEADER]), "30"));
    expect(await getDance(env, id!)).toMatchObject({ deposit: 30, castSize: 6, artist: "SNSD", coLeaderIds: ["150", "151"], noWhen2dance: true });

    const { ctx, settle } = makeCtx();
    const posted = await body((await routeDanceInteraction(env, press(danceCustomId("post", id!), member(LEADER, [ROLE_LEADER])), ctx))!);
    expect(posted.data?.content).toBe("Posting…");
    await settle();
    expect((await getDance(env, id!))?.stage).toBe("signups");
  });

  it("refuses unreadable dates with Fix it, which reopens the form as typed", async () => {
    const env = makeEnv();
    await setUp(env);
    await switchForm(env, true);
    const { res, id } = await startByForm(env, member(LEADER, [ROLE_LEADER]), { ...PAGE1, dates: "sometime in spring" });
    expect(id).toBeUndefined();
    expect(res.data?.content).toContain("first to last");
    const fix = await body((await routeStartInteraction(env, press(startCustomId("fix"), member(LEADER, [ROLE_LEADER]))))!);
    expect(fix.type).toBe(9);
    expect(JSON.stringify(fix)).toContain("sometime in spring");
  });

  it("is for leaders; a trial leader can't post until a supporting leader is added", async () => {
    const env = makeEnv();
    await setUp(env);
    await switchForm(env, true);
    const nobody = await body((await routeStartInteraction(env, press(startCustomId("go"), member("555"))))!);
    expect(nobody.data?.content).toContain("Only Dance Leaders and Trial Leaders");

    const { ctx: c2, settle: s2 } = makeCtx();
    await handleDanceCommand(env, command("setup", [{ name: "trial_leader_role", type: 8, value: "900000002" }], member(DIRECTOR), "anywhere"), c2);
    await s2();
    const trial = member("160", ["900000002"]);
    const { res, id } = await startByForm(env, trial);
    expect(JSON.stringify(res.data?.components)).not.toContain("dance|post|");
    expect(res.data?.content).toContain("need a supporting leader");
    const { ctx } = makeCtx();
    const refused = await body((await routeDanceInteraction(env, press(danceCustomId("post", id!), trial), ctx))!);
    expect(refused.data?.content).toContain("need a supporting leader");

    const upd = await body((await routeStartInteraction(env, submit(startCustomId("p2", id!), trial, { coleads: [], support: ["170"], w2d: "yes" })))!);
    expect(JSON.stringify(upd.data?.components)).toContain("dance|post|");
  });

  it("a director picks Majors or Diamonds; a Diamonds set skips the paying-dancers question and asks who can sign up", async () => {
    const env = makeEnv();
    await setUp(env);
    await switchForm(env, true);
    env.store.set("config:features.dance_diamonds", "true");
    const choose = await body((await routeStartInteraction(env, press(startCustomId("go"), member(DIRECTOR))))!);
    expect(JSON.stringify(choose.data?.components)).toContain("dstart|new|diamonds");
    const leaderGo = await body((await routeStartInteraction(env, press(startCustomId("go"), member(LEADER, [ROLE_LEADER]))))!);
    expect(leaderGo.type).toBe(9);
    const leaderSet = await body((await routeStartInteraction(env, press(startCustomId("new", "diamonds"), member(LEADER, [ROLE_LEADER]))))!);
    expect(leaderSet.data?.content).toContain("Only directors");

    const form = await body((await routeStartInteraction(env, press(startCustomId("new", "diamonds"), member(DIRECTOR))))!);
    expect(JSON.stringify(form)).not.toContain('"cast"');
    const { cast: _c, ...page1 } = PAGE1;
    // The #perf-opportunities post is required.
    const noPost = await body((await routeStartInteraction(env, submit(startCustomId("p1n", "diamonds"), member(DIRECTOR), { ...page1, deposit: ["25"], name: "INFINITE", post: "" })))!);
    expect(noPost.data?.content).toContain("link to the #perf-opportunities post");
    Object.assign(env, { GUILD_DANCE_ID: "136442194980" });
    rest.channels.set("700000000000000001", { id: "700000000000000001", name: "INFINITE", type: 11, guild_id: "136442194980" });
    const postLink = "https://discord.com/channels/136442194980/700000000000000001";
    const res = await body((await routeStartInteraction(env, submit(startCustomId("p1n", "diamonds"), member(DIRECTOR), { ...page1, deposit: ["25"], name: "INFINITE", post: postLink })))!);
    const id = JSON.stringify(res.data?.components).match(/dance\|discard\|([a-z0-9-]+)/)![1]!;
    // No Diamond role set: Post waits until it's set or the set is open to anyone.
    expect(res.data?.content).toContain("Diamond role isn't set");
    expect(JSON.stringify(res.data?.components)).not.toContain("dance|post|");
    const upd = await body((await routeStartInteraction(env, submit(startCustomId("p2", id), member(DIRECTOR), { opento: "anyone", coleads: [], w2d: "yes" })))!);
    expect(JSON.stringify(upd.data?.components)).toContain("dance|post|");
    expect(await getDance(env, id)).toMatchObject({ name: "test-INFINITE", deposit: 25, diamonds: { openTo: "anyone", postChannelId: "700000000000000001" } });
    expect((await getDance(env, id))?.castSize).toBeUndefined();
  });

  it("a lost record never means a second post: the pinned copy is taken over", async () => {
    const env = makeEnv();
    await setUp(env);
    await switchForm(env, true);
    env.store.delete("pinned:dance-start"); // as a stale KV read would see it
    await switchForm(env, true);
    expect(rest.posts.filter((p) => JSON.stringify(p.payload.components).includes("dstart|go"))).toHaveLength(1);
    expect(env.store.get("pinned:dance-start")).toContain(rest.pins[0]!);
  });

  it("a post left up after switching off goes when pressed; the one being kept never does", async () => {
    const env = makeEnv();
    await setUp(env);
    await switchForm(env, true);
    const kept = rest.pins[0]!;
    env.store.set("config:features.dance_start_form", "false");
    const pressKept = { ...press(startCustomId("go"), member(LEADER, [ROLE_LEADER])), channel_id: "c", message: { id: kept } } as Interaction;
    await routeStartInteraction(env, pressKept);
    expect(rest.deleted).toEqual([]);
    const stray = { ...pressKept, message: { id: "old-post" } } as Interaction;
    const res = await body((await routeStartInteraction(env, stray))!);
    expect(res.data?.content).toContain("switched off");
    expect(rest.deleted).toEqual(["old-post"]);
  });

  it("Post from a preview newer than the draft the bot reads says to wait", async () => {
    const env = makeEnv();
    await setUp(env);
    await switchForm(env, true);
    const { id } = await startByForm(env);
    const upd = await body((await routeStartInteraction(env, submit(startCustomId("p2", id!), member(LEADER, [ROLE_LEADER]), { coleads: ["150"], w2d: "yes" })))!);
    expect(JSON.stringify(upd.data?.components)).toContain(`dance|post|${id}|r1`);
    // As if KV still served the copy from before the change.
    const draft = JSON.parse(env.store.get(`dance:${id}`)!);
    env.store.set(`dance:${id}`, JSON.stringify({ ...draft, rev: 0 }));
    const { ctx } = makeCtx();
    const res = await body((await routeDanceInteraction(env, press(danceCustomId("post", id!, "r1"), member(LEADER, [ROLE_LEADER])), ctx))!);
    expect(res.data?.content).toContain("Still saving");
  });

  it("a deadline the draft already had isn't refused for passing since", async () => {
    const env = makeEnv();
    await setUp(env);
    await switchForm(env, true);
    const { id } = await startByForm(env);
    const draft = JSON.parse(env.store.get(`dance:${id}`)!);
    env.store.set(`dance:${id}`, JSON.stringify({ ...draft, deadline: "2020-01-01", startsOn: "2099-01-10", endsOn: "2099-02-22" }));
    const upd = await body((await routeStartInteraction(env, submit(startCustomId("p2", id!), member(LEADER, [ROLE_LEADER]), { coleads: [], w2d: "yes", artist: "SNSD" })))!);
    expect(upd.type).toBe(7);
    expect(await getDance(env, id!)).toMatchObject({ artist: "SNSD", deadline: "2020-01-01" });
  });

  it("each deposit step keeps its own answers, and is used once", async () => {
    const env = makeEnv();
    await setUp(env);
    await switchForm(env, true);
    const lead = member(LEADER, [ROLE_LEADER]);
    const { id: a } = await startByForm(env, lead, { ...PAGE1, name: "Alpha" });
    const { id: b } = await startByForm(env, lead, { ...PAGE1, name: "Bravo" });
    // Edit A, then Edit B, then pick A's deposit: A gets A's changes.
    const stepA = await body((await routeStartInteraction(env, submit(startCustomId("p1e", a!), lead, { ...PAGE1, name: "Alpha 2", cast: "5" })))!);
    const stepB = await body((await routeStartInteraction(env, submit(startCustomId("p1e", b!), lead, { ...PAGE1, name: "Bravo 2", cast: "7" })))!);
    await routeStartInteraction(env, pickDeposit(depositStep(stepA), lead, "10"));
    expect(await getDance(env, a!)).toMatchObject({ name: "test-Alpha 2", castSize: 5, deposit: 10 });
    expect((await getDance(env, b!))?.name).toBe("test-Bravo");
    // A second pick on the same step finds nothing, and changes nothing.
    const again = await body((await routeStartInteraction(env, pickDeposit(depositStep(stepA), lead, "35")))!);
    expect(again.data?.content).toContain("Press **Edit details** on the preview again, then **Dance basics**");
    expect((await getDance(env, a!))?.deposit).toBe(10);
    // Back leaves B as it was.
    const back = await body((await routeStartInteraction(env, press(startCustomId("back", b!), lead)))!);
    expect(back.type).toBe(7);
    expect(JSON.stringify(back.data?.components)).toContain("dance|discard|");
    expect((await getDance(env, b!))?.name).toBe("test-Bravo");
    // A new dance's step that has gone (an hour passed) says to start again.
    const fresh = await body((await routeStartInteraction(env, submit(startCustomId("p1n", "majors"), lead, PAGE1)))!);
    const lost = depositStep(fresh).replace(/~.*/, "~0000000000");
    const gone = await body((await routeStartInteraction(env, pickDeposit(lost, lead, "25")))!);
    expect(gone.data?.content).toContain("Press **Start a dance** again");
  });

  it("someone else can't change a leader's draft", async () => {
    const env = makeEnv();
    await setUp(env);
    await switchForm(env, true);
    const { id } = await startByForm(env);
    const other = await body((await routeStartInteraction(env, press(startCustomId("edit", id!), member("101", [ROLE_LEADER]))))!);
    expect(other.data?.content).toContain("Only the leader who started this");
  });
});

describe("booking sheet switches in /dance setup", () => {
  it("turns each booking sheet job on and off by its own flag", async () => {
    const env = makeEnv();
    await setUp(env);
    const { ctx, settle } = makeCtx();
    await handleDanceCommand(
      env,
      command(
        "setup",
        [
          { name: "season_tabs_switched_on", type: 5, value: true },
          { name: "paid_column_switched_on", type: 5, value: false },
          { name: "dance_loft_checkin_switched_on", type: 5, value: true },
        ],
        member(DIRECTOR),
        "anywhere",
      ),
      ctx,
    );
    await settle();
    expect(env.store.get("config:features.booking_sheet_auto")).toBe("true");
    expect(env.store.get("config:features.booking_sheet_paid")).toBe("false");
    expect(env.store.get("config:features.dance_loft_checkin")).toBe("true");
    const report = rest.originals.at(-1)!.content ?? "";
    expect(report).toContain("New season tabs and hiding old paid-up ones is on");
    expect(report).toContain("Filling the Paid column (Covered, Short, Settled) is off");
  });
});

describe("sign-ups join the lineup (dance_signup_lineup)", () => {
  async function signUp(env: Env, id: string, who: string) {
    const { ctx, settle } = makeCtx();
    await routeDanceInteraction(env, press(danceCustomId("signup", id), member(who)), ctx);
    await settle();
  }
  function switchOn(env: Env & { store: Map<string, string> }, since = "2000-01-01T00:00:00.000Z") {
    env.store.set("config:features.dance_lineup", "true");
    env.store.set("config:features.dance_signup_lineup", "true");
    env.store.set("config:dances.signup_lineup_since", since);
  }
  const panelText = async (env: Env, id: string) => {
    const d = (await getDance(env, id))!;
    return String((rest.edits.get(`${d.panel!.channelId}/${d.panel!.messageId}`) as { content?: string } | undefined)?.content ?? "");
  };

  async function pickerMenus(env: Env, id: string) {
    const { ctx, settle } = makeCtx();
    await routeDanceInteraction(env, press(danceCustomId("pick", id), member(LEADER)), ctx);
    await settle();
    return [...rest.originals].reverse().find((o) => JSON.stringify(o.components ?? []).includes("picksel"))!.components as {
      components: { custom_id: string; options: { value: string; default?: boolean }[] }[];
    }[];
  }

  it("a sign-up shows as ticked; someone unticked isn't put back; the panel lists dump reactions not signed up", async () => {
    const env = makeEnv();
    switchOn(env);
    await setUp(env);
    const id = await startDance(env);
    await signUp(env, id, "200");
    await signUp(env, id, "301");
    // Listed under Signed up and ticked in Pick dancers, but the lineup stays empty until the leader saves it (Alina, Dec 23).
    // The leader was signed up with the post, so they're ticked too.
    expect(await getLineup(env, id)).toBeNull();
    expect(await panelText(env, id)).toContain("## 👯 Proposed lineup (0)\nPress **Pick dancers**");
    expect(await panelText(env, id)).toContain("✋ **Signed up (3)**\n-# Everyone who presses Sign up is listed here and starts out ticked in **Pick dancers**.");
    // 301 signed up, so only the other reactors are listed.
    expect(await panelText(env, id)).toContain("Reacted on the dump post, not signed up yet (2)**\n<@302>, <@303>");
    let menus = await pickerMenus(env, id);
    expect(menus[0]!.components[0]!.options.filter((o) => o.default).map((o) => o.value).sort()).toEqual([LEADER, "200", "301"]);

    // 302 signs up while the leader's dropdown is open; the leader unticks 200 and themselves (not dancing).
    await signUp(env, id, "302");
    const { ctx, settle } = makeCtx();
    const sel = { ...press(menus[0]!.components[0]!.custom_id, member(LEADER), { values: ["301"] }), message: { components: menus } } as Interaction;
    await routeDanceInteraction(env, sel, ctx);
    await settle();
    // 302 wasn't shown ticked, so leaving them unticked doesn't drop them.
    expect((await getLineup(env, id))!.picked.sort()).toEqual(["301", "302"]);
    expect((await getLineup(env, id))!.dropped!.sort()).toEqual([LEADER, "200"]);

    // Pressing Sign up again doesn't bring 200 back.
    await signUp(env, id, "200");
    menus = await pickerMenus(env, id);
    expect(menus[0]!.components[0]!.options.find((o) => o.value === "200")!.default).toBeFalsy();
    expect(await panelText(env, id)).toContain("## 👯 Proposed lineup (2)");
  });

  it("stops once the lineup goes to the AD, and leaves out sign-ups from before it was switched on", async () => {
    const env = makeEnv();
    switchOn(env, "2999-01-01T00:00:00.000Z");
    await setUp(env);
    const id = await startDance(env);
    await signUp(env, id, "200");
    expect(await panelText(env, id)).toContain("## 👯 Proposed lineup (0)");

    env.store.set("config:dances.signup_lineup_since", "2000-01-01T00:00:00.000Z");
    await signUp(env, id, "301");
    // With an earlier start, 200 starts out ticked too (and the leader, signed up with the post), but nothing is in the lineup yet.
    expect(await panelText(env, id)).toContain("## 👯 Proposed lineup (0)");

    const { ctx, settle } = makeCtx();
    // The AD can't be sent a lineup the leader hasn't picked.
    await routeDanceInteraction(env, press(danceCustomId("talk", id), member(LEADER)), ctx);
    await settle();
    expect(JSON.stringify(rest.originals)).toContain("Pick at least one dancer first.");
    expect(await getLineup(env, id)).toBeNull();

    // The leader saves Pick dancers as it opened (everyone ticked), then talks it over.
    await routeDanceInteraction(env, press(danceCustomId("picksave", id), member(LEADER)), ctx);
    await settle();
    expect(await panelText(env, id)).toContain("## 👯 Proposed lineup (3)\nNext: **Talk lineup over with the AD** (Artistic Director).");
    await routeDanceInteraction(env, press(danceCustomId("talk", id), member(LEADER)), ctx);
    await settle();
    expect((await getLineup(env, id))!.picked.sort()).toEqual([LEADER, "200", "301"]);
    await signUp(env, id, "302");
    expect(await panelText(env, id)).toContain("## 👯 Proposed lineup (3)");
    await routeDanceInteraction(env, press(danceCustomId("approve", id), member(DIRECTOR)), ctx);
    await settle();
    expect((await getLineup(env, id))!.approved!.picked.sort()).toEqual([LEADER, "200", "301"]);
  });

  it("Save this lineup saves who's ticked; a later sign-up is listed but left for the leader to tick", async () => {
    const env = makeEnv();
    switchOn(env);
    await setUp(env);
    const id = await startDance(env);
    await signUp(env, id, "200");
    // Nothing saved yet: the dropdowns come with a Save this lineup button.
    let menus = await pickerMenus(env, id);
    const saveBtn = JSON.stringify(menus).includes(`dance|picksave|${id}`);
    expect(saveBtn).toBe(true);
    const { ctx, settle } = makeCtx();
    await routeDanceInteraction(env, press(danceCustomId("picksave", id), member(LEADER)), ctx);
    await settle();
    expect((await getLineup(env, id))!.picked.sort()).toEqual([LEADER, "200"]);
    expect(await panelText(env, id)).toContain("## 👯 Proposed lineup (2)\nNext: **Talk lineup over with the AD** (Artistic Director).");

    // 301 signs up after: listed under Signed up, not in the lineup, and not ticked for the leader.
    await signUp(env, id, "301");
    expect(await panelText(env, id)).toContain("✋ **Signed up (3)**");
    expect(await panelText(env, id)).toContain("## 👯 Proposed lineup (2)");
    menus = await pickerMenus(env, id);
    expect(JSON.stringify(menus)).not.toContain("dance|picksave|");
    const opts = (menus[0] as { components: { options: { value: string; default?: boolean }[] }[] }).components[0]!.options;
    expect(opts.find((o) => o.value === "301")!.default).toBeFalsy();
    // Talk sends only the saved two.
    await routeDanceInteraction(env, press(danceCustomId("talk", id), member(LEADER)), ctx);
    await settle();
    expect((await getLineup(env, id))!.picked.sort()).toEqual([LEADER, "200"]);
  });

  it("Pick dancers shows Major or Club from the Heart, Spade and Club roles", async () => {
    const env = makeEnv();
    switchOn(env);
    env.store.set("config:role.hearts", "7001");
    env.store.set("config:role.clubs", "7003");
    await setUp(env);
    const id = await startDance(env);
    await signUp(env, id, "200");
    await signUp(env, id, "201");
    rest.listGuildMembers.mockResolvedValueOnce([
      { user: { id: "200", username: "mimi.x" }, nick: "M", roles: ["7003", "7001"] } as never,
      { user: { id: "201", username: "aneesa" }, nick: "A", roles: ["7003"] } as never,
    ]);
    const menus = await pickerMenus(env, id);
    const desc = (menus[0] as unknown as { components: { options: { value: string; description: string }[] }[] }).components[0]!.options;
    expect(desc.find((o) => o.value === "200")!.description).toMatch(/^Major · /);
    expect(desc.find((o) => o.value === "201")!.description).toMatch(/^Club · /);
    expect(desc.find((o) => o.value === LEADER)!.description).not.toMatch(/Major|Club/);
  });

  it("Pick dancers still opens, without Major or Club, when the members can't be read", async () => {
    const env = makeEnv();
    switchOn(env);
    env.store.set("config:role.hearts", "7001");
    await setUp(env);
    const id = await startDance(env);
    await signUp(env, id, "200");
    rest.listGuildMembers.mockRejectedValueOnce(new Error("Discord 500"));
    const menus = await pickerMenus(env, id);
    const desc = (menus[0] as unknown as { components: { options: { value: string; description: string }[] }[] }).components[0]!.options;
    expect(desc.find((o) => o.value === "200")!.description).not.toMatch(/Major|Club/);
  });

  it("does nothing while switched off", async () => {
    const env = makeEnv();
    env.store.set("config:features.dance_lineup", "true");
    await setUp(env);
    const id = await startDance(env);
    await signUp(env, id, "200");
    expect((await getLineup(env, id))?.picked ?? []).toEqual([]);
    expect(await panelText(env, id)).not.toContain("Reacted on the dump post");
    // Leaders aren't signed up for them either.
    expect(env.store.has(`dance-signup:${id}:${LEADER}`)).toBe(false);
    expect(JSON.stringify(rest.originals)).not.toContain("so you're signed up");
  });

  it("signs up the leader and co-leaders with the post (not the supporting leader), and shows each their sign-up", async () => {
    const env = makeEnv();
    switchOn(env);
    await setUp(env);
    const id = await startDance(env, [
      ...NEW,
      { name: "co_leader", type: 6, value: "150" },
      { name: "supporting_leader", type: 6, value: "160" },
    ]);
    const signedUp = (u: string) => env.store.get(`dance-signup:${id}:${u}`);
    expect(JSON.parse(signedUp(LEADER)!)).toMatchObject({ userId: LEADER });
    expect(JSON.parse(signedUp("150")!)).toMatchObject({ userId: "150", name: "Member 150" });
    expect(signedUp("160")).toBeUndefined();
    // The leader sees their own sign-up right after Post.
    const leaderView = rest.originals.find((o) => o.content?.includes("You're leading **test-Genie**"))!;
    expect(leaderView.content).toContain("Here's what's left:");
    expect(JSON.stringify((leaderView as { components?: unknown }).components)).toContain("dance|zelle");
    // The co-leader is tagged in the leader thread, with a button for theirs.
    const d = (await getDance(env, id))!;
    const tag = rest.posts.find((p) => p.channel === d.threadId && p.payload.content?.includes("you're leading **test-Genie**, so you're signed up"))!;
    expect(tag.payload.content).toContain("<@150>");
    // The leader pressed Post and saw theirs there, so they aren't tagged again.
    expect(tag.payload.content).not.toContain(`<@${LEADER}>`);
    expect(JSON.stringify(tag.payload.components)).toContain(`dance|signup|${id}`);
    // Both are signed up; the lineup waits for Pick dancers.
    expect(await panelText(env, id)).toContain("✋ **Signed up (2)**");
    expect(await panelText(env, id)).toContain("## 👯 Proposed lineup (0)");
    // The co-leader's button opens their sign-up; pressing it again changes nothing.
    const before = signedUp("150");
    await signUp(env, id, "150");
    expect(signedUp("150")).toBe(before);
    expect(await panelText(env, id)).toContain("✋ **Signed up (2)**");

    // The leader isn't dancing: unticked with Pick dancers, they're left out of the day-before reminder.
    const menus = await pickerMenus(env, id);
    const { ctx, settle } = makeCtx();
    await routeDanceInteraction(env, { ...press(menus[0]!.components[0]!.custom_id, member(LEADER), { values: ["150"] }), message: { components: menus } } as Interaction, ctx);
    await settle();
    expect((await getLineup(env, id))!.dropped).toEqual([LEADER]);
    expect(await runDancesDaily(env, new Date("2099-01-08T13:40:00Z"))).toMatchObject({ reminders: 1 });
    const reminder = rest.posts.filter((p) => p.channel === "signup-thread").at(-1)!;
    expect(reminder.payload.content).toContain("<@150>");
    expect(reminder.payload.content).not.toContain(`<@${LEADER}>`);
  });
});

describe("Pick dancers: Add a dancer who didn't sign up (flag dance_pick_add)", () => {
  async function ready(on = true) {
    const env = makeEnv();
    env.store.set("config:features.dance_lineup", "true");
    if (on) env.store.set("config:features.dance_pick_add", "true");
    await setUp(env);
    const id = await startDance(env);
    return { env, id, ...makeCtx() };
  }
  const pickIn = (id: string, who: ReturnType<typeof member>, userIds: string[]) =>
    press(danceCustomId("pickaddsel", id), who, {
      values: userIds,
      resolved: { users: Object.fromEntries(userIds.map((u) => [u, { id: u, username: `user${u}`, ...(u === "999" ? { bot: true } : {}) }])), members: { "400": { nick: "Nina" } } },
    } as never);

  it("is hidden and refused while switched off", async () => {
    const { env, id, ctx, settle } = await ready(false);
    await routeDanceInteraction(env, press(danceCustomId("pick", id), member(LEADER)), ctx);
    await settle();
    expect(JSON.stringify(rest.originals.at(-1)!.components)).not.toContain("pickadd");
    const res = await body((await routeDanceInteraction(env, press(danceCustomId("pickadd", id), member(LEADER)), ctx))!);
    expect(res.data?.content).toContain("switched off");
  });

  it("picks and signs them up, tags them in the sign-up thread, and the AD approves the lineup again", async () => {
    const { env, id, ctx, settle } = await ready();
    await routeDanceInteraction(env, press(danceCustomId("pick", id), member(LEADER)), ctx);
    await settle();
    expect(JSON.stringify(rest.originals.at(-1)!.components)).toContain(`dance|pickadd|${id}`);
    expect(rest.originals.at(-1)!.content).toContain("**Add a dancer** picks anyone in the server");
    const opener = await body((await routeDanceInteraction(env, press(danceCustomId("pickadd", id), member(LEADER)), ctx))!);
    expect(JSON.stringify(opener.data?.components)).toContain(`"type":5,"custom_id":"dance|pickaddsel|${id}"`);
    // A dancer can't.
    const no = await body((await routeDanceInteraction(env, pickIn(id, member("200"), ["400"]), ctx))!);
    expect(no.data?.content).toContain("Only this dance's leaders");
    expect((await body((await routeDanceInteraction(env, pickIn(id, member(LEADER), ["999"]), ctx))!)).data?.content).toContain("not a bot");

    rest.posts.length = 0;
    await routeDanceInteraction(env, pickIn(id, member(LEADER), ["400"]), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("✅ Added <@400> to the proposed lineup.");
    const lineup = (await getLineup(env, id))!;
    expect([lineup.picked, lineup.names["400"], lineup.updatedBy]).toEqual([["400"], "Nina", LEADER]);
    expect((await getSignup(env, id, "400"))?.name).toBe("Nina");
    const dance = (await getDance(env, id))!;
    const tag = rest.posts.find((p) => p.channel === dance.signupPost!.threadId)!.payload;
    expect(tag.content).toContain("🧪 Test dance, so nobody is pinged. ✨ <@400>: <@100> added you to the proposed lineup for **test-Genie**, so you're signed up.");
    expect(tag.content).toContain("Press **Show my sign-up** to fill out when2dance and pay the $25 deposit.");
    expect(JSON.stringify(tag.components)).toContain(`dance|signup|${id}`);
    const panel = rest.edits.get(`${dance.panel!.channelId}/${dance.panel!.messageId}`) as { content?: string };
    expect(panel.content).toContain("## 👯 Proposed lineup (1)");

    // Approved, then someone added: the AD approves the new lineup.
    const { isApproved } = await import("../src/dances/lineup");
    env.store.set(`dance-lineup:${id}`, JSON.stringify({ ...lineup, sentToAdAt: "x", approved: { by: DIRECTOR, at: "x", picked: ["400"] } }));
    rest.posts.length = 0;
    await routeDanceInteraction(env, pickIn(id, member(LEADER), ["401", "400"]), ctx);
    await settle();
    const after = (await getLineup(env, id))!;
    expect(after.picked).toEqual(["400", "401"]);
    expect(isApproved(after)).toBe(false);
    // Talk again, so the AD sees the new lineup before approving it.
    expect(after.sentToAdAt).toBeUndefined();
    // Only the one who had no sign-up is tagged.
    const again = rest.posts.find((p) => p.channel === dance.signupPost!.threadId)!.payload.content!;
    expect(again).toContain("<@401>");
    expect(again).not.toContain("<@400>");

    // Once the lineup is posted, it's refused.
    env.store.set(`dance-lineup:${id}`, JSON.stringify({ ...after, channel: { id: "c1", at: "x" } }));
    const posted = await body((await routeDanceInteraction(env, pickIn(id, member(LEADER), ["402"]), ctx))!);
    expect(posted.data?.content).toContain("The lineup is already posted");
  });
});

describe("Edit dance (flag dance_deposit_edit)", () => {
  async function posted(on = true) {
    const env = makeEnv();
    if (on) env.store.set("config:features.dance_deposit_edit", "true");
    await setUp(env);
    const id = await startDance(env);
    return { env, id, ...makeCtx() };
  }
  const panelOf = (dance: { panel?: { channelId: string; messageId: string } }) =>
    (rest.edits.get(`${dance.panel!.channelId}/${dance.panel!.messageId}`) ??
      rest.posts.find((p) => (p as { id?: string }).id === dance.panel!.messageId)?.payload) as { content?: string; components?: unknown[] };

  it("is hidden and refused while switched off", async () => {
    const { env, id, ctx } = await posted(false);
    expect(JSON.stringify(panelOf((await getDance(env, id))!).components)).not.toContain("dance|edit|");
    const res = await body((await routeDanceInteraction(env, press(danceCustomId("depedit", id), member(LEADER)), ctx))!);
    expect(res.data?.content).toContain("switched off");
  });

  it("the leader changes it before anyone pays: the dance, the panel, a thread note and a #member-deposits note", async () => {
    const { env, id, ctx, settle } = await posted();
    const dance = (await getDance(env, id))!;
    expect(JSON.stringify(panelOf(dance).components)).toContain(`dance|edit|${id}`);
    await routeDanceInteraction(env, press(danceCustomId("signup", id), member("200")), ctx);
    await settle();

    // A dancer can't.
    await routeDanceInteraction(env, press(danceCustomId("depedit", id), member("200")), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("Only this dance's leaders and directors");

    await routeDanceInteraction(env, press(danceCustomId("depedit", id), member(LEADER)), ctx);
    await settle();
    const menu = rest.originals.at(-1)!;
    expect(menu.content).toContain("It's **$25** per dancer now.");
    expect(menu.content).toContain("1 person has signed up. Anyone who already paid keeps what they paid");
    expect(JSON.stringify(menu.components)).toContain(`"custom_id":"dance|depsave|${id}"`);
    expect(JSON.stringify(menu.components)).toContain('"value":"25","description":"8 dancers: $200 total');

    rest.posts.length = 0;
    await routeDanceInteraction(env, press(danceCustomId("depsave", id), member(LEADER), { values: ["20"] }), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("is now **$20** per dancer (was $25)");
    expect((await getDance(env, id))!.deposit).toBe(20);
    expect(rest.posts.find((p) => p.channel === dance.threadId)!.payload.content).toContain("• **Deposit:** $25 → $20 per dancer");
    expect(rest.posts.find((p) => p.channel === "member-deposits")!.payload.content).toContain("from $25 to **$20** by <@100>.\nNobody had paid that the bot could see.");
    expect(panelOf(dance).content).toContain("**Total budget:** $160 · 8 paying dancers ($20 each)");

    // The dancer's Sign up view asks for the new amount.
    const view = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), member("200")), ctx))!);
    expect(view.data?.content).toContain("Pay the $20 deposit");
  });

  it("after people paid: each keeps what they paid, directors see who owes more, Sign up asks for the rest, a top-up counts", async () => {
    const { env, id, ctx, settle } = await posted();
    for (const d of ["200", "201", "202"]) await routeDanceInteraction(env, press(danceCustomId("signup", id), member(d)), ctx);
    await settle();
    // 200 paid by Zelle and was received; 201 says they paid by Venmo; 202 hasn't paid.
    await routeDanceInteraction(env, press(danceCustomId("venmo", id), member("200")), ctx);
    await routeDanceInteraction(env, press(danceCustomId("recv", id, "200"), member(DIRECTOR)), ctx);
    await routeDanceInteraction(env, press(danceCustomId("venmo", id), member("201")), ctx);
    await settle();

    rest.posts.length = 0;
    await routeDanceInteraction(env, press(danceCustomId("depsave", id), member(LEADER), { values: ["30"] }), ctx);
    await settle();
    expect((await getDance(env, id))!.deposit).toBe(30);
    const note = rest.posts.find((p) => p.channel === "member-deposits")!.payload.content!;
    expect(note).toContain("**Paid the old amount and owe more (2):**");
    expect(note).toContain("• <@200>: $5 more");
    expect(note).toContain("• <@201>: $5 more");
    expect(note).not.toContain("<@202>");
    // What they paid was kept on their records.
    expect(JSON.parse(env.store.get(`dance-receipt:${id}:200`)!).depositCents).toBe(2500);
    expect(JSON.parse(env.store.get(`dance-paid:${id}:201`)!).depositCents).toBe(2500);

    // 200's Sign up asks for the other $5; 202 is asked for $30.
    const v200 = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), member("200")), ctx))!);
    expect(v200.data?.content).toContain("Venmo the other **$5**");
    const v202 = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), member("202")), ctx))!);
    expect(v202.data?.content).toContain("Pay the $30 deposit");

    // 201 confirmed later: the receipt is for the $25 they were asked for.
    await routeDanceInteraction(env, press(danceCustomId("recv", id, "201"), member(DIRECTOR)), ctx);
    await settle();
    expect(JSON.parse(env.store.get(`dance-receipt:${id}:201`)!).depositCents).toBe(2500);

    // A Venmo payment waiting in #member-deposits, sorted by a director picking who paid.
    const pick = async (pid: string, cents: number, userId: string) => {
      env.store.set(`venmo-pay:${pid}`, JSON.stringify({ payment: { id: pid, cents, payer: "Ann", note: "test-Genie", date: "2099-01-02" }, reason: "x", danceId: id }));
      await routeVenmoInteraction(env, press(`venmo|who|${pid}|${id}`, member(DIRECTOR), { values: [userId] }), ctx);
      await settle();
      return rest.originals.at(-1)!.content!;
    };
    // 200 Venmos the $5: added to what they'd paid, and their Sign up asks for nothing more.
    expect(await pick("pay5", 500, "200")).toContain("Added it to what <@200> had paid");
    expect(JSON.parse(env.store.get(`dance-receipt:${id}:200`)!).topUps).toEqual([{ paymentId: "pay5", cents: 500 }]);
    const v200b = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), member("200")), ctx))!);
    expect(v200b.data?.content).not.toContain("Venmo the other");
    // The same Venmo seen again for someone no longer short: nothing added.
    expect(await pick("pay25again", 2500, "200")).toContain("was already counted, so nothing was added");
    expect(JSON.parse(env.store.get(`dance-receipt:${id}:200`)!).topUps).toHaveLength(1);

    // 202 Venmos the old $25 from a Sign up view opened before the change: it counts as $25, not $30.
    expect(await pick("old25", 2500, "202")).toContain("It counts as $25, so they still owe $5: their Sign up asks for it.");
    expect(JSON.parse(env.store.get(`dance-receipt:${id}:202`)!).depositCents).toBe(2500);
    const v202b = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), member("202")), ctx))!);
    expect(v202b.data?.content).toContain("Venmo the other **$5**");

    // At the end, everyone is settled on what they really paid.
    const { settleWhole } = await import("../src/dances/money");
    const s = settleWhole((await getDance(env, id))!, "cancelled", await listSignups(env, id), [], new Date());
    expect(Object.fromEntries(s.rows.map((r) => [r.userId, r.paidCents]))).toEqual({ "200": 3000, "201": 2500, "202": 2500 });
  });

  it("lowered after people paid: the extra comes back at the end, with no 'paid more' warning", async () => {
    const { env, id, ctx, settle } = await posted();
    await routeDanceInteraction(env, press(danceCustomId("venmo", id), member("200")), ctx);
    await routeDanceInteraction(env, press(danceCustomId("recv", id, "200"), member(DIRECTOR)), ctx);
    await settle();
    rest.posts.length = 0;
    await routeDanceInteraction(env, press(danceCustomId("depsave", id), member(LEADER), { values: ["20"] }), ctx);
    await settle();
    expect(rest.posts.find((p) => p.channel === "member-deposits")!.payload.content).toContain("**Paid the old, higher amount (1):** <@200>. The extra comes back when the dance is finished.");
    const { settleWhole } = await import("../src/dances/money");
    const views = await listSignups(env, id);
    const s = settleWhole((await getDance(env, id))!, "cancelled", views, [], new Date());
    expect(s.rows[0]).toMatchObject({ userId: "200", paidCents: 2500, leftCents: 2500 });
    expect(s.rows[0]!.note).toBeUndefined();
  });

  it("to $0 after people paid (Alina, Dec 24): directors see who paid, and it's still settled at the end", async () => {
    const { env, id, ctx, settle } = await posted();
    for (const d of ["200", "201"]) await routeDanceInteraction(env, press(danceCustomId("signup", id), member(d)), ctx);
    await routeDanceInteraction(env, press(danceCustomId("venmo", id), member("200")), ctx);
    await routeDanceInteraction(env, press(danceCustomId("recv", id, "200"), member(DIRECTOR)), ctx);
    await settle();
    rest.posts.length = 0;
    await routeDanceInteraction(env, press(danceCustomId("depsave", id), member(LEADER), { values: ["0"] }), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("is now **$0 (no deposit)** per dancer (was $25)");
    const note = rest.posts.find((p) => p.channel === "member-deposits")!.payload.content!;
    expect(note).toContain("**Already paid (1):** <@200>. With no deposit now, each is asked when the dance is finished whether they want it refunded or kept as credit.");
    expect(note).not.toContain("<@201>");
    const dance = (await getDance(env, id))!;
    expect([dance.deposit, dance.paidBeforeFree]).toEqual([0, true]);
    const { holdsMoney } = await import("../src/dances/dance");
    expect(holdsMoney(dance)).toBe(true);
    const { settleWhole } = await import("../src/dances/money");
    const s = settleWhole(dance, "cancelled", await listSignups(env, id), [], new Date());
    expect(s.rows).toEqual([expect.objectContaining({ userId: "200", paidCents: 2500, leftCents: 2500 })]);
    // At Finish: nobody owes a share; only whoever paid is listed, with all of it back.
    const { settleFinal } = await import("../src/dances/money");
    const cast = { danceId: id, pool: ["200", "201"], final: ["200", "201"], names: {}, pays: {}, updatedAt: "", updatedBy: LEADER } as never;
    const f = settleFinal(dance, cast, await listSignups(env, id), 10000, new Date());
    expect(f.rows.map((r) => [r.userId, r.shareCents, r.leftCents])).toEqual([["200", 0, 2500]]);
    // Marked even when the bot saw nobody pay: a Venmo can still come in or be sorted later.
    const { env: env2, id: id2, ctx: ctx2, settle: settle2 } = await posted();
    await routeDanceInteraction(env2, press(danceCustomId("depsave", id2), member(LEADER), { values: ["0"] }), ctx2);
    await settle2();
    expect((await getDance(env2, id2))!.paidBeforeFree).toBe(true);
  });

  it("goes from the panel once the lineup channel is made, and is refused after", async () => {
    const env = makeEnv();
    env.store.set("config:features.dance_deposit_edit", "true");
    env.store.set("config:features.dance_lineup", "true");
    env.store.set("config:features.dance_lock", "true");
    await setUp(env);
    const id = await startDance(env);
    const { ctx, settle } = makeCtx();
    env.store.set(
      `dance-lineup:${id}`,
      JSON.stringify({ danceId: id, picked: ["200"], names: { "200": "Ann" }, updatedAt: "", updatedBy: LEADER, approved: { by: DIRECTOR, at: "", picked: ["200"] } }),
    );
    await routeDanceInteraction(env, press(danceCustomId("channel", id), member(LEADER)), ctx);
    await settle();
    const dance = (await getDance(env, id))!;
    expect(JSON.stringify(panelOf(dance).components)).not.toContain("dance|edit|");
    await routeDanceInteraction(env, press(danceCustomId("depedit", id), member(LEADER)), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("The lineup is already posted");
  });

  it("waits 90 seconds after a change; to $0 before anyone pays drops the deposit from Sign up", async () => {
    const { env, id, ctx, settle } = await posted();

    // To $0 and straight back: the second waits until reads catch up.
    await routeDanceInteraction(env, press(danceCustomId("depsave", id), member(LEADER), { values: ["0"] }), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("is now **$0 (no deposit)** per dancer (was $25)");
    const free = (await getDance(env, id))!;
    expect(free.deposit).toBe(0);
    const view = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), member("200")), ctx))!);
    expect(view.data?.content).not.toContain("deposit");
    await routeDanceInteraction(env, press(danceCustomId("depsave", id), member(LEADER), { values: ["25"] }), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("This dance was just changed. Wait a minute");
    expect((await getDance(env, id))!.deposit).toBe(0);
  });

  /** A form sent: the fields as Discord's modal submit carries them. */
  const form = (fields: Record<string, string | string[]>) => ({
    components: Object.entries(fields).map(([custom_id, v]) => ({ type: 18, component: Array.isArray(v) ? { custom_id, values: v } : { custom_id, value: v } })),
  });

  it("Edit dance asks which part; Dance basics opens the start form filled in, and saves name, deadline, dates and size", async () => {
    const { env, id, ctx, settle } = await posted();
    const dance = (await getDance(env, id))!;
    await routeDanceInteraction(env, press(danceCustomId("edit", id), member(LEADER)), ctx);
    await settle();
    const chooser = rest.originals.at(-1)!;
    expect(chooser.content).toContain("**What would you like to change in test-Genie?**");
    for (const a of ["edbasics", "edextras", "depedit"]) expect(JSON.stringify(chooser.components)).toContain(`dance|${a}|${id}`);

    const modal = (await body((await routeDanceInteraction(env, press(danceCustomId("edbasics", id), member(LEADER)), ctx))!)) as { type: number; data: { title: string; custom_id: string } };
    expect(modal.type).toBe(9);
    expect(modal.data.title).toBe("Edit dance: basics");
    expect(JSON.stringify(modal.data)).toContain('"value":"Genie"');
    expect(JSON.stringify(modal.data)).toContain('"value":"Jan 10 2099 to Feb 22 2099"');
    // Not a leader: no form.
    const no = await body((await routeDanceInteraction(env, press(danceCustomId("edbasics", id), member("200")), ctx))!);
    expect(no.data?.content).toContain("Only this dance's leaders and directors");

    rest.posts.length = 0;
    const res = await body(
      (await routeDanceInteraction(env, press(danceCustomId("ed1", id), member(LEADER), form({ name: "Lamp", deadline: ["2099-01-12"], dates: "Jan 14 2099 to Mar 1 2099", cast: "6" }) as never), ctx))!,
    );
    expect(res.type).toBe(6);
    await settle();
    const saved = (await getDance(env, id))!;
    expect([saved.name, saved.deadline, saved.startsOn, saved.endsOn, saved.castSize, saved.deposit]).toEqual(["test-Lamp", "2099-01-12", "2099-01-14", "2099-03-01", 6, 25]);
    expect(rest.originals.at(-1)!.content).toContain("✅ Saved.");
    const note = rest.posts.find((p) => p.channel === dance.threadId)!.payload.content!;
    expect(note).toContain("**Name:** test-Genie → test-Lamp");
    expect(note).toContain("**Sign-up deadline:** Jan 9 → Jan 12");
    expect(note).toContain("**Rehearsal dates:** Jan 10 to Feb 22 → Jan 14 to Mar 1");
    expect(note).toContain("**Paying dancers:** 8 → 6");
    expect(rest.posts.find((p) => p.channel === "member-deposits")!.payload.content).toContain("**test-Genie** was renamed **test-Lamp**");
    // The sign-up post says the new name, deadline and dates.
    const post = rest.edits.get(`${saved.signupPost!.channelId}/${saved.signupPost!.messageId}`)!;
    expect(post.content).toContain("## test-Lamp");
    expect(post.content).toContain("Jan 14 to Mar 1");
    expect(panelOf(saved).content).toContain("$150 · 6 paying dancers");
  });

  it("the name can change after someone paid: their payment stays, and Venmo notes with the old name still match", async () => {
    const { env, id, ctx, settle } = await posted();
    await routeDanceInteraction(env, press(danceCustomId("venmo", id), member("200")), ctx);
    await routeDanceInteraction(env, press(danceCustomId("recv", id, "200"), member(DIRECTOR)), ctx);
    await settle();
    rest.posts.length = 0;
    await routeDanceInteraction(env, press(danceCustomId("ed1", id), member(LEADER), form({ name: "Lamp", deadline: ["2099-01-09"], dates: "Jan 10 2099 to Feb 22 2099", cast: "8" }) as never), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("✅ Saved.");
    const dance = (await getDance(env, id))!;
    expect([dance.name, dance.oldNames]).toEqual(["test-Lamp", ["test-Genie"]]);
    expect(env.store.has(`dance-receipt:${id}:200`)).toBe(true);
    expect(rest.posts.find((p) => p.channel === "member-deposits")!.payload.content).toContain("Payments already matched stay with it, and a Venmo note with either name is matched to it.");
    const { matchDance } = await import("../src/dances/venmo");
    expect(matchDance("test-Genie deposit", [dance])?.id).toBe(id);
    expect(matchDance("test-Lamp deposit", [dance])?.id).toBe(id);

    // Back to the old name: it isn't kept twice. Another dance can't take either name.
    env.store.delete(`dance-edited:${id}`);
    await routeDanceInteraction(env, press(danceCustomId("ed1", id), member(LEADER), form({ name: "Genie", deadline: ["2099-01-09"], dates: "Jan 10 2099 to Feb 22 2099", cast: "8" }) as never), ctx);
    await settle();
    expect([(await getDance(env, id))!.name, (await getDance(env, id))!.oldNames]).toEqual(["test-Genie", ["test-Lamp"]]);
    const other = { ...dance, id: "other", name: "test-Kiss", oldNames: undefined };
    env.store.set("dance:other", JSON.stringify(other));
    await routeDanceInteraction(env, press(danceCustomId("ed1", "other"), member(LEADER), form({ name: "Lamp", deadline: ["2099-01-09"], dates: "Jan 10 2099 to Feb 22 2099", cast: "8" }) as never), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("**test-Genie** was called that before");
    expect((await getDance(env, "other"))!.name).toBe("test-Kiss");

    // Everything else still can.
    env.store.delete(`dance-edited:${id}`);
    await routeDanceInteraction(env, press(danceCustomId("ed1", id), member(LEADER), form({ name: "Genie", deadline: ["2099-01-09"], dates: "Jan 10 2099 to Feb 22 2099", cast: "9" }) as never), ctx);
    await settle();
    expect((await getDance(env, id))!.castSize).toBe(9);
    const bad = await body((await routeDanceInteraction(env, press(danceCustomId("ed1", id), member(LEADER), form({ name: "Genie", deadline: ["2099-01-09"], dates: "soon", cast: "9" }) as never), ctx))!);
    expect(bad.data?.content).toContain("Nothing was changed.");
  });

  it("Extras: artist, when2dance and the dump post; when2dance switched off drops it from Sign up", async () => {
    const { env, id, ctx, settle } = await posted();
    const modal = (await body((await routeDanceInteraction(env, press(danceCustomId("edextras", id), member(DIRECTOR)), ctx))!)) as { data: unknown };
    const text = JSON.stringify(modal.data);
    expect(text).toContain("Edit dance: extras");
    expect(text).toContain("Co-leaders");
    expect(text).toContain("Supporting leader");
    expect(text).toContain("the panel lists who reacted but hasn't signed up");
    env.store.set(`dance-dumpreact:${id}`, JSON.stringify(["301"]));
    await routeDanceInteraction(env, press(danceCustomId("ed2", id), member(DIRECTOR), form({ artist: "SNSD", w2d: "no", dump: "" }) as never), ctx);
    await settle();
    const saved = (await getDance(env, id))!;
    expect(saved.artist).toBe("SNSD");
    expect(saved.noWhen2dance).toBe(true);
    expect(saved.dumpUrl).toBeUndefined();
    expect(env.store.has(`dance-dumpreact:${id}`)).toBe(false);
    expect(rest.originals.at(-1)!.content).toContain("**when2dance:** yes → no");
    const view = await body((await routeDanceInteraction(env, press(danceCustomId("signup", id), member("200")), ctx))!);
    expect(view.data?.content).not.toContain("when2dance");
  });

  it("a deadline moved later reopens a closed post, and tags nobody again", async () => {
    const { env, id, ctx, settle } = await posted();
    env.store.set(`dance-jobs:${id}`, JSON.stringify({ remindedAt: "x", deadlineTaggedAt: "y", postClosedAt: "z" }));
    await routeDanceInteraction(env, press(danceCustomId("ed1", id), member(LEADER), form({ name: "Genie", deadline: ["2099-01-11"], dates: "Jan 10 2099 to Feb 22 2099", cast: "8" }) as never), ctx);
    await settle();
    const marks = JSON.parse(env.store.get(`dance-jobs:${id}`) ?? "{}");
    expect(marks).toEqual({ remindedAt: "x", deadlineTaggedAt: "y" });
    const saved = (await getDance(env, id))!;
    expect(rest.edits.get(`${saved.signupPost!.channelId}/${saved.signupPost!.messageId}`)!.content).toContain("Sign-ups are open until");
  });

  it("the panel lists who signed up without reacting on the dump post, leaving the leaders out", async () => {
    const { interestedLines } = await import("../src/dances/lineup");
    expect(interestedLines(["5", "6"], ["6", "7", "100"], false, ["100"])).toEqual([
      "🔥 **Reacted on the dump post, not signed up yet (1)**",
      "<@5>",
      "🤍 **Signed up, didn't react on the dump post (1)**",
      "<@7>",
    ]);
  });

  it("Extras saves for a dance started without a number of paying dancers; a rename to another dance's name is refused", async () => {
    const { env, id, ctx, settle } = await posted();
    const d = (await getDance(env, id))!;
    delete d.castSize;
    env.store.set(`dance:${id}`, JSON.stringify(d));
    await routeDanceInteraction(env, press(danceCustomId("ed2", id), member(LEADER), form({ artist: "SNSD", w2d: "yes", dump: "" }) as never), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("✅ Saved.");
    expect((await getDance(env, id))!.castSize).toBeUndefined();

    env.store.set("dance:other", JSON.stringify({ ...d, id: "other", name: "test-Lamp" }));
    env.store.delete(`dance-edited:${id}`);
    await routeDanceInteraction(env, press(danceCustomId("ed1", id), member(LEADER), form({ name: "lamp", deadline: ["2099-01-09"], dates: "Jan 10 2099 to Feb 22 2099", cast: "8" }) as never), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("Another dance is already called **test-Lamp**");
  });

  it("a rename tells the leaders to update the booking sheet's Dance column", async () => {
    const { env, id, ctx, settle } = await posted();
    rest.posts.length = 0;
    await routeDanceInteraction(env, press(danceCustomId("ed1", id), member(LEADER), form({ name: "Lamp", deadline: ["2099-01-09"], dates: "Jan 10 2099 to Feb 22 2099", cast: "8" }) as never), ctx);
    await settle();
    const dance = (await getDance(env, id))!;
    expect(rest.posts.find((p) => p.channel === dance.threadId)!.payload.content).toContain("change their Dance column to **test-Lamp**");
    expect(rest.renamed).toEqual(expect.arrayContaining([`${dance.threadId}:test-Lamp · leader thread`, `${dance.signupPost!.threadId}:test-Lamp sign-ups`]));
  });

  it("/dance edit does the same, typed: lists the leader's dances, keeps what's left out, takes off with none", async () => {
    const { env, id, ctx, settle } = await posted();
    const auto = (await (
      await handleDanceAutocomplete(
        { id: "i", type: 4, token: "t", application_id: "a", member: member(LEADER), data: { name: "dance", options: [{ name: "edit", type: 1, options: [{ name: "dance", type: 3, value: "gen", focused: true }] }] } } as never,
        env,
      )
    ).json()) as { data: { choices: { name: string; value: string }[] } };
    expect(auto.data.choices).toEqual([{ name: "test-Genie", value: id }]);
    const stranger = (await (
      await handleDanceAutocomplete(
        { id: "i", type: 4, token: "t", application_id: "a", member: member("200"), data: { name: "dance", options: [{ name: "edit", type: 1, options: [{ name: "dance", type: 3, value: "", focused: true }] }] } } as never,
        env,
      )
    ).json()) as { data: { choices: unknown[] } };
    expect(stranger.data.choices).toEqual([]);

    await handleDanceCommand(env, command("edit", [{ name: "dance", type: 3, value: id }, { name: "deposit", type: 4, value: 30 }, { name: "ends", type: 3, value: "2099-03-01" }, { name: "dump_link", type: 3, value: "none" }]), ctx);
    await settle();
    const saved = (await getDance(env, id))!;
    expect([saved.deposit, saved.endsOn, saved.startsOn, saved.name, saved.castSize, saved.dumpUrl]).toEqual([30, "2099-03-01", "2099-01-10", "test-Genie", 8, undefined]);
    expect(rest.originals.at(-1)!.content).toContain("✅ Saved.");
    expect(rest.originals.at(-1)!.content).toContain("**Deposit:** $25 → $30 per dancer");

    // Someone who doesn't lead it can't.
    const no = await body(await handleDanceCommand(env, command("edit", [{ name: "dance", type: 3, value: id }, { name: "deposit", type: 4, value: 10 }], member("200")), ctx));
    expect(no.data?.content).toContain("Couldn't find that dance");
  });

  it("shows on a Diamonds set's panel only while it's switched on", () => {
    const set = { id: "s", name: "S", diamonds: { openTo: "anyone" }, deposit: 10, castSize: 4, leaderId: "1", coLeaderIds: [], stage: "signups", startsOn: "2099-01-10", endsOn: "2099-02-01", deadline: "2099-01-09" } as never;
    const on = panelPayload(set, [], new Date("2099-01-01"), undefined, { depositEdit: true });
    expect(JSON.stringify(on.components)).toContain("dance|edit|s");
    expect(on.content).toContain("**Edit dance**: the set's name, dates, deposit, who can sign up, co-leaders or when2dance.");
    expect(JSON.stringify(panelPayload(set, [], new Date("2099-01-01"), undefined, {}).components)).not.toContain("dance|edit|");
  });

  it("co-leaders and the supporting leader: new ones join the thread (a co-leader is signed up), ones taken off leave it", async () => {
    const { env, id, ctx, settle } = await posted();
    env.store.set("config:features.dance_lineup", "true");
    env.store.set("config:features.dance_signup_lineup", "true");
    env.store.set("config:dances.signup_lineup_since", "2000-01-01T00:00:00.000Z");
    const dance = (await getDance(env, id))!;
    rest.posts.length = 0;
    rest.threadMembers.length = 0;
    // The leader is left out of their own co-leaders.
    await routeDanceInteraction(env, press(danceCustomId("ed2", id), member(LEADER), form({ artist: "", coleads: ["150", LEADER], support: ["151"], w2d: "yes", dump: "" }) as never), ctx);
    await settle();
    let saved = (await getDance(env, id))!;
    expect([saved.coLeaderIds, saved.supportingLeaderId]).toEqual([["150"], "151"]);
    expect(rest.threadMembers.sort()).toEqual(["150", "151"]);
    expect(await getSignup(env, id, "150")).toBeTruthy();
    expect(await getSignup(env, id, "151")).toBeNull();
    const notes = rest.posts.filter((p) => p.channel === dance.threadId).map((p) => p.payload.content ?? "");
    expect(notes.some((n) => n.includes("<@150>: you're leading **test-Genie**, so you're signed up"))).toBe(true);
    const note = notes.find((n) => n.includes("changed **test-Genie**"))!;
    expect(note).toContain("**Co-leaders:** none → <@150>");
    expect(note).toContain("**Supporting leader:** none → <@151>");
    expect(note).toContain("👋 <@151>: you're now leading");
    expect(note).not.toContain("👋 <@150>");

    // Taken off again with /dance edit: they leave the thread; a director stays in it.
    env.store.delete(`dance-edited:${id}`);
    await handleDanceCommand(env, command("edit", [{ name: "dance", type: 3, value: id }, { name: "co_leader", type: 6, value: DIRECTOR }, { name: "no_supporting_leader", type: 5, value: true }]), ctx);
    await settle();
    saved = (await getDance(env, id))!;
    expect([saved.coLeaderIds, saved.supportingLeaderId]).toEqual([[DIRECTOR], undefined]);
    expect(rest.removedMembers.sort()).toEqual(["150", "151"]);
    expect(rest.posts.at(-1)!.payload.content).toContain("are no longer leading. Anyone who signed up stays signed up");
    // The leader can't be their own supporting leader.
    env.store.delete(`dance-edited:${id}`);
    const self = await body(await handleDanceCommand(env, command("edit", [{ name: "dance", type: 3, value: id }, { name: "supporting_leader", type: 6, value: LEADER }]), ctx));
    expect(self.data?.content).toContain("can't also be its supporting leader");
    env.store.delete(`dance-edited:${id}`);
    await handleDanceCommand(env, command("edit", [{ name: "dance", type: 3, value: id }, { name: "no_co_leaders", type: 5, value: true }]), ctx);
    await settle();
    expect((await getDance(env, id))!.coLeaderIds).toEqual([]);
    expect(rest.removedMembers).not.toContain(DIRECTOR);

    // A trial leader's dance keeps a supporting leader.
    env.store.delete(`dance-edited:${id}`);
    env.store.set(`dance:${id}`, JSON.stringify({ ...(await getDance(env, id))!, trial: true, supportingLeaderId: "151" }));
    await handleDanceCommand(env, command("edit", [{ name: "dance", type: 3, value: id }, { name: "no_supporting_leader", type: 5, value: true }]), ctx);
    await settle();
    expect(rest.originals.at(-1)!.content).toContain("needs a supporting leader");
    expect((await getDance(env, id))!.supportingLeaderId).toBe("151");
    // Options a dance doesn't have are refused.
    const res = await body(await handleDanceCommand(env, command("edit", [{ name: "dance", type: 3, value: id }, { name: "open_to", type: 3, value: "anyone" }]), ctx));
    expect(res.data?.content).toContain("only for Diamonds sets");
  });

  it("an amount the bot doesn't allow is refused", async () => {
    const { env, id, ctx } = await posted();
    const res = await body((await routeDanceInteraction(env, press(danceCustomId("depsave", id), member(LEADER), { values: ["99"] }), ctx))!);
    expect(res.data?.content).toContain("Couldn't read that amount");
    expect((await getDance(env, id))!.deposit).toBe(25);
  });
});
