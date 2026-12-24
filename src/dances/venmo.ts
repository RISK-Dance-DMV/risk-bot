/**
 * Dance tools build step 6: Venmo deposits, ticked from RISK's Gmail.
 *
 * Every 15 minutes Apps Script hands over the Venmo "paid you" emails from the
 * last 3 days. Each is read here (who paid, how much, the note), matched to a
 * dance by its note and to a signed-up dancer by name, and ticked. Anything
 * it can't tie down goes to #member-deposits for a director to pick who paid.
 * Pure: the reading and writing is in venmoFlow.ts.
 */
import { money } from "./money";
import { looseKey } from "../names";
import { ButtonStyle, ComponentType, type MessagePayload } from "../discord/types";
import type { DanceRecord, SignupView } from "./dance";

/** One email, as Apps Script hands it over. */
export interface VenmoEmail {
  id: string;
  date: string;
  subject: string;
  body: string;
  /** Gmail checked Venmo's signature on it. */
  verified?: boolean;
}

/** A payment, read from an email (or typed into Simulate Venmo payment). */
export interface VenmoPayment {
  /** The Venmo transaction id when the email has one, else the email's id. "sim-…" for a simulated one. */
  id: string;
  payer: string;
  /** In cents, so $35.00 is 3500. */
  cents: number;
  note: string;
  date: string;
  simulated?: boolean;
  /** Only a payment Gmail confirmed came from Venmo is ticked without a director. */
  unverified?: boolean;
}

/** How many days of emails Apps Script reads (Alina: only the last few days). */
export const VENMO_DAYS = 3;

/** Letters and digits only, lowercase: "Test-danger" and "Test Danger" are both "testdanger". */
export function nameKey(s: string): string {
  return looseKey(s);
}

/** Where the note ends in a Venmo email's body. */
const STOP = /^(?:see transaction|transaction details|transaction id|money credited|date$|sent to|payment method|like$|comment$)/i;

