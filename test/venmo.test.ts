import { describe, expect, it } from "vitest";
import type { SignupView } from "../src/dances/dance";
import {
  askPayload,
  decide,
  matchDance,
  matchDancer,
  nameKey,
  parseVenmoCustomId,
  parseVenmoEmail,
  simulatedPayment,
  tickedPayload,
  venmoCustomId,
  type VenmoPayment,
} from "../src/dances/venmo";

/** A "paid you" email as Gmail's plain text gives it (names changed). */
const BODY = `Venmo logo
Mia park image
Mia park paid you

$
35
00
Test-danger

See transaction

Money credited to your Venmo account.
Transaction details
Date
Dec 21, 2026

Transaction ID
7UC14716VV933733D

Sent to
@risky-aliners
`;

const view = (userId: string, name: string, received = false): SignupView => ({
  signup: { danceId: "d1", userId, name, signedUpAt: "" },
  ...(received ? { receipt: { danceId: "d1", userId, by: "x", at: "" } } : {}),
});

const pay = (over: Partial<VenmoPayment> = {}): VenmoPayment => ({ id: "txn-1", payer: "Mia park", cents: 3500, note: "Test-danger", date: "2026-12-21T20:00:00Z", ...over });

describe("reading a Venmo email", () => {
  it("finds who paid, how much, the note and the transaction", () => {
    const p = parseVenmoEmail({ id: "m1", date: "2026-12-21T20:00:00Z", subject: "Mia park paid you $35.00", body: BODY });
    expect(p).toEqual({ id: "txn-7UC14716VV933733D", payer: "Mia park", cents: 3500, note: "Test-danger", date: "2026-12-21T20:00:00Z" });
  });

  it("reads Venmo's current subject", () => {
    const p = parseVenmoEmail({
      id: "m9",
      date: "2026-12-21T20:13:00Z",
      subject: "Mia Park paid $35.00 to your Venmo account. Leave it in Venmo or transfer it to your bank account.",
      body: BODY,
    });
    expect(p).toMatchObject({ id: "txn-7UC14716VV933733D", payer: "Mia Park", cents: 3500, note: "Test-danger" });
  });

  it("works from the body alone, and with no note", () => {
    const p = parseVenmoEmail({ id: "m2", date: "", subject: "You got paid", body: BODY });
    expect(p).toMatchObject({ payer: "Mia park", cents: 3500, note: "Test-danger" });
    const noNote = parseVenmoEmail({ id: "m3", date: "", subject: "", body: "Mia park paid you\n$\n12\n50\nSee transaction\n" });
    expect(noNote).toMatchObject({ id: "mail-m3", cents: 1250, note: "" });
  });

  it("finds the note whichever way the body lays out the amount", () => {
    const subject = "Alina Yu paid $35.00 to your Venmo account. Leave it in Venmo or transfer it to your bank account.";
    const inline = parseVenmoEmail({ id: "a", date: "", subject, body: "Venmo\nAlina Yu paid you $35.00\nTest-danger\nSee transaction\nTransaction ID\n7UC14716VV933733D\n" });
    expect(inline).toMatchObject({ payer: "Alina Yu", cents: 3500, note: "Test-danger", id: "txn-7UC14716VV933733D" });
    const oneLine = parseVenmoEmail({ id: "b", date: "", subject, body: "Alina Yu paid you\n+ $35.00\nTest-danger\nTransaction details\n" });
    expect(oneLine).toMatchObject({ cents: 3500, note: "Test-danger" });
    const noteFirst = parseVenmoEmail({ id: "c", date: "", subject, body: "Alina Yu paid you\nTest-danger\nSee transaction\n" });
    expect(noteFirst).toMatchObject({ cents: 3500, note: "Test-danger" });
    // A preview line that says "paid" too, and lines after the note, stay out of it.
    const extra = parseVenmoEmail({ id: "d", date: "", subject, body: `${subject}\nAlina Yu paid you\n$35.00\nGenie\nPrivate\nVenmo is a service of PayPal\n` });
    expect(extra).toMatchObject({ cents: 3500, note: "Genie" });
  });

  it("a \".\" (or other mark) on its own line between dollars and cents isn't the note (Dec 22's email)", () => {
    const subject = "Alina yu paid $35.00 to your Venmo account. Leave it in Venmo or transfer it to your bank account.";
    const body = "Alina yu paid you\n$\n35\n.\n00\nTest-danger\nSee transaction\nMoney credited to your Venmo account.\nTransaction details\nDate\nDec 22, 2026\n";
    expect(parseVenmoEmail({ id: "e", date: "", subject, body })).toMatchObject({ payer: "Alina yu", cents: 3500, note: "Test-danger" });
    // Without the subject's amount, the cents still come from the body.
    expect(parseVenmoEmail({ id: "f", date: "", subject: "", body: body.replace("00\n", "50\n") })).toMatchObject({ cents: 3550, note: "Test-danger" });
    // Invisible and punctuation-only lines are skipped too.
    expect(parseVenmoEmail({ id: "g", date: "", subject, body: "Alina yu paid you\n$\n35\n\u200b\n00\n·\nTest-danger\nSee transaction\n" })).toMatchObject({ cents: 3500, note: "Test-danger" });
    // A "." further down (after the note) never changes the cents.
    expect(parseVenmoEmail({ id: "h", date: "", subject: "", body: "Mia paid you\n$\n35\n00\nGenie\n.\n12\n" })).toMatchObject({ cents: 3500, note: "Genie" });
  });

  it("reads a paid request, and keeps an unverified email for a director", () => {
    const p = parseVenmoEmail({ id: "r", date: "", subject: "Mia park paid your $35.00 request", body: "", verified: false });
    expect(p).toMatchObject({ payer: "Mia park", cents: 3500, unverified: true });
    expect(decide({ ...p!, note: "Genie" }, { id: "d", name: "Genie", deposit: 35 }, [view("1", "Mia Park")], null)).toMatchObject({ kind: "ask" });
  });

  it("ignores emails that aren't someone paying RISK", () => {
    expect(parseVenmoEmail({ id: "m4", date: "", subject: "You paid Mia park $20.00", body: "You paid Mia park\n$\n20\n00" })).toBeNull();
    expect(parseVenmoEmail({ id: "m5", date: "", subject: "Mia park requests $5.00", body: "Mia park requests $5.00" })).toBeNull();
    expect(parseVenmoEmail({ id: "m6", date: "", subject: "You paid Mia Park $35.00", body: BODY })).toBeNull();
    expect(parseVenmoEmail({ id: "m7", date: "", subject: "Fwd: You paid Mia Park $35.00", body: BODY })).toBeNull();
    expect(parseVenmoEmail({ id: "m8", date: "", subject: "Mia hasn't paid your $35.00 request", body: "" })).toBeNull();
  });
});

