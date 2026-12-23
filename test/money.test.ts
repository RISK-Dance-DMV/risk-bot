import { describe, expect, it } from "vitest";
import type { SignupView } from "../src/dances/dance";
import type { CastRecord } from "../src/dances/lock";
import { creditLine, digest, money, parseMoneyCustomId, moneyCustomId, settleFinal, settleWhole, tablePayload, leftoverDm, choiceDonePayload, refundToSendPayload, sendByLabel } from "../src/dances/money";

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

describe("review fixes", () => {
  it("someone settled at Lock isn't settled again at Finish", () => {
    const s = settleFinal(dance, cast(), [paid("1", "Ann"), paid("4", "Di")], 3000, now, ["4"]);
    expect(s.rows.find((r) => r.userId === "4")).toBeUndefined();
  });

  it("credit put toward a deposit counts as paid when the rest never came", () => {
    const s = settleWhole(dance, "cancelled", [paid("5", "Ed", false)], [], now, { "5": 1000 });
    expect(s.rows).toMatchObject([{ userId: "5", paidCents: 1000, leftCents: 1000, how: "credit" }]);
    const f = settleFinal(dance, cast({ final: ["1"] }), [paid("1", "Ann", false)], 2000, now, [], { "1": 1000 });
    expect(f.rows[0]).toMatchObject({ paidCents: 1000, leftCents: -1000 });
  });

  it("a table too long for one message gets short lines, and never a Send button if it still doesn't fit", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => paid(String(100 + i), `Dancer number ${i} with a long name`));
    const ids = (n: number) => Array.from({ length: n }, (_, i) => String(100 + i));
    const mid = settleWhole(dance, "unpicked", many(30), [], now);
    const t = tablePayload(mid);
    expect(t.content!.length).toBeLessThanOrEqual(2000);
    expect(JSON.stringify(t.components)).toContain("money|send|");
    expect(t.content).toContain("• Dancer number 29 with a long name: $25");
    const huge = settleWhole(dance, "unpicked", many(80), [], now);
    const h = tablePayload(huge);
    expect(h.content).toContain("Settle this one by hand");
    expect(h.components).toEqual([]);
    void ids;
  });
});

describe("overpayments", () => {
  const venmo = (userId: string, name: string, cents: number): SignupView => ({
    signup: { danceId: "d1", userId, name, signedUpAt: "", paid: { method: "venmo", at: "" } },
    receipt: { danceId: "d1", userId, by: "venmo", at: "", venmo: { paymentId: `p${userId}`, cents, payer: `${name} V` } },
  });
  const zelle = (userId: string, name: string): SignupView => ({
    signup: { danceId: "d1", userId, name, signedUpAt: "", paid: { method: "zelle", at: "" } },
    receipt: { danceId: "d1", userId, by: "director", at: "" },
  });

  it("gives the extra back at Finish", () => {
    const s = settleFinal(dance, cast(), [venmo("1", "Ann", 4000), paid("2", "Bo"), zelle("3", "Cy")], 3000, now);
    const ann = s.rows.find((r) => r.userId === "1")!;
    expect(ann.paidCents).toBe(4000);
    expect(ann.leftCents).toBe(3000);
    expect(ann.note).toBe("paid $15 more than the deposit: check it wasn't for someone else");
    expect(s.rows.find((r) => r.userId === "3")!.paidCents).toBe(2500);
  });

  it("never counts a confirmed deposit as less than the deposit", () => {
    // A director confirmed a $10 Venmo that was half of a deposit paid in two goes.
    const s = settleFinal(dance, cast(), [venmo("1", "Ann", 1000), paid("2", "Bo"), paid("3", "Cy")], 3000, now);
    expect(s.rows.find((r) => r.userId === "1")!.paidCents).toBe(2500);
  });

  it("counts credit plus a Venmo payment bigger than the rest", () => {
    // $10 credit, then $20 by Venmo toward the $15 left: $5 extra.
    const s = settleFinal(dance, cast(), [venmo("1", "Ann", 2000), paid("2", "Bo"), paid("3", "Cy")], 3000, now, [], { "1": 1000 });
    expect(s.rows.find((r) => r.userId === "1")!.paidCents).toBe(3000);
  });

  it("gives the whole amount back to someone not picked", () => {
    const s = settleWhole(dance, "unpicked", [venmo("4", "Di", 3500)], ["1", "2", "3"], now);
    expect(s.rows[0]).toMatchObject({ paidCents: 3500, leftCents: 3500, note: "paid $10 more than the deposit: check it wasn't for someone else" });
  });

  it("says 'the money you paid' in the DM, not 'your deposit'", () => {
    const s = settleWhole(dance, "unpicked", [venmo("4", "Di", 3500)], [], now);
    const table = tablePayload(s).content ?? "";
    expect(table).toContain("the $35 you paid is yours");
    const plain = settleWhole(dance, "unpicked", [paid("4", "Di")], [], now);
    expect(tablePayload(plain).content ?? "").toContain("your $25 deposit is yours");
  });
});

describe("refunds are sent within 1-5 days (Alina, Dec 23)", () => {
  const s = settleWhole(dance, "unpicked", [paid("1", "Ann"), paid("4", "Di")], ["1"], now);
  const r = s.rows[0]!;

  it("says so when the dancer is offered a refund, and after they ask", () => {
    expect(leftoverDm(s, r).content).toContain("it's kept as credit. Refunds are sent within 1-5 days.");
    expect(choiceDonePayload(s, r, { choice: "refund", at: now.toISOString(), by: "4" }).content).toContain(
      "You asked for your $25 back. Refunds are sent within 1-5 days. You'll get a message when it's on its way.",
    );
  });

  it("shows directors the day to send it by, 5 days after they asked, until it's sent", () => {
    const asked = "2027-01-04T03:00:00Z"; // Jan 3, 10 PM in New York
    expect(sendByLabel(asked)).toBe("Fri Jan 8");
    // Across the clock changes: still 5 calendar days.
    expect(sendByLabel("2027-03-10T04:30:00Z")).toBe("Sun Mar 14"); // Mar 9, 11:30 PM EST
    expect(sendByLabel("2027-11-03T04:30:00Z")).toBe("Mon Nov 8"); // Nov 3, 12:30 AM EDT
    expect(refundToSendPayload(s, r, undefined, asked).content).toMatch(/They paid by .*\. \*\*Send by Fri Jan 8\.\*\*$/);
    expect(refundToSendPayload(s, r, { by: "9", at: asked }, asked).content).not.toContain("Send by");
    // A refund asked for before this change has no date to count from.
    expect(refundToSendPayload(s, r, undefined, undefined).content).not.toContain("Send by");
  });
});
