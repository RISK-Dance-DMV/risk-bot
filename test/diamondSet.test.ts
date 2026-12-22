/** Diamonds sets: the rules (diamondSet.ts). The flow is tested in danceFlow.test.ts. */
import { describe, expect, it } from "vitest";
import { checkSongName, mergeSignups, parseChannelLink, setSongMembers, setStage, songRoleName, startCast, type SongRecord } from "../src/dances/diamondSet";

const now = new Date("2099-01-01T12:00:00Z");
const song = (name: string, members: string[] = []): SongRecord => ({ id: name, name, members, by: "1", at: "" });

describe("parseChannelLink", () => {
  it("reads a forum post, a thread with a message, and refuses anything else", () => {
    expect(parseChannelLink("https://discord.com/channels/13644219498073/55500000001")).toEqual({ guildId: "13644219498073", channelId: "55500000001" });
    expect(parseChannelLink(" https://discord.com/channels/13644219498073/55500000001/66600000001 ")).toEqual({ guildId: "13644219498073", channelId: "55500000001" });
    expect(parseChannelLink("https://ptb.discord.com/channels/13644219498073/55500000001")).not.toBeNull();
    expect(parseChannelLink("https://example.com/channels/1/2")).toBeNull();
    expect(parseChannelLink("perf-opportunities")).toBeNull();
  });
});

describe("mergeSignups", () => {
  it("before the role: new sign-ups come in ticked; after: unticked; someone unticked stays unticked", () => {
    let cast = startCast("d", now);
    cast = mergeSignups(cast, [{ userId: "a", name: "A" }, { userId: "b", name: "B" }], now);
    expect(cast.pool).toEqual(["a", "b"]);
    expect(cast.final).toEqual(["a", "b"]);
    cast = { ...cast, final: ["a"] };
    expect(mergeSignups(cast, [{ userId: "a", name: "A" }, { userId: "b", name: "B" }], now)).toBe(cast);
    const locked = { ...cast, locked: { by: "1", at: "" } };
    const late = mergeSignups(locked, [{ userId: "c", name: "C" }], now);
    expect(late.pool).toEqual(["a", "b", "c"]);
    expect(late.final).toEqual(["a"]);
    expect(late.names.c).toBe("C");
  });
});

describe("songs", () => {
  it("names: tidied, not empty, not a repeat, not too long", () => {
    expect(checkSongName("  Bad  ", [])).toEqual({ ok: true, name: "Bad" });
    expect(checkSongName(" ", []).ok).toBe(false);
    expect(checkSongName("bad", [song("Bad")]).ok).toBe(false);
    expect(checkSongName("x".repeat(41), []).ok).toBe(false);
    expect(songRoleName("INFINITE", "Bad")).toBe("INFINITE · Bad");
    expect(songRoleName("x".repeat(90), "y".repeat(40))).toHaveLength(100);
  });

  it("a dropdown's ticks: only final dancers, and people not on the dropdown stay", () => {
    const cast = { ...startCast("d", now), pool: ["a", "b", "c", "z"], final: ["a", "b", "c", "z"] };
    expect(setSongMembers(song("Bad", ["a", "z"]), cast, ["a", "b", "c"], ["b"])).toEqual(["z", "b"]);
    expect(setSongMembers(song("Bad", []), { ...cast, final: ["a"] }, ["a", "b"], ["a", "b"])).toEqual(["a"]);
  });
});

describe("setStage", () => {
  const dance = { leaderId: "9", name: "INFINITE" };
  it("follows the cast: sign-ups, roles, final check, done", () => {
    expect(setStage(dance, null, 3, null).stage).toBe("Sign-ups");
    const locked = { ...startCast("d", now), locked: { by: "1", at: "" } };
    expect(setStage(dance, locked, 3, null).stage).toBe("Roles");
    expect(setStage(dance, { ...locked, finalCheck: { at: "" } }, 3, null).next).toContain("I confirm");
    expect(setStage(dance, { ...locked, finished: { by: "1", at: "" } }, 3, null).stage).toBe("Done");
  });
});

describe("set panel", () => {
  it("links the studio how-to in #dance-leader-resources", async () => {
    const { setPanelPayload } = await import("../src/dances/diamondSet");
    const { LEADER_RESOURCES_CHANNEL } = await import("../src/dances/lock");
    const cast = { ...startCast("d", now), pool: ["a"], final: ["a"], locked: { by: "1", at: "" } };
    const words = { deadline: "Fri Jan 9", deadlinePassed: false, timeline: "Jan 10 to Mar 14", ready: [], todo: [], signedUp: ["a"] };
    const p = setPanelPayload({ name: "Set", deposit: 20 }, cast, [], words, null, (a) => a, undefined, false, null);
    expect(p.content).toContain(`<#${LEADER_RESOURCES_CHANNEL}>`);
    expect(LEADER_RESOURCES_CHANNEL).toBe("1585082124724084776");
  });
});
