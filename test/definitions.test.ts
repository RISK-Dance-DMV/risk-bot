/**
 * The registered options of each command match what its handler handles.
 *
 * Added after `/diamonds resend` was registered under `/audition` by mistake:
 * the handler knew it, Discord never offered it, and nothing noticed.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CLUBS_COMMAND,
  COACH_COMMAND,
  DANCE_COMMAND,
  DANCE_GUILD_COMMANDS,
  ACTIVITY_COMMAND,
  DIAMONDS_COMMAND,
  DIAMONDS_DIRECTOR_SUBCOMMANDS,
  DIRECTOR_COMMAND,
  RETIRED_DANCE_GUILD_COMMANDS,
} from "../src/commands/definitions";
import { traineeCommandFor } from "../src/trainees/coachHandlers";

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
  it("/diamonds and /director diamonds, between them", () => {
    const group = DIRECTOR_COMMAND.options.find((o) => o.name === "diamonds")!;
    const both = [...registered(DIAMONDS_COMMAND), ...registered(group)].sort();
    expect(both).toEqual(handled("src/diamonds/handlers.ts"));
  });

  it("/diamonds shows dancers only their own subcommands; the directors' are under /director", () => {
    const group = DIRECTOR_COMMAND.options.find((o) => o.name === "diamonds")!;
    expect(registered(DIAMONDS_COMMAND)).toEqual(["register", "start", "status", "submit", "withdraw"]);
    expect(registered(group)).toEqual([...DIAMONDS_DIRECTOR_SUBCOMMANDS].sort());
    expect(DIRECTOR_COMMAND.default_member_permissions).toBe("0");
    expect("default_member_permissions" in DIAMONDS_COMMAND).toBe(false);
    for (const sub of group.options) expect(sub.description).not.toMatch(/^Directors: /);
  });

  it("the director subcommands are the ones the handler refuses to non-directors", () => {
    const src = readFileSync(new URL("../src/diamonds/handlers.ts", import.meta.url), "utf8");
    const list = /const DIRECTOR_ONLY = \[([^\]]*)\]/.exec(src)![1]!;
    const names = [...list.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]!).sort();
    expect(names).toEqual([...DIAMONDS_DIRECTOR_SUBCOMMANDS].sort());
  });

  it("/clubs", () => {
    expect(registered(CLUBS_COMMAND)).toEqual(handled("src/trainees/auditionHandlers.ts"));
  });

  it("/coach", () => {
    expect(registered(COACH_COMMAND)).toEqual(handled("src/trainees/coachHandlers.ts"));
  });

  it("/dance", () => {
    const src = readFileSync(new URL("../src/dances/danceHandlers.ts", import.meta.url), "utf8");
    const handledDance = [...new Set([...src.matchAll(/sub\?\.name === "([a-z-]+)"/g)].map((m) => m[1]!))].sort();
    expect(registered(DANCE_COMMAND)).toEqual(handledDance);
    expect(DANCE_COMMAND.default_member_permissions).toBe("0");
  });

  it("/activity", () => {
    const src = readFileSync(new URL("../src/activity/clockHandlers.ts", import.meta.url), "utf8");
    const handledMajors = [...new Set([...src.matchAll(/sub\?\.name === "([a-z-]+)"/g)].map((m) => m[1]!))].sort();
    expect(registered(ACTIVITY_COMMAND)).toEqual(handledMajors);
    expect(ACTIVITY_COMMAND.default_member_permissions).toBe("0");
  });

  it("/clubs is for trainees, so it isn't hidden; /coach is", () => {
    expect("default_member_permissions" in CLUBS_COMMAND).toBe(false);
    expect(COACH_COMMAND.default_member_permissions).toBe("0");
  });

  it("a retired name is never registered again", () => {
    const names = DANCE_GUILD_COMMANDS.map((c) => c.name as string);
    for (const retired of RETIRED_DANCE_GUILD_COMMANDS) expect(names).not.toContain(retired);
  });

  it("the retired /audition is still answered, so nobody mid-audition is stranded", () => {
    expect(traineeCommandFor("audition", "propose")).toBe("clubs");
    expect(traineeCommandFor("audition", "submit")).toBe("clubs");
    expect(traineeCommandFor("audition", "extend")).toBe("clubs");
    expect(traineeCommandFor("audition", "reopen")).toBe("coach");
    expect(traineeCommandFor("clubs", "propose")).toBe("clubs");
    expect(traineeCommandFor("coach", "reopen")).toBe("coach");
    expect(traineeCommandFor("cycle", "start")).toBeNull();
    expect(traineeCommandFor("diamonds", "register")).toBeNull();
  });
});
