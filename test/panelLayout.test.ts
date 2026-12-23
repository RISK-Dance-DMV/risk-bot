import { describe, expect, it } from "vitest";
import { panelPayload, type DanceRecord } from "../src/dances/dance";

const NOW = new Date("2027-01-05T15:00:00Z");

describe("the sign-up control panel (Alina's layout, Dec 23)", () => {
  it("reads as Alina wrote it: why, booking, Sign-up Info, one Signed up list, Proposed lineup", () => {
    const d: DanceRecord = {
      id: "d", name: "test-Danger", test: true, leaderId: "1", coLeaderIds: [], trial: false,
      deadline: "2027-01-09", startsOn: "2027-01-10", endsOn: "2027-02-22", deposit: 35, castSize: 1, createdAt: "", stage: "signups",
    };
    const views = [
      { signup: { danceId: "d", userId: "494907866205913109", name: "A", signedUpAt: "" } },
      { signup: { danceId: "d", userId: "300", name: "B", signedUpAt: "", datesAt: "x" }, receipt: { at: "x", by: "1" } },
    ];
    const out = panelPayload(d, views as never, NOW, { lineup: null, adIds: [], autoJoin: { interested: null } } as never).content!;
    expect(out).toContain([
      "Come back here to do every next step in the bot.",
      "",
      "**Why are you asked to log it here?**",
      "1️⃣ Deposits, payments and studio costs stay well-managed.",
      "2️⃣ Logging dances here counts towards members' activity.",
      "",
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "🏠 **Figuring out locations?** We encourage you to take advantage of free locations, but you can __book studios with mirrors__ here:",
    ].join("\n"));
    expect(out).toContain("-# RISK refunds any extra costs from the deposits.\n-# Every rehearsal in the sheet goes on the calendar");
    expect(out).toContain([
      "━━━━━━━━━━━━━━━━━━━━",
      "",
      "## 📝 Sign-up Info",
      "**Total budget:** $35 · 1 paying dancer",
      "",
      "✋ **Signed up (2)**",
      "-# Everyone who presses Sign up is listed here and starts out ticked in **Pick dancers**. Untick anyone who isn't in.",
      "• <@494907866205913109>: when2dance, deposit remaining",
      "• <@300> ✅",
      "",
      "## 👯 Proposed lineup (0)",
    ].join("\n"));
    expect(out).toContain("-# This panel updates by itself.");
  });

  it("a long list counts the done people before hiding anyone's to-do", () => {
    const d: DanceRecord = {
      id: "d", name: "Genie", test: false, leaderId: "1", coLeaderIds: [], trial: false,
      deadline: "2027-01-09", startsOn: "2027-01-10", endsOn: "2027-02-22", deposit: 25, createdAt: "", stage: "signups",
    };
    const id = (i: number) => `${100000000000000000 + i}`;
    const done = Array.from({ length: 40 }, (_, i) => ({ signup: { danceId: "d", userId: id(i), name: "x", signedUpAt: "", datesAt: "x" }, receipt: { at: "x", by: "1" } }));
    const todo = Array.from({ length: 10 }, (_, i) => ({ signup: { danceId: "d", userId: id(100 + i), name: "x", signedUpAt: "" } }));
    const out = panelPayload(d, [...todo, ...done] as never, NOW).content!;
    expect(out.length).toBeLessThanOrEqual(2000);
    expect(out).toContain(`• <@${id(109)}>: when2dance, deposit remaining\n• 40 done ✅`);
    expect(out).not.toContain("more with something left");
  });

  it("points to when2dance next to the booking lines, unless the dance doesn't use it", () => {
    const d: DanceRecord = {
      id: "d", name: "Genie", test: false, leaderId: "1", coLeaderIds: [], trial: false,
      deadline: "2027-01-09", startsOn: "2027-01-10", endsOn: "2027-02-22", deposit: 25, createdAt: "", stage: "signups",
    };
    const view = { lineup: null, adIds: [], when2danceUrl: "https://w2d" } as never;
    const out = panelPayload(d, [], NOW, view).content!;
    expect(out).toContain("📅 **Picking rehearsal times?** See who's free in [when2dance](https://w2d).\n");
    // One how-to line for both (Alina, Dec 23).
    expect(out).toContain("1️⃣ How-tos in <#1585082124724084776> (when2dance too)");
    expect(out.match(/How-to/g)).toHaveLength(1);
    expect(panelPayload({ ...d, noWhen2dance: true }, [], NOW, view).content).not.toContain("Picking rehearsal times");
  });
});
