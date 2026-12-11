/**
 * Dates and times as coaches type them, and poll options that carry a time:
 * "Jan 16", "1/16", "1pm-3pm", "13:00-15:00", and the same day at two times.
 */
import { describe, expect, it } from "vitest";
import {
  formatCycleDate,
  formatPollOption,
  readDate,
  readPollLine,
  readTimeRange,
  validateCycleDates,
} from "../src/cycles/cycle";
import { pickedPerDay, pollResultLines, pollResultsCard } from "../src/cycles/cycleFlow";
import type { CycleRecord } from "../src/cycles/cycle";

const TODAY = new Date("2026-12-11T12:00:00Z");

describe("reading a date", () => {
  it.each([
    ["2027-01-16", "2027-01-16"],
    ["Jan 16", "2027-01-16"],
    ["jan 16th", "2027-01-16"],
    ["January 16, 2027", "2027-01-16"],
    ["16 Jan", "2027-01-16"],
    ["Sat Jan 16", "2027-01-16"],
    ["Sat, 16 Jan", "2027-01-16"],
    ["1/16", "2027-01-16"],
    ["1/16/27", "2027-01-16"],
    ["12/19", "2026-12-19"],
    // The nearest one: a cycle that started recently is this year's.
    ["Nov 20", "2026-11-20"],
    ["Oct 5", "2026-10-05"],
    ["Mar 13", "2027-03-13"],
    ["Sept 5", "2026-09-05"],
    ["Saturday January 16", "2027-01-16"],
  ])("%s → %s", (typed, iso) => {
    expect(readDate(typed, TODAY)).toBe(iso);
  });

  it.each(["Feb 30", "13/1", "Saturday", "", "16", "Jan", "2027-02-30", "junk 5", "decimal 3", "Saturn 16 Jan", "Fri Jan 16"])("refuses %s", (typed) => {
    expect(readDate(typed, TODAY)).toBeNull();
  });

  it("a yearless end is the first one after the start", () => {
    expect(validateCycleDates("Dec 5", "Feb 6", TODAY)).toEqual({ ok: true, startsOn: "2026-12-05", endsOn: "2027-02-06" });
    expect(validateCycleDates("Oct 5", "Dec 20", TODAY)).toEqual({ ok: true, startsOn: "2026-10-05", endsOn: "2026-12-20" });
  });

  it("an end that says its year, even two digits, isn't moved", () => {
    const res = validateCycleDates("1/16/27", "1/10/27", TODAY);
    expect(res).toMatchObject({ ok: false, reason: expect.stringContaining("after the start") });
  });

  it("says how to write it when it can't read one", () => {
    const bad = validateCycleDates("next sat", "Mar 13", TODAY);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason).toContain("Jan 16");
  });
});

describe("reading a time", () => {
  it.each([
    ["13:00-15:00", "13:00", "15:00"],
    ["9:30-11:30", "09:30", "11:30"],
    ["1pm-3pm", "13:00", "15:00"],
    ["1:30 PM - 3:30 PM", "13:30", "15:30"],
    ["1-3pm", "13:00", "15:00"],
    ["11-1pm", "11:00", "13:00"],
    ["10:15am-12:15pm", "10:15", "12:15"],
    ["12pm-2pm", "12:00", "14:00"],
    ["1pm to 3pm", "13:00", "15:00"],
  ])("%s → %s–%s", (typed, start, end) => {
    expect(readTimeRange(typed)).toEqual({ start, end });
  });

  it("no am/pm is the 24-hour clock, so 1:00 is the middle of the night — refused, saying so", () => {
    expect(readTimeRange("1:00-3:00")).toEqual({ error: expect.stringContaining("1pm") });
  });

  it("refuses one that ends before it starts, or isn't a time", () => {
    expect(readTimeRange("15:00-13:00")).toMatchObject({ error: expect.stringContaining("ends before") });
    expect(readTimeRange("noon-ish")).toMatchObject({ error: expect.any(String) });
    expect(readTimeRange("13pm-15pm")).toMatchObject({ error: expect.any(String) });
  });
});

