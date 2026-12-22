import { describe, expect, it } from "vitest";
import { buttonLabels, dmCopy } from "../src/diamonds/dmLog";

describe("dmCopy", () => {
  it("lists buttons by name and carries none", () => {
    const [copy] = dmCopy(
      "100",
      {
        content: "**Round 1 · your piece**\nGo.",
        components: [{ type: 1, components: [{ type: 2, label: "Start Round 1", custom_id: "x" }] }],
      },
      "dm",
    );
    expect(copy!.components).toBeUndefined();
    expect(copy!.content).toContain("> **Round 1 · your piece**\n> Go.");
    expect(copy!.content).toContain("-# Buttons on it: Start Round 1");
    expect(copy!.allowed_mentions).toEqual({ parse: [] });
  });

  it("splits a long message and keeps every part quiet", () => {
    const parts = dmCopy("100", { content: "word ".repeat(900) }, "reply");
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0]!.content).toContain("Shown to <@100>");
    for (const part of parts) {
      expect(part.content!.length).toBeLessThanOrEqual(2000);
      expect(part.allowed_mentions).toEqual({ parse: [] });
    }
  });

  it("reads labels from bare buttons too", () => {
    expect(buttonLabels([{ type: 2, label: "Go" }])).toEqual(["Go"]);
    expect(buttonLabels(undefined)).toEqual([]);
  });
});
