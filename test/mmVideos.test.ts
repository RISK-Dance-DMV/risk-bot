/** M&M videos: rows in the content sheet, and the Sunday list of what's not posted. */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContentRow } from "../src/appsScript";
import type { Env } from "../src/env";
import {
  danceRow,
  inSheet,
  isPosted,
  pickVideoChannels,
  REEL_PIN_TEXT,
  reelRow,
  reminderText,
  titleFromChannel,
  waitingRows,
  type ChannelInfo,
} from "../src/videos/videos";
import { FRIDAY_LAST_KEY, NOTED_FIX_KEY, NOTED_KEY, SEEN_KEY, keepReelPin, runVideosTick, videosFriday, videosSunday, videosSetup } from "../src/videos/videosFlow";

const row = (name: string, more: Partial<ContentRow> = {}): ContentRow => ({
  row: 2,
  name,
  type: "Reel/Short",
  priority: "",
  lead: "",
  editor: "",
  filmer: "",
  editStatus: "",
  filmDate: "",
  uploadDate: "",
  notes: "",
  ...more,
});

describe("done or waiting", () => {
  it("counts a row as done once it has an Upload Date, or is Dropped; Completed only means edited", () => {
    expect(isPosted(row("a", { editStatus: "Completed" }))).toBe(false);
    expect(isPosted(row("a", { editStatus: "Completed", uploadDate: "6/20/2025" }))).toBe(true);
    expect(isPosted(row("a", { editStatus: " dropped " }))).toBe(true);
    expect(isPosted(row("a", { uploadDate: "6/20/2025", editStatus: "In progress" }))).toBe(true);
    expect(isPosted(row("a", { priority: "Completed" }))).toBe(false);
    expect(isPosted(row("a"))).toBe(false);
  });

  it("groups what's waiting by Edit Status, ready to post first, blank last", () => {
    const groups = waitingRows([
      row("Blank"),
      row("Busy", { editStatus: "In progress" }),
      row("Odd", { editStatus: "Filming" }),
      row("New", { editStatus: "Not started" }),
      row("Needs", { editStatus: "Editor Needed" }),
      row("Ready", { editStatus: "Completed" }),
      row("Posted", { editStatus: "Completed", uploadDate: "12/1/2026" }),
      row("Gone", { editStatus: "Dropped" }),
      row(""),
    ]);
    expect(groups.map((g) => [g.status, g.rows.map((r) => r.name)])).toEqual([
      ["Completed", ["Ready"]],
      ["In progress", ["Busy"]],
      ["Not started", ["New"]],
      ["Editor Needed", ["Needs"]],
      ["Filming", ["Odd"]],
      ["No status", ["Blank"]],
    ]);
  });

  it("writes the list, tagging Tessie, and says so when nothing is waiting", () => {
    const text = reminderText(waitingRows([row("Killa (Kep1er)", { editStatus: "Editor Needed" }), row("Crow", { editStatus: "Not started" })]), "https://sheet", "T");
    expect(text).toContain("<@T> **2 videos not posted yet**");
    expect(text).toContain("**Not started (1)**\n• Crow (Reel/Short)");
    expect(text).toContain("**Editor Needed (1)**\n• Killa (Kep1er) (Reel/Short)");
    expect(text).toContain("fill in its Upload Date and it drops off this list");
    expect(reminderText([], "https://sheet")).toContain("Nothing is waiting");
    expect(reminderText(waitingRows([row("Crow", { editStatus: "Completed" })]), "https://sheet")).toContain("**Completed: edited, ready to post (1)**\n• Crow (Reel/Short)");
  });
});

const cats: ChannelInfo[] = [
  { id: "P", name: "📣・Promoting Dances", type: 4 },
  { id: "F", name: "🎬・Finished Dances", type: 4 },
  { id: "A", name: "Active Dances", type: 4 },
];
const ch = (id: string, name: string, parent: string): ChannelInfo => ({ id, name, type: 0, parent_id: parent });