/** Reads a Venmo "paid you" email, or null if it isn't one. */
export function parseVenmoEmail(email: VenmoEmail): VenmoPayment | null {
  const lines = email.body
    .split(/\r?\n/)
    .map((l) => l.replace(/\u00a0/g, " ").trim())
    .filter((l) => l.length > 0);
  // Subjects: "Mia paid $35.00 to your Venmo account. …", "Mia paid you $35.00", "Mia paid your $35.00 request".
  // The body says "Mia paid you".
  const PAID = /^(.+?) paid (?:your?\b|\$)/i;
  // RISK paying someone, or a reminder ("Mia hasn't paid your request"): not a payment to RISK.
  if (/^\s*(?:fwd?:\s*)?you(?:'ve)? paid/i.test(email.subject) || /n['’]t paid/i.test(email.subject)) return null;
  const payerLine = PAID.exec(email.subject)?.[1] ?? lines.map((l) => PAID.exec(l)?.[1]).find(Boolean);
  if (!payerLine) return null;
  const payer = payerLine.replace(/^Fwd?:\s*/i, "").trim();
  let cents: number | null = null;
  const fromSubject = /\$\s*([\d,]+)(?:\.(\d{2}))?/.exec(email.subject);
  if (fromSubject) cents = Number(fromSubject[1]!.replace(/,/g, "")) * 100 + Number(fromSubject[2] ?? 0);
  // The body shows the amount ("$", "35", "00" on lines of their own, or
  // "$35.00" on one, or inside the "paid" line), then the note, then
  // "See transaction" or the transaction details.
  // The last "paid" line: an email can open with a preview line that says it too.
  const at = lines.map((l) => PAID.test(l)).lastIndexOf(true);
  let dollars: string | null = null;
  let centsPart = "00";
  const noteParts: string[] = [];
  const before: string[] = [];
  /** The line the dollars were on, so a lone "." right after it can give the cents. */
  let dollarsAt = -1;
  if (at >= 0) {
    const inline = /\$\s*([\d,]+)(?:\.(\d{2}))?/.exec(lines[at]!);
    if (inline) {
      dollars = inline[1]!;
      centsPart = inline[2] ?? "00";
    }
    for (let i = at + 1; i < lines.length; i++) {
      const l = lines[i]!;
      if (STOP.test(l)) break;
      // A line with no letter or digit isn't a note: some emails draw "$35.00" with
      // the "." on a line of its own (Dec 22: "$", "35", ".", "00", "Test-danger").
      if (!/[\p{L}\p{N}]/u.test(l)) {
        if (dollarsAt === i - 1 && /^\.$/.test(l) && /^\d{2}$/.test(lines[i + 1] ?? "")) centsPart = lines[++i]!;
        continue;
      }
      if (l === "$" || /^[+-]?\s*\$?\s*[\d,]+(?:\.\d{2})?$/.test(l)) {
        if (dollars === null) {
          const one = /([\d,]+)(?:\.(\d{2}))?$/.exec(l);
          if (one && l !== "$") {
            dollars = one[1]!;
            dollarsAt = i;
            if (one[2]) centsPart = one[2];
            else if (/^\d{2}$/.test(lines[i + 1] ?? "")) centsPart = lines[++i]!;
          }
        }
        continue;
      }
      // The note comes after the amount; a line before it is kept in case the layout changes.
      (dollars !== null || inline ? noteParts : before).push(l);
    }
  }
  if (cents === null && dollars !== null) cents = Number(dollars.replace(/,/g, "")) * 100 + Number(centsPart);
  if (cents === null || !Number.isFinite(cents) || cents <= 0) return null;
  // One line: the note. Anything after it (a date, "Private", the footer) isn't.
  const note = (noteParts[0] ?? before.at(-1) ?? "").trim();
  const txn = /Transaction ID\s*:?\s*([A-Z0-9]{6,})/i.exec(lines.join("\n"))?.[1];
  return { id: txn ? `txn-${txn}` : `mail-${email.id}`, payer, cents, note, date: email.date, ...(email.verified === false ? { unverified: true } : {}) };
}

/** Cents as "$35" or "$35.50": the same as the money tables. */
export { money };

/** Every run of whole words in the note, each squashed like nameKey: "test danger dep" → test, testdanger, … */
function wordRuns(note: string): Set<string> {
  const words = note.split(/[^\p{L}\p{N}]+/u).map(nameKey).filter(Boolean);
  const runs = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    let run = "";
    for (let j = i; j < words.length && j < i + 8; j++) runs.add((run += words[j]));
  }
  return runs;
}

/**
 * Which open dance the note names: its name as whole words, ignoring
 * capitals, spaces and dashes ("Test Danger" is test-danger; "donation" isn't
 * "On"). "Genie 2" beats "Genie"; null if none, or the note names two
 * different dances (one payment for both goes to a director).
 */
export function matchDance<D extends Pick<DanceRecord, "id" | "name"> & { oldNames?: string[] }>(note: string, dances: D[]): D | null {
  const runs = wordRuns(note);
  if (runs.size === 0) return null;
  // A dance renamed with Edit dance still answers to its old names (Alina, Dec 24).
  const names = (d: D) => [d.name, ...(d.oldNames ?? [])];
  const hit = (n: string) => nameKey(n).length >= 2 && runs.has(nameKey(n));
  const matched = new Map<D, string>();
  for (const d of dances) {
    const n = names(d).filter(hit).sort((a, b) => nameKey(b).length - nameKey(a).length)[0];
    if (n) matched.set(d, nameKey(n));
  }
  // A test dance named "Test Danger" is "test-Test Danger": its name without the "test-" also counts, when nothing else fits.
  if (matched.size === 0) {
    for (const d of dances) {
      const n = names(d).filter((x) => /^test-/i.test(x) && hit(x.slice(5)))[0];
      if (n) matched.set(d, nameKey(n.slice(5)));
    }
  }
  const fits = [...matched.keys()];
  if (fits.length === 0) return null;
  if (fits.length === 1) return fits[0]!;
  // "Genie" inside "Genie 2" is the same mention; two separate dances ("Genie and Loco") are for a director.
  const keys = fits.map((d) => matched.get(d)!);
  const best = fits.filter((_, i) => !keys.some((k, j) => j !== i && k !== keys[i] && k.includes(keys[i]!)));
  return best.length === 1 ? best[0]! : null;
}