describe("matching", () => {
  const dances = [
    { id: "d1", name: "test-danger", deposit: 35, test: true },
    { id: "d2", name: "Genie", deposit: 25, test: false },
    { id: "d3", name: "Genie 2", deposit: 25, test: false },
  ];

  it("the note names the dance, ignoring capitals, spaces and dashes; the longest name wins", () => {
    expect(matchDance("Test-danger", dances)?.id).toBe("d1");
    expect(matchDance("test danger deposit!", dances)?.id).toBe("d1");
    expect(matchDance("genie 2", dances)?.id).toBe("d3");
    expect(matchDance("for genie", dances)?.id).toBe("d2");
    expect(matchDance("genie and test danger", dances)).toBeNull();
    expect(matchDance("", dances)).toBeNull();
    expect(matchDance("donation", [{ id: "x", name: "On" }])).toBeNull();
    expect(matchDance("on stage", [{ id: "x", name: "On" }])?.id).toBe("x");
    expect(matchDance("studio", dances)).toBeNull();
    expect(nameKey("Test Danger")).toBe(nameKey("test-danger"));
  });

  it("a test dance's name counts without its test- prefix, unless a real dance fits", () => {
    const test = { id: "t", name: "test-Test Danger" };
    const real = { id: "g", name: "Genie" };
    const testGenie = { id: "tg", name: "test-Genie" };
    expect(matchDance("Test-danger", [test, real])).toBe(test);
    expect(matchDance("genie deposit", [real, testGenie])).toBe(real);
    expect(matchDance("genie", [testGenie])).toBe(testGenie);
  });

  it("the dancer: someone tied to this Venmo name before, else full name, else a unique first name", () => {
    const views = [view("1", "Mia Park"), view("2", "Dana"), view("3", "Dana Lee")];
    expect(matchDancer("mia park", views, null)?.signup.userId).toBe("1");
    // A different last name never matches; a one-word server name matches the payer's first name.
    expect(matchDancer("Mia Kim", views, null)).toBeNull();
    expect(matchDancer("Dana Smith", views, null)?.signup.userId).toBe("2");
    expect(matchDancer("Mia", views, null)?.signup.userId).toBe("1");
    // A director's earlier pick, unless the full name matches someone.
    expect(matchDancer("Anyone", views, "3")?.signup.userId).toBe("3");
    expect(matchDancer("Mia Park", views, "9")?.signup.userId).toBe("1");
    expect(matchDancer("Someone", views, "9")).toBeNull();
  });

  it("ticks a full deposit; asks about short, doubled, unmatched or unnamed payments", () => {
    const d = dances[0]!;
    expect(decide(pay(), d, [view("1", "Mia Park")], null)).toEqual({ kind: "ticked", danceId: "d1", userId: "1", extraCents: 0 });
    expect(decide(pay({ cents: 4000 }), d, [view("1", "Mia Park")], null)).toMatchObject({ kind: "ticked", extraCents: 500 });
    expect(decide(pay({ cents: 2000 }), d, [view("1", "Mia Park")], null)).toMatchObject({ kind: "ask", reason: "it's $20, but the deposit is $35" });
    expect(decide(pay(), d, [view("1", "Mia Park", true)], null)).toMatchObject({ kind: "ask", userId: "1" });
    expect(decide(pay(), d, [view("2", "Dana")], null)).toMatchObject({ kind: "ask", danceId: "d1" });
    expect(decide(pay({ note: "hi" }), null, [], null)).toMatchObject({ kind: "ask", reason: `the note "hi" doesn't name an open dance` });
    expect(decide(pay(), { ...d, deposit: 0 }, [view("1", "Mia Park")], null)).toMatchObject({ kind: "ask" });
  });
});

