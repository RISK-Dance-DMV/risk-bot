/**
 * Clubs auditions as buttons and forms (flag clubs_forms): a trainee proposes,
 * submits and asks for time without typing a command, and the messages they
 * get carry the buttons only while the flag is on.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const discord = vi.hoisted(() => {
  let n = 0;
  return {
    dms: [] as { to: string; content: string; components?: unknown[] }[],
    posts: [] as { channel: string; content: string; components?: unknown[] }[],
    originals: [] as { content?: string }[],
    sendDirectMessage: async (_e: unknown, to: string, payload: { content?: string; components?: unknown[] }) => {
      discord.dms.push({ to, content: payload.content ?? "", components: payload.components });
      return true;
    },
    postToChannelByName: async (_e: unknown, _g: string, channel: string, payload: { content?: string; components?: unknown[] }) => {
      discord.posts.push({ channel, content: payload.content ?? "", components: payload.components });
      return { id: `msg${++n}`, channelId: "chan" };
    },
    postMessage: async () => ({ id: `msg${++n}` }),
    editMessage: async () => {},
    archiveThread: async () => {},
    createThreadOnMessage: async () => `thread${++n}`,
    addRole: async () => {},
    removeRole: async () => {},
    memberRoles: async () => [],
    resolveChannelId: async (_e: unknown, _g: string, name: string) => `ch-${name}`,
    editOriginalResponse: async (_e: unknown, _a: string, _t: string, payload: { content?: string }) => void discord.originals.push(payload),
  };
});
vi.mock("../src/discord/rest", () => discord);

import { routeClubsForm } from "../src/trainees/clubsForms";
import { handleClubsCommand } from "../src/trainees/auditionHandlers";
import { clubsFormId } from "../src/trainees/clubsButtons";
import { currentAudition, decideProposal } from "../src/trainees/auditionFlow";
import { auditionsOpenCard, videoReminderCard } from "../src/cycles/cycleFlow";
import type { Env } from "../src/env";
import type { Interaction } from "../src/discord/types";

const COACH = "900000000000000001";
const TRAINEE = "100000000000000001";

function makeEnv(forms = true) {
  const store = new Map<string, string>([
    ["config:director_ids", COACH],
    ["config:features.auditions", "true"],
    ...(forms ? [["config:features.clubs_forms", "true"] as [string, string]] : []),
  ]);
  return {
    store,
    KV: {
      get: async (k: string, t?: string) => {
        const raw = store.get(k);
        if (raw === undefined) return null;
        return t === "json" ? JSON.parse(raw) : raw;
      },
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
      list: async ({ prefix }: { prefix: string }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
    },
    GUILD_DANCE_ID: "g-dance",
    GUILD_COMMUNITY_ID: "g-community",
    CH_TRAINEE_BOT: "trainee-bot",
    CH_COACHES_CONFIRMATION: "coaches-bot-confirmation",
    CH_DIRECTORS_CONFIRMATION: "directors-bot-confirmation",
    CH_AUDITION_REVIEW: "audition-review",
  } as unknown as Env & { store: Map<string, string> };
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

/** A press in a DM: no member, just the user. */
const press = (action: Parameters<typeof clubsFormId>[0]): Interaction =>
  ({ id: "i", type: 3, token: "t", application_id: "a", user: { id: TRAINEE, username: "trainee" }, data: { custom_id: clubsFormId(action) } }) as Interaction;

const submit = (action: Parameters<typeof clubsFormId>[0], answers: Record<string, string>): Interaction =>
  ({
    id: "i",
    type: 5,
    token: "t",
    application_id: "a",
    user: { id: TRAINEE, username: "trainee" },
    data: { custom_id: clubsFormId(action), components: Object.entries(answers).map(([id, value]) => ({ type: 18, component: { custom_id: id, value } })) },
  }) as unknown as Interaction;

async function body(res: Response) {
  return (await res.json()) as { type: number; data?: { content?: string; custom_id?: string; components?: unknown[] } };
}

beforeEach(() => {
  discord.dms.length = 0;
  discord.posts.length = 0;
  discord.originals.length = 0;
});

