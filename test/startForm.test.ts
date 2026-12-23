import { describe, expect, it } from "vitest";
import { buildDraft } from "../src/dances/startFormFlow";
import { deadlineOptions, depositOptions, depositStepPayload, page1Modal, page2Modal, splitDates, startCustomId, parseStartCustomId } from "../src/dances/startForm";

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

describe("Start a dance form: deposit estimates", () => {
  type Field = { label: string; description?: string; component: { custom_id: string; required?: boolean; options?: { label: string; description?: string }[] } };
  const fields = (modal: unknown) => (modal as { data: { components: Field[] } }).data.components;
  const today = new Date("2027-01-02T17:00:00Z");

  it("page 1 of a Majors dance asks who splits the costs, and leaves the deposit for the next step", () => {
    const page = fields(page1Modal("majors", startCustomId("p1n", "majors"), today));
    expect(page.map((f) => f.component.custom_id)).toEqual(["name", "deadline", "dates", "cast"]);
    expect(page.find((f) => f.component.custom_id === "dates")!.description).toContain("rough range");
    for (const f of page) expect((f.description ?? "").length).toBeLessThanOrEqual(100);
  });

  it("the deposit step says what each amount covers for their dancers, and keeps the draft's amount picked", () => {
    const step = depositStepPayload("new", 8);
    expect(step.content).toContain("your 8 dancers");
    // Alina's wording (Dec 23): no studio-rate sentence, the preview note on its own line.
    expect(step.content).not.toContain("2.5 hours");
    expect(step.content).toContain("your 8 dancers.\nNothing is posted yet");
    const select = (step.components[0] as { components: { custom_id: string; options: { label: string; description?: string; default?: boolean }[] }[] }).components[0]!;
    expect(select.custom_id).toBe("dstart|dep|new");
    expect(select.options.find((o) => o.label === "$25")!.description).toBe("8 dancers: $200 total, about 1 to 3 studio practices");
    expect(select.options[0]!.description).toBeUndefined();
    for (const o of select.options) expect((o.description ?? "").length).toBeLessThanOrEqual(100);
    const again = depositStepPayload("genie-ab12", 5, 20);
    const picked = (again.components[0] as { components: { options: { label: string; default?: boolean }[] }[] }).components[0]!.options.find((o) => o.default);
    expect(picked?.label).toBe("$20");
  });

  it("a Diamonds set asks the deposit and the #perf-opportunities post on page 1, both required", () => {
    const page = fields(page1Modal("diamonds", startCustomId("p1n", "diamonds"), today));
    expect(page.map((f) => f.component.custom_id)).toEqual(["name", "deadline", "dates", "deposit", "post"]);
    expect(page.find((f) => f.component.custom_id === "post")!.component.required).toBe(true);
    expect(depositOptions(25).every((o) => !o.description)).toBe(true);
  });
});
