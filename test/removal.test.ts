import { describe, expect, it } from "vitest";
import { cyclesPingText, cyclesRemovalMonth, removalCandidates, removalDay, removalListText, stopHolds } from "../src/activity/removal";
import type { ClockLine } from "../src/activity/clock";

const line = (userId: string, months: number | null, extra: Partial<ClockLine> = {}): ClockLine => ({
  userId, name: `N${userId}`, lastDancer: null, lastMM: null, months, stage: null, ...extra,
});

describe("9c: removal rules", () => {
  it("who's heading for removal, and when", () => {
    const cs = removalCandidates([line("a", 7), line("b", 8), line("c", 12), line("d", 8, { holding: "Genie" }), line("e", null)], "2027-02", 9, {}, {});
    // b: last active June → March 1. c: 12 months (last active Feb 2026) → Nov 1, already past, so listed now.
    expect(cs.map((c) => [c.userId, c.on])).toEqual([["c", "2026-11"], ["b", "2027-03"]]);
  });

  it("removal never comes sooner than three days after the list", () => {
    expect(removalDay("2027-03", "2027-02-26")).toBe("2027-03-01");
    expect(removalDay("2027-03", "2027-02-28")).toBe("2027-03-03");
    expect(removalDay("2026-12", "2027-02-10")).toBe("2027-02-13");
  });

  it("Clubs: the next 1st, or the one after if that's under two weeks away", () => {
    expect(cyclesRemovalMonth("2027-02-10")).toBe("2027-03");
    expect(cyclesRemovalMonth("2027-02-20")).toBe("2027-04");
  });

  it("Stop: months until next month's list; cycles until another miss", () => {
    const stop = { last: "2026-06", on: "2027-03", by: "9", at: "" };
    expect(stopHolds(stop, { why: "months", last: "2026-06", on: "2027-03" })).toBe(true);
    expect(stopHolds(stop, { why: "months", last: "2026-06", on: "2027-04" })).toBe(false);
    // A new round (active again, then quiet) isn't held by an old stop.
    expect(stopHolds(stop, { why: "months", last: "2026-09", on: "2027-06" })).toBe(false);
    const cs = removalCandidates([line("b", 8)], "2027-02", 9, { b: stop }, {});
    expect(cs[0]!.on).toBe("2027-04");

    const cstop = { misses: 3, by: "9", at: "" };
    expect(stopHolds(cstop, { why: "cycles", on: "2027-03", misses: 3 })).toBe(true);
    expect(stopHolds(cstop, { why: "cycles", on: "2027-03", misses: 4 })).toBe(false);
  });

  it("Clubs are listed only once pinged; the earlier date wins", () => {
    const flags = { x: { misses: 3, on: "2027-03", flaggedAt: "" } };
    expect(removalCandidates([line("x", 2)], "2027-02", 9, {}, flags)).toEqual([]);
    const pinged = { x: { ...flags.x, pingedAt: "t" } };
    expect(removalCandidates([line("x", 2)], "2027-02", 9, {}, pinged)).toMatchObject([{ userId: "x", why: "cycles", on: "2027-03", misses: 3 }]);
  });

  it("wording", () => {
    expect(cyclesPingText("2027-03", "<@x>")).toBe(
      "Hi <@x>! You've missed 3 trainee cycles without an excuse, so you'll be removed from the RISK dance server on **Mon, March 1, 2027**. If something isn't right, or you'd like to talk it over, reach out to a director before then.",
    );
    const text = removalListText(removalCandidates([line("b", 8)], "2027-02", 9, {}, {}), "2027-02-26");
    expect(text).toContain("<@b>: 8 months since their last activity. Removed on **Mon, March 1, 2027**.");
  });
});
