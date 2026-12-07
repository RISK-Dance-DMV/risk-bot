import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Discord refuses a whole form if any box's label is over 45 characters, and
 * the person pressing the button just sees "didn't respond in time". A 47-
 * character label kept the Round 0 feedback form from ever opening.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith(".ts") ? [path] : [];
  });
}

describe("form limits", () => {
  it("keeps every fixed text-box label within Discord's 45 characters", () => {
    const tooLong: string[] = [];
    for (const file of sources(new URL("../src", import.meta.url).pathname)) {
      const text = readFileSync(file, "utf8");
      // Text boxes only: a `style:` line sits next to their label.
      for (const block of text.split("type: ComponentType.TEXT_INPUT").slice(1)) {
        const label = /label:\s*"([^"]*)"/.exec(block.slice(0, 600));
        if (label && label[1]!.length > 45) tooLong.push(`${file}: "${label[1]}" (${label[1]!.length})`);
      }
    }
    // Labels passed through a small helper, like the piece form's `box(...)`.
    for (const file of sources(new URL("../src", import.meta.url).pathname)) {
      for (const m of readFileSync(file, "utf8").matchAll(/box\(\w+,\s*"([^"]*)"/g)) {
        if (m[1]!.length > 45) tooLong.push(`${file}: "${m[1]}" (${m[1]!.length})`);
      }
    }
    expect(tooLong).toEqual([]);
  });
});
