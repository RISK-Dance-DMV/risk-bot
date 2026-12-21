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
      posts.push({ channel, payload });
      return { id: `m${++n}` };
    }),
    postMessageWithFileFrom: vi.fn(async (_e: unknown, channel: string, payload: { content?: string }, file: { url: string }) => {
      posts.push({ channel, payload });
      rest.files.push(file.url);
      return { id: `m${++n}` };
    }),
    editMessage: vi.fn(async (_e: unknown, channel: string, id: string, payload: { content?: string }) => {
      edits.set(`${channel}/${id}`, payload);
    }),
    createPrivateThread: vi.fn(async () => "leader-thread"),
    createThreadOnMessage: vi.fn(async () => "signup-thread"),
    addThreadMember: vi.fn(async (_e: unknown, _t: string, id: string) => void rest.threadMembers.push(id)),
    pinMessage: vi.fn(async (_e: unknown, _c: string, id: string) => void rest.pins.push(id)),
    reactors: vi.fn(async (_e: unknown, _c: string, _m: string, emoji: string) => (emoji === "🔥" ? ["301", "302"] : ["302", "303"])),
    listGuildChannels: vi.fn(async (_e: unknown, guild: string) => guild === "community" ? [{ id: "9", name: "💰member-deposits", type: 0 }] : [
      { id: "1", name: "🤖dance-leader-bot", type: 0 },
      { id: "3", name: "test・dance・coordination", type: 0 },
      { id: "4", name: "✅ Confirming・Dances", type: 4 },
    ]),
    editOriginalResponse: vi.fn(async (_e: unknown, _a: string, _t: string, payload: { content?: string }) => {
      rest.originals.push(payload);
    }),
  };
});
vi.mock("../src/discord/rest", () => rest);

import { handleDanceAutocomplete, handleDanceCommand, routeDanceInteraction } from "../src/dances/danceHandlers";
import { danceCustomId, ZELLE_UPLOAD_ID } from "../src/dances/dance";
import { getDance, listSignups } from "../src/dances/danceFlow";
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
  expect(preview.data?.content).toContain("before anything is posted");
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
  rest.pins.length = 0;
  rest.files.length = 0;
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
    expect(report).toContain("⚠️ Categories not found: Confirmed Dances");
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
      handleDanceAutocomplete({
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
      "$15 each · $90 total for 6 dancers · about 1 practice",
    );
  });
});

describe("/dance new", () => {
  it("refuses while switched off, outside the channel, and for non-leaders", async () => {
    const env = makeEnv();
    await setUp(env);
    const { ctx } = makeCtx();
    expect((await body(await handleDanceCommand(env, command("new", NEW, member("5")), ctx))).data?.content).toContain("Dance Leaders");
    expect((await body(await handleDanceCommand(env, command("new", NEW, member(LEADER, [ROLE_LEADER]), "elsewhere"), ctx))).data?.content).toContain("Use this in");
    env.store.set("config:features.dances", "false");
    expect((await body(await handleDanceCommand(env, command("new", NEW), ctx))).data?.content).toContain("switched off");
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
    expect(rest.threadMembers.sort()).toEqual([LEADER, AD].sort());
    expect(rest.pins).toEqual([dance.panel!.messageId]);
    const signup = rest.posts.find((p) => p.channel === "test-dance-coordination")!;
    expect(signup.payload.content).toContain("test-Genie** sign-ups are open");
    // A test dance lists who reacted without pinging them.
    const tag = rest.posts.find((p) => p.channel === "signup-thread")!;
    expect(tag.payload.content).toContain("<@301> <@302> <@303>");
    expect((tag.payload as { allowed_mentions?: unknown }).allowed_mentions).toEqual({ parse: [] });
    expect(rest.originals.at(-1)!.content).toContain("Posted **test-Genie**");
  });

  it("uses_when2dance: no is saved on the dance and leaves when2dance out of the post; left out, it's used", async () => {
    const env = makeEnv();
    await setUp(env);
    const off = (await getDance(env, await startDance(env, [...NEW, { name: "uses_when2dance", type: 5, value: false }])))!;
    expect(off.noWhen2dance).toBe(true);
    const offPost = rest.posts.find((p) => p.channel === "test-dance-coordination")!;
    expect(offPost.payload.content).not.toContain("when2dance");
    expect(offPost.payload.content).toContain("1. Pay the $25 deposit");

    rest.posts.length = 0;
    const on = (await getDance(env, await startDance(env)))!;
    expect(on.noWhen2dance).toBeUndefined();
    expect(rest.posts.find((p) => p.channel === "test-dance-coordination")!.payload.content).toContain("1. Fill out");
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
    expect(panel.content).toContain("**Done (1)**\n<@200>");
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