/**
 * Which signed-up dancer paid: the same full name; else someone this Venmo
 * name was tied to before (a director's pick); else the only one whose
 * one-word server name is the payer's first name ("Mia" for "Mia Park", but
 * never "Sam Park" for "Sam Lee").
 */
export function matchDancer(payer: string, views: SignupView[], remembered: string | null): SignupView | null {
  const full = nameKey(payer);
  const exact = views.filter((v) => nameKey(v.signup.name) === full);
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) return null;
  if (remembered) return views.find((v) => v.signup.userId === remembered) ?? null;
  const words = payer.trim().split(/\s+/);
  const first = nameKey(words[0] ?? "");
  if (!first) return null;
  const byFirst = views.filter((v) => {
    const theirs = v.signup.name.trim().split(/\s+/);
    if (words.length === 1) return nameKey(theirs[0] ?? "") === first;
    return theirs.length === 1 && nameKey(theirs[0]!) === first;
  });
  return byFirst.length === 1 ? byFirst[0]! : null;
}

export type VenmoOutcome =
  | { kind: "ticked"; danceId: string; userId: string; extraCents: number }
  | { kind: "ask"; danceId?: string; userId?: string; reason: string };

/** What to do with one payment, once its dance's sign-ups are known. */
export function decide(
  payment: VenmoPayment,
  dance: Pick<DanceRecord, "id" | "name" | "deposit"> | null,
  views: SignupView[],
  remembered: string | null,
  /** Step 8: credit each dancer already put toward this deposit, in cents. */
  creditUsed: Record<string, number> = {},
): VenmoOutcome {
  if (!dance) {
    return {
      kind: "ask",
      reason: payment.note ? `the note "${payment.note}" doesn't name an open dance` : "it has no note naming a dance",
    };
  }
  if (!dance.deposit) return { kind: "ask", danceId: dance.id, reason: `${dance.name} has no deposit` };
  const who = matchDancer(payment.payer, views, remembered);
  if (!who) {
    return {
      kind: "ask",
      danceId: dance.id,
      reason: remembered
        ? `${payment.payer} is someone who hasn't signed up for ${dance.name}`
        : `no one signed up for ${dance.name} matches the name ${payment.payer}`,
    };
  }
  const due = dance.deposit * 100 - (creditUsed[who.signup.userId] ?? 0);
  if (payment.unverified) {
    return { kind: "ask", danceId: dance.id, userId: who.signup.userId, reason: "Gmail couldn't confirm the email really came from Venmo, so check Venmo itself first" };
  }
  if (who.receipt) return { kind: "ask", danceId: dance.id, userId: who.signup.userId, reason: `<@${who.signup.userId}>'s deposit was already received, so this may be a second payment` };
  if (payment.cents < due) {
    return { kind: "ask", danceId: dance.id, userId: who.signup.userId, reason: `it's ${money(payment.cents)}, but the deposit is ${money(due)}` };
  }
  return { kind: "ticked", danceId: dance.id, userId: who.signup.userId, extraCents: payment.cents - due };
}

/* -------------------------------------------------------------------------- */
/* #member-deposits                                                            */
/* -------------------------------------------------------------------------- */

/** dance: pick the dance · who: pick from its sign-ups · whou: pick any member · skip: Not a deposit */
export type VenmoButton = "dance" | "who" | "whou" | "skip";

/** venmo|<action>|<payment id>|<dance id> */
export function venmoCustomId(action: VenmoButton, paymentId: string, danceId?: string): string {
  return ["venmo", action, paymentId, ...(danceId ? [danceId] : [])].join("|");
}

