import { describe, expect, it } from "vitest";
import {
  answered,
  answerRefusal,
  askOpen,
  askRefusal,
  extendDeadline,
  voided,
  type TimeAsk,
} from "../src/auditions/extensions";

const ask: TimeAsk = { days: 3, reason: "ill", at: "2026-11-20T00:00:00.000Z" };
const NOW = new Date("2026-11-21T00:00:00Z");

describe("asking for more time — the rules both auditions share", () => {
  it("wants a whole number of days in range, and a reason", () => {
    expect(askRefusal(0, "ill", 21)).toMatch(/between 1 and 21/);
    expect(askRefusal(22, "ill", 21)).toMatch(/between 1 and 21/);
    expect(askRefusal(2.5, "ill", 21)).toMatch(/between 1 and 21/);
    expect(askRefusal(3, "  ", 21)).toMatch(/what's happened/);
    expect(askRefusal(3, "ill", 21)).toBeUndefined();
  });

  it("is open only while unanswered, unclosed, and still waiting on a video", () => {
    expect(askOpen(ask, true)).toBe(true);
    expect(askOpen(ask, false)).toBe(false);
    expect(askOpen(undefined, true)).toBe(false);
    expect(askOpen(answered(ask, true, "c", NOW), true)).toBe(false);
    expect(askOpen(voided(ask, NOW), true)).toBe(false);
  });

  it("adds to the deadline as it stands", () => {
    const first = extendDeadline("2026-11-22T00:00:00.000Z", 5, NOW);
    expect(first).toEqual({ ok: true, deadline: "2026-11-27T00:00:00.000Z" });
    const second = extendDeadline(first.ok ? first.deadline : "", 1, NOW);
    expect(second).toEqual({ ok: true, deadline: "2026-11-28T00:00:00.000Z" });
  });

  it("refuses a grant that would still leave the deadline behind us", () => {
    expect(extendDeadline("2026-11-10T00:00:00.000Z", 3, NOW).ok).toBe(false);
    expect(extendDeadline("2026-11-22T00:00:00.000Z", 0, NOW).ok).toBe(false);
  });

  it("needs a reason to deny, and records who answered and when", () => {
    expect(answerRefusal(false, " ")).toMatch(/needs a reason/);
    expect(answerRefusal(true, "")).toBeUndefined();
    expect(answered(ask, false, "c", NOW, " not this time ")).toMatchObject({
      granted: false,
      by: "c",
      answeredAt: NOW.toISOString(),
      note: "not this time",
    });
  });
});
