import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DAILY_CRONS } from "../src/index";

describe("daily jobs on Cloudflare's timer", () => {
  it("every daily cron is in wrangler.toml, and every wrangler cron is handled", () => {
    const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
    const line = /^crons\s*=\s*\[(.*)\]/m.exec(toml)?.[1] ?? "";
    const crons = [...line.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? "");
    for (const cron of Object.keys(DAILY_CRONS)) expect(crons).toContain(cron);
    for (const cron of crons) expect(cron === "*/15 * * * *" || cron in DAILY_CRONS).toBe(true);
  });

  it("runs the activity clock in its own batch, not with the dances", () => {
    const names = Object.values(DAILY_CRONS).flat().map((b) => b.name);
    expect(names).toEqual(expect.arrayContaining(["applications", "trainees", "diamonds", "dances", "activity", "drafts"]));
    const env = {} as never;
    const dances = Object.values(DAILY_CRONS).flat().find((b) => b.name === "dances")!.jobs(env).map(([n]) => n);
    expect(dances).not.toContain("activity clock");
  });
});
