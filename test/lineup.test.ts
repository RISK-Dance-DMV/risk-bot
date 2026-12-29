/** Dance leader tools, step 2: the lineup's rules and words. */
import { describe, expect, it } from "vitest";
import {
  groupOf,
  absorbSignups,
  interestedLines,
  applyMenu,
  canApprove,
  dayBefore,
  candidates,
  channelNameFor,
  emptyLineup,
  isApproved,
  lineupButtons,
  lineupPostPayload,
  lineupStage,
  morningActions,
  pickerPayload,
  reminderPayload,
  type Candidate,
  type LineupRecord,
} from "../src/dances/lineup";
import { panelPayload, type DanceRecord, type SignupView } from "../src/dances/dance";
import { adName, nudgePayload, pings, talkPayload } from "../src/dances/lineup";

const NOW = new Date("2027-01-05T13:40:00Z");
const view = (userId: string, name: string, done: boolean): SignupView => ({
  signup: { danceId: "d", userId, name, signedUpAt: "2027-01-01T00:00:00Z", ...(done ? { datesAt: "x" } : {}) },
});
const missingFor = (v: SignupView) => (v.signup.datesAt ? [] : ["when2dance"]);
const lineup = (over: Partial<LineupRecord> = {}): LineupRecord => ({ ...emptyLineup("d"), ...over });
const dance = { id: "d", name: "Genie", leaderId: "1", coLeaderIds: ["2"], test: false, deadline: "2027-01-09", stage: "signups" as const };

describe("who can be picked", () => {
  it("signed up and done first, then still to do, then only reacted, then earlier picks", () => {
    const list = candidates(
      [view("10", "Zoe", false), view("11", "Amy", true)],
      missingFor,
      [{ id: "12", name: "Bea" }, { id: "10", name: "Zoe" }],
      lineup({ picked: ["13"], names: { "13": "Cat" } }),
    );
    expect(list.map((c) => c.id)).toEqual(["11", "10", "12", "13"]);
    expect(list.find((c) => c.id === "10")!.interested).toBe(true);
  });
});

describe("ticking", () => {
  const menu = (ids: string[]): Candidate[] => ids.map((id) => ({ id, name: `n${id}`, signedUp: true, missing: [], interested: false }));

  it("one dropdown only changes its own people, and keeps the order", () => {
    const start = lineup({ picked: ["a", "x", "b"] });
    const next = applyMenu(start, menu(["a", "b", "c"]), ["b", "c"], "1", NOW);
    expect(next.picked).toEqual(["x", "b", "c"]);
    expect(next.names.c).toBe("nc");
  });

  it("any number can be picked, more or fewer than the paying dancers", () => {
    const picker = pickerPayload({ id: "d", name: "Genie", castSize: 7 }, menu(["a", "b"]), lineup({ picked: ["a"] }), (p) => `p${p}`);
    expect(picker.content).toContain("### 👯 Pick dancers for Genie\n**1 picked** · you planned 7 paying dancers, but any number is fine\n\nSelect everyone who you'd like to add to the lineup.\n\n**Please prioritize:**\n1. Scheduling\n2. How often a dancer has danced in the last 6 months\n3. Majors > Clubs");
    const options = (picker.components as { components: { options: { default?: boolean }[]; min_values: number }[] }[])[0]!.components[0]!;
    expect(options.min_values).toBe(0);
    expect(options.options.map((o) => !!o.default)).toEqual([true, false]);
  });

  it("each person shows their dance count, and the picker says sign-ups keep coming until Lock", () => {
    const cands = [{ ...menu(["a"])[0]!, dances: 2 }, { ...menu(["b"])[0]!, dances: 1 }, menu(["c"])[0]!];
    const picker = pickerPayload({ id: "d", name: "Genie" }, cands, null, (p) => `p${p}`);
    const opts = (picker.components as { components: { options: { description: string }[] }[] }[])[0]!.components[0]!.options;
    expect(opts.map((o) => o.description)).toEqual(["2 dances · ✅ Signed up, all done", "1 dance · ✅ Signed up, all done", "✅ Signed up, all done"]);
    expect(picker.content).toContain("-# Sign ups may keep rolling in, so feel free to keep editing the lineup before you lock it.");
  });

  it("shows Major or Club next to each name: Heart or Spade is Major even with Club, none shows nothing", () => {
    const ids = { hearts: "H", spades: "S", clubs: "C" };
    expect(groupOf(["H"], ids)).toBe("Major");
    expect(groupOf(["C", "S"], ids)).toBe("Major");
    expect(groupOf(["C"], ids)).toBe("Club");
    expect(groupOf(["X"], ids)).toBeUndefined();
    expect(groupOf(["C"], { hearts: "H", spades: null, clubs: null })).toBeUndefined();
    const cands = [{ ...menu(["a"])[0]!, dances: 2, group: "Major" as const }, { ...menu(["b"])[0]!, group: "Club" as const }, menu(["c"])[0]!];
    const opts = (pickerPayload({ id: "d", name: "Genie" }, cands, null, (p) => `p${p}`).components as { components: { options: { description: string }[] }[] }[])[0]!.components[0]!.options;
    expect(opts.map((o) => o.description)).toEqual(["Major · 2 dances · ✅ Signed up, all done", "Club · ✅ Signed up, all done", "✅ Signed up, all done"]);
  });

  it("more than 25 people spread over several dropdowns, at most 5", () => {
    const many = menu(Array.from({ length: 130 }, (_, i) => `u${i}`));
    const picker = pickerPayload({ id: "d", name: "Genie" }, many, null, (p) => `p${p}`);
    expect(picker.components).toHaveLength(5);
    expect(picker.content).toContain("5 more aren't shown");
  });
});