describe("which channels get a row", () => {
  const channels = [...cats, ch("1", "hands-up", "P"), ch("2", "♦・gala", "F"), ch("3", "old-dance", "F"), ch("4", "active-one", "A"), ch("5", "test-danger", "P"), ch("6", "♦・showcase", "P")];

  it("adds every dance in Promoting and ♦ performances in Finished", () => {
    const { add, note } = pickVideoChannels(channels, new Set(), false);
    // Order follows the channel list; test channels count too.
    expect(add.map((c) => c.id).sort()).toEqual(["1", "2", "5", "6"]);
    expect(add.find((c) => c.id === "2")?.kind).toBe("performance");
    expect(note).toEqual([]);
  });

  it("on the first run, notes everything already in Finished instead of adding it", () => {
    const { add, note } = pickVideoChannels(channels, new Set(), true);
    expect(add.map((c) => c.id)).toEqual(["1", "5", "6"]);
    expect(note).toEqual(["2", "3"]);
  });

  it("never adds a channel twice: a ♦ performance that went through Promoting is done", () => {
    expect(pickVideoChannels(channels, new Set(["1", "2", "5", "6"]), false).add).toEqual([]);
  });

  it("skips a channel noted at switch-on in Finished, but not once it's in Promoting", () => {
    const noted = new Set(["2", "1"]);
    expect(pickVideoChannels(channels, new Set(), false, noted).add.map((c) => c.id)).toEqual(["1", "5", "6"]);
  });

  it("names a channel the bot didn't run from its words", () => {
    expect(titleFromChannel("♦・hands-up")).toBe("Hands Up");
    expect(titleFromChannel("i-need-u")).toBe("I Need U");
  });

  it("finds a waiting row typed by hand, with or without the artist, and nothing that only starts the same", () => {
    const rows = [row("Hands Up (MEOVV)"), row("Lovesick Girls"), row("Genie (SNSD)", { editStatus: "Completed", uploadDate: "5/1/2025" })];
    expect(inSheet("Hands Up", rows)).toBe(true);
    expect(inSheet("hands up (meovv)", rows)).toBe(true);
    expect(inSheet("Love", rows)).toBe(false);
    expect(inSheet("Up", rows)).toBe(false);
    // Posted long ago: a new cover of the same song gets its own row.
    expect(inSheet("Genie", rows)).toBe(false);
  });

  it("writes a dance row with the channel link as its key", () => {
    const r = danceRow({ id: "1", name: "hands-up", kind: "dance" }, "G", "2026-12-27", { title: "Hands Up (MEOVV)", lead: "Avi" });
    expect(r).toEqual({
      key: "https://discord.com/channels/G/1",
      name: "Hands Up (MEOVV)",
      type: "YT Cover",
      lead: "Avi",
      editStatus: "Not started",
      notes: "Full dance video, added by the bot on 2026-12-27 · https://discord.com/channels/G/1",
    });
    expect(danceRow({ id: "2", name: "♦・gala", kind: "performance" }, "G", "2026-12-27").notes).toMatch(/^Performance \(♦\)/);
    // Who is in it: the final dancers when the bot ran the dance, otherwise left blank.
    expect(danceRow({ id: "1", name: "hands-up", kind: "dance" }, "G", "2026-12-27", { title: "Hands Up", lead: "Avi", cast: "Avi, Bea" }).cast).toBe("Avi, Bea");
    expect(danceRow({ id: "1", name: "hands-up", kind: "dance" }, "G", "2026-12-27")).not.toHaveProperty("cast");
  });
});

const FORM_HEADERS = ["Timestamp", "Email Address", "Reel name", "Who is in this?", "Who led it?", "Who filmed it?", "Who edited it?", "Film date", "Is this raw or edited?", "Upload the reel", "Anything else?"];