export function parseVenmoCustomId(customId: string): { action: VenmoButton; paymentId: string; danceId?: string } | null {
  const [prefix, action, paymentId, danceId] = customId.split("|");
  if (prefix !== "venmo" || !paymentId || !["dance", "who", "whou", "skip"].includes(action ?? "")) return null;
  return { action: action as VenmoButton, paymentId, ...(danceId ? { danceId } : {}) };
}

const NO_PINGS = { parse: [] as string[] };
const row = (...components: unknown[]) => ({ type: ComponentType.ACTION_ROW, components });

function paymentLine(p: VenmoPayment): string {
  const day = new Date(p.date);
  const when = Number.isNaN(day.getTime()) ? "" : ` (${day.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" })})`;
  return `**${p.payer}** paid ${money(p.cents)} on Venmo${p.note ? `, note "${p.note}"` : ", no note"}${when}`;
}

/** The bot ticked it: a line in #member-deposits, so directors can see what it did. */
export function tickedPayload(p: VenmoPayment, dance: Pick<DanceRecord, "name" | "test">, userId: string, extraCents: number): MessagePayload {
  return {
    content: `${dance.test || p.simulated ? "🧪 " : ""}${p.simulated ? "Simulated: " : ""}✅ ${paymentLine(p)}. Ticked <@${userId}>'s **${dance.name}** deposit.${
      extraCents > 0 ? ` That's ${money(extraCents)} more than the deposit. It shows on the money table at the end, so check then that it wasn't for someone else.` : ""
    }`,
    allowed_mentions: NO_PINGS,
  };
}

/** The bot couldn't tie it down: a director picks the dance (if needed), then who paid. */
export function askPayload(
  p: VenmoPayment,
  reason: string,
  dance: Pick<DanceRecord, "id" | "name" | "test"> | null,
  openDances: Pick<DanceRecord, "id" | "name">[],
  /** The dance's sign-ups, not yet received first. */
  signups: { id: string; name: string }[] = [],
): MessagePayload {
  const pickDance = !dance && openDances.length > 0;
  return {
    content: [
      `${dance?.test || p.simulated ? "🧪 " : ""}${p.simulated ? "Simulated: " : ""}💸 ${paymentLine(p)}.`,
      `I couldn't tick it: ${reason}.`,
      dance
        ? `Directors: pick who paid for **${dance.name}** and it's ticked as received (the second list is anyone in this server, for someone who hasn't pressed Sign up). Not a deposit? Press **Not a deposit**.`
        : pickDance
          ? "Directors: pick the dance, then who paid. Not a deposit? Press **Not a deposit**."
          : "No dance is open for sign-ups right now. Not a deposit? Press **Not a deposit**.",
    ].join("\n"),
    components: [
      ...(dance
        ? [
            ...(signups.length
              ? [
                  row({
                    type: ComponentType.STRING_SELECT,
                    custom_id: venmoCustomId("who", p.id, dance.id),
                    placeholder: "Who paid? (signed up)",
                    options: signups.slice(0, 25).map((s) => ({ label: s.name.slice(0, 100) || s.id, value: s.id })),
                  }),
                ]
              : []),
            row({ type: ComponentType.USER_SELECT, custom_id: venmoCustomId("whou", p.id, dance.id), placeholder: "Someone who hasn't signed up", min_values: 1, max_values: 1 }),
          ]
        : pickDance
          ? [
              row({
                type: ComponentType.STRING_SELECT,
                custom_id: venmoCustomId("dance", p.id),
                placeholder: "Which dance is it for?",
                options: openDances.slice(0, 25).map((d) => ({ label: d.name.slice(0, 100), value: d.id })),
              }),
            ]
          : []),
      row({ type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, label: "Not a deposit", custom_id: venmoCustomId("skip", p.id) }),
    ],
    allowed_mentions: NO_PINGS,
  };
}

