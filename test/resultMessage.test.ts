import { describe, expect, it } from "vitest";
import { feedbackArrived, feedbackPractice, feedbackRefused } from "../src/diamonds/card";
import { isResultMessage } from "../src/diamonds/handlers";

describe("telling a result from a panel", () => {
  it("knows every Round 0 result message", () => {
    for (const make of [feedbackArrived, feedbackRefused, feedbackPractice]) {
      expect(isResultMessage(make("Feedback.", 3).content)).toBe(true);
    }
  });

  it("knows a later round's result", () => {
    expect(isResultMessage("**Diamonds 2026 — Round 1**\n\nThanks for sending this in.")).toBe(true);
  });

  it("doesn't mistake a panel for one", () => {
    expect(isResultMessage("**Round 1 · Diamonds 2026**\n⏱️ Your window is open")).toBe(false);
    expect(isResultMessage(undefined)).toBe(false);
  });
});
