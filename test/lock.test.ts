/** Dance leader tools, step 3: scheduling and lock rules. */
import { describe, expect, it } from "vitest";
import {
  addDancers,
  castDiff,
  castFromLineup,
  LEADER_RESOURCES_CHANNEL,
  lockMorningActions,
  lockNudgePayload,
  parseDollars,
  schedulingPanel,
  setFinal,
  type CastRecord,
} from "../src/dances/lock";
import { emptyLineup } from "../src/dances/lineup";
import { withIntro } from "../src/dances/dance";
import { finalCheckPayload, finishedNote } from "../src/dances/finish";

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

describe("the control panel's intro with a big cast (Discord's 2000 limit)", () => {
  const dance = { name: "Bad Idea" };
  const url = "https://docs.google.com/spreadsheets/d/1hhJ9FC8f_XR3-u_HZjaZXOa53kCgvMzSCQzKHqtoBbs/edit#gid=123456789";
  const big = (n: number, adjusted: number, over: Partial<CastRecord> = {}): CastRecord => {
    const ids = Array.from({ length: n }, (_, i) => `${100000000000000000 + i}`);
    return cast({ pool: ids, final: ids, pays: Object.fromEntries(ids.slice(0, adjusted).map((id) => [id, 0])), ...over });
  };
  const money = { line: "💸 Studios booked so far (from the booking sheet): **$480** · Deposits cover: **$700** ($35 × 20 paying dancers)", warning: "⚠ couldn't read Winter 2027 rows 7, 9, 12 (date)" };
  // As panelPayload draws it: while scheduling, the steps stand in for the intro's booking line.
  const draw = (c: CastRecord) => withIntro(dance, url, (compact) => schedulingPanel(dance, c, "ch", url, (a) => a, money, compact).content ?? "", undefined, !!(c.locked || c.cancelled), null, !(c.locked || c.cancelled));

  it("small cast: the full intro; while scheduling, the steps replace the intro's booking line", () => {
    const out = draw(big(6, 1));
    expect(out).toContain("Come back here to do every next step in the bot.");
    expect(out).not.toContain("🏠 **Figuring out locations?**");
    expect(out).toContain("Schedule however works for you, but **log every booked studio in the");
    expect(out).toContain("4️⃣ **Post it** in <#ch>");
    // Once locked, the intro's booking line is back.
    const locked = draw(big(6, 1, { locked: { by: "1", at: "x" } }));
    expect(locked).toContain("🏠 **Figuring out locations?**");
    // The full intro, with its why, still fits once locked.
    expect(locked).toContain("**Why are you asked to log it here?**");
    expect(out).toContain("**Why are you asked to log it here?**\n1️⃣ Deposits, payments and studio costs stay well-managed.");
    expect(out).toContain("👉 **What to do now: scheduling**");
  });

  it("big casts at every stage: always fits, never cut, and the steps still show", () => {
    for (const over of [{}, { locked: { by: "1", at: "x" } }, { locked: { by: "1", at: "x" }, finalCheck: { at: "x" } }]) {
      for (const [n, adj] of [[10, 5], [20, 20], [25, 5], [30, 0], [40, 40]] as const) {
        const out = draw(big(n, adj, over));
        expect(out.length).toBeLessThanOrEqual(2000);
        expect(out.endsWith("…")).toBe(false);
        expect(out).toContain("# 🎛️ Bad Idea: control panel");
        expect(out).toContain("🛠️ **Only if the lineup needs to change");
        expect(out).toContain(`<#${LEADER_RESOURCES_CHANNEL}>`);
      }
    }
    // Names give way to counts only when needed; the list under the panel still has them.
    expect(draw(big(40, 40))).toContain("**Final dancers (40)**: ticked in the Final dancers list below.");
  });
});

describe("tagging messages point back to the control panel", () => {
  const d = { name: "Genie", test: true, leaderId: "1", coLeaderIds: [] };
  it("the lock nudge has no button, and no broken link without a panel", () => {
    const withPanel = lockNudgePayload(d, false, [], "https://discord.com/channels/1/2/3");
    expect(withPanel.components ?? []).toEqual([]);
    expect(withPanel.content).toContain("[Go to your control panel](https://discord.com/channels/1/2/3)");
    expect(lockNudgePayload(d, false, [], "").content).not.toContain("](");
    // The refund line only when there's a deposit.
    expect(lockNudgePayload({ ...d, deposit: 0 }, false, [], "").content).not.toContain("refunds");
    expect(lockNudgePayload({ ...d, deposit: 20 }, false, [], "").content).toContain("deposit refunds are held back");
  });
  it("a $0 dance with nothing booked: no cost line and no Manually adjust payment", () => {
    const c = cast({ pool: ["1", "2"], final: ["1", "2"] });
    const money = { line: "💸 Studios booked so far (from the booking sheet): **$0** · no deposits for this dance" };
    for (const over of [{}, { locked: { by: "1", at: "x" } }, { locked: { by: "1", at: "x" }, finalCheck: { at: "x" } }]) {
      const free = schedulingPanel(d, { ...c, ...over }, "ch", null, (a) => a, money, false, true);
      expect(free.content).not.toContain("💸");
      expect(free.content).not.toContain("Manually adjust payment");
      expect(JSON.stringify(free.components)).not.toContain('"adjust"');
      const paid = schedulingPanel(d, { ...c, ...over }, "ch", null, (a) => a, money);
      expect(paid.content).toContain("💸");
      expect(JSON.stringify(paid.components)).toContain('"adjust"');
    }
  });
  it("the final check keeps the way to the confirm button even with many studios", () => {
    const ids = Array.from({ length: 35 }, (_, i) => `${100000000000000000 + i}`);
    const rehearsals = Array.from({ length: 40 }, (_, i) => ({ date: `2027-01-${String((i % 28) + 1).padStart(2, "0")}`, start: "2pm", end: "4:30pm", studio: "Dance Loft Studio 4 (the big one upstairs)", cost: 145, dance: "Genie" }));
    const out = finalCheckPayload(d, cast({ pool: ids, final: ids }), rehearsals as never, "https://docs.google.com/spreadsheets/d/x/edit", "https://discord.com/channels/1/2/3");
    expect(out.content!.length).toBeLessThanOrEqual(2000);
    expect(out.content).toContain("[Go to your control panel](https://discord.com/channels/1/2/3)");
    expect(out.content).toContain("…and more in the booking sheet");
    expect(JSON.stringify(out.components)).not.toContain("confirm");
  });
});

describe("$0 dances don't talk about deposits", () => {
  it("the finished note has no deposit line for a $0 dance", () => {
    expect(finishedNote({ name: "Genie", deposit: 0 }, "1", [], true).content).toBe("🎬 **Genie** is finished. <@1> finished it: the dance role is deleted.");
    expect(finishedNote({ name: "Genie", deposit: 20 }, "1", [], true).content).toContain("#member-deposits");
    // With stage posts on, the note is the Done stage post (a Diamonds set keeps its own).
    expect(finishedNote({ name: "Genie", deposit: 0 }, "1", [], true, true).content).toBe("📍 **Now: 🎬 Done**\n🎬 **Genie** is finished. <@1> finished it: the dance role is deleted.");
    expect(finishedNote({ name: "Set", deposit: 0, diamonds: {} }, "1", [], true, true).content).not.toContain("📍");
  });
});
