import { describe, expect, it } from "vitest";
import { PINGS_PER_POST, addMonths, deadlineFor, dueSteps, headsUpText, markSent, pingPosts } from "../src/activity/steps";
import type { ClockLine } from "../src/activity/clock";

const line = (userId: string, months: number | null, extra: Partial<ClockLine> = {}): ClockLine => ({
  userId, name: `N${userId}`, lastDancer: null, lastMM: null, months, stage: null, ...extra,
});

describe("9b: the inactive steps", () => {
  it("the deadline is the 1st of the month they reach 9 months (Alina: Inactive in December → March 1)", () => {
    expect(addMonths("2026-11", 3)).toBe("2027-02");
    expect(addMonths("2027-01", -2)).toBe("2026-11");
    // Last active June → 6 months in December → March 1.
    expect(deadlineFor("2026-06")).toBe("2027-03");
    expect(deadlineFor("2026-06", 10)).toBe("2027-04");
  });

  it("who's due: 5 months in the heads-up only, 6 the role and a ping, 8 the last ping (with the role if missed), 9+ the role", () => {
    const lines = [line("a", 4), line("b", 5), line("c", 6), line("d", 7), line("e", 8), line("f", 10), line("g", null), line("h", 6, { holding: "Genie" })];
    const due = dueSteps(lines, {}, "2026-12");
    const by = Object.fromEntries(due.map((d) => [d.userId, d]));
    expect(Object.keys(by).sort()).toEqual(["b", "c", "d", "e", "f"]);
    expect(by.b).toMatchObject({ stage: "warning", deadline: "2027-01", giveRole: false });
    expect(by.c).toMatchObject({ stage: "inactive", last: "2026-06", deadline: "2027-03", giveRole: true });
    expect(by.e).toMatchObject({ stage: "last-warning", deadline: "2027-01", giveRole: true });
    expect(by.f).toMatchObject({ stage: "past", giveRole: true });

    const posts = pingPosts(due);
    // No 5-month or 9+ posts; one post per stage and deadline.
    expect(posts.map((p) => [p.stage, p.deadline, p.userIds])).toEqual([
      ["inactive", "2027-02", ["d"]],
      ["inactive", "2027-03", ["c"]],
      ["last-warning", "2027-01", ["e"]],
    ]);
    expect(posts[1]!.content).toBe(
      "Hi <@c>! Just a reminder that you must participate in a cover or a reel (if you are a Major) or a trainee cycle (if you are a Club) by **MARCH 1, 2027** in order to not be removed from the dance server. To be readmitted, you have to talk to a director. Thanks!",
    );
    expect(posts[2]!.content).toContain("removed from the RISK dance server on **January 1, 2027**");

    const text = headsUpText(due, "Fri Dec 4");
    expect(text).toContain("go out on **Fri Dec 4**");
    expect(text).toContain("<@b>: 5 months, last active Jul 2026, Inactive on January 1, 2027");
    expect(text).toContain("<@c>: 6 months, last active Jun 2026, deadline March 1, 2027");
  });

  it("each step once per round; new activity starts a new round", () => {
    const done = markSent({}, dueSteps([line("c", 6)], {}, "2026-12"));
    expect(done.c).toEqual({ last: "2026-06", stages: ["inactive"] });
    // January: 7 months, same round, nothing new.
    expect(dueSteps([line("c", 7)], done, "2027-01")).toEqual([]);
    // February: 8 months, the last warning.
    expect(dueSteps([line("c", 8)], done, "2027-02")).toMatchObject([{ stage: "last-warning", giveRole: false }]);
    // Active again in March, then 6 months later: a new round.
    expect(dueSteps([line("c", 6)], done, "2027-09")).toMatchObject([{ stage: "inactive", last: "2027-03", giveRole: true }]);
  });

  it("big groups split at 50 a post; removal_months moves the last warning with it", () => {
    const many = Array.from({ length: 120 }, (_, i) => line(String(1000 + i), 6));
    const posts = pingPosts(dueSteps(many, {}, "2026-12"));
    expect(posts.map((p) => p.userIds.length)).toEqual([PINGS_PER_POST, PINGS_PER_POST, 20]);
    expect(posts.every((p) => p.content.length <= 2000)).toBe(true);
    // Removal at 10: 8 months is still "inactive", 9 is the last warning.
    expect(dueSteps([line("a", 8)], {}, "2026-12", 10)).toMatchObject([{ stage: "inactive" }]);
    expect(dueSteps([line("a", 9)], {}, "2026-12", 10)).toMatchObject([{ stage: "last-warning" }]);
    expect(dueSteps([line("a", 10)], {}, "2026-12", 10)).toMatchObject([{ stage: "past" }]);
  });
});
