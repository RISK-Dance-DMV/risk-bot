/**
 * The activity clock, part 9a (watch only): the rules, and a morning run end
 * to end against a pretend Member Directory and dance server.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  linkRows,
  majorsListText,
  memberForCell,
  monthsBetween,
  parseSheetMonth,
  runClock,
  sheetMonth,
  stageFor,
  statusText,
  type DirectoryRow,
} from "../src/activity/clock";

const sheet = vi.hoisted(() => ({
  rows: [] as { row: number; name: string; subunit: string; status: string; lastDancer: string; lastMM: string; discord: string; when2dance?: string }[],
  writes: [] as { row: number; column: string; value: string }[],
  videos: [] as { id: string; title: string; publishedAt: string; description: string }[],
}));
const rest = vi.hoisted(() => ({
  members: [] as { user: { id: string; username: string }; nick?: string; roles: string[]; joined_at?: string }[],
  posts: [] as { channel: string; payload: { content?: string; components?: unknown[]; allowed_mentions?: unknown } }[],
  log: [] as string[],
  channels: [] as { id: string; name: string; type: number }[],
  hidden: [] as string[],
}));

vi.mock("../src/appsScript", () => ({
  readYouTube: vi.fn(async () => ({ videos: sheet.videos })),
  readDirectory: vi.fn(async () => ({ tab: "Form Responses 1", rows: sheet.rows.map((r) => ({ ...r })) })),
  writeDirectory: vi.fn(async (_e: unknown, _u: string, writes: { row: number; column: string; value: string; expect: string; name: string }[]) => {
    let wrote = 0;
    let skipped = 0;
    for (const w of writes) {
      const r = sheet.rows.find((x) => x.row === w.row)!;
      const key = w.column === "when2dance" ? "when2dance" : w.column === "Discord" ? "discord" : w.column === "Last Active as Dancer" ? "lastDancer" : w.column === "Current Activity Status" ? "status" : w.column === "What subunit have you been admitted into?" ? "subunit" : "lastMM";
      if (r[key] !== w.expect || r.name !== w.name) {
        skipped++;
        continue;
      }
      r[key] = w.value;
      sheet.writes.push(w);
      wrote++;
    }
    return { wrote, skipped };
  }),
}));
vi.mock("../src/discord/rest", () => ({
  listGuildMembers: vi.fn(async () => rest.members),
  addRole: vi.fn(async (_e: unknown, _g: string, user: string, role: string) => {
    rest.log.push(`add ${user} ${role}`);
    rest.members.find((m) => m.user.id === user)?.roles.push(role);
  }),
  removeRole: vi.fn(async (_e: unknown, _g: string, user: string, role: string) => {
    rest.log.push(`remove ${user} ${role}`);
    const m = rest.members.find((x) => x.user.id === user);
    if (m) m.roles = m.roles.filter((r) => r !== role);
  }),
  postToChannelByName: vi.fn(async (_e: unknown, _g: string, channel: string, payload: { content?: string; components?: unknown[] }) => {
    rest.log.push(`post ${channel}`);
    rest.posts.push({ channel, payload });
    return { id: `m${rest.posts.length}`, channelId: channel };
  }),
  editOriginalResponse: vi.fn(async () => {}),
  followUp: vi.fn(async () => {}),
  DiscordError: class extends Error {
    constructor(public status: number, body: string) {
      super(body);
    }
  },
  listGuildChannels: vi.fn(async () => rest.channels),
  kickMember: vi.fn(async (_e: unknown, _g: string, user: string) => {
    rest.log.push(`kick ${user}`);
    rest.members = rest.members.filter((x) => x.user.id !== user);
    return "kicked";
  }),
  getChannel: vi.fn(async (_e: unknown, id: string) => {
    if (rest.hidden.includes(id)) {
      const { DiscordError } = await import("../src/discord/rest");
      throw new DiscordError(403, "Missing Access");
    }
    return rest.channels.find((c) => c.id === id)!;
  }),
  postMessage: vi.fn(async (_e: unknown, channelId: string, payload: { content?: string; components?: unknown[] }) => {
    const channel = rest.channels.find((c) => c.id === channelId)?.name ?? channelId;
    rest.log.push(`post ${channel}`);
    rest.posts.push({ channel, payload });
    return { id: `m${rest.posts.length}` };
  }),
}));

import { findInactiveChannel, pauseFromHeadsUp } from "../src/activity/stepsFlow";
import { syncSubunit } from "../src/activity/subunitsFlow";
import { answerCrew, answerCrewName, forgetCrewName, linkFromSuggestion, linkMember, runClockMorning, getSnapshot } from "../src/activity/clockFlow";

const row = (n: number, name: string, extra: Partial<DirectoryRow> = {}): DirectoryRow => ({
  row: n,
  name,
  subunit: "Heart",
  status: "Active",
  lastDancer: "",
  lastMM: "",
  discord: "",
  ...extra,
});
const m = (id: string, username: string, nick?: string, roles: string[] = ["111"]) => ({ user: { id, username }, ...(nick ? { nick } : {}), roles });

describe("months", () => {
  it("reads the Directory's months and writes them back the same way", () => {
    expect(parseSheetMonth("Nov 2026")).toBe("2026-11");
    expect(parseSheetMonth("November 2026")).toBe("2026-11");
    expect(parseSheetMonth("11/1/2026")).toBe("2026-11");
    expect(parseSheetMonth("2026-11-05")).toBe("2026-11");
    expect(parseSheetMonth("??")).toBeNull();
    expect(parseSheetMonth("")).toBeNull();
    expect(sheetMonth("2026-11")).toBe("Nov 2026");
    expect(monthsBetween("2026-11", "2026-12")).toBe(1);
    expect(monthsBetween("2025-12", "2026-12")).toBe(12);
    expect(monthsBetween("2027-01", "2026-12")).toBe(0);
  });

  it("the steps of One process", () => {
    expect([4, 5, 6, 7, 8, 9, 12].map(stageFor)).toEqual(["active", "warning", "inactive", "inactive", "last-warning", "removal", "removal"]);
  });
});

describe("linking Directory rows to members", () => {
  const members = [m("1", "alina.y", "Alina"), m("2", "tay913", "Tay"), m("3", "ivyy", "Ivy"), m("4", "ivy.two", "Ivy Two")];

  it("believes a filled cell (ID, @username or name) and guesses blank ones only on an exact, unique match", () => {
    const rows = [row(2, "Alina"), row(3, "Tay", { discord: "@TAY913" }), row(4, "Ivy"), row(5, "Gabby"), row(6, "Someone", { discord: "@nobody" })];
    const links = linkRows(rows, members);
    expect(links.byUser.get("2")?.row).toBe(3);
    expect(links.byUser.get("1")?.row).toBe(2);
    // "Ivy" is exactly one member's nickname ("Ivy Two" isn't "Ivy").
    expect(links.byUser.get("3")?.row).toBe(4);
    expect(links.filled).toEqual([
      { row: 2, column: "Discord", value: "@alina.y", expect: "", name: "Alina" },
      { row: 4, column: "Discord", value: "@ivyy", expect: "", name: "Ivy" },
    ]);
    expect(links.unreadable.map((r) => r.row)).toEqual([6]);
  });

  it("never guesses a member already named on another row, or two rows with the same name", () => {
    const links = linkRows([row(2, "Alina"), row(3, "Alina 2", { discord: "@alina.y" }), row(4, "Tay"), row(5, "Tay")], members);
    expect(links.filled).toEqual([]);
    expect(links.byUser.get("1")?.row).toBe(3);
    expect(links.byUser.has("2")).toBe(false);
  });

  it("a starts-with guess, a part in brackets, or a nickname in the cell isn't enough; a member on two rows is flagged", () => {
    expect(linkRows([row(2, "Al")], members).filled).toEqual([]);
    expect(linkRows([row(2, "Gabriel (Tay)")], members).filled).toEqual([]);
    expect(memberForCell("Tay", members)).toBeNull();
    expect(linkRows([row(2, "A", { discord: "@tay913" }), row(3, "B", { discord: "@tay913" })], members).unreadable.map((r) => r.row)).toEqual([3]);
    expect(memberForCell("@Ivy.Two", members)).toBe("4");
    expect(memberForCell("<@999999999999999999>", members)).toBeNull();
  });
});

describe("the clock", () => {
  const members = [m("1", "alina.y", "Alina"), m("2", "tay913", "Tay"), m("3", "ivyy", "Ivy")];
  const base = (rows: DirectoryRow[], credits: Parameters<typeof runClock>[0]["credits"] = [], holding = new Map<string, string>()) =>
    runClock({ onClock: members.map((member) => ({ member, name: member.nick! })), rows, links: linkRows(rows, members), credits, holding, month: "2026-12" });

  it("new members count from the month they joined; an old join date with no other date stays under No date", () => {
    const people = [
      { ...m("1", "alina.y", "Alina"), joined_at: "2026-12-20T10:00:00Z" },
      { ...m("2", "tay913", "Tay"), joined_at: "2023-02-01T10:00:00Z" },
      { ...m("3", "ivyy", "Ivy"), joined_at: "2026-11-02T10:00:00Z" },
    ];
    const rows = [row(2, "Alina", { discord: "@alina.y" }), row(3, "Tay", { discord: "@tay913" }), row(4, "Ivy", { discord: "@ivyy", lastDancer: "Jun 2026" })];
    const out = runClock({ onClock: people.map((member) => ({ member, name: member.nick! })), rows, links: linkRows(rows, people), credits: [], holding: new Map(), month: "2026-12" });
    const by = Object.fromEntries(out.lines.map((l) => [l.userId, l]));
    expect(by["1"]).toMatchObject({ months: 0, stage: "active", joined: "2026-12", why: "new to the dance server" });
    expect(by["2"]!.months).toBeNull();
    // Rejoined after an older date: counts from rejoining.
    expect(by["3"]).toMatchObject({ months: 1, joined: "2026-11" });
    // Nothing about joining is written to the sheet.
    expect(out.writes).toEqual([]);
    const text = majorsListText({ at: "2026-12-22T13:40:00Z", month: "2026-12", lines: out.lines, notLinked: [], unreadable: [], oddDates: [], wrote: 0, skipped: 0 });
    expect(text).toContain("joined Dec 2026");
    expect(text).toContain("**No date anywhere** (1)");
  });

  it("Paused: off the clock, then restarts from the month they come back; the sheet's dates are untouched", () => {
    const opts = (rows: DirectoryRow[], month: string, pauses?: Record<string, { last: string; back?: string }>) =>
      runClock({ onClock: members.map((member) => ({ member, name: member.nick! })), rows, links: linkRows(rows, members), credits: [], holding: new Map(), month, pauses });
    const paused = [row(2, "Alina", { lastDancer: "May 2026", status: "Paused", discord: "@alina.y" })];
    const dec = opts(paused, "2026-12");
    expect(dec.lines.find((l) => l.userId === "1")).toBeUndefined();
    expect(dec.paused.map((p) => p.userId)).toEqual(["1"]);
    expect(dec.pauses["1"]).toEqual({ last: "2026-12", since: "2026-12" });
    expect(majorsListText({ at: "2026-12-22T13:40:00Z", month: "2026-12", lines: dec.lines, notLinked: [], unreadable: [], oddDates: [], wrote: 0, skipped: 0, paused: dec.paused })).toContain("**Paused** (1)");
    expect(statusText(undefined, "2026-12-22", true)).toContain("You're paused");
    // A broken link (no row found) doesn't end the pause.
    expect(opts([row(2, "Someone Else", { lastDancer: "May 2026", status: "Active" })], "2027-01", dec.pauses).pauses["1"]).toEqual({ last: "2026-12", since: "2026-12" });
    // Back in March: the clock counts from March, not May 2026, and nothing is written to the sheet.
    const back = [row(2, "Alina", { lastDancer: "May 2026", status: "Active", discord: "@alina.y" })];
    const mar = opts(back, "2027-03", dec.pauses);
    const line = mar.lines.find((l) => l.userId === "1")!;
    expect(line).toMatchObject({ months: 0, stage: "active", back: "2027-03", why: "back from a pause" });
    expect(mar.writes).toEqual([]);
    expect(mar.pauses["1"]).toEqual({ last: "2026-12", since: "2026-12", back: "2027-03" });
    // Months later it keeps counting from March.
    expect(opts(back, "2027-08", mar.pauses).lines.find((l) => l.userId === "1")).toMatchObject({ months: 5, stage: "warning" });
    // Newer real activity wins over the comeback month.
    const danced = [row(2, "Alina", { lastDancer: "Jun 2027", status: "Active", discord: "@alina.y" })];
    const later = opts(danced, "2027-08", mar.pauses).lines.find((l) => l.userId === "1")!;
    expect(later.months).toBe(2);
    expect(later.back).toBeUndefined();
  });

  it("months from the later of the sheet and the bot's credits; dates only move forward", () => {
    const rows = [row(2, "Alina", { lastDancer: "Nov 2026" }), row(3, "Tay", { lastDancer: "Sep 2026" }), row(4, "Ivy", { lastDancer: "Jun 2026" })];
    const out = base(rows, [
      { userId: "1", month: "2026-06", kind: "dancer", why: "Mirotic" },
      { userId: "2", month: "2026-10", kind: "dancer", why: "Cliche" },
    ]);
    const by = Object.fromEntries(out.lines.map((l) => [l.userId, l]));
    expect(by["1"]!.months).toBe(1);
    expect(by["2"]!.months).toBe(2);
    expect(by["3"]!.months).toBe(6);
    expect(by["3"]!.stage).toBe("inactive");
    // Alina's Jun credit is older than the sheet's Nov: not written back.
    expect(out.writes).toEqual([{ row: 3, column: "Last Active as Dancer", value: "Oct 2026", expect: "Sep 2026", name: "Tay" }]);
    // Furthest along first.
    expect(out.lines.map((l) => l.userId)).toEqual(["3", "2", "1"]);
  });

  it("holding a dance role stands the clock still; Floating rows are left out; '??' is never overwritten", () => {
    const rows = [row(2, "Alina", { lastDancer: "Jan 2026" }), row(3, "Tay", { status: "Floating" }), row(4, "Ivy", { lastMM: "??" })];
    const out = base(rows, [{ userId: "3", month: "2026-11", kind: "mm", why: "a director" }], new Map([["1", "Genie"]]));
    expect(out.lines.find((l) => l.userId === "1")).toMatchObject({ months: 0, holding: "Genie" });
    expect(out.lines.find((l) => l.userId === "2")).toBeUndefined();
    expect(out.oddDates).toEqual([{ row: 4, name: "Ivy", column: "Last Active as M&M", value: "??" }]);
    expect(out.writes).toEqual([{ row: 2, column: "Last Active as Dancer", value: "Dec 2026", expect: "Jan 2026", name: "Alina" }]);
  });

  it("someone with no row is listed as not linked", () => {
    const out = base([row(2, "Alina")]);
    expect(out.notLinked.map((n) => n.userId).sort()).toEqual(["2", "3"]);
  });

  it("/status and /activity list read plainly", () => {
    const out = base([row(2, "Alina", { lastDancer: "Jun 2026" }), row(3, "Tay", { lastDancer: "Oct 2026" })]);
    const tay = out.lines.find((l) => l.userId === "2");
    expect(statusText(tay, "2026-12-22T13:40:00Z")).toContain("2 months ago");
    expect(statusText(tay, undefined)).toContain("4 months");
    expect(statusText(undefined, undefined)).toContain("not on the activity clock");
    const text = majorsListText({ at: "2026-12-22T13:40:00Z", month: "2026-12", lines: out.lines, notLinked: out.notLinked, unreadable: [], oddDates: [], wrote: 0, skipped: 0 });
    expect(text).toContain("watch only");
    expect(text).toContain("**Inactive (6+ months)** (1)");
    expect(text).toContain("**Not linked** (1)");
  });
});

describe("the morning run", () => {
  function makeEnv() {
    const store = new Map<string, string>([
      ["config:features.activity_clock", "true"],
      ["config:director_ids", "9"],
      ["config:role.hearts", "111"],
      ["config:role.coach", "222"],
      ["config:activity.directory_url", "https://docs.google.com/spreadsheets/d/x/edit"],
    ]);
    return {
      store,
      KV: {
        get: async (k: string, t?: unknown) => {
          const raw = store.get(k);
          if (raw === undefined) return null;
          return t === "json" ? JSON.parse(raw) : raw;
        },
        put: async (k: string, v: string) => void store.set(k, v),
        delete: async (k: string) => void store.delete(k),
        list: async ({ prefix }: { prefix: string }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
      },
      GUILD_DANCE_ID: "g",
      GUILD_COMMUNITY_ID: "c",
      CH_DIRECTORS_CONFIRMATION: "directors-bot-confirmation",
    } as unknown as Parameters<typeof runClockMorning>[0] & { store: Map<string, string> };
  }

  beforeEach(() => {
    sheet.rows = [row(2, "Alina", { lastDancer: "Nov 2026" }), row(3, "Tay", { lastDancer: "Sep 2026" }), row(4, "Coachy"), row(5, "Gabby", { lastDancer: "Dec 2025" })];
    sheet.writes = [];
    sheet.videos = [];
    rest.posts = [];
    rest.log = [];
    rest.channels = [{ id: "555000000000000000", name: "inactive-members", type: 0 }];
    rest.hidden = [];
    rest.members = [m("1", "alina.y", "Alina"), m("2", "tay913", "Tay"), m("4", "coachy", "Coachy", ["111", "222"]), m("9", "dir", "Dir"), m("7", "newbie", "Newbie", [])];
  });

  it("is off by default", async () => {
    const env = makeEnv();
    env.store.delete("config:features.activity_clock");
    expect(await runClockMorning(env)).toEqual({ skipped: "switched off" });
    expect(sheet.writes).toEqual([]);
  });

  it("fills Discord cells, counts past dances, Club cycles and finished dances, and never touches test dances", async () => {
    const env = makeEnv();
    env.store.set("dance-past", JSON.stringify({ loadedAt: "", dances: [{ dance: "Cliche", month: "2026-10", userIds: ["2"] }] }));
    env.store.set("cycle:rec:c1", JSON.stringify({ cycleId: "c1", name: "SEP–OCT 2026", startsOn: "2026-09-01", endsOn: "2026-10-31", status: "closed" }));
    env.store.set("cycle:closeout:c1", JSON.stringify({ cycleId: "c1", completed: ["1"], excused: [], postedAt: "", channelId: "", messageId: "", closedAt: "x" }));
    env.store.set("dance:t1", JSON.stringify({ id: "t1", name: "test-Danger", test: true, stage: "signups" }));
    env.store.set("dance-cast:t1", JSON.stringify({ danceId: "t1", final: ["2"], locked: { by: "9", at: "" } }));
    env.store.set("dance:d1", JSON.stringify({ id: "d1", name: "Genie", test: false, stage: "signups" }));
    env.store.set("dance-cast:d1", JSON.stringify({ danceId: "d1", final: ["1"], locked: { by: "9", at: "" }, finished: { by: "9", at: "2026-12-10T00:00:00Z" } }));
    const out = await runClockMorning(env, new Date("2026-12-22T13:40:00Z"));
    expect(out).toMatchObject({ onClock: 2, notLinked: 0 });
    expect(sheet.rows.find((r) => r.row === 2)).toMatchObject({ discord: "@alina.y", lastDancer: "Dec 2026" });
    expect(sheet.rows.find((r) => r.row === 3)).toMatchObject({ discord: "@tay913", lastDancer: "Oct 2026" });
    // The coach's row gets a Discord cell (that's just who they are), but they're off the clock.
    const snap = (await getSnapshot(env))!;
    expect(snap.lines.map((l) => l.userId).sort()).toEqual(["1", "2"]);
    // Newbie has no clock role: not on the clock, so not "not linked" either.
    expect(snap.notLinked).toEqual([]);
    // The test dance gave Tay nothing: Oct is from Cliche.
    expect(snap.lines.find((l) => l.userId === "2")!.why).toBe("Cliche");
  });

  it("with the Directory's when2dance column on: keeps who's on which row, and fills empty cells with tabs already picked", async () => {
    const env = makeEnv();
    env.store.set("config:features.directory_cells", "true");
    sheet.rows = sheet.rows.map((r) => ({ ...r, when2dance: r.row === 3 ? "Tay Typed" : "" }));
    env.store.set("w2d-tab:1", JSON.stringify({ tab: "Alina Y" }));
    env.store.set("w2d-tab:2", JSON.stringify({ tab: "Tay" }));
    await runClockMorning(env, new Date("2026-12-22T13:40:00Z"));
    const cells = JSON.parse(env.store.get("activity:dircells")!);
    expect(cells.has.w2d).toBe(true);
    expect(cells.users["1"]).toEqual({ row: 2, name: "Alina", w2d: "" });
    // Alina's empty cell gets her tab; Tay's typed one is left alone.
    expect(sheet.rows.find((r) => r.row === 2)!.when2dance).toBe("Alina Y");
    expect(sheet.rows.find((r) => r.row === 3)!.when2dance).toBe("Tay Typed");
  });

  it("with the column off, the when2dance cells aren't kept or written", async () => {
    const env = makeEnv();
    sheet.rows = sheet.rows.map((r) => ({ ...r, when2dance: "" }));
    env.store.set("w2d-tab:1", JSON.stringify({ tab: "Alina Y" }));
    await runClockMorning(env, new Date("2026-12-22T13:40:00Z"));
    expect(env.store.has("activity:dircells")).toBe(false);
    expect(sheet.writes.filter((w) => w.column === "when2dance")).toEqual([]);
  });

  it("a finished dance counts in the crew's month, not UTC's", async () => {
    const env = makeEnv();
    env.store.set("dance:d1", JSON.stringify({ id: "d1", name: "Genie", test: false, stage: "signups" }));
    // 9 PM on Nov 30 in New York is Dec 1 in UTC.
    env.store.set("dance-cast:d1", JSON.stringify({ danceId: "d1", final: ["2"], locked: { by: "9", at: "" }, finished: { by: "9", at: "2026-12-01T02:00:00Z" } }));
    await runClockMorning(env, new Date("2026-12-22T13:40:00Z"));
    expect(sheet.rows.find((r) => r.row === 3)!.lastDancer).toBe("Nov 2026");
  });

  it("new members: a blank status becomes Active; unmatched joiners get one directors' post with the newest form row", async () => {
    const env = makeEnv();
    sheet.rows.push(
      row(6, "Jessica Smith", { status: "" }),
      row(7, "Old Row", { status: "", lastDancer: "Jan 2026" }),
      row(8, "Ana Lee", { status: "" }),
    );
    rest.members.push(
      { ...m("20", "jessi", "jessi"), joined_at: "2026-12-20T10:00:00Z" },
      { ...m("21", "someone", "Sam"), joined_at: "2026-12-21T10:00:00Z" },
      { ...m("22", "analee", "Ana"), joined_at: "2026-12-19T10:00:00Z" },
    );
    await runClockMorning(env, new Date("2026-12-22T13:40:00Z"));
    // Ana linked by name; her blank status becomes Active. The old row (a date, blank status) isn't touched.
    expect(sheet.rows.find((r) => r.row === 8)).toMatchObject({ discord: "@analee", status: "Active" });
    expect(sheet.rows.find((r) => r.row === 7)!.status).toBe("");
    // jessi joined 2 days ago: one post, offering the newest unmatched row; Sam joined yesterday: not yet.
    expect(rest.posts).toHaveLength(1);
    expect(rest.posts[0]!.channel).toBe("directors-bot-confirmation");
    expect(rest.posts[0]!.payload.content).toContain("<@20>");
    expect(JSON.stringify(rest.posts[0]!.payload.components)).toContain("majors|link|20|6");
    expect(JSON.stringify(rest.posts[0]!.payload.components)).toContain("Row 6: Jessica Smith");
    // The next morning: jessi isn't posted again; Sam is, with the same rows to pick from.
    await runClockMorning(env, new Date("2026-12-23T13:40:00Z"));
    expect(rest.posts).toHaveLength(2);
    expect(rest.posts[1]!.payload.content).toContain("<@21>");
    await runClockMorning(env, new Date("2026-12-24T13:40:00Z"));
    expect(rest.posts).toHaveLength(2);
    // A director presses Row 6 on jessi's post; the same row on Sam's post is then refused.
    expect(await linkFromSuggestion(env, "20", 6)).toMatchObject({ ok: true });
    expect(sheet.rows.find((r) => r.row === 6)!.discord).toBe("@jessi");
    expect(await linkFromSuggestion(env, "21", 6)).toMatchObject({ ok: false });
    expect(await linkFromSuggestion(env, "21", 99)).toMatchObject({ ok: false });
  });

  it("M&M from YouTube: off by default; on, crew names that fit one person count, ambiguous ones are asked once", async () => {
    const env = makeEnv();
    sheet.rows.push(row(6, "Mimi Chen", { subunit: "Primarily M&M", discord: "@mimi" }), row(7, "Tay Two", { discord: "@tay2" }));
    rest.members.push(m("30", "mimi", "Mimi", []), m("31", "tay2", "T2"));
    sheet.videos = [
      { id: "vid1", title: "Genie cover", publishedAt: "2026-11-15T18:00:00Z", description: "Videography:\n📸 Mimi\n\nEditing:\n🎞 Tay\n\nSocial Media:\n📱 Nomar" },
    ];
    await runClockMorning(env, new Date("2026-12-22T13:40:00Z"));
    // Off: Mimi (no dance role) isn't on the clock, nothing asked.
    expect((await getSnapshot(env))!.lines.find((l) => l.userId === "30")).toBeUndefined();
    expect(rest.posts).toEqual([]);

    env.store.set("config:features.activity_youtube", "true");
    await runClockMorning(env, new Date("2026-12-22T13:40:00Z"));
    const snap = (await getSnapshot(env))!;
    // Mimi: Primarily M&M, on the clock, credited for November.
    expect(snap.lines.find((l) => l.userId === "30")).toMatchObject({ lastMM: "2026-11", why: 'Videography on "Genie cover"' });
    expect(sheet.rows.find((r) => r.row === 6)!.lastMM).toBe("Nov 2026");
    // "Tay" fits two linked rows: asked once, with a button for each and "None of them".
    // "Nomar" fits nobody: asked once by name, with a member picker and Not a member.
    expect(rest.posts).toHaveLength(2);
    expect(rest.posts[1]!.payload.content).toContain("**Nomar**: Social Media on **Genie cover**");
    expect(JSON.stringify(rest.posts[1]!.payload.components)).toContain("majors|ytn|nomar");
    expect(JSON.stringify(rest.posts[1]!.payload.components)).toContain("majors|ytn-none|nomar");
    expect(rest.posts[0]!.payload.content).toContain('Who is "Tay"?');
    const ids = JSON.stringify(rest.posts[0]!.payload.components);
    expect(ids).toContain("majors|yt|2|vid1|tay");
    expect(ids).toContain("majors|yt|31|vid1|tay");
    expect(ids).toContain("majors|yt|none|vid1|tay");
    expect(snap.youtube).toMatchObject({ videos: 1, credited: 1, asked: 1, nobody: [{ name: "Nomar" }] });
    await runClockMorning(env, new Date("2026-12-23T13:40:00Z"));
    expect(rest.posts).toHaveLength(2);
    // Not a member: never counted or listed again, on this video or a new one.
    await answerCrewName(env, "nomar", "none");
    sheet.videos.push({ id: "vid2", title: "Next cover", publishedAt: "2026-12-01T18:00:00Z", description: "Videography:\n📸 Nomar" });
    await runClockMorning(env, new Date("2026-12-23T14:40:00Z"));
    expect((await getSnapshot(env))!.youtube!.nobody).toEqual([]);
    expect(rest.posts).toHaveLength(2);
    // Undo: asked again the next morning.
    expect(await forgetCrewName(env, "Nomar")).toBe(true);
    await runClockMorning(env, new Date("2026-12-23T15:40:00Z"));
    expect(rest.posts).toHaveLength(3);
    // A nickname picked for any member counts for every video with it.
    expect(await answerCrewName(env, "nomar", "1")).toEqual({ name: "Nomar", onClock: true });
    await runClockMorning(env, new Date("2026-12-23T16:40:00Z"));
    expect(sheet.rows.find((r) => r.row === 2)!.lastMM).toBe("Dec 2026");
    // Someone not on the clock: saved, with a warning that nothing shows yet.
    expect((await answerCrewName(env, "nomar", "99")).onClock).toBe(false);
    await answerCrewName(env, "nomar", "1");
    // The director's answer still wins once a Directory row named Nomar is linked to someone else...
    sheet.rows.push(row(9, "Nomar Diaz", { discord: "@nomar" }));
    rest.members.push(m("40", "nomar", "Nomar"));
    await runClockMorning(env, new Date("2026-12-23T17:40:00Z"));
    expect(sheet.rows.find((r) => r.row === 9)!.lastMM).toBe("");
    // ...but "Not a member" gives way to a real member with that name.
    await answerCrewName(env, "nomar", "none");
    await runClockMorning(env, new Date("2026-12-23T18:40:00Z"));
    expect(sheet.rows.find((r) => r.row === 9)!.lastMM).toBe("Dec 2026");
    // A director answers: Tay (user 2) gets M&M credit next morning.
    await answerCrew(env, "vid1|tay", "2");
    await runClockMorning(env, new Date("2026-12-24T13:40:00Z"));
    expect(sheet.rows.find((r) => r.row === 3)!.lastMM).toBe("Nov 2026");
    expect(majorsListText((await getSnapshot(env))!)).toContain("YouTube (M&M)");
  });

  it("9b: off by default; heads-up with Pause, three days later the role and then the pings; unpause and role off by themselves", async () => {
    const env = makeEnv();
    // Three more: 6 months, 5 months, and someone Paused.
    sheet.rows.push(row(6, "Six", { lastDancer: "Jun 2026", discord: "@six" }), row(7, "Five", { lastDancer: "Jul 2026", discord: "@five" }), row(8, "Paws", { lastDancer: "Jan 2026", discord: "@paws", status: "Paused" }));
    rest.members.push(m("60", "six", "Six"), m("50", "five", "Five"), m("80", "paws", "Paws"));
    rest.members.find((x) => x.user.id === "1")!.roles.push("999");
    await runClockMorning(env, new Date("2026-12-01T13:40:00Z"));
    expect(rest.posts).toEqual([]);

    env.store.set("config:features.activity_steps", "true");
    env.store.set("config:role.inactive", "999");
    env.store.set("dance:d1", JSON.stringify({ id: "d1", name: "Genie", test: false, stage: "signups" }));
    env.store.set("dance-cast:d1", JSON.stringify({ danceId: "d1", final: ["80"], locked: { by: "9", at: "" } }));
    await runClockMorning(env, new Date("2026-12-01T14:40:00Z"));
    // Alina (Nov 2026, active) had the role from before: the bot didn't give it, so it stays.
    expect(rest.log).not.toContain("remove 1 999");
    // Paws is locked into Genie: set back to Active in the Directory.
    expect(sheet.rows.find((r) => r.row === 8)!.status).toBe("Active");
    // The heads-up: everyone due, a Pause button each (not for 9+).
    const heads = rest.posts.filter((p) => p.channel === "directors-bot-confirmation");
    expect(heads).toHaveLength(1);
    expect(heads[0]!.payload.content).toContain("<@50>: 5 months");
    expect(heads[0]!.payload.content).toContain("<@60>: 6 months, last active Jun 2026, deadline March 1, 2027");
    const ids = JSON.stringify(heads[0]!.payload.components);
    expect(ids).toContain("majors|pause|60");
    expect(ids).toContain("majors|pause|50");
    // Two days on: nothing sent yet.
    await runClockMorning(env, new Date("2026-12-03T13:40:00Z"));
    expect(rest.posts.filter((p) => p.channel === "inactive-members")).toEqual([]);
    // Three days on: the role first, then the ping; 5 months gets nothing.
    rest.log = [];
    await runClockMorning(env, new Date("2026-12-04T13:40:00Z"));
    const pings = rest.posts.filter((p) => p.channel === "inactive-members");
    expect(pings).toHaveLength(1);
    expect(pings[0]!.payload.content).toContain("Hi <@60>!");
    expect(pings[0]!.payload.content).toContain("**MARCH 1, 2027**");
    expect(pings[0]!.payload.allowed_mentions).toEqual({ parse: [], users: ["60"] });
    expect(rest.log.indexOf("add 60 999")).toBeLessThan(rest.log.indexOf("post inactive-members"));
    expect(rest.log).not.toContain("add 50 999");
    // Nothing again this month.
    await runClockMorning(env, new Date("2026-12-05T13:40:00Z"));
    expect(rest.posts.filter((p) => p.channel === "inactive-members")).toHaveLength(1);
  });

  it("9b: Pause on the heads-up sets Paused and keeps them off this month's pings", async () => {
    const env = makeEnv();
    sheet.rows.push(row(6, "Six", { lastDancer: "Jun 2026", discord: "@six", status: "Active" }), row(7, "Seven", { lastDancer: "Jun 2026", discord: "@seven" }));
    rest.members.push(m("60", "six", "Six"), m("70", "seven", "Seven"));
    env.store.set("config:features.activity_steps", "true");
    env.store.set("config:role.inactive", "999");
    await runClockMorning(env, new Date("2026-12-01T13:40:00Z"));
    expect(await pauseFromHeadsUp(env, "60", "https://sheet", rest.members)).toMatchObject({ ok: true, message: expect.stringContaining("is paused") });
    expect(sheet.rows.find((r) => r.row === 6)!.status).toBe("Paused");
    rest.log = [];
    await runClockMorning(env, new Date("2026-12-04T13:40:00Z"));
    const pings = rest.posts.filter((p) => p.channel === "inactive-members");
    expect(pings.map((p) => p.payload.content?.slice(0, 14))).toEqual(["Hi <@70>! Just"]);
    expect(rest.log).not.toContain("add 60 999");
  });

  it("9b: a failed role means no ping and a retry; a second run on send day sends nothing twice; a role given by hand stays", async () => {
    const env = makeEnv();
    sheet.rows.push(row(6, "Six", { lastDancer: "Jun 2026", discord: "@six" }), row(7, "Seven", { lastDancer: "Jun 2026", discord: "@seven" }));
    rest.members.push(m("60", "six", "Six"), m("70", "seven", "Seven"));
    // Alina (active) has the Inactive role from before 9b: the bot didn't give it, so it stays.
    rest.members.find((x) => x.user.id === "1")!.roles.push("999");
    env.store.set("config:features.activity_steps", "true");
    env.store.set("config:role.inactive", "999");
    await runClockMorning(env, new Date("2026-12-01T13:40:00Z"));
    expect(rest.log).not.toContain("remove 1 999");
    const { addRole } = await import("../src/discord/rest");
    const realAdd = vi.mocked(addRole).getMockImplementation()!;
    vi.mocked(addRole).mockImplementation(async (e, g, user, role) => {
      if (user === "60") throw new Error("403");
      return realAdd(e, g, user, role);
    });
    rest.log = [];
    await runClockMorning(env, new Date("2026-12-04T13:40:00Z"));
    await runClockMorning(env, new Date("2026-12-04T14:00:00Z"));
    const pings = rest.posts.filter((p) => p.channel === "inactive-members");
    expect(pings).toHaveLength(1);
    expect(pings[0]!.payload.allowed_mentions).toEqual({ parse: [], users: ["70"] });
    vi.mocked(addRole).mockImplementation(realAdd);

    // January: 7 months. Six's role is tried again in the new heads-up round; Seven is done.
    rest.log = [];
    await runClockMorning(env, new Date("2027-01-01T13:40:00Z"));
    const jan = rest.posts.filter((p) => p.channel === "directors-bot-confirmation").pop()!;
    expect(jan.payload.content).toContain("<@60>");
    expect(jan.payload.content).not.toContain("<@70>");
    await runClockMorning(env, new Date("2027-01-04T13:40:00Z"));
    expect(rest.log).toContain("add 60 999");
    expect(rest.posts.filter((p) => p.channel === "inactive-members").pop()!.payload.allowed_mentions).toEqual({ parse: [], users: ["60"] });
    sheet.rows.find((r) => r.row === 7)!.lastDancer = "Feb 2027";
    rest.log = [];
    await runClockMorning(env, new Date("2027-03-01T13:40:00Z"));
    expect(rest.log).toContain("remove 70 999");
  });

  it("9b: a heads-up on the 30th still sends in the next month", async () => {
    const env = makeEnv();
    sheet.rows.push(row(6, "Six", { lastDancer: "Jun 2026", discord: "@six" }));
    rest.members.push(m("60", "six", "Six"));
    env.store.set("config:features.activity_steps", "true");
    env.store.set("config:role.inactive", "999");
    await runClockMorning(env, new Date("2026-12-30T13:40:00Z"));
    await runClockMorning(env, new Date("2027-01-02T13:40:00Z"));
    const pings = rest.posts.filter((p) => p.channel === "inactive-members");
    expect(pings).toHaveLength(1);
    expect(rest.posts.filter((p) => p.channel === "directors-bot-confirmation")).toHaveLength(1);
  });

  it("9b: unpause only for a new dance or a later month's credit, not one they were already in", async () => {
    const env = makeEnv();
    sheet.rows.push(row(8, "Paws", { lastDancer: "Dec 2026", discord: "@paws", status: "Paused" }));
    rest.members.push(m("80", "paws", "Paws"));
    env.store.set("config:features.activity_steps", "true");
    env.store.set("config:role.inactive", "999");
    env.store.set("dance:d1", JSON.stringify({ id: "d1", name: "Genie", test: false, stage: "signups" }));
    env.store.set("dance-cast:d1", JSON.stringify({ danceId: "d1", final: ["80"], locked: { by: "9", at: "" } }));
    // Paused while in Genie, with a December credit: stays Paused.
    await runClockMorning(env, new Date("2026-12-10T13:40:00Z"));
    await runClockMorning(env, new Date("2026-12-11T13:40:00Z"));
    expect(sheet.rows.find((r) => r.row === 8)!.status).toBe("Paused");
    // Locked into a new dance: back to Active.
    env.store.set("dance:d2", JSON.stringify({ id: "d2", name: "Aladdin", test: false, stage: "signups" }));
    env.store.set("dance-cast:d2", JSON.stringify({ danceId: "d2", final: ["80"], locked: { by: "9", at: "" } }));
    env.store.delete("dance-cast:d1");
    await runClockMorning(env, new Date("2026-12-12T13:40:00Z"));
    expect(sheet.rows.find((r) => r.row === 8)!.status).toBe("Active");
  });

  it("9b: the pings channel: a picked channel (saved as <#id> by the old text box, or as its id), a decorated name, and plain reasons", async () => {
    const env = makeEnv();
    rest.channels = [{ id: "555000000000000000", name: "🚫・inactive-members", type: 0 }, { id: "666000000000000000", name: "general", type: 0 }];
    // The default name still finds a decorated channel.
    expect(await findInactiveChannel(env)).toMatchObject({ ok: true, channel: { id: "555000000000000000" } });
    // What the old text option saved when Alina picked the channel from Discord's list.
    env.store.set("config:activity.inactive_channel", "<#555000000000000000>");
    expect(await findInactiveChannel(env)).toMatchObject({ ok: true, channel: { id: "555000000000000000" } });
    env.store.set("config:activity.inactive_channel", "555000000000000000");
    expect(await findInactiveChannel(env)).toMatchObject({ ok: true });
    // The bot can't see it.
    rest.hidden = ["555000000000000000"];
    expect(await findInactiveChannel(env)).toMatchObject({ ok: false, reason: expect.stringContaining("The bot can't see #🚫・inactive-members") });
    // A saved channel that's gone.
    env.store.set("config:activity.inactive_channel", "777000000000000000");
    expect(await findInactiveChannel(env)).toMatchObject({ ok: false, reason: expect.stringContaining("isn't in the dance server any more") });
    // A name with no match.
    env.store.set("config:activity.inactive_channel", "inactives");
    expect(await findInactiveChannel(env)).toMatchObject({ ok: false, reason: expect.stringContaining("close: #🚫・inactive-members") });
  });

  it("9b: a pings channel that can't be used puts send day on hold: no roles, directors told once, then it goes ahead once fixed", async () => {
    const env = makeEnv();
    sheet.rows.push(row(6, "Six", { lastDancer: "Jun 2026", discord: "@six" }));
    rest.members.push(m("60", "six", "Six"));
    env.store.set("config:features.activity_steps", "true");
    env.store.set("config:role.inactive", "999");
    await runClockMorning(env, new Date("2026-12-01T13:40:00Z"));
    rest.hidden = ["555000000000000000"];
    await runClockMorning(env, new Date("2026-12-04T13:40:00Z"));
    await runClockMorning(env, new Date("2026-12-05T13:40:00Z"));
    const holds = rest.posts.filter((p) => p.payload.content?.includes("on hold"));
    expect(holds).toHaveLength(1);
    expect(holds[0]!.payload.content).toContain("the bot can't see #inactive-members");
    expect(rest.log).not.toContain("add 60 999");
    expect(rest.posts.filter((p) => p.channel === "inactive-members")).toEqual([]);
    // Fixed: the next morning sends.
    rest.hidden = [];
    await runClockMorning(env, new Date("2026-12-06T13:40:00Z"));
    expect(rest.log).toContain("add 60 999");
    expect(rest.posts.filter((p) => p.channel === "inactive-members")).toHaveLength(1);
  });

  it("9c: off by default; the 3-day list with Stop, then removal on the 1st with the Directory updated; Stop holds a month", async () => {
    const env = makeEnv();
    env.store.set("config:features.activity_steps", "true");
    env.store.set("config:role.inactive", "999");
    // Eight: last active June 2026, so 8 months in February and removed March 1. Nine: last active May, removed Feb 1.
    sheet.rows.push(row(6, "Eight", { lastDancer: "Jun 2026", discord: "@eight", status: "Active" }), row(7, "Nine", { lastDancer: "May 2026", discord: "@nine", status: "Active" }));
    rest.members.push(m("60", "eight", "Eight"), m("70", "nine", "Nine"));
    await runClockMorning(env, new Date("2027-02-26T13:40:00Z"));
    expect(rest.log.filter((l) => l.startsWith("kick"))).toEqual([]);
    expect(rest.posts.filter((p) => p.payload.content?.includes("Removal from the dance server"))).toEqual([]);

    env.store.set("config:features.activity_removal", "true");
    await runClockMorning(env, new Date("2027-02-26T14:40:00Z"));
    const list = rest.posts.filter((p) => p.payload.content?.includes("Removal from the dance server"));
    expect(list).toHaveLength(1);
    expect(list[0]!.payload.content).toContain("<@60>: 8 months since their last activity. Removed on **Mon, March 1, 2027**.");
    // Nine's date (Feb 1) has passed: never sooner than three days after the list.
    expect(list[0]!.payload.content).toContain("<@70>: 9 months since their last activity. Removed on **Mon, March 1, 2027**.");
    // Buttons follow in their own post: one row per person, named.
    const buttons = rest.posts.find((p) => p.payload.content?.startsWith("-# Buttons for"))!;
    expect(buttons.payload.components).toHaveLength(2);
    expect(JSON.stringify(buttons.payload.components)).toContain('"label":"Stop Eight"');
    expect(JSON.stringify(buttons.payload.components)).toContain('"label":"Pause Nine"');
    // A second run the same day does nothing.
    await runClockMorning(env, new Date("2027-02-26T15:40:00Z"));
    expect(rest.posts.filter((p) => p.payload.content?.includes("Removal from the dance server"))).toHaveLength(1);
    // A director stops Nine.
    const { stopRemoval } = await import("../src/activity/removalFlow");
    expect(await stopRemoval(env, "70", "9", await getSnapshot(env), [])).toMatchObject({ ok: true, message: expect.stringContaining("kept until next month's list") });
    // Someone nowhere near removal: nothing to stop.
    expect(await stopRemoval(env, "1", "9", await getSnapshot(env), [])).toMatchObject({ ok: false });
    await runClockMorning(env, new Date("2027-02-28T13:40:00Z"));
    expect(rest.log.filter((l) => l.startsWith("kick"))).toEqual([]);
    await runClockMorning(env, new Date("2027-03-01T13:40:00Z"));
    expect(rest.log.filter((l) => l.startsWith("kick"))).toEqual(["kick 60"]);
    expect(sheet.rows.find((r) => r.row === 6)!.status).toBe("Inactive (removed from dance server)");
    expect(rest.posts.some((p) => p.payload.content?.includes("**Removed from the dance server today** (1): <@60>"))).toBe(true);
    // Stop after the removal is refused.
    expect(await stopRemoval(env, "60", "9", await getSnapshot(env), [], new Date("2027-03-01T15:00:00Z"))).toMatchObject({ ok: false, reason: expect.stringContaining("already removed") });
    // Nine comes back on the list three days before April 1.
    await runClockMorning(env, new Date("2027-03-29T13:40:00Z"));
    const last = rest.posts.filter((p) => p.payload.content?.includes("Removal from the dance server")).pop()!.payload.content!;
    expect(last).toContain("<@70>: 10 months since their last activity. Removed on **Thu, April 1, 2027**.");
  });

  it("9c: Clubs at 3 unexcused misses: directors told, then the role and a ping, then the list and removal", async () => {
    const env = makeEnv();
    env.store.set("config:features.activity_steps", "true");
    env.store.set("config:features.activity_removal", "true");
    env.store.set("config:role.inactive", "999");
    sheet.rows.push(row(6, "Clubby", { lastDancer: "Jan 2027", discord: "@clubby", status: "Active" }), row(7, "Twice", { lastDancer: "Jan 2027", discord: "@twice", status: "Active" }));
    rest.members.push(m("60", "clubby", "Clubby"), m("70", "twice", "Twice"));
    const t = (id: string, skipped: number, excused: number) => ({ discordId: id, name: id, startedOn: "2026-01-01", cyclesCompleted: 1, cyclesSkipped: skipped, excusedSkips: excused, status: "active" });
    env.store.set("trainee:rec:60", JSON.stringify(t("60", 4, 1)));
    env.store.set("trainee:rec:70", JSON.stringify(t("70", 3, 1)));
    await runClockMorning(env, new Date("2027-02-10T14:00:00Z"));
    const note = rest.posts.find((p) => p.payload.content?.includes("unexcused missed cycles"))!;
    expect(note.payload.content).toContain("<@60>: 3 unexcused misses.");
    expect(note.payload.content).toContain("their removal date: **Mon, March 1, 2027**");
    // Two misses is fine.
    expect(note.payload.content).not.toContain("<@70>");
    await runClockMorning(env, new Date("2027-02-13T14:00:00Z"));
    expect(rest.log.indexOf("add 60 999")).toBeLessThan(rest.log.indexOf("post inactive-members"));
    const ping = rest.posts.filter((p) => p.channel === "inactive-members").pop()!;
    expect(ping.payload.content).toContain("Hi <@60>! You've missed 3 trainee cycles without an excuse");
    await runClockMorning(env, new Date("2027-02-26T14:00:00Z"));
    expect(rest.posts.filter((p) => p.payload.content?.includes("Removal from the dance server")).pop()!.payload.content).toContain("<@60>: 3 unexcused missed cycles");
    await runClockMorning(env, new Date("2027-03-01T14:00:00Z"));
    expect(rest.log).toContain("kick 60");
    expect(rest.log).not.toContain("kick 70");
    // Readmitted with the same count: not flagged again until another miss.
    rest.members.push({ ...m("60", "clubby", "Clubby"), joined_at: "2027-03-05T00:00:00Z" });
    await runClockMorning(env, new Date("2027-03-08T14:00:00Z"));
    expect(rest.posts.filter((p) => p.payload.content?.includes("unexcused missed cycles") && p.payload.content.includes("<@60>"))).toHaveLength(2);
  });

  it("9c: never removes someone without a readable linked Directory row, or a rejoiner before a new round", async () => {
    const env = makeEnv();
    env.store.set("config:features.activity_steps", "true");
    env.store.set("config:features.activity_removal", "true");
    env.store.set("config:role.inactive", "999");
    sheet.rows.push(row(6, "Odd", { lastDancer: "??", lastMM: "May 2026", discord: "@odd", status: "Active" }), row(7, "Back", { lastDancer: "Apr 2026", discord: "@back", status: "Active" }));
    rest.members.push(m("60", "odd", "Odd"), { ...m("70", "back", "Back"), joined_at: "2027-01-10T00:00:00Z" });
    env.store.set("activity:removed:70", JSON.stringify({ at: "2026-12-15T00:00:00Z", why: "months" }));
    await runClockMorning(env, new Date("2027-02-26T14:00:00Z"));
    const list = rest.posts.filter((p) => p.payload.content?.includes("Removal from the dance server"));
    expect(list).toEqual([]);
    expect(JSON.parse(env.store.get("activity:snapshot")!).removal.blocked).toBeGreaterThanOrEqual(1);
  });

  it("9c: Pause on the removal list also stops the removal", async () => {
    const env = makeEnv();
    env.store.set("config:features.activity_steps", "true");
    env.store.set("config:features.activity_removal", "true");
    env.store.set("config:role.inactive", "999");
    sheet.rows.push(row(6, "Eight", { lastDancer: "Jun 2026", discord: "@eight", status: "Active" }));
    rest.members.push(m("60", "eight", "Eight"));
    await runClockMorning(env, new Date("2027-02-26T13:40:00Z"));
    const { stopRemoval } = await import("../src/activity/removalFlow");
    // What the Pause button does after pausing (even if the Directory write fails).
    expect(await stopRemoval(env, "60", "9", await getSnapshot(env), [])).toMatchObject({ ok: true });
    await runClockMorning(env, new Date("2027-03-01T13:40:00Z"));
    expect(rest.log.filter((l) => l.startsWith("kick"))).toEqual([]);
  });

  it("9b: someone who becomes active before send day gets nothing", async () => {
    const env = makeEnv();
    sheet.rows.push(row(6, "Six", { lastDancer: "Jun 2026", discord: "@six" }));
    rest.members.push(m("60", "six", "Six"));
    env.store.set("config:features.activity_steps", "true");
    env.store.set("config:role.inactive", "999");
    await runClockMorning(env, new Date("2026-12-01T13:40:00Z"));
    sheet.rows.find((r) => r.row === 6)!.lastDancer = "Dec 2026";
    await runClockMorning(env, new Date("2026-12-04T13:40:00Z"));
    expect(rest.posts.filter((p) => p.channel === "inactive-members")).toEqual([]);
  });

  it("subunits: off by default; one post per difference; the button writes only what was shown", async () => {
    const env = makeEnv();
    env.store.set("config:role.clubs", "333");
    sheet.rows.find((x) => x.row === 3)!.discord = "@tay913";
    // Tay: Heart role + Club role, Directory says "Heart". Alina: Heart, matches.
    rest.members.find((x) => x.user.id === "2")!.roles.push("333");
    await runClockMorning(env, new Date("2026-12-01T13:40:00Z"));
    expect(rest.posts.filter((p) => p.payload.content?.includes("Subunit check"))).toEqual([]);
    expect(await syncSubunit(env, "2")).toEqual({ wrote: false, why: "subunit sync is switched off" });

    env.store.set("config:features.subunit_sync", "true");
    await runClockMorning(env, new Date("2026-12-02T13:40:00Z"));
    const asks = rest.posts.filter((p) => p.payload.content?.includes("Subunit check"));
    expect(asks).toHaveLength(1);
    expect(asks[0]!.payload.content).toContain("<@2> (Directory row 3, Tay): their roles say **Heart, Club**, the Directory says **Heart**");
    expect(JSON.stringify(asks[0]!.payload.components)).toContain("majors|sub|2");
    // Asked once.
    await runClockMorning(env, new Date("2026-12-03T13:40:00Z"));
    expect(rest.posts.filter((p) => p.payload.content?.includes("Subunit check"))).toHaveLength(1);
    // The roles moved after the post: nothing written, it says what it would write now.
    expect(await syncSubunit(env, "2", "Heart → Heart, Spade")).toMatchObject({ wrote: false, now: "Heart → Heart, Club" });
    expect(await syncSubunit(env, "2", "Heart → Heart, Club")).toMatchObject({ wrote: true, row: 3, from: "Heart", to: "Heart, Club" });
    expect(sheet.rows.find((x) => x.row === 3)!.subunit).toBe("Heart, Club");
  });

  it("subunits: a role the bot changed is written the next morning without asking; a graduate's cell goes blank", async () => {
    const env = makeEnv();
    env.store.set("config:role.clubs", "333");
    env.store.set("config:features.subunit_sync", "true");
    sheet.rows.push(row(6, "Skye", { subunit: "Club", discord: "@skye" }), row(7, "Floaty", { subunit: "Club", status: "Floating", discord: "@floaty" }), row(8, "Mo", { subunit: "Primarily M&M", discord: "@mo" }));
    rest.members.push(m("60", "skye", "Skye", []), m("70", "floaty", "Floaty", ["111"]), m("80", "mo", "Mo", ["111"]));
    const { markSubunitDue } = await import("../src/activity/subunitsFlow");
    // Skye graduated: Club role off, no other dance role.
    await markSubunitDue(env, "60", true);
    await runClockMorning(env, new Date("2026-12-02T13:40:00Z"));
    expect(sheet.rows.find((x) => x.row === 6)!.subunit).toBe("");
    expect([...env.store.keys()].some((k) => k.startsWith("activity:subunit-due:"))).toBe(false);
    // Floating and Primarily M&M rows are left alone, and nobody is asked about them.
    expect(sheet.rows.find((x) => x.row === 7)!.subunit).toBe("Club");
    expect(sheet.rows.find((x) => x.row === 8)!.subunit).toBe("Primarily M&M");
    expect(rest.posts.filter((p) => p.payload.content?.includes("Subunit check")).map((p) => p.payload.content)).not.toContain(expect.stringContaining("<@70>"));
    expect(rest.posts.filter((p) => p.payload.content?.includes("<@80>"))).toEqual([]);
  });

  it("subunits: at most 5 posts a morning", async () => {
    const env = makeEnv();
    env.store.set("config:role.clubs", "333");
    env.store.set("config:features.subunit_sync", "true");
    for (let i = 0; i < 7; i++) {
      sheet.rows.push(row(10 + i, `P${i}`, { subunit: "Club", discord: `@p${i}` }));
      rest.members.push(m(`9${i}`, `p${i}`, `P${i}`, ["111"]));
    }
    await runClockMorning(env, new Date("2026-12-02T13:40:00Z"));
    expect(rest.posts.filter((p) => p.payload.content?.includes("Subunit check"))).toHaveLength(5);
    await runClockMorning(env, new Date("2026-12-03T13:40:00Z"));
    expect(rest.posts.filter((p) => p.payload.content?.includes("Subunit check"))).toHaveLength(7);
  });

  it("a person's edit made between the read and the write wins", async () => {
    const env = makeEnv();
    const { writeDirectory } = await import("../src/appsScript");
    vi.mocked(writeDirectory).mockImplementationOnce(async () => ({ wrote: 0, skipped: 2 }));
    expect(await runClockMorning(env, new Date("2026-12-22T13:40:00Z"))).toMatchObject({ wrote: 0, skippedWrites: 2 });
  });

  it("/activity link writes the @username, and refuses a row that names someone else or a member already on a row", async () => {
    const env = makeEnv();
    rest.members.push(m("8", "gab", "G"));
    expect(await linkMember(env, "8", "Gabby")).toMatchObject({ ok: true });
    expect(sheet.rows.find((r) => r.row === 5)!.discord).toBe("@gab");
    expect(await linkMember(env, "8", "Gabby")).toMatchObject({ ok: true, message: expect.stringContaining("already") });
    expect(await linkMember(env, "7", "Gabby")).toMatchObject({ ok: false, reason: expect.stringContaining("already says") });
    expect(await linkMember(env, "8", "Tay")).toMatchObject({ ok: false, reason: expect.stringContaining("already on row 5") });
    expect(await linkMember(env, "7", "Nobody")).toMatchObject({ ok: false });
    // "row 3: Tay" from autocomplete, but the sheet was sorted since: row 3 is someone else now.
    sheet.rows.find((r) => r.row === 3)!.name = "Zed";
    expect(await linkMember(env, "7", "row 3: Tay")).toMatchObject({ ok: false, reason: expect.stringContaining("sorted") });
  });
});