describe("approval", () => {
  it("counts only for the exact lineup approved, in any order", () => {
    expect(isApproved(lineup({ picked: ["a", "b"], approved: { by: "9", at: "", picked: ["b", "a"] } }))).toBe(true);
    expect(isApproved(lineup({ picked: ["a"], approved: { by: "9", at: "", picked: ["b", "a"] } }))).toBe(false);
    expect(isApproved(lineup({ picked: [], approved: { by: "9", at: "", picked: [] } }))).toBe(false);
  });

  it("only directors (or the AD), never the dance's own leaders", () => {
    expect(canApprove({ director: true, ad: false, leader: false })).toBe(true);
    expect(canApprove({ director: false, ad: true, leader: false })).toBe(true);
    expect(canApprove({ director: true, ad: false, leader: true })).toBe(false);
    expect(canApprove({ director: false, ad: false, leader: false })).toBe(false);
    // A test dance: a director may approve their own, so one person can try it all.
    expect(canApprove({ director: true, ad: false, leader: true }, true)).toBe(true);
    expect(canApprove({ director: false, ad: false, leader: true }, true)).toBe(false);
  });

  it("the panel's buttons follow the steps", () => {
    expect(lineupButtons(null)).toEqual(["pick"]);
    expect(lineupButtons(lineup({ picked: ["a"] }))).toEqual(["pick", "talk"]);
    expect(lineupButtons(lineup({ picked: ["a"], sentToAdAt: "x" }))).toEqual(["pick", "talk", "approve"]);
    expect(lineupButtons(lineup({ picked: ["a"], sentToAdAt: "x", approved: { by: "9", at: "", picked: ["a"] } }))).toEqual([
      "pick",
      "channel",
    ]);
    expect(lineupButtons(lineup({ picked: ["a"], channel: { id: "c", name: "genie", at: "" } }))).toEqual([]);
  });

  it("the card's stage and Next line", () => {
    expect(lineupStage(dance, null, ["7"])).toBeNull();
    expect(lineupStage(dance, lineup({ picked: ["a"] }), ["7"])!.next).toBe("Next: <@1>, when the lineup looks right, press **Talk lineup over with the AD** in the thread below.");
    expect(lineupStage(dance, lineup({ picked: ["a"], sentToAdAt: "x" }), ["7"])!.next).toContain("<@7>, approve the lineup");
    expect(lineupStage(dance, lineup({ picked: ["a"], channel: { id: "c", name: "genie", at: "" } }), ["7"])!.stage).toBe("Scheduling");
  });
});