describe("#member-deposits", () => {
  it("a ticked payment is a quiet line; an unmatched one asks for the dance, then who paid", () => {
    const ticked = tickedPayload(pay(), { name: "test-danger", test: true }, "1", 0);
    expect(ticked.content).toBe(`🧪 ✅ **Mia park** paid $35 on Venmo, note "Test-danger" (Dec 21). Ticked <@1>'s **test-danger** deposit.`);
    expect(ticked.allowed_mentions).toEqual({ parse: [] });

    const noDance = askPayload(pay({ note: "x" }), "the note doesn't name an open dance", null, [{ id: "d2", name: "Genie" }]);
    expect(JSON.stringify(noDance.components)).toContain(venmoCustomId("dance", "txn-1"));
    const withDance = askPayload(pay(), "no one matches", { id: "d2", name: "Genie", test: false }, [], [{ id: "1", name: "Mia" }]);
    expect(JSON.stringify(withDance.components)).toContain(venmoCustomId("whou", "txn-1", "d2"));
    expect(JSON.stringify(withDance.components)).toContain(venmoCustomId("who", "txn-1", "d2"));
    expect(JSON.stringify(withDance.components)).toContain(venmoCustomId("skip", "txn-1"));
    expect(parseVenmoCustomId(venmoCustomId("who", "txn-1", "d2"))).toEqual({ action: "who", paymentId: "txn-1", danceId: "d2" });
    expect(parseVenmoCustomId("dance|who|x")).toBeNull();
    expect(venmoCustomId("who", "txn-7UC14716VV933733D", "d".repeat(40)).length).toBeLessThanOrEqual(100);
  });
});

describe("Simulate Venmo payment", () => {
  it("reads the form, or says what's wrong", () => {
    const now = new Date("2026-12-21T20:00:00Z");
    expect(simulatedPayment({ payer: "Mia", amount: "$25.5", note: "Genie" }, "sim-1", now)).toEqual({
      ok: true,
      payment: { id: "sim-1", payer: "Mia", cents: 2550, note: "Genie", date: now.toISOString(), simulated: true },
    });
    expect(simulatedPayment({ payer: "", amount: "25" }, "s", now)).toMatchObject({ ok: false });
    expect(simulatedPayment({ payer: "Mia", amount: "lots" }, "s", now)).toMatchObject({ ok: false });
    expect(simulatedPayment({ payer: "Mia", amount: "0" }, "s", now)).toMatchObject({ ok: false });
  });
});