/** After a director picked who paid. */
export function pickedPayload(
  p: VenmoPayment,
  dance: Pick<DanceRecord, "name" | "test">,
  userId: string,
  by: string,
  /** After a changed deposit: added to what they'd paid, already counted, or still this many cents short. */
  extra?: "topup" | "same" | number,
): MessagePayload {
  const what =
    extra === "topup"
      ? `Added it to what <@${userId}> had paid for **${dance.name}**`
      : extra === "same"
        ? `<@${userId}>'s **${dance.name}** deposit was already counted, so nothing was added`
        : `Ticked <@${userId}>'s **${dance.name}** deposit`;
  const owe = typeof extra === "number" ? ` It counts as ${money(p.cents)}, so they still owe ${money(extra)}: their Sign up asks for it.` : "";
  return {
    content: `${dance.test || p.simulated ? "🧪 " : ""}${p.simulated ? "Simulated: " : ""}✅ ${paymentLine(p)}. ${what}, picked by <@${by}>.${owe}`,
    components: [],
    allowed_mentions: NO_PINGS,
  };
}

/** An email from Venmo that couldn't be read: shown once, so nobody's payment slips by unseen. */
export function unreadablePayload(email: Pick<VenmoEmail, "subject" | "date">): MessagePayload {
  return {
    content: `💸 A Venmo email the bot couldn't read: "${email.subject.slice(0, 200)}" (${email.date.slice(0, 10)}). Check it in RISK's Gmail and tick the deposit by hand if it is one.`,
    allowed_mentions: NO_PINGS,
  };
}

export function skippedPayload(p: VenmoPayment, by: string): MessagePayload {
  return {
    content: `${p.simulated ? "🧪 Simulated: " : ""}➖ ${paymentLine(p)}. Not a deposit, said <@${by}>.`,
    components: [],
    allowed_mentions: NO_PINGS,
  };
}

/* -------------------------------------------------------------------------- */
/* Simulate Venmo payment (test dances)                                        */
/* -------------------------------------------------------------------------- */

export const SIM_PAYER = "payer";
export const SIM_AMOUNT = "amount";
export const SIM_NOTE = "note";

export function simulateModal(dance: Pick<DanceRecord, "name" | "deposit">, payer: string, customId: string): unknown {
  const field = (custom_id: string, label: string, value: string, max: number) => ({
    type: ComponentType.ACTION_ROW,
    components: [{ type: ComponentType.TEXT_INPUT, custom_id, label, style: 1, required: custom_id !== SIM_NOTE, max_length: max, value }],
  });
  return {
    type: 9, // MODAL
    data: {
      custom_id: customId,
      title: "Simulate a Venmo payment",
      components: [
        field(SIM_PAYER, "Name on Venmo", payer.slice(0, 60), 60),
        field(SIM_AMOUNT, "Amount in dollars", String(dance.deposit), 10),
        field(SIM_NOTE, "Note", dance.name.slice(0, 100), 100),
      ],
    },
  };
}

/** The form's answers as a payment, or a reason it can't be one. */
export function simulatedPayment(
  fields: { payer?: string; amount?: string; note?: string },
  id: string,
  now: Date,
): { ok: true; payment: VenmoPayment } | { ok: false; reason: string } {
  const payer = (fields.payer ?? "").trim();
  if (!payer) return { ok: false, reason: "Type the name on Venmo." };
  const m = /^\$?\s*(\d{1,4})(?:\.(\d{1,2}))?$/.exec((fields.amount ?? "").trim());
  if (!m) return { ok: false, reason: "Type the amount as a number of dollars, like 25 or 25.50." };
  const cents = Number(m[1]) * 100 + Number((m[2] ?? "0").padEnd(2, "0"));
  if (cents <= 0) return { ok: false, reason: "The amount has to be more than $0." };
  return { ok: true, payment: { id, payer, cents, note: (fields.note ?? "").trim(), date: now.toISOString(), simulated: true } };
}