describe("the channel", () => {
  it("takes the dance's name, with -2 if it's taken", () => {
    expect(channelNameFor("Genie", [])).toBe("genie");
    expect(channelNameFor("test-Danger", [])).toBe("test-danger");
    expect(channelNameFor("Love Dive!", ["love-dive"])).toBe("love-dive-2");
    expect(channelNameFor("Love Dive", ["love-dive", "love-dive-2"])).toBe("love-dive-3");
    expect(channelNameFor("Genie", ["genie"], "SNSD")).toBe("snsd-genie");
    expect(channelNameFor("Genie", ["genie", "snsd-genie"], "SNSD")).toBe("snsd-genie-2");
    expect(channelNameFor("Genie", [], "SNSD")).toBe("genie");
    expect(channelNameFor("test-Genie", ["test-genie"], "Girls' Generation")).toBe("test-girls-generation-genie");
  });

  it("the lineup post pings the dancers, except on a test dance", () => {
    expect(lineupPostPayload(dance, ["a"]).allowed_mentions).toEqual({ parse: [], users: ["a"] });
    expect(lineupPostPayload({ ...dance, test: true }, ["a"]).allowed_mentions).toEqual({ parse: [] });
  });
});

describe("the morning job", () => {
  it("reminds the day before, once; nobody to remind means no message", () => {
    expect(morningActions(dance, null, {}, new Date("2027-01-08T13:40:00Z"))).toEqual(["remind"]);
    expect(morningActions(dance, null, { remindedAt: "x" }, new Date("2027-01-08T13:40:00Z"))).toEqual([]);
    expect(reminderPayload(dance, [], "Sat Jan 9")).toBeNull();
    expect(reminderPayload({ ...dance, test: true }, [{ id: "a", missing: ["deposit"] }], "Sat Jan 9")!.allowed_mentions).toEqual({ parse: [] });
  });

  it("the earlier reminder (flag on): 3 days before, once, not after the day-before one, and not for a dance just posted", () => {
    const early = new Date("2027-01-06T13:40:00Z");
    const posted = { ...dance, postedAt: "2027-01-01T00:00:00Z" };
    expect(morningActions(posted, null, {}, early)).toEqual([]);
    expect(morningActions(posted, null, {}, early, true, true)).toEqual(["early"]);
    expect(morningActions(posted, null, {}, early, false, true)).toEqual(["early"]);
    expect(morningActions(posted, null, { earlyRemindedAt: "x" }, early, true, true)).toEqual([]);
    expect(morningActions(posted, null, { remindedAt: "x" }, early, true, true)).toEqual([]);
    // Up less than 2 days: only the day-before one.
    expect(morningActions({ ...dance, postedAt: "2027-01-05T09:00:00Z" }, null, {}, early, true, true)).toEqual([]);
    expect(morningActions({ ...dance, createdAt: "2027-01-05T09:00:00Z" }, null, {}, early, true, true)).toEqual([]);
    expect(morningActions({ ...dance, postedAt: "2027-01-04T13:00:00Z" }, null, {}, early, true, true)).toEqual(["early"]);
    // The day before still goes out after an early one; not once the channel is made.
    expect(morningActions(posted, null, { earlyRemindedAt: "x" }, new Date("2027-01-08T13:40:00Z"), true, true)).toEqual(["remind"]);
    expect(morningActions(posted, { ...lineup({ picked: ["a"] }), channel: { id: "c", name: "g", at: "" } }, {}, early, true, true)).toEqual([]);
    expect(reminderPayload(dance, [{ id: "a", missing: ["deposit"] }], "Sat Jan 9", 3)!.content).toContain("deadline is in 3 days (Sat Jan 9)");
  });

  it("tags the leader after the deadline unless the lineup has gone to the AD, and never for long-past deadlines", () => {
    const after = new Date("2027-01-10T13:40:00Z");
    const closed = { postClosedAt: "x" };
    expect(morningActions(dance, null, closed, after)).toEqual(["deadline"]);
    expect(morningActions(dance, null, closed, new Date("2027-01-12T13:40:00Z"))).toEqual(["deadline"]);
    expect(morningActions(dance, null, closed, new Date("2027-01-13T13:40:00Z"))).toEqual([]);
    expect(morningActions(dance, lineup({ picked: ["a"], sentToAdAt: "2027-01-10T12:00:00Z" }), closed, after)).toEqual([]);
  });

  it("changes the sign-up post once after the deadline, even with step 2 off or the channel made", () => {
    const after = new Date("2027-01-10T13:40:00Z");
    expect(morningActions(dance, null, {}, after, false)).toEqual(["closed"]);
    expect(morningActions(dance, null, { postClosedAt: "x" }, after, false)).toEqual([]);
    expect(morningActions(dance, { ...lineup({ picked: ["a"] }), channel: { id: "c", name: "g", at: "" } }, {}, after)).toEqual(["closed"]);
    expect(morningActions(dance, null, {}, new Date("2027-01-13T13:40:00Z"), false)).toEqual([]);
    expect(morningActions(dance, null, {}, NOW, false)).toEqual([]);
  });

  it("reminds the day before the deadline with step 2 off", () => {
    expect(morningActions(dance, null, {}, new Date(`${dayBefore(dance.deadline)}T13:40:00Z`), false)).toEqual(["remind"]);
  });

  it("nudges the AD a day after Talk, once per Talk, and never after the channel", () => {
    const sent = lineup({ picked: ["a"], sentToAdAt: "2027-01-04T10:00:00Z" });
    expect(morningActions(dance, sent, { deadlineTaggedAt: "x" }, NOW)).toEqual(["nudge"]);
    expect(morningActions(dance, { ...sent, nudgedAt: "2027-01-05T10:00:00Z" }, { deadlineTaggedAt: "x" }, NOW)).toEqual([]);
    expect(morningActions(dance, { ...sent, channel: { id: "c", name: "g", at: "" } }, {}, NOW)).toEqual([]);
  });
});

