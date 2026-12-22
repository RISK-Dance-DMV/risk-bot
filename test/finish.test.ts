import { describe, expect, it } from "vitest";
import { BOUNCE_RETRY_MS, dancedBy, finishAction, whereIs } from "../src/dances/finish";
import type { CastRecord } from "../src/dances/lock";

const base: CastRecord = { danceId: "d", pool: ["1", "2"], final: ["1", "2"], names: {}, pays: {}, updatedAt: "", locked: { by: "L", at: "" } };
const now = new Date("2027-01-10T15:00:00Z");

describe("whereIs", () => {
  it("reads the dance categories whatever their emojis and separators", () => {
    expect(whereIs("💃 Active・Dances")).toBe("active");
    expect(whereIs("📣 PROMOTING DANCES")).toBe("promoting");
    expect(whereIs("🏁-finished-dances")).toBe("finished");
    expect(whereIs("Confirmed Dances")).toBe("confirmed");
    expect(whereIs("General")).toBe("other");
    expect(whereIs(undefined)).toBe("other");
  });
});

describe("finishAction", () => {
  it("does nothing for dances that aren't locked, or are cancelled or finished", () => {
    expect(finishAction(null, "promoting", "2027-01-10", undefined, now)).toBeNull();
    expect(finishAction({ ...base, locked: undefined }, "promoting", "2027-01-10", undefined, now)).toBeNull();
    expect(finishAction({ ...base, cancelled: { by: "L", at: "" } }, "finished", "2027-01-10", undefined, now)).toBeNull();
    expect(finishAction({ ...base, finished: { by: "L", at: "" } }, "finished", "2027-01-10", undefined, now)).toBeNull();
  });

  it("moves to Active from the first rehearsal day, once", () => {
    expect(finishAction(base, "confirmed", "2027-01-09", "2027-01-10", now)).toBeNull();
    expect(finishAction(base, "confirmed", "2027-01-10", "2027-01-10", now)).toBe("activate");
    expect(finishAction(base, "confirming", "2027-01-11", "2027-01-10", now)).toBe("activate");
    expect(finishAction(base, "confirmed", "2027-01-11", undefined, now)).toBeNull();
    expect(finishAction({ ...base, activeAt: "x" }, "confirmed", "2027-01-11", "2027-01-10", now)).toBeNull();
    expect(finishAction(base, "active", "2027-01-11", "2027-01-10", now)).toBeNull();
  });

  it("posts the final check once in Promoting; finishes or bounces from Finished", () => {
    expect(finishAction(base, "promoting", "", undefined, now)).toBe("final-check");
    expect(finishAction({ ...base, finalCheck: { at: "" } }, "promoting", "", undefined, now)).toBeNull();
    expect(finishAction(base, "finished", "", undefined, now)).toBe("bounce");
    expect(finishAction({ ...base, finalCheck: { at: "" }, confirmed: { by: "L", at: "", final: ["1"] } }, "finished", "", undefined, now)).toBe("finish");
    // A move back that keeps failing is tried once a day, not every 15 minutes.
    const recent = new Date(now.getTime() - 60_000).toISOString();
    expect(finishAction({ ...base, bouncedAt: recent }, "finished", "", undefined, now)).toBeNull();
    const old = new Date(now.getTime() - BOUNCE_RETRY_MS - 1).toISOString();
    expect(finishAction({ ...base, bouncedAt: old }, "finished", "", undefined, now)).toBe("bounce");
  });

  it("counts the confirmed dancers once there are some", () => {
    expect(dancedBy(base)).toEqual(["1", "2"]);
    expect(dancedBy({ ...base, confirmed: { by: "L", at: "", final: ["2"] } })).toEqual(["2"]);
  });
});
