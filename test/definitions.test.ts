/**
 * The registered options of each command match what its handler handles.
 *
 * Added after `/diamonds resend` was registered under `/audition` by mistake:
 * the handler knew it, Discord never offered it, and nothing noticed.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { AUDITION_COMMAND, DIAMONDS_COMMAND } from "../src/commands/definitions";

const registered = (command: { options: readonly { name: string }[] }) =>
  command.options.map((one) => one.name).sort();

/** Every `sub === "name"` the handler checks for. */
const handled = (path: string) =>
  [
    ...new Set(
      [...readFileSync(new URL(`../${path}`, import.meta.url), "utf8").matchAll(/sub === "([a-z-]+)"/g)].map(
        (m) => m[1]!,
      ),
    ),
  ].sort();

describe("registered commands match their handlers", () => {
  it("/diamonds", () => {
    expect(registered(DIAMONDS_COMMAND)).toEqual(handled("src/diamonds/handlers.ts"));
  });

  it("/audition", () => {
    expect(registered(AUDITION_COMMAND)).toEqual(handled("src/trainees/auditionHandlers.ts"));
  });
});