describe("test dances tag nobody", () => {
  it("no pings, and a placeholder where the AD would be tagged", () => {
    const t = { ...dance, test: true };
    expect(pings(t, ["a"])).toEqual({ parse: [] });
    expect(pings(dance, ["a", "a"])).toEqual({ parse: [], users: ["a"] });
    expect(pings(dance, Array.from({ length: 150 }, (_, i) => `${i}`)).users).toHaveLength(100);
    expect(adName(t, ["7"])).toContain("@Artistic Director");
    const talk = talkPayload(t, lineup({ picked: ["a"] }), ["7"], "1", "x");
    expect(talk.content).not.toContain("<@7>");
    expect(talk.allowed_mentions).toEqual({ parse: [] });
    expect(nudgePayload(t, lineup({ picked: ["a"] }), ["7"], "x").content).not.toContain("<@7>");
    expect(lineupStage(t, lineup({ picked: ["a"], sentToAdAt: "x" }), ["7"])!.next).not.toContain("<@7>");
    expect(talkPayload(dance, lineup({ picked: ["a"] }), ["7"], "1", "x").allowed_mentions).toEqual({ parse: [], users: ["7"] });
  });
});

describe("the panel with a big lineup", () => {
  it("stays under Discord's limit and keeps the lineup's status line", () => {
    const ids = Array.from({ length: 80 }, (_, i) => `${100000000000000000 + i}`);
    const full: DanceRecord = {
      id: "d", name: "Genie", test: false, leaderId: "1", coLeaderIds: [], trial: false,
      deadline: "2027-01-09", startsOn: "2027-01-10", endsOn: "2027-02-22", deposit: 0, createdAt: "", stage: "signups",
    };
    const views = ids.map((id) => ({ signup: { danceId: "d", userId: id, name: id, signedUpAt: "", datesAt: "x" } }));
    const out = panelPayload(full, views, NOW, { lineup: lineup({ picked: ids, sentToAdAt: "x" }), adIds: [] });
    expect(out.content!.length).toBeLessThanOrEqual(2000);
    expect(out.content).toContain("## 👯 Proposed lineup (80)\nWith the AD");
  });

  it("shortens the intro before dropping anyone's to-do", () => {
    const ids = Array.from({ length: 25 }, (_, i) => `${100000000000000000 + i}`);
    const d: DanceRecord = {
      id: "d", name: "Genie", test: false, leaderId: "1", coLeaderIds: [], trial: false,
      deadline: "2027-01-09", startsOn: "2027-01-10", endsOn: "2027-02-22", deposit: 25, createdAt: "", stage: "signups",
    };
    const views = ids.map((id) => ({ signup: { danceId: "d", userId: id, name: id, signedUpAt: "" } }));
    const out = panelPayload(d, views, NOW);
    expect(out.content!.length).toBeLessThanOrEqual(2000);
    expect(out.content).not.toContain("more");
    expect(out.content).not.toContain("🏠 Figuring out locations?");
    expect(out.content).toContain("Come back to this pinned message");
  });
});

