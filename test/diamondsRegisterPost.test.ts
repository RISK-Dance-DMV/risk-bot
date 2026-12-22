/**
 * The Diamonds pinned post (flag diamonds_register_post): Register opens a
 * form, the form registers exactly as `/diamonds register` does, and Where am
 * I in the process? answers as `/diamonds status` does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const discord = vi.hoisted(() => {
  let n = 0;
  return {
    posts: [] as { channel: string; content?: string; components?: unknown[] }[],
    pinned: [] as string[],
    originals: [] as { content?: string; components?: unknown[] }[],
    dms: [] as string[],
    sendDirectMessage: async (_e: unknown, to: string) => {
      discord.dms.push(to);
      return true;
    },
    postToChannelByName: async () => ({ id: `msg${++n}`, channelId: "chan" }),
    postMessage: async (_e: unknown, channel: string, payload: { content?: string; components?: unknown[] }) => {
      discord.posts.push({ channel, ...payload });
      return { id: `msg${++n}` };
    },
    pinMessage: async (_e: unknown, _c: string, id: string) => void discord.pinned.push(id),
    listPins: async () => [],
    getMessage: async () => ({ id: "x" }),
    deleteMessage: async () => {},
    editMessage: async () => {},
    createThreadOnMessage: async () => `thread${++n}`,
    alertDirectors: async () => {},
    addRole: async () => {},
    removeRole: async () => {},
    memberRoles: async () => [],
    authorsSince: async () => new Set<string>(),
    resolveChannelId: async (_e: unknown, _g: string, name: string) => `ch-${name}`,
    editOriginalResponse: async (_e: unknown, _a: string, _t: string, payload: { content?: string }) => void discord.originals.push(payload),
    followUp: async () => {},
    DiscordError: class DiscordError extends Error {
      constructor(readonly status: number, readonly body: string) {
        super(`Discord ${status}: ${body}`);
      }
    },
  };
});
vi.mock("../src/discord/rest", () => discord);
vi.mock("../src/diamonds/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/diamonds/config")>()),
  getDiamondsTimeline: async () => ({ opensAt: "2026-01-01T05:00:00.000Z" }),
}));

import { routeRegisterInteraction, switchRegisterPost } from "../src/diamonds/registerPostFlow";
import { registerCustomId, registerModal, REGISTER_PIN_KEY } from "../src/diamonds/registerPost";
import { getRecord } from "../src/diamonds/flow";
import { handleDiamondsCommand } from "../src/diamonds/handlers";
import { keepPinnedPosts } from "../src/pinnedPosts";
import type { Env } from "../src/env";
import type { Interaction } from "../src/discord/types";

const DANCER = "100000000000000001";
const DIAMOND_ROLE = "777";

function makeEnv(postOn = true) {
  const store = new Map<string, string>([
    ["config:features.diamonds", "true"],
    ["config:role.diamonds", DIAMOND_ROLE],
    ...(postOn ? [["config:features.diamonds_register_post", "true"] as [string, string]] : []),
  ]);
  const env = {
    store,
    KV: {
      get: async (k: string, t?: string | { type?: string }) => {
        const raw = store.get(k);
        if (raw === undefined) return null;
        const type = typeof t === "string" ? t : t?.type;
        return type === "json" ? JSON.parse(raw) : raw;
      },
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
      list: async () => ({ keys: [], list_complete: true }),
    },
    GUILD_DANCE_ID: "g",
    CH_DIAMONDS_BOT: "diamonds-bot",
  };
  return env as typeof env & Env;
}

function makeCtx() {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext,
    settle: async () => {
      while (pending.length) await pending.shift();
    },
  };
}

function press(action: "go" | "where", roles: string[] = []): Interaction {
  return {
    type: 3,
    application_id: "app",
    token: "tok",
    guild_id: "g",
    member: { user: { id: DANCER, username: "ada" }, roles },
    data: { custom_id: registerCustomId(action) },
  } as unknown as Interaction;
}

function form(fields: Record<string, string>, roles: string[] = []): Interaction {
  return {
    type: 5,
    application_id: "app",
    token: "tok",
    guild_id: "g",
    member: { user: { id: DANCER, username: "ada" }, roles },
    data: {
      custom_id: registerCustomId("save"),
      components: Object.entries(fields).map(([id, value]) => ({ type: 18, component: { type: id === "how" ? 21 : 4, custom_id: id, value } })),
    },
  } as unknown as Interaction;
}

async function body(res: Response) {
  return (await res.json()) as { type: number; data?: { content?: string; components?: { component?: { custom_id: string } }[] } };
}

beforeEach(() => {
  discord.posts.length = 0;
  discord.pinned.length = 0;
  discord.originals.length = 0;
});

describe("Diamonds Register pinned post", () => {
  it("is ignored for other buttons", () => {
    const env = makeEnv();
    expect(routeRegisterInteraction(env, { data: { custom_id: "dstart|go|-" } } as unknown as Interaction, makeCtx().ctx)).toBeNull();
  });

  it("switching on posts and pins it once, with both buttons; switching off takes it down", async () => {
    const env = makeEnv(false);
    const line = await switchRegisterPost(env, true);
    expect(line).toContain("pinned in");
    expect(env.store.get("config:features.diamonds_register_post")).toBe("true");
    expect(discord.posts).toHaveLength(1);
    expect(discord.posts[0]!.content).toContain("always open");
    expect(JSON.stringify(discord.posts[0]!.components)).toContain("Where am I in the process?");
    expect(discord.pinned).toHaveLength(1);
    await switchRegisterPost(env, true);
    expect(discord.posts).toHaveLength(1);
    expect(await switchRegisterPost(env, false)).toContain("off");
    expect(env.store.get(`pinned:${REGISTER_PIN_KEY}`)).toBeUndefined();
  });

  it("a newcomer's form asks for the cover; a returning Diamond's doesn't", async () => {
    const env = makeEnv();
    const fresh = await body((await routeRegisterInteraction(env, press("go"), makeCtx().ctx))!);
    expect(fresh.type).toBe(9);
    expect(fresh.data!.components!.map((c) => c.component!.custom_id)).toEqual(["cover", "how"]);
    const back = await body((await routeRegisterInteraction(env, press("go", [DIAMOND_ROLE]), makeCtx().ctx))!);
    expect(back.data!.components!.map((c) => c.component!.custom_id)).toEqual(["how"]);
  });

  it("the form registers, with the cover and the practice choice, and answers privately", async () => {
    const env = makeEnv();
    const { ctx, settle } = makeCtx();
    const res = await body((await routeRegisterInteraction(env, form({ cover: "https://cover.example/ada", how: "practice" }), ctx))!);
    expect(res.type).toBe(5);
    expect(res.data).toMatchObject({ flags: 64 });
    await settle();
    const record = await getRecord(env, DANCER);
    expect(record?.cohort).toBe("new");
    expect(JSON.stringify(record)).toContain("https://cover.example/ada");
    expect(discord.originals.at(-1)?.content).toBeTruthy();
  });

  it("Where am I in the process? sends someone new to Register, and shows a registered dancer their round", async () => {
    const env = makeEnv();
    let run = makeCtx();
    await routeRegisterInteraction(env, press("where"), run.ctx);
    await run.settle();
    expect(discord.originals.at(-1)?.content).toContain("Press **Register**");

    run = makeCtx();
    await routeRegisterInteraction(env, form({ cover: "https://cover.example/ada", how: "real" }), run.ctx);
    await run.settle();
    run = makeCtx();
    await routeRegisterInteraction(env, press("where"), run.ctx);
    await run.settle();
    expect(discord.originals.at(-1)?.content).not.toContain("Press **Register**");
    expect(discord.originals.at(-1)?.content).toMatch(/Round 0/);
  });

  it("says so when switched off, and opens nothing", async () => {
    const env = makeEnv(false);
    const res = await body((await routeRegisterInteraction(env, press("go"), makeCtx().ctx))!);
    expect(res.type).toBe(4);
    expect(res.data?.content).toContain("switched off");
  });

  it("the form stays within Discord's limits", () => {
    for (const cohort of ["new", "returning"] as const) {
      const modal = registerModal(cohort) as { data: { title: string; components: { label: string; description?: string }[] } };
      expect(modal.data.title.length).toBeLessThanOrEqual(45);
      for (const c of modal.data.components) {
        expect(c.label.length).toBeLessThanOrEqual(45);
        expect((c.description ?? "").length).toBeLessThanOrEqual(100);
      }
    }
  });

  it("/director diamonds config register_buttons_switched_on switches it, directors only", async () => {
    const env = makeEnv(false);
    env.store.set("config:director_ids", "900000000000000009");
    const config = (userId: string, on: boolean) =>
      ({
        type: 2,
        application_id: "app",
        token: "tok",
        guild_id: "g",
        channel_id: "ch-diamonds-bot",
        member: { user: { id: userId, username: "d" }, roles: [] },
        data: { name: "diamonds", options: [{ name: "config", options: [{ name: "register_buttons_switched_on", value: on }] }] },
      }) as unknown as Interaction;
    let run = makeCtx();
    await handleDiamondsCommand(env, config(DANCER, true), run.ctx);
    await run.settle();
    expect(env.store.get("config:features.diamonds_register_post")).toBeUndefined();

    run = makeCtx();
    await handleDiamondsCommand(env, config("900000000000000009", true), run.ctx);
    await run.settle();
    expect(env.store.get("config:features.diamonds_register_post")).toBe("true");
    expect(discord.posts).toHaveLength(1);
    const reply = discord.originals.at(-1)!;
    expect(reply.content).toContain("Register buttons are on");
    expect(JSON.stringify(reply.components)).toContain("pin|edit|diamonds-register");
  });

  it("a returning Diamond registers with no cover, and someone already in gets the command's answer", async () => {
    const env = makeEnv();
    let run = makeCtx();
    await routeRegisterInteraction(env, form({ how: "real" }, [DIAMOND_ROLE]), run.ctx);
    await run.settle();
    expect((await getRecord(env, DANCER))?.cohort).toBe("returning");
    run = makeCtx();
    await routeRegisterInteraction(env, form({ how: "real" }, [DIAMOND_ROLE]), run.ctx);
    await run.settle();
    expect(discord.originals.at(-1)?.content).toBeTruthy();
  });

  it("something breaking shows a plain message, never the raw error", async () => {
    const env = makeEnv();
    (env.KV as unknown as { put: () => Promise<void> }).put = async () => {
      throw new Error("KV exploded");
    };
    const run = makeCtx();
    await routeRegisterInteraction(env, form({ cover: "https://cover.example/ada", how: "real" }), run.ctx);
    await run.settle();
    expect(discord.originals.at(-1)?.content).toContain("Something went wrong on our side");
    expect(discord.originals.at(-1)?.content).not.toContain("KV exploded");
  });

  it("the 15-minute timer puts the post back if someone deletes it", async () => {
    const env = makeEnv(false);
    await switchRegisterPost(env, true);
    expect(discord.posts).toHaveLength(1);
    const getMessage = discord.getMessage;
    discord.getMessage = async () => {
      throw new discord.DiscordError(404, "Unknown Message");
    };
    try {
      await keepPinnedPosts(env);
    } finally {
      discord.getMessage = getMessage;
    }
    expect(discord.posts).toHaveLength(2);
    expect(discord.posts[1]!.content).toContain("always open");
  });
});
