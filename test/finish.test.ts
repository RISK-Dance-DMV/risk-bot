import { describe, expect, it } from "vitest";
import { dancedBy, finishAction, whereIs } from "../src/dances/finish";
import type { CastRecord } from "../src/dances/lock";

const base: CastRecord = { danceId: "d", pool: ["1", "2"], final: ["1", "2"], names: {}, pays: {}, updatedAt: "", locked: { by: "L", at: "" } };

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
    expect(finishAction(null, "promoting", "2027-01-10", undefined)).toBeNull();
    expect(finishAction({ ...base, locked: undefined }, "promoting", "2027-01-10", undefined)).toBeNull();
    expect(finishAction({ ...base, cancelled: { by: "L", at: "" } }, "finished", "2027-01-10", undefined)).toBeNull();
    expect(finishAction({ ...base, finished: { by: "L", at: "" } }, "finished", "2027-01-10", undefined)).toBeNull();
  });

  it("moves to Active from the first rehearsal day, once", () => {
    expect(finishAction(base, "confirmed", "2027-01-09", "2027-01-10")).toBeNull();
    expect(finishAction(base, "confirmed", "2027-01-10", "2027-01-10")).toBe("activate");
    expect(finishAction(base, "confirming", "2027-01-11", "2027-01-10")).toBe("activate");
    expect(finishAction(base, "confirmed", "2027-01-11", undefined)).toBeNull();
    expect(finishAction({ ...base, activeAt: "x" }, "confirmed", "2027-01-11", "2027-01-10")).toBeNull();
    expect(finishAction(base, "active", "2027-01-11", "2027-01-10")).toBeNull();
  });

  it("posts the final check once in Promoting; finishes or bounces from Finished", () => {
    expect(finishAction(base, "promoting", "", undefined)).toBe("final-check");
    expect(finishAction({ ...base, finalCheck: { at: "" } }, "promoting", "", undefined)).toBeNull();
    // Finished counts only on arriving there.
    const seen = { ...base, seenIn: "promoting" };
    expect(finishAction(seen, "finished", "", undefined)).toBe("bounce");
    expect(finishAction({ ...seen, finalCheck: { at: "" }, confirmed: { by: "L", at: "", final: ["1"] } }, "finished", "", undefined)).toBe("finish");
    // First seen there (finished by hand before step 7), or still there after a failed move back: left alone.
    expect(finishAction(base, "finished", "", undefined)).toBeNull();
    expect(finishAction({ ...base, seenIn: "finished" }, "finished", "", undefined)).toBeNull();
  });

  it("counts Final dancers", () => {
    expect(dancedBy(base)).toEqual(["1", "2"]);
  });
});
