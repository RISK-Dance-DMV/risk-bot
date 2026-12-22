import { describe, expect, it } from "vitest";
import { parseSubunits, wantedSubunits } from "../src/activity/subunits";

const row = (subunit: string, status = "Active") => ({ subunit, status });

describe("the Directory's subunit column follows the roles", () => {
  it("reads the sheet's words", () => {
    expect(parseSubunits("Heart, Spade, Diamond")).toEqual(["Heart", "Spade", "Diamond"]);
    expect(parseSubunits("Hearts,spade")).toEqual(["Heart", "Spade"]);
    expect(parseSubunits("")).toEqual([]);
    expect(parseSubunits("Primarily M&M")).toBeNull();
    expect(parseSubunits("Here to help with anything but dance")).toBeNull();
  });

  it("keeps the order, adds at the end, drops what's gone", () => {
    expect(wantedSubunits(row("Heart, Diamond"), ["Heart", "Spade", "Diamond"])).toBe("Heart, Diamond, Spade");
    expect(wantedSubunits(row("Club"), ["Club", "Heart"])).toBe("Club, Heart");
    expect(wantedSubunits(row("Club, Heart"), ["Heart"])).toBe("Heart");
    expect(wantedSubunits(row(""), ["Club"])).toBe("Club");
    expect(wantedSubunits(row("Heart, Spade, Diamond"), ["Diamond", "Spade", "Heart"])).toBeNull();
  });

  it("leaves alone: other words, Floating, no roles", () => {
    expect(wantedSubunits(row("Primarily M&M"), ["Heart"])).toBeNull();
    expect(wantedSubunits(row("Club", "Floating"), ["Heart"])).toBeNull();
    expect(wantedSubunits(row("Heart, Spade"), [])).toBeNull();
  });

  it("graduates: Club off, Graduate on, and Graduate is kept afterwards", () => {
    expect(wantedSubunits(row("Club"), [], true)).toBe("Graduate");
    expect(wantedSubunits(row("Club, Heart"), ["Heart"], true)).toBe("Heart, Graduate");
    expect(wantedSubunits(row("Graduate"), [])).toBeNull();
    expect(wantedSubunits(row("Heart, Graduate"), ["Heart"])).toBeNull();
  });
});