describe("sign-ups joining the lineup", () => {
  const at = new Date("2026-12-23T00:00:00Z");
  const su = (userId: string, signedUpAt: string) => ({ userId, name: `N${userId}`, signedUpAt });

  it("adds sign-ups since the switch, in sign-up order, skipping the picked and the unticked", () => {
    const base = { ...emptyLineup("d"), picked: ["1"], dropped: ["2"] };
    const out = absorbSignups(base, [su("4", "2026-12-22T02:00"), su("1", "2026-12-22T00:00"), su("2", "2026-12-22T00:00"), su("3", "2026-12-22T01:00"), su("0", "2026-12-20T00:00")], "2026-12-21", at)!;
    expect(out.picked).toEqual(["1", "3", "4"]);
    expect(out.names["3"]).toBe("N3");
    expect(absorbSignups(out, [su("3", "2026-12-22T01:00")], "2026-12-21", at)).toBeNull();
  });

  it("never once approved or the channel is made", () => {
    const s = [su("3", "2026-12-22T01:00")];
    expect(absorbSignups({ ...emptyLineup("d"), approved: { by: "9", at: "", picked: [] } }, s, "2026-12-21", at)).toBeNull();
    expect(absorbSignups({ ...emptyLineup("d"), channel: { id: "c", name: "c", at: "" } }, s, "2026-12-21", at)).toBeNull();
    expect(absorbSignups({ ...emptyLineup("d"), sentToAdAt: "x" }, s, "2026-12-21", at)).toBeNull();
  });

  it("Pick dancers remembers who was unticked, and ticking them again forgets it", () => {
    const menu = [
      { id: "1", name: "A", signedUp: true, missing: [], interested: false },
      { id: "2", name: "B", signedUp: true, missing: [], interested: false },
    ];
    const off = applyMenu({ ...emptyLineup("d"), picked: ["1", "2"] }, menu, ["1"], "L", at);
    expect(off.dropped).toEqual(["2"]);
    const back = applyMenu(off, menu, ["1", "2"], "L", at);
    expect(back.dropped).toEqual([]);
    expect(back.picked).toEqual(["1", "2"]);
    // Only who the dropdown showed ticked can be unticked: 2 joined after it was drawn.
    const kept = applyMenu({ ...emptyLineup("d"), picked: ["1", "2"] }, menu, [], "L", at, ["1"]);
    expect(kept.picked).toEqual(["2"]);
    expect(kept.dropped).toEqual(["1"]);
    // Never picked and left off the menu isn't "unticked": a sign-up can still add them.
    expect(applyMenu(emptyLineup("d"), menu, ["1"], "L", at).dropped).toBeUndefined();
  });

  it("the panel lists reactors who haven't signed up", () => {
    expect(interestedLines(["5", "6"], ["6"])).toEqual(["🔥 **Reacted on the dump post, not signed up yet (1)**", "<@5>"]);
    expect(interestedLines([], [])[1]).toBe("Nobody.");
  });
});
