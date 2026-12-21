/** Dance leader tools, step 3: scheduling and lock rules. */
import { describe, expect, it } from "vitest";
import {
  addDancers,
  castDiff,
  castFromLineup,
  lockMorningActions,
  parseDollars,
  schedulingPanel,
  setFinal,
  type CastRecord,
} from "../src/dances/lock";
import { emptyLineup } from "../src/dances/lineup";

const NOW = new Date("2027-01-05T13:40:00Z");
const cast = (over: Partial<CastRecord> = {}): CastRecord => ({
  danceId: "d", pool: ["a", "b"], final: ["a", "b"], names: { a: "Ann", b: "Bo" }, pays: {}, updatedAt: "", ...over,
});
const withChannel = { ...emptyLineup("d"), picked: ["a"], channel: { id: "c", name: "genie", at: "2027-01-01T10:00:00Z" } };

describe("the cast", () => {
  it("starts as the approved lineup", () => {
    const c = castFromLineup({ ...emptyLineup("d"), picked: ["a", "x"], approved: { by: "9", at: "", picked: ["a", "x"] } }, NOW);
    expect(c.final).toEqual(["a", "x"]);
    expect(c.pool).toEqual(["a", "x"]);
  });

  it("unticking keeps people in the pool so they can be ticked again", () => {
    const c = setFinal(cast(), ["b"], NOW);
    expect(c.final).toEqual(["b"]);
    expect(c.pool).toEqual(["a", "b"]);
    expect(setFinal(c, ["a", "b"], NOW).final).toEqual(["a", "b"]);
  });

  it("people past the dropdown's 25 aren't dropped by a change to the dropdown", () => {
    const pool = Array.from({ length: 30 }, (_, i) => `p${i}`);
    const c = setFinal(cast({ pool, final: [...pool] }), pool.slice(1, 25), NOW);
    expect(c.final).toHaveLength(29);
    expect(c.final).not.toContain("p0");
    expect(c.final).toContain("p29");
  });

  it("adding someone puts them in both, once", () => {
    const c = addDancers(cast(), [{ id: "z", name: "Zed" }, { id: "a", name: "Ann" }], NOW);
    expect(c.pool).toEqual(["a", "b", "z"]);
    expect(c.final).toEqual(["a", "b", "z"]);
  });

  it("diffs who was added and removed", () => {
    expect(castDiff(["a", "b"], ["b", "c"])).toEqual({ added: ["c"], removed: ["a"] });
  });

  it("reads dollar amounts", () => {
    expect(parseDollars("0")).toBe(0);
    expect(parseDollars("$12.50")).toBe(12.5);
    expect(parseDollars("lots")).toBeNull();
    expect(parseDollars("-5")).toBeNull();
    expect(parseDollars("5000")).toBeNull();
  });
});

describe("the panel", () => {
  const ids = (a: string) => `dance|${a}|d`;
  it("before the lock: green Lock first, the grey edge cases, red Cancel", () => {
    const p = schedulingPanel({ name: "Genie" }, cast(), "c", "https://sheet", ids);
    const json = JSON.stringify(p.components);
    expect(json.indexOf("dance|lock|d")).toBeLessThan(json.indexOf("dance|final|d"));
    expect(json).toContain("dance|cancel|d");
    expect(p.content).toContain("[booking sheet](https://sheet)");
    expect(p.content).toContain("**Only if the lineup needs to change:**");
  });

  it("after the lock: no Lock or Cancel, changes still possible", () => {
    const p = schedulingPanel({ name: "Genie" }, cast({ locked: { by: "1", at: "" }, roleId: "r" }), "c", null, ids);
    const json = JSON.stringify(p.components);
    expect(json).not.toContain("dance|lock|d");
    expect(json).not.toContain("dance|cancel|d");
    expect(json).toContain("dance|final|d");
    expect(p.content).toContain("the role follows right away");
  });
});

describe("the morning job", () => {
  const dance = { startsOn: "2027-01-10", endsOn: "2027-02-20" };
  it("reminds to schedule two days after the channel, once", () => {
    expect(lockMorningActions(dance, withChannel, null, {}, new Date("2027-01-02T13:40:00Z"))).toEqual([]);
    expect(lockMorningActions(dance, withChannel, null, {}, new Date("2027-01-03T13:40:00Z"))).toEqual(["schedule-reminder"]);
    expect(lockMorningActions(dance, withChannel, null, { scheduleReminderAt: "x" }, new Date("2027-01-04T13:40:00Z"))).toEqual([]);
  });

  it("nudges to lock from the first rehearsal, adding the AD from the third day, once a day", () => {
    const m = { scheduleReminderAt: "x" };
    expect(lockMorningActions(dance, withChannel, null, m, new Date("2027-01-10T13:40:00Z"))).toEqual(["lock-nudge"]);
    expect(lockMorningActions(dance, withChannel, null, { ...m, lockNudgeDay: "2027-01-10" }, new Date("2027-01-10T20:00:00Z"))).toEqual([]);
    expect(lockMorningActions(dance, withChannel, null, m, new Date("2027-01-12T13:40:00Z"))).toEqual(["lock-nudge-ad"]);
    expect(lockMorningActions(dance, withChannel, null, m, new Date("2027-01-12T13:40:00Z"), "2027-01-11")).toEqual(["lock-nudge"]);
  });

  it("never reminds an old channel, and stops nudging after the dance's dates", () => {
    expect(lockMorningActions(dance, withChannel, null, {}, new Date("2027-01-06T13:40:00Z"))).toEqual([]);
    expect(lockMorningActions(dance, withChannel, null, { scheduleReminderAt: "x" }, new Date("2027-02-21T13:40:00Z"))).toEqual([]);
  });

  it("stops once locked or cancelled, and never before the channel", () => {
    const late = new Date("2027-01-20T13:40:00Z");
    expect(lockMorningActions(dance, withChannel, cast({ locked: { by: "1", at: "" } }), {}, late)).toEqual([]);
    expect(lockMorningActions(dance, withChannel, cast({ cancelled: { by: "1", at: "" } }), {}, late)).toEqual([]);
    expect(lockMorningActions(dance, emptyLineup("d"), null, {}, late)).toEqual([]);
  });
});