describe("a reel from the form", () => {
  it("becomes a Reel/Short row with the Drive link in Notes", () => {
    const r = reelRow(FORM_HEADERS, ["12/26/2026 20:00:00", "a@b.c", "Crow (i-dle) Chorus", "Lianna, Bea, Cat", "Lianna", "Tess", "Jisoo", "12/20/2026", "Raw", "https://drive.google.com/open?id=abc", "post Friday"]);
    expect(r).toEqual({
      key: "https://drive.google.com/open?id=abc",
      name: "Crow (i-dle) Chorus",
      type: "Reel/Short",
      lead: "Lianna",
      cast: "Lianna, Bea, Cat",
      editor: "Jisoo",
      filmer: "Tess",
      editStatus: "Editor Needed",
      filmDate: "12/20/2026",
      notes: "post Friday · Submitted through the form: https://drive.google.com/open?id=abc",
      moveFiles: ["https://drive.google.com/open?id=abc"],
    });
  });

  it("reads questions that mention the video, and ignores the submitter's own name", () => {
    const r = reelRow(
      ["Timestamp", "Your name", "What song is it?", "Who edited the video?", "Who filmed the video?", "When was the video filmed?", "Upload your reel"],
      ["t", "Sam", "Bad (Ateez)", "Lianna", "Huy", "12/1/2026", "https://drive.google.com/open?id=A, https://drive.google.com/open?id=B"],
    );
    expect(r).toMatchObject({
      key: "https://drive.google.com/open?id=A",
      name: "Bad (Ateez)",
      editor: "Lianna",
      filmer: "Huy",
      filmDate: "12/1/2026",
      notes: "Submitted through the form: https://drive.google.com/open?id=A · https://drive.google.com/open?id=B",
    });
  });

  it("tells Who is in this apart from Who led it, however it's worded", () => {
    const link = "https://drive.google.com/open?id=z";
    for (const q of ["Who is in this?", "Who's in it?", "Who’s in the reel?", "Who are in this reel? (leader too)", "Dancers", "Cast"]) {
      const r = reelRow(["Reel name", "Who led it?", q, "Upload"], ["Crow", "Lia", "Lia, Bea", link]);
      expect(r, q).toMatchObject({ lead: "Lia", cast: "Lia, Bea" });
    }
    // Other questions that mention the dancers stay where they were.
    expect(reelRow(["Reel name", "Anything else for the dancers?", "Upload"], ["Crow", "thanks", "https://drive.google.com/open?id=z"])).not.toHaveProperty("cast");
  });

  it("starts a raw reel at Editor Needed and an edited one at Completed, never reading the question as the editor", () => {
    const link = "https://drive.google.com/open?id=z";
    const headers = ["Reel name", "Is this raw or edited?", "Who edited it?", "Upload"];
    expect(reelRow(headers, ["Crow", "Raw", "", link])).toMatchObject({ editStatus: "Editor Needed" });
    expect(reelRow(headers, ["Crow", "Raw", "", link])).not.toHaveProperty("editor");
    expect(reelRow(headers, ["Crow", "Edited", "Jisoo", link])).toMatchObject({ editStatus: "Completed", editor: "Jisoo" });
    // Edited with no editor given: still Completed, Editor left blank.
    const r = reelRow(headers, ["Crow", "Edited", "", link]);
    expect(r).toMatchObject({ editStatus: "Completed" });
    expect(r).not.toHaveProperty("editor");
    // A form without either question: Not started, as before.
    expect(reelRow(["Reel name", "Upload"], ["Crow", link])).toMatchObject({ editStatus: "Not started" });
  });

  it("reads a question asked twice from the first answer that isn't blank", () => {
    const headers = ["Reel name", "Who edited it?", "Who edited it?", "Upload"];
    const link = "https://drive.google.com/open?id=z";
    expect(reelRow(headers, ["Crow", "", "Jisoo", link])).toMatchObject({ editStatus: "Completed", editor: "Jisoo" });
    expect(reelRow(headers, ["Crow", "N/A", "Jisoo", link])).toMatchObject({ editStatus: "Editor Needed" });
  });

  it("reads a question titled just Notes into Notes, before the link", () => {
    const r = reelRow(["Reel name", "Who edited it?", "Upload", "Notes"], ["Crow", "N/A", "https://drive.google.com/open?id=z", "post Friday please"]);
    expect(r?.notes).toBe("post Friday please · Submitted through the form: https://drive.google.com/open?id=z");
  });

  it("keeps a note that starts like a formula from hiding the link", () => {
    const r = reelRow(["Reel name", "Upload", "Notes"], ["=Crow", "https://drive.google.com/open?id=z", "- needs captions\n- post Friday"]);
    expect(r?.name).toBe("Crow");
    expect(r?.notes).toBe("needs captions\n- post Friday · Submitted through the form: https://drive.google.com/open?id=z");
  });

  it("doesn't take an editor question that mentions raw for the raw-or-edited one", () => {
    const r = reelRow(["Reel name", "Who edited it? (N/A if raw)", "Upload"], ["Crow", "Jane", "https://drive.google.com/open?id=z"]);
    expect(r).toMatchObject({ editStatus: "Completed", editor: "Jane" });
    expect(reelRow(["Reel name", "Is this raw or edited?", "Upload"], ["Crow", "Not edited", "https://drive.google.com/open?id=z"])).toMatchObject({ editStatus: "Editor Needed" });
  });

  it("with no raw-or-edited question, N/A in Who edited it? means raw", () => {
    const link = "https://drive.google.com/open?id=z";
    const headers = ["Reel name", "Who edited it?", "Upload"];
    for (const na of ["N/A", "n/a", "NA", "N/A.", "n.a.", "none", "n / a", "raw", "No", "not edited", "—", "N/A - raw", "n/a (raw)", "none – raw", "no editor", "not applicable", "No, raw"]) {
      const r = reelRow(headers, ["Crow", na, link]);
      expect(r, na).toMatchObject({ editStatus: "Editor Needed" });
      expect(r, na).not.toHaveProperty("editor");
    }
    expect(reelRow(headers, ["Crow", "Jisoo", link])).toMatchObject({ editStatus: "Completed", editor: "Jisoo" });
    // Names that only start like N/A are names.
    for (const name of ["Nathan", "Nora", "Na Yeon", "Noah"]) expect(reelRow(headers, ["Crow", name, link]), name).toMatchObject({ editStatus: "Completed", editor: name });
  });

  it("skips an answer with no name or no video", () => {
    expect(reelRow(FORM_HEADERS, ["t", "", "", "", "", "", "", "", "", "https://drive.google.com/open?id=abc", ""])).toBeNull();
    expect(reelRow(FORM_HEADERS, ["t", "", "Crow", "", "", "", "", "", "", "", ""])).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* The flow, with Discord and Apps Script faked                                */
/* -------------------------------------------------------------------------- */

function fakeEnv(kv: Record<string, string>): { env: Env; store: Map<string, string> } {
  const store = new Map(Object.entries(kv));
  const env = {
    GUILD_DANCE_ID: "G",
    DISCORD_BOT_TOKEN: "x",
    APPS_SCRIPT_URL: "https://script",
    APPS_SCRIPT_SECRET: "s",
    KV: {
      get: async (k: string, opts?: unknown) => {
        const v = store.get(k) ?? null;
        return opts === "json" && v ? JSON.parse(v) : v;
      },
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
      list: async (o?: { prefix?: string }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(o?.prefix ?? "")).map((name) => ({ name })), list_complete: true }),
    },
  } as unknown as Env;
  return { env, store };
}

function fakeWorld(channels: ChannelInfo[], sheet: { rows: ContentRow[]; responses: { headers: string[]; rows: { row: number; values: string[] }[] } | null }) {
  const added: any[] = [];
  const posted: any[] = [];
  const reads: any[] = [];
  const refuse: string[] = [];
  const latest: unknown[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (url === "https://script") {
      if (body.action === "readContent") {
        reads.push(body.params);
        const responses = sheet.responses && !body.params.skipResponses ? { tab: "Form Responses 1", headers: sheet.responses.headers, rows: sheet.responses.rows } : null;
        return new Response(JSON.stringify({ ok: true, data: { tab: "Project Management ", rows: sheet.rows, responses } }));
      }
      if (body.action === "addContent") {
        added.push(...body.params.rows);
        // The sheet keeps what it took, as the real one does.
        for (const a of body.params.rows) if (!refuse.length) sheet.rows.push(row(a.name, { notes: a.notes, editStatus: a.editStatus ?? "" }));
        return new Response(JSON.stringify({ ok: true, data: { added: body.params.rows.length - refuse.length, skipped: 0, failed: refuse } }));
      }
    }
    if (url.includes("/guilds/G/channels")) return new Response(JSON.stringify(channels));
    const member = url.match(/\/guilds\/G\/members\/(\w+)$/);
    if (member) return member[1]!.startsWith("gone") ? new Response("{}", { status: 404 }) : new Response(JSON.stringify({ nick: `Nick ${member[1]}` }));
    if (url.includes("/guilds/")) return new Response("[]");
    if (url.includes("/messages?limit=10")) return new Response(JSON.stringify(latest));
    if (url.includes("/channels/") && url.endsWith("/messages")) {
      posted.push({ url, body });
      return new Response(JSON.stringify({ id: "m" }));
    }
    return new Response("{}");
  });
  return { added, posted, reads, refuse, latest, sheet };
}

afterEach(() => vi.unstubAllGlobals());

const ON = { "config:features.mm_videos": "true" };

describe("the 15-minute check", () => {
  it("does nothing while switched off", async () => {
    const { env } = fakeEnv({});
    expect(await runVideosTick(env)).toEqual({ skipped: "switched off" });
  });

  it("first run: rows for Promoting, nothing for what's already Finished; then a ♦ arriving gets one", async () => {
    const { env, store } = fakeEnv(ON);
    const channels = [...cats, ch("1", "hands-up", "P"), ch("2", "♦・gala", "F"), ch("7", "genie", "P")];
    const world = fakeWorld(channels, { rows: [row("Genie (Girls Generation)", { type: "YT Cover" })], responses: null });
    const first = await runVideosTick(env, new Date("2026-12-27T15:00:00Z"));
    // Genie is in the sheet already (typed by hand): noted, not added.
    expect(first).toEqual({ dances: 1, reels: 0, noted: 2 });
    expect(world.added.map((r) => r.name)).toEqual(["Hands Up"]);
    expect(JSON.parse(store.get(SEEN_KEY)!).sort()).toEqual(["1", "7"]);
    expect(JSON.parse(store.get(NOTED_KEY)!)).toEqual(["2"]);

    channels.push(ch("8", "♦・winter-show", "F"));
    world.added.length = 0;
    expect(await runVideosTick(env)).toEqual({ dances: 1, reels: 0, noted: 0 });
    expect(world.added.map((r) => r.name)).toEqual(["Winter Show"]);
  });

  it("adds a channel that was noted in Finished at switch-on once it's in Promoting, and only once", async () => {
    const { env } = fakeEnv(ON);
    const channels = [...cats, ch("3", "meow", "F"), ch("7", "genie", "P")];
    const world = fakeWorld(channels, { rows: [row("Genie", { type: "YT Cover" })], responses: null });
    expect(await runVideosTick(env)).toEqual({ dances: 0, reels: 0, noted: 2 });
    channels[channels.length - 2] = ch("3", "meow", "P");
    expect(await runVideosTick(env)).toEqual({ dances: 1, reels: 0, noted: 0 });
    expect(world.added.map((r) => r.name)).toEqual(["Meow"]);
    // Genie matched a hand-typed row: nothing for it again, even once that row is posted.
    world.added.length = 0;
    world.sheet.rows[0]!.uploadDate = "12/30/2026";
    expect(await runVideosTick(env)).toEqual({ dances: 0, reels: 0, noted: 0 });
    expect(world.added).toEqual([]);
    // Moved to Promoting later: it gets its row.
    channels[channels.length - 1] = ch("9", "old-one", "P");
    expect(await runVideosTick(env)).toEqual({ dances: 1, reels: 0, noted: 0 });
    expect(world.added.map((r) => r.name)).toEqual(["Old One"]);
  });

  it("catches up once on a channel the older code noted in one list with the rest", async () => {
    // Written by the older code: Meow (noted in Finished, now in Promoting), Hands Up (has its row),
    // Genie (matched a hand row, since posted) and Crow (deleted by hand, then this runs once).
    const { env, store } = fakeEnv({ ...ON, [SEEN_KEY]: JSON.stringify(["3", "1", "7", "9"]) });
    const channels = [...cats, ch("3", "meow", "P"), ch("1", "hands-up", "P"), ch("7", "genie", "P"), ch("9", "old-one", "F")];
    const world = fakeWorld(channels, {
      rows: [row("Hands Up", { notes: "· https://discord.com/channels/G/1" }), row("Genie", { uploadDate: "12/1/2026" })],
      responses: null,
    });
    expect(await runVideosTick(env)).toEqual({ dances: 1, reels: 0, noted: 0 });
    expect(world.added.map((r) => r.name)).toEqual(["Meow"]);
    expect(store.get(NOTED_FIX_KEY)).toBeTruthy();
    // Old One, still in Finished with no row, is noted rather than seen.
    expect(JSON.parse(store.get(NOTED_KEY)!)).toEqual(["9"]);
    world.added.length = 0;
    world.sheet.rows.length = 0;
    // Only once: rows gone from the sheet don't come back.
    expect(await runVideosTick(env)).toEqual({ dances: 0, reels: 0, noted: 0 });
    expect(world.added).toEqual([]);
  });

  it("fills Who is in this with a bot-run dance's final dancers", async () => {
    const lock = { danceId: "d1", pool: ["u1", "gone2", "u3"], final: ["u1", "gone2"], names: { gone2: "Bea" }, pays: {}, updatedAt: "" };
    const { env } = fakeEnv({
      ...ON,
      [SEEN_KEY]: JSON.stringify([]),
      "dance:d1": JSON.stringify({ id: "d1", name: "Hands Up", artist: "MEOVV", leaderId: "u1", coLeaderIds: [] }),
      "dance-lineup:d1": JSON.stringify({ danceId: "d1", channel: { id: "1" } }),
      "dance-cast:d1": JSON.stringify(lock),
      "dance:d2": JSON.stringify({ id: "d2", name: "Genie", leaderId: "u3", coLeaderIds: [] }),
      "dance-lineup:d2": JSON.stringify({ danceId: "d2", channel: { id: "7" } }),
    });
    const world = fakeWorld([...cats, ch("1", "hands-up", "P"), ch("7", "genie", "P"), ch("9", "by-hand", "P")], { rows: [], responses: null });
    await runVideosTick(env, new Date("2026-12-27T15:00:00Z"));
    const by = Object.fromEntries(world.added.map((r) => [r.name, r]));
    // A member who left falls back to the name saved at lineup time.
    expect(by["Hands Up (MEOVV)"]).toMatchObject({ lead: "Nick u1", cast: "Nick u1, Bea" });
    // No lineup locked yet, or not the bot's dance: blank.
    expect(by["Genie"]).toMatchObject({ lead: "Nick u3" });
    expect(by["Genie"]).not.toHaveProperty("cast");
    expect(by["By Hand"]).not.toHaveProperty("cast");
  });

  it("adds a ♦ performance that arrives in Finished after the first run, once", async () => {
    const { env, store } = fakeEnv({ ...ON, [SEEN_KEY]: JSON.stringify(["1"]) });
    const channels = [...cats, ch("1", "hands-up", "F"), ch("8", "♦・winter-show", "F")];
    const world = fakeWorld(channels, { rows: [], responses: null });
    expect(await runVideosTick(env)).toEqual({ dances: 1, reels: 0, noted: 0 });
    expect(world.added).toEqual([expect.objectContaining({ name: "Winter Show", type: "YT Cover", notes: expect.stringMatching(/^Performance/) })]);
    world.added.length = 0;
    await runVideosTick(env);
    expect(world.added).toEqual([]);
    // Hands Up, seen by older code in Finished with no row, is moved to the noted list once.
    expect(JSON.parse(store.get(SEEN_KEY)!)).toEqual(["8"]);
    expect(JSON.parse(store.get(NOTED_KEY)!)).toEqual(["1"]);
  });

  it("copies each form answer once: one already in the sheet's Notes is left", async () => {
    const { env } = fakeEnv({ ...ON, [SEEN_KEY]: "[]" });
    const responses = {
      headers: FORM_HEADERS,
      rows: [
        { row: 2, values: ["t", "", "Crow", "Lianna", "", "", "", "https://drive.google.com/open?id=1", ""] },
        { row: 3, values: ["t", "", "", "", "", "", "", "", ""] },
      ],
    };
    const sheet = { rows: [] as ContentRow[], responses };
    const world = fakeWorld(cats, sheet);
    expect(await runVideosTick(env)).toEqual({ dances: 0, reels: 1, noted: 0 });
    sheet.rows.push(row("Crow", { notes: world.added[0].notes }));
    responses.rows.push({ row: 4, values: ["t", "", "Bad", "Huy", "", "", "", "https://drive.google.com/open?id=2", ""] });
    world.added.length = 0;
    expect(await runVideosTick(env)).toEqual({ dances: 0, reels: 1, noted: 0 });
    expect(world.added.map((r) => r.name)).toEqual(["Bad"]);
  });

  it("tells directors about a row the sheet refused", async () => {
    const { env } = fakeEnv({ ...ON, [SEEN_KEY]: "[]", "config:directors": "D" });
    const world = fakeWorld([...cats, ch("1", "hands-up", "P")], { rows: [], responses: null });
    world.refuse.push("Hands Up: The data you entered in cell G9 violates the data validation rules");
    const r = await runVideosTick(env);
    expect(r.failed).toHaveLength(1);
  });
});

describe("the Sunday list", () => {
  const settings = JSON.stringify({ sheetUrl: "https://sheet", reminderChannelId: "R", posterId: "T" });

  it("goes out on Sunday from 6 PM, once, tagging only Tessie", async () => {
    const { env } = fakeEnv({ ...ON, "config:videos": settings });
    const world = fakeWorld(cats, { rows: [row("Crow", { editStatus: "Not started" }), row("Old", { editStatus: "Completed", uploadDate: "5/1/2025" })], responses: null });
    expect(await videosSunday(env, new Date("2026-12-26T23:30:00Z"))).toEqual({ skipped: "not Sunday evening" });
    // 5:45 PM in New York.
    expect(await videosSunday(env, new Date("2026-12-27T22:45:00Z"))).toEqual({ skipped: "not Sunday evening" });
    expect(await videosSunday(env, new Date("2026-12-27T23:00:00Z"))).toEqual({ waiting: 1 });
    expect(await videosSunday(env, new Date("2026-12-27T23:15:00Z"))).toEqual({ skipped: "already sent today" });
    expect(world.posted).toHaveLength(1);
    expect(world.posted[0].url).toContain("/channels/R/messages");
    expect(world.posted[0].body.allowed_mentions).toEqual({ parse: [], users: ["T"] });
  });

  it("is skipped while off, or with no channel set", async () => {
    expect(await videosSunday(fakeEnv({}).env, new Date("2026-12-27T23:00:00Z"))).toEqual({ skipped: "switched off" });
    fakeWorld(cats, { rows: [], responses: null });
    expect(await videosSunday(fakeEnv(ON).env, new Date("2026-12-27T23:00:00Z"))).toEqual({ skipped: "no reminder channel set" });
  });
});

describe("Friday's Submit a reel reminder", () => {
  const settings = JSON.stringify({ formUrl: "https://forms.gle/x", buttonChannelId: "B" });
  // Friday Jan 1 2027, 12:15 PM in New York.
  const friday = new Date("2027-01-01T17:15:00Z");

  it("posts the button again when the newest message isn't it", async () => {
    const { env, store } = fakeEnv({ ...ON, "config:videos": settings });
    const world = fakeWorld(cats, { rows: [], responses: null });
    world.latest.push({ id: "1", content: "anyone free saturday?", author: { id: "u" } });
    expect(await videosFriday(env, new Date("2027-01-01T16:45:00Z"))).toEqual({ skipped: "not Friday" });
    expect(await videosFriday(env, friday)).toEqual({ posted: true });
    expect(world.posted[0].url).toContain("/channels/B/messages");
    expect(world.posted[0].body.content).toBe("To upload content for shorts/reels/TikTok, please click on this button:");
    expect(JSON.stringify(world.posted[0].body.components)).toContain("https://forms.gle/x");
    expect(store.get(FRIDAY_LAST_KEY)).toBe("2027-01-01");
    expect(await videosFriday(env, friday)).toEqual({ skipped: "already checked today" });
  });

  it("leaves it when the newest message already has the button", async () => {
    const { env } = fakeEnv({ ...ON, "config:videos": settings });
    const world = fakeWorld(cats, { rows: [], responses: null });
    // Pinning it made Discord post "pinned a message" (type 6) under it: that doesn't count.
    world.latest.push({ id: "2", type: 6 }, { id: "1", type: 0, components: [{ type: 1, components: [{ type: 2, style: 5, url: "https://forms.gle/x" }] }] });
    expect(await videosFriday(env, friday)).toEqual({ posted: false });
    expect(world.posted).toEqual([]);
  });
});

describe("the pinned Submit a reel post", () => {
  it("puts new words on the post already up, without pinging Tessie, and leaves it once they match", async () => {
    const { env } = fakeEnv({ ...ON, "config:videos": JSON.stringify({ formUrl: "https://forms.gle/x", buttonChannelId: "B" }), "pinned:reel-submit": JSON.stringify({ channelId: "B", messageId: "M" }) });
    let content = "🎬 **Made a reel for RISK?**\nold words";
    const edits: any[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/channels/B/messages/M") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        edits.push(body);
        content = body.content;
        return new Response(JSON.stringify({ id: "M", content }));
      }
      if (url.endsWith("/channels/B/messages/M")) return new Response(JSON.stringify({ id: "M", content }));
      return new Response("{}");
    });
    await keepReelPin(env);
    expect(edits).toHaveLength(1);
    expect(edits[0].content).toBe(REEL_PIN_TEXT);
    expect(edits[0].content).toContain("If your project is time-critical, please also DM Tessie directly!");
    expect(edits[0].allowed_mentions).toEqual({ parse: [] });
    await keepReelPin(env);
    expect(edits).toHaveLength(1);
  });
});

