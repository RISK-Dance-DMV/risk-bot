import { describe, expect, it } from "vitest";
import { loadPast, looseKey, matchName, monthEnd, PAST_DANCES, type MemberLike } from "../src/dances/pastDances";

const m = (id: string, username: string, nick?: string, global_name?: string): MemberLike => ({ user: { id, username, global_name: global_name ?? null }, nick: nick ?? null });

describe("past dances", () => {
  it("names are compared loosely: emojis, symbols, spaces, capitals and fancy fonts don't matter", () => {
    expect(looseKey("Mimi 🌸")).toBe("mimi");
    expect(looseKey("𝓜𝓲𝓶𝓲")).toBe("mimi");
    expect(looseKey("Ｍｉｍｉ")).toBe("mimi");
    expect(looseKey("Carter:)")).toBe("carter");
    expect(looseKey("Clará")).toBe("clara");
  });

  it("matches nickname, display name or @username; a part in brackets; then a unique start", () => {
    const members = [
      m("1", "aneesa.k", "Seto Kaiba"),
      m("2", "gary99", "Gabe"),
      m("3", "mimi_x", "𝓜𝓲𝓶𝓲 🌸"),
      m("4", "carterw", undefined, "Carter"),
      m("5", "lianna.dance"),
      m("6", "avi1", "Avi"),
      m("7", "avi2", "Avi"),
      { user: { id: "8", username: "botty", bot: true }, nick: "Tay" },
    ];
    expect(matchName("Seto Kaiba", members)).toEqual({ kind: "one", userId: "1" });
    expect(matchName("Gabriel (Gary)", members)).toEqual({ kind: "one", userId: "2", guess: true });
    expect(matchName("Mimi", members)).toEqual({ kind: "one", userId: "3" });
    expect(matchName("Carter:)", members)).toEqual({ kind: "one", userId: "4" });
    expect(matchName("Lianna", members)).toEqual({ kind: "one", userId: "5", guess: true });
    expect(matchName("Avi", members)).toEqual({ kind: "many", userIds: ["6", "7"] });
    expect(matchName("Tay", members)).toEqual({ kind: "none" });
    expect(matchName("Ro", members)).toEqual({ kind: "none" });
  });

  it("loading lists what didn't match, and a dance counts until 6 months after its month", () => {
    const res = loadPast([{ dance: "X", month: "2026-11", names: ["Mimi", "Nobody", "Mimi"] }], [m("3", "mimi")], new Date("2026-12-22T00:00:00Z"));
    expect(res.loaded.dances).toEqual([{ dance: "X", month: "2026-11", userIds: ["3"] }]);
    expect(res.unmatched).toEqual(["Nobody (X)"]);
    expect(loadPast([{ dance: "Y", month: "2026-11", names: ["Lia"] }], [m("5", "lianna.dance")], new Date()).guesses).toEqual([{ name: "Lia", userId: "5" }]);
    expect(new Date(monthEnd("2026-11")).toISOString()).toBe("2026-11-30T23:59:59.999Z");
    expect(new Date(monthEnd("2026-12")).toISOString()).toBe("2026-12-31T23:59:59.999Z");
    expect(PAST_DANCES.every((d) => /^\d{4}-\d{2}$/.test(d.month) && d.names.length > 0)).toBe(true);
  });
});
