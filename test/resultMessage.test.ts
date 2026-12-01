import { describe, expect, it } from "vitest";
import { feedbackArrived, feedbackPractice, feedbackRefused } from "../src/diamonds/card";
import { isPanelMessage } from "../src/diamonds/handlers";
import { splitPayload } from "../src/discord/split";

describe("which messages a button may replace", () => {
  it("keeps every Round 0 result, however long", () => {
    for (const make of [feedbackArrived, feedbackRefused, feedbackPractice]) {
      for (const feedback of ["Short.", "Long feedback. ".repeat(300)]) {
        // Whichever part the button ends up on.
        for (const part of splitPayload(make(feedback, 3))) {
          expect(isPanelMessage(part.content)).toBe(false);
        }
      }
    }
  });

  it("replaces a round panel", () => {
    expect(isPanelMessage("**Round 1 · Diamonds 2026**\n⏱️ Your window is open")).toBe(true);
    expect(isPanelMessage("**Round 0 · Diamonds 2026 · practice**")).toBe(true);
  });

  it("keeps anything it can't identify", () => {
    expect(isPanelMessage(undefined)).toBe(false);
    expect(isPanelMessage("**Diamonds 2026 — Round 1**")).toBe(false);
  });
});