describe("Clubs audition forms", () => {
  it("propose, get approved with buttons, submit: no command typed", async () => {
    const env = makeEnv();
    const open = await body((await routeClubsForm(env, press("propose"), makeCtx().ctx))!);
    expect(open.type).toBe(9);

    const { ctx, settle } = makeCtx();
    const res = await body((await routeClubsForm(env, submit("propose-save", { subunit: "Hearts", song: "Genie, SNSD", link: "https://song.example", part: "" }), ctx))!);
    expect(res.type).toBe(5);
    await settle();
    expect(discord.originals.at(-1)?.content).toContain("Proposed");
    const audition = (await currentAudition(env, TRAINEE))!;
    expect(audition).toMatchObject({ targetSubunit: "Hearts", song: "Genie, SNSD", proposalStatus: "proposed" });

    await decideProposal(env, audition.auditionId, COACH, "approve");
    const dm = discord.dms.at(-1)!;
    expect(dm.content).toContain("Submit my video");
    expect(dm.content).not.toContain("/clubs");
    expect(JSON.stringify(dm.components)).toContain("clubsf|submit");
    expect(JSON.stringify(dm.components)).toContain("clubsf|extend");

    const s = makeCtx();
    await routeClubsForm(env, submit("submit-save", { video: "https://video.example" }), s.ctx);
    await s.settle();
    expect(discord.originals.at(-1)?.content).toContain("Submitted");
  });

  it("on the public post only trainees can propose; Submit with nothing open is refused before the form", async () => {
    const env = makeEnv();
    env.store.set("config:role.clubs", "333");
    const inGuild = (roles: string[]) => ({ ...press("propose"), user: undefined, member: { user: { id: TRAINEE, username: "t" }, roles } }) as unknown as Interaction;
    const notTrainee = await body((await routeClubsForm(env, inGuild([]), makeCtx().ctx))!);
    expect(notTrainee.data?.content).toContain("Only trainees");
    expect((await body((await routeClubsForm(env, inGuild(["333"]), makeCtx().ctx))!)).type).toBe(9);
    const nothing = await body((await routeClubsForm(env, press("submit"), makeCtx().ctx))!);
    expect(nothing.data?.content).toContain("Propose one first");
  });

  it("/clubs propose refuses someone without the Club role, the same as the button", async () => {
    const env = makeEnv(false);
    env.store.set("config:role.clubs", "333");
    const command = (roles: string[]) => ({
      application_id: "app", token: "tok", channel_id: "ch-trainee-bot",
      member: { user: { id: TRAINEE, username: "t" }, roles },
      data: { name: "clubs", options: [{ name: "propose", options: [
        { name: "subunit", value: "Hearts" }, { name: "song", value: "Song" }, { name: "link", value: "https://example.com" },
      ] }] },
    }) as unknown as Interaction;
    const { ctx, settle } = makeCtx();
    await handleClubsCommand(env as unknown as Env, command([]), ctx);
    await settle();
    expect(discord.originals.at(-1)?.content).toContain("Only trainees");
    expect(await currentAudition(env as unknown as Env, TRAINEE)).toBeNull();
  });

  it("a request for time needs a number of days from 1 to 30", async () => {
    const env = makeEnv();
    const bad = await body((await routeClubsForm(env, submit("extend-save", { days: "lots", reason: "Sick" }), makeCtx().ctx))!);
    expect(bad.data?.content).toContain("from 1 to 30");
    const tooMany = await body((await routeClubsForm(env, submit("extend-save", { days: "45", reason: "Sick" }), makeCtx().ctx))!);
    expect(tooMany.data?.content).toContain("from 1 to 30");
  });

  it("a mistake is told in words, not as a failure", async () => {
    const env = makeEnv();
    const { ctx, settle } = makeCtx();
    await routeClubsForm(env, submit("submit-save", { video: "https://video.example" }), ctx);
    await settle();
    expect(discord.originals.at(-1)?.content).toBe("❌ You don't have an audition open. Propose one first.");
  });

  it("while switched off, buttons say so and messages keep the command wording", async () => {
    const env = makeEnv(false);
    const off = await body((await routeClubsForm(env, press("propose"), makeCtx().ctx))!);
    expect(off.data?.content).toContain("switched off");

    const { ctx, settle } = makeCtx();
    env.store.set("config:features.clubs_forms", "true");
    await routeClubsForm(env, submit("propose-save", { subunit: "Spades", song: "S", link: "https://s.example" }), ctx);
    await settle();
    env.store.set("config:features.clubs_forms", "false");
    await decideProposal(env, (await currentAudition(env, TRAINEE))!.auditionId, COACH, "approve");
    expect(discord.dms.at(-1)!.content).toContain("/clubs submit");
    expect(discord.dms.at(-1)!.components).toBeUndefined();
  });

  it("the announcement and the reminder carry the buttons only when asked", () => {
    const cycle = { name: "Winter 2027" } as never;
    const window = { opensOn: "2027-01-01", closesOn: "2027-01-20" };
    const on = auditionsOpenCard(cycle, window, "trainee-bot", true);
    expect(on.content).toContain("Propose my audition");
    expect(JSON.stringify(on.components)).toContain("clubsf|propose");
    expect(auditionsOpenCard(cycle, window, "trainee-bot").components).toBeUndefined();
    const session = { date: "2027-01-09", start: "10:00", end: "12:00" } as never;
    expect(JSON.stringify(videoReminderCard(session, true).components)).toContain("clubsf|submit");
    expect(videoReminderCard(session).content).toContain("/clubs submit");
  });
});
