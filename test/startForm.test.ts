import { describe, expect, it } from "vitest";
import { buildDraft } from "../src/dances/startFormFlow";
import { deadlineOptions, depositOptions, page1Modal, page2Modal, splitDates, startCustomId, parseStartCustomId } from "../src/dances/startForm";

type Modal = { type: number; data: { title: string; custom_id: string; components: { label: string; description?: string; component: { options?: unknown[] } }[] } };

/** Discord refuses the whole form if any of these is over its limit. */
function withinLimits(m: Modal) {
  expect(m.data.title.length).toBeLessThanOrEqual(45);
  expect(m.data.components.length).toBeGreaterThanOrEqual(1);
  expect(m.data.components.length).toBeLessThanOrEqual(5);
  for (const c of m.data.components) {
    expect(c.label.length).toBeLessThanOrEqual(45);
    expect((c.description ?? "").length).toBeLessThanOrEqual(100);
    expect((c.component.options ?? []).length).toBeLessThanOrEqual(25);
  }
  expect(m.data.custom_id.length).toBeLessThanOrEqual(100);
}

const today = new Date("2026-12-22T12:00:00Z");

describe("Start a dance form", () => {
  it("every page fits Discord's limits, Majors and Diamonds", () => {
    for (const kind of ["majors", "diamonds"] as const) {
      withinLimits(page1Modal(kind, startCustomId("p1n", kind), today) as Modal);
      withinLimits(page1Modal(kind, startCustomId("p1e", "genie-k3f9"), today, { name: "Genie", deadline: "2027-03-01", dates: "Jan 10 to Feb 22", deposit: "12" }) as Modal);
      withinLimits(page2Modal(kind, "genie-k3f9", { coLeaderIds: ["1", "2"], supportingLeaderId: "3", usesWhen2dance: false, artist: "SNSD", openTo: "anyone" }) as Modal);
    }
    expect((page1Modal("majors", "x", today) as Modal).data.components.map((c) => c.label)).toContain("Dancers who split studio costs");
    expect((page1Modal("diamonds", "x", today) as Modal).data.components.map((c) => c.label)).not.toContain("Dancers who split studio costs");
  });

  it("custom ids round-trip", () => {
    expect(parseStartCustomId(startCustomId("p2", "genie-k3f9"))).toEqual({ action: "p2", arg: "genie-k3f9" });
    expect(parseStartCustomId("dance|post|x")).toBeNull();
  });

  it("reads first-to-last dates however they're joined", () => {
    expect(splitDates("Jan 10 to Feb 22")).toEqual({ starts: "Jan 10", ends: "Feb 22" });
    expect(splitDates("Jan 10 – Feb 22")).toEqual({ starts: "Jan 10", ends: "Feb 22" });
    expect(splitDates("Jan 10 - Feb 22")).toEqual({ starts: "Jan 10", ends: "Feb 22" });
    expect(splitDates("2027-01-10 to 2027-02-22")).toEqual({ starts: "2027-01-10", ends: "2027-02-22" });
    expect(splitDates("Jan 10-Feb 22")).toEqual({ starts: "Jan 10", ends: "Feb 22" });
    expect(splitDates("Jan 10")).toBeNull();
    expect(splitDates("2027-01-10")).toBeNull();
  });

  it("the deadline list is the next 25 days, and keeps a draft's own date", () => {
    const days = deadlineOptions(today);
    expect(days).toHaveLength(25);
    expect(days[0]).toEqual({ label: "Tue Dec 22 (today)", value: "2026-12-22" });
    expect(days[24]!.value).toBe("2027-01-15");
    const kept = deadlineOptions(today, "2027-03-01");
    expect(kept).toHaveLength(25);
    expect(kept[0]).toMatchObject({ value: "2027-03-01", default: true });
  });

  it("deposits go in $5 steps, keeping an odd amount from /dance new", () => {
    expect(depositOptions().map((o) => o.value)).toEqual(["0", "5", "10", "15", "20", "25", "30", "35"]);
    expect(depositOptions(12).find((o) => o.default)).toEqual({ label: "$12", value: "12", default: true });
  });

  it("checks the answers the way /dance new does, in form words", () => {
    const p2 = { coLeaderIds: [], usesWhen2dance: true };
    const ok = buildDraft("majors", { name: "Genie", deadline: "2099-01-09", dates: "Jan 10 2099 to Feb 22 2099", deposit: "25", cast: "8" }, p2, { test: false, leaderId: "1" });
    expect(ok).toMatchObject({ ok: true, fields: { name: "Genie", castSize: 8, deposit: 25, startsOn: "2099-01-10", endsOn: "2099-02-22" } });
    expect(buildDraft("majors", { name: "Genie", deadline: "2099-01-09", dates: "Jan 10", deposit: "25", cast: "8" }, p2, { test: false, leaderId: "1" })).toMatchObject({ ok: false, reason: expect.stringContaining("first to last") });
    expect(buildDraft("majors", { name: "Genie", deadline: "2099-01-09", dates: "Jan 10 to Feb 22", deposit: "25", cast: "eight" }, p2, { test: false, leaderId: "1" })).toMatchObject({ ok: false, reason: expect.stringContaining("Type a number") });
    const self = buildDraft("majors", { name: "Genie", deadline: "2099-01-09", dates: "Jan 10 to Feb 22", deposit: "25", cast: "8" }, { ...p2, coLeaderIds: ["1"] }, { test: false, leaderId: "1" });
    expect(self).toMatchObject({ ok: false });
    expect(JSON.stringify(self)).not.toContain("`");
    // A Diamonds set never carries the Majors-only answers.
    const set = buildDraft("diamonds", { name: "INFINITE", deadline: "2099-01-09", dates: "Jan 10 to Feb 22", deposit: "0" }, { ...p2, artist: "x", dump: "https://discord.com/channels/1/2/3", supportingLeaderId: "5", openTo: "anyone" }, { test: true, leaderId: "1" });
    expect(set).toMatchObject({ ok: true, fields: { name: "test-INFINITE", diamonds: { openTo: "anyone" } } });
    expect(JSON.stringify(set)).not.toMatch(/artist|dumpUrl|supportingLeaderId|castSize/);
  });
});
