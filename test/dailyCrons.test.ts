import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DAILY_BATCHES, DAILY_CRON } from "../src/index";
import { nextSweepUnix } from "../src/diamonds/flow";

describe("daily jobs on Cloudflare's timer", () => {
  it("wrangler.toml has the 15-minute timer and the daily one, and nothing else", () => {
    const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
    const line = /^crons\s*=\s*\[(.*)\]/m.exec(toml)?.[1] ?? "";
    const crons = [...line.matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? "");
    expect(crons.sort()).toEqual(["*/15 * * * *", DAILY_CRON].sort());
  });

  it("each minute the daily timer fires runs one batch, and each batch has a minute", () => {
    const minutes = DAILY_CRON.split(" ")[0]!.split(",").map(Number);
    expect(minutes.sort((a, b) => a - b)).toEqual(Object.keys(DAILY_BATCHES).map(Number).sort((a, b) => a - b));
    expect(DAILY_CRON.split(" ")[1]).toBe("13");
  });

  it("runs the activity clock in its own batch, not with the dances", () => {
    const env = {} as never;
    const batches = Object.values(DAILY_BATCHES);
    expect(batches.map((b) => b.name).sort()).toEqual(["activity", "applications", "dances", "diamonds", "drafts", "trainees"]);
    expect(batches.find((b) => b.name === "dances")!.jobs(env).map(([n]) => n)).not.toContain("activity clock");
    expect(batches.find((b) => b.name === "activity")!.jobs(env).map(([n]) => n)).toEqual(["activity clock", "member reminder"]);
  });

  it("the Diamonds warning names the minute the Diamonds sweep really runs", () => {
    const minute = Number(Object.entries(DAILY_BATCHES).find(([, b]) => b.name === "diamonds")![0]);
    const at = new Date(nextSweepUnix(new Date("2027-01-10T00:00:00Z")) * 1000);
    expect([at.getUTCHours(), at.getUTCMinutes()]).toEqual([13, minute]);
  });
});
