/** Who's a director, by role: the copies, the fallback, the readout. */
import { describe, expect, it } from "vitest";
import { getDiamondsJudgeIds, getDiamondsStaffIds, getDirectorIds } from "../src/config/directors";
import { holdersOf, rolesReadout } from "../src/config/directorRoles";
import type { Env } from "../src/env";

function envWith(initial: Record<string, string>): Env {
  const store = new Map(Object.entries(initial));
  return {
    KV: {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => void store.set(k, v),
    },
  } as unknown as Env;
}

describe("director list", () => {
  it("is the typed list while the switch is off, whatever the role copy says", async () => {
    const env = envWith({ "config:director_ids": "1,2", "config:director_ids.from_role": "3", "config:diamonds_judge_ids.from_role": "4" });
    expect(await getDirectorIds(env)).toEqual(["1", "2"]);
    expect(await getDiamondsJudgeIds(env)).toBeNull();
    expect(await getDiamondsStaffIds(env)).toEqual(["1", "2"]);
  });

  it("is the role copy once switched on; Diamonds Directors join the Diamonds tools", async () => {
    const env = envWith({ "config:features.director_roles": "true", "config:director_ids": "1,2", "config:director_ids.from_role": "2,3", "config:diamonds_judge_ids.from_role": "3,4" });
    expect(await getDirectorIds(env)).toEqual(["2", "3"]);
    expect(await getDiamondsJudgeIds(env)).toEqual(["3", "4"]);
    expect(await getDiamondsStaffIds(env)).toEqual(["2", "3", "4"]);
  });

  it("falls back to the typed list, and puts no limit on scoring, when a copy is empty", async () => {
    const env = envWith({ "config:features.director_roles": "true", "config:director_ids": "1,2", "config:director_ids.from_role": "" });
    expect(await getDirectorIds(env)).toEqual(["1", "2"]);
    expect(await getDiamondsJudgeIds(env)).toBeNull();
  });
});

describe("role holders", () => {
  it("leaves out bots and people without the role", () => {
    const members = [
      { user: { id: "1" }, roles: ["r"] },
      { user: { id: "2" }, roles: ["x"] },
      { user: { id: "3", bot: true }, roles: ["r"] },
      { user: { id: "0" }, roles: ["r", "x"] },
    ];
    expect(holdersOf(members, "r")).toEqual(["0", "1"]);
  });
});

describe("/director roles readout", () => {
  it("marks who'd stop being a director, who'd start, and who wouldn't score", () => {
    const text = rolesReadout({
      on: false,
      typed: ["1", "2"],
      directors: ["2", "3"],
      judges: ["3", "4"],
      directorRoleId: "R",
      judgeRoleId: "J",
      errors: [],
    });
    expect(text).toMatch(/switched off/);
    expect(text).toMatch(/without\*\* the Director role.*<@1>/);
    expect(text).toMatch(/not\*\* on the list.*<@3>/);
    expect(text).toMatch(/won't\*\* score Diamonds.*<@2>/);
    expect(text).toMatch(/aren't directors.*<@4>/);
  });

  it("says when the lists already match, and when the Diamonds Director role isn't set", () => {
    const text = rolesReadout({ on: true, typed: ["1"], directors: ["1"], judges: null, directorRoleId: "R", judgeRoleId: null, errors: [] });
    expect(text).toMatch(/Same people/);
    expect(text).toMatch(/Diamonds Director role isn't set/);
  });
});

describe("/director roles readout, the community server's role", () => {
  it("is named in words, since a mention from the dance server shows as @unknown-role", () => {
    const text = rolesReadout({ on: false, typed: ["1"], directors: ["1"], judges: ["1"], directorRoleId: "R", judgeRoleId: "J", errors: [] });
    expect(text).not.toContain("<@&R>");
    expect(text).toContain("**Director role** (community server, 1)");
    expect(text).toContain("<@&J>");
  });
});
