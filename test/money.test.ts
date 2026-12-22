import { describe, expect, it } from "vitest";
import type { SignupView } from "../src/dances/dance";
import type { CastRecord } from "../src/dances/lock";
import { creditLine, digest, money, parseMoneyCustomId, moneyCustomId, settleFinal, settleWhole, tablePayload } from "../src/dances/money";

const dance = { id: "d1", name: "Genie", deposit: 25 };
const paid = (userId: string, name: string, receipt = true): SignupView => ({
  signup: { danceId: "d1", userId, name, signedUpAt: "", paid: { method: "venmo", at: "" } },
  ...(receipt ? { receipt: { danceId: "d1", userId, by: "venmo", at: "", venmo: { paymentId: "p", cents: 2500, payer: `${name} V` } } } : {}),
});
const cast = (over: Partial<CastRecord> = {}): CastRecord => ({
  danceId: "d1", pool: ["1", "2", "3", "4"], final: ["1", "2", "3"], names: { "1": "Ann", "2": "Bo", "3": "Cy", "4": "Di" }, pays: {}, updatedAt: "", locked: { by: "L", at: "" }, ...over,
});
const now = new Date("2027-01-01T00:00:00Z");

describe("settleFinal", () => {
  it("splits the studio cost evenly, with set payments taken out first", () => {
    const s = settleFinal(dance, cast({ pays: { "3": 0 } }), [paid("1", "Ann"), paid("2", "Bo"), paid("3", "Cy")], 3000, now);
    expect(s.rows.map((r) => [r.userId, r.shareCents, r.leftCents])).toEqual([["1", 1500, 1000], ["2", 1500, 1000], ["3", 0, 2500]]);
    expect(s.rows[0]!.how).toBe("Venmo (Ann V)");
  });

  it("someone who owes is shown, not sent; unconfirmed payments are left out and listed", () => {
    const s = settleFinal(dance, cast(), [paid("1", "Ann"), paid("2", "Bo", false)], 9000, now);
    expect(s.rows.find((r) => r.userId === "2")!.leftCents).toBe(-3000);
    expect(s.unconfirmed).toEqual([{ userId: "2", name: "Bo" }]);
    const t = tablePayload(s);
    expect(t.content).toContain("**owes $30** (not sent to them)");
    expect(t.content).toContain("Said they paid, but not confirmed");
  });

  it("someone who paid and left after the lock gets their whole deposit back", () => {
    const s = settleFinal(dance, cast(), [paid("1", "Ann"), paid("4", "Di")], 3000, now);
    expect(s.rows.find((r) => r.userId === "4")).toMatchObject({ leftCents: 2500, note: "left the dance before the end" });
  });

  it("the digest changes with the numbers", () => {
    const a = settleFinal(dance, cast(), [paid("1", "Ann")], 3000, now);
    const b = settleFinal(dance, cast(), [paid("1", "Ann")], 3100, now);
    expect(digest(a)).not.toBe(digest(b));
    expect(digest(a)).toBe(digest(settleFinal(dance, cast(), [paid("1", "Ann")], 3000, new Date())));
  });
});

describe("settleWhole and the rest", () => {
  it("not picked: everyone not dancing with a received deposit", () => {
    const s = settleWhole(dance, "unpicked", [paid("1", "Ann"), paid("4", "Di"), paid("5", "Ed", false)], ["1"], now);
    expect(s.rows.map((r) => [r.userId, r.leftCents])).toEqual([["4", 2500]]);
    expect(s.unconfirmed.map((u) => u.userId)).toEqual(["5"]);
  });

  it("custom ids fit Discord and read back", () => {
    const id = moneyCustomId("send", "abcdefghijklmnop", "unpicked", "zzzzzzz");
    expect(id.length).toBeLessThanOrEqual(100);
    expect(parseMoneyCustomId(id)).toEqual({ action: "send", danceId: "abcdefghijklmnop", kind: "unpicked", extra: "zzzzzzz" });
    expect(parseMoneyCustomId("money|steal|x|final")).toBeNull();
  });

  it("credit lines and money", () => {
    expect(money(1250)).toBe("$12.50");
    expect(money(-500)).toBe("-$5");
    expect(creditLine(2500, 3000, 0)).toContain("covers this deposit");
    expect(creditLine(2500, 1000, 0)).toContain("pay the other $15");
    expect(creditLine(2500, 0, 1000)).toContain("pay the other $15");
    expect(creditLine(2500, 0, 0)).toBeNull();
  });
});