describe("a tab for each year", () => {
  it("writes to the first tab in 2026, and to each year's own tab from 2027", async () => {
    const { env } = fakeEnv({ ...ON, [SEEN_KEY]: "[]" });
    const world = fakeWorld([...cats, ch("1", "hands-up", "P")], { rows: [], responses: null });
    await runVideosTick(env, new Date("2026-12-29T15:00:00Z"));
    expect(world.reads[0]).toMatchObject({ year: "2026", newYear: false });
    await runVideosTick(env, new Date("2027-01-01T15:00:00Z"));
    expect(world.reads[1]).toMatchObject({ year: "2027", newYear: true });
  });
});

describe("/dance videos", () => {
  it("refuses a link that isn't https, changing nothing", async () => {
    const { env, store } = fakeEnv({});
    expect(await videosSetup(env, { formUrl: "forms.gle/x", switchedOn: true })).toMatch(/should start with https/);
    expect(store.size).toBe(0);
  });

  it("saves the settings, switches on, and reports the sheet", async () => {
    const { env, store } = fakeEnv({});
    fakeWorld(cats, { rows: [row("Crow", { editStatus: "Not started" })], responses: null });
    const text = await videosSetup(env, { switchedOn: true, reminderChannelId: "R", posterId: "T" });
    expect(store.get("config:features.mm_videos")).toBe("true");
    expect(JSON.parse(store.get("config:videos")!)).toMatchObject({ reminderChannelId: "R", posterId: "T" });
    expect(text).toContain("M&M videos are on");
    expect(text).toContain("1 video isn't posted (no Upload Date) or Dropped yet");
    expect(text).toContain("No form answers tab yet");
    expect(text).toContain("No Submit a reel button yet");
  });

  it("finds the form answers tab once the form is linked", async () => {
    const { env } = fakeEnv({});
    fakeWorld(cats, { rows: [], responses: { headers: FORM_HEADERS, rows: [] } });
    const text = await videosSetup(env, { switchedOn: true });
    expect(text).toContain('The reel form\'s answers are in tab "Form Responses 1"');
    expect(text).not.toContain("No form answers tab yet");
  });

  it("starts afresh when pointed at a different sheet", async () => {
    const { env, store } = fakeEnv({ [SEEN_KEY]: '["1"]', "config:videos": JSON.stringify({ sheetUrl: "https://copy" }) });
    fakeWorld(cats, { rows: [], responses: null });
    await videosSetup(env, { reminderChannelId: "R" });
    expect(store.get(SEEN_KEY)).toBe('["1"]');
    const text = await videosSetup(env, { sheetUrl: "https://real" });
    expect(store.has(SEEN_KEY)).toBe(false);
    expect(text).toContain("starts afresh");
  });
});
