/**
 * `/coach` — and `/audition reopen`, its retired name — answer coaches only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const rest = vi.hoisted(() => ({
  resolveChannelId: vi.fn(async (_env: unknown, _guild: string, name: string) => `id-${name}`),
  editOriginalResponse: vi.fn(async () => {}),
}));
vi.mock("../src/discord/rest", () => rest);

const flow = vi.hoisted(() => ({
  currentAudition: vi.fn(async (_env: unknown, id: string) =>
    id === "300000000000000003" ? { auditionId: "abc" } : null,
  ),
  reopenAudition: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../src/trainees/auditionFlow", () => flow);

import { handleCoachCommand } from "../src/trainees/coachHandlers";
import type { Env } from "../src/env";
import type { Interaction } from "../src/discord/types";

const COACH_ROLE = "555";
const TRAINEE = "300000000000000003";

function envWith(auditionsOn = true): Env {
  const store = new Map<string, string>([
    ["config:role.coach", COACH_ROLE],
    ["config:director_ids", "900000000000000001"],
    ...(auditionsOn ? ([["config:features.auditions", "true"]] as [string, string][]) : []),
  ]);
  return {
    KV: { get: async (k: string) => store.get(k) ?? null },
    GUILD_DANCE_ID: "g",
    CH_TRAINEE_BOT: "trainee-bot",
    CH_COACHES_CONFIRMATION: "coaches-bot-confirmation",
  } as unknown as Env;
}

function reopen(roles: string[], channel: string, name = "coach"): Interaction {
  return {
    application_id: "app",
    token: "tok",
    channel_id: `id-${channel}`,
    member: { roles, user: { id: "200000000000000002" } },
    data: { name, options: [{ name: "reopen", options: [{ name: "trainee", value: TRAINEE }] }] },
  } as unknown as Interaction;
}

/** Runs the command and waits for any deferred work, returning what was said. */
async function run(env: Env, interaction: Interaction): Promise<string> {
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => pending.push(p) } as unknown as ExecutionContext;
  const res = await handleCoachCommand(env, interaction, ctx);
  await Promise.all(pending);
  const body = (await res.json()) as { data?: { content?: string } };
  if (body.data?.content) return body.data.content;
  const edited = rest.editOriginalResponse.mock.calls.at(-1) as unknown as [unknown, string, string, { content: string }];
  return edited[3].content;
}

beforeEach(() => {
  rest.editOriginalResponse.mockClear();
  flow.reopenAudition.mockClear();
});

describe("/coach reopen", () => {
  it("refuses a trainee, and reopens nothing", async () => {
    expect(await run(envWith(), reopen([], "trainee-bot"))).toMatch(/coaches and directors/);
    expect(flow.reopenAudition).not.toHaveBeenCalled();
  });

  it("reopens for a coach in #coaches-bot-confirmation", async () => {
    expect(await run(envWith(), reopen([COACH_ROLE], "coaches-bot-confirmation"))).toMatch(/Reopened/);
    expect(flow.reopenAudition).toHaveBeenCalledWith(expect.anything(), "abc");
  });

  it("still works in #trainee-bot, where /audition reopen had to be run", async () => {
    expect(await run(envWith(), reopen([COACH_ROLE], "trainee-bot", "audition"))).toMatch(/Reopened/);
  });

  it("points a coach in any other channel to theirs", async () => {
    expect(await run(envWith(), reopen([COACH_ROLE], "general"))).toMatch(/#coaches-bot-confirmation/);
    expect(flow.reopenAudition).not.toHaveBeenCalled();
  });

  it("stays shut while auditions are switched off", async () => {
    expect(await run(envWith(false), reopen([COACH_ROLE], "coaches-bot-confirmation"))).toMatch(/switched off/);
    expect(flow.reopenAudition).not.toHaveBeenCalled();
  });
});

describe("/coach setup", () => {
  function setup(userId: string, value?: boolean): Interaction {
    return {
      application_id: "app",
      token: "tok",
      channel_id: "anywhere",
      member: { roles: [COACH_ROLE], user: { id: userId } },
      data: {
        name: "coach",
        options: [{ name: "setup", options: value === undefined ? [] : [{ name: "forms_switched_on", value }] }],
      },
    } as unknown as Interaction;
  }

  it("is for directors only, coaches included", async () => {
    expect(await run(envWith(), setup("200000000000000002", true))).toMatch(/Only directors/);
  });

  it("switches the Clubs forms on and off, and shows how they're set", async () => {
    const env = envWith(false);
    const store = new Map<string, string>();
    const get = env.KV.get as unknown as (k: string) => Promise<string | null>;
    (env as unknown as { KV: unknown }).KV = {
      get: async (k: string) => store.get(k) ?? (await get(k)),
      put: async (k: string, v: string) => void store.set(k, v),
    };
    expect(await run(env, setup("900000000000000001"))).toMatch(/off/);
    expect(await run(env, setup("900000000000000001", true))).toMatch(/Saved[\s\S]*\*\*on\*\*/);
    expect(store.get("config:features.clubs_forms")).toBe("true");
    await run(env, setup("900000000000000001", false));
    expect(store.get("config:features.clubs_forms")).toBe("false");
  });
});