describe("a line of the Edit dates form", () => {
  it.each([
    ["Jan 16", "2027-01-16 10:15-12:15"],
    ["2027-01-16", "2027-01-16 10:15-12:15"],
    ["Jan 16 1pm-3pm", "2027-01-16 13:00-15:00"],
    ["1/16 13:00-15:00", "2027-01-16 13:00-15:00"],
    ["2027-01-16 13:00-15:00", "2027-01-16 13:00-15:00"],
    ["Sat 16 Jan 1:30pm - 3:30pm", "2027-01-16 13:30-15:30"],
  ])("%s → %s", (line, option) => {
    expect(readPollLine(line, TODAY)).toEqual({ option });
  });

  it("explains a date or a time it can't read, naming which", () => {
    expect(readPollLine("someday", TODAY)).toMatchObject({ error: expect.stringContaining("Jan 16") });
    expect(readPollLine("Jan 16 1:00-3:00", TODAY)).toMatchObject({ error: expect.stringContaining("1pm") });
    expect(readPollLine("Jan 16 noon-2pm", TODAY)).toMatchObject({ error: expect.stringContaining("isn't a time range") });
    expect(readPollLine("Jan 16 11am-1", TODAY)).toMatchObject({ error: expect.stringContaining("24-hour clock") });
  });

  it("shows trainees the time; older records' bare dates read exactly as before", () => {
    expect(formatPollOption("2027-01-16 13:00-15:00")).toBe("Sat 16 Jan · 13:00–15:00");
    expect(formatPollOption("2027-01-16")).toBe(formatCycleDate("2027-01-16"));
    expect(formatPollOption("2027-01-16 13:00-15:00").length).toBeLessThanOrEqual(55);
  });
});

describe("results", () => {
  const cycle = { cycleId: "c", name: "JAN 2027", startsOn: "2027-01-09", endsOn: "2027-01-30", status: "scheduling" } as CycleRecord;
  const results = [
    { date: "2027-01-16", start: "10:15", end: "12:15", names: ["Mia"], ids: ["1"] },
    { date: "2027-01-16", start: "13:00", end: "15:00", names: ["Tay", "Jo"], ids: ["2", "3"] },
    { date: "2027-01-23", start: "11:00", end: "13:00", names: ["Mia"], ids: ["1"] },
    { date: "2027-01-30", start: "10:15", end: "12:15", names: [], ids: [] },
  ];

  it("each day once, at its own time — the one most people picked where there were two", () => {
    expect(pollResultLines(results, "10:15-12:15")).toBe(
      "2027-01-16 13:00-15:00 | Tay, Jo\n2027-01-23 11:00-13:00 | Mia",
    );
    expect(pickedPerDay(results)).toHaveLength(2);
  });

  it("a tie keeps the earlier time", () => {
    expect(pollResultLines(results.slice(0, 1).concat({ ...results[1]!, names: ["Tay"] }), "x")).toContain("10:15-12:15");
  });

  it("the card shows each time, and which one a split day takes", () => {
    const card = pollResultsCard(cycle, results);
    expect(card.content).toContain("Sat 16 Jan · 10:15–12:15 — **1**");
    expect(card.content).toContain("Sat 16 Jan · 13:00–15:00 — **2**");
    expect(card.content).toContain("the schedule takes **13:00–15:00**, which most people picked");
    expect(card.content).toContain("aren't on it");
    expect(card.content).toContain("these 2 date(s) at the times above");
  });

  it("results from older polls, with no times, start at the usual time", () => {
    const old = [{ date: "2027-01-16", names: ["Mia"] }];
    expect(pollResultLines(old, "10:15-12:15")).toBe("2027-01-16 10:15-12:15 | Mia");
    expect(pollResultsCard(cycle, old).content).toContain("at 10:15–12:15");
  });
});

describe("the poll's question", () => {
  it("asks about dates, whatever days are offered", async () => {
    const { pollQuestion } = await import("../src/cycles/cycleFlow");
    const base = { cycleId: "c", name: "JAN 2027", startsOn: "2027-01-09", endsOn: "2027-01-30", status: "draft" } as CycleRecord;
    expect(pollQuestion({ ...base, pollDates: ["2027-01-16 13:00-15:00", "2027-01-23"] }, 0, 1)).toBe("JAN 2027 — which dates are you free for this cycle?");
    expect(pollQuestion({ ...base, pollDates: ["2027-01-16", "2027-01-17 13:00-15:00"] }, 0, 1)).toBe("JAN 2027 — which dates are you free for this cycle?");
  });
});
