/**
 * Dance leader tools, build step 8: settling the money. Pure.
 *
 * The spec is "8. Money" in the "One process" tab of the Majors doc, with one
 * change Alina agreed (2026-12-22): nothing reaches a dancer until a director
 * has read the whole table in #member-deposits and pressed Send to dancers.
 *
 * - At Finish: each paying dancer's leftover is their deposit minus an even
 *   share of the studio cost (from the booking sheet), including sessions they
 *   missed. Someone set with Manually adjust payment pays exactly that, and
 *   the rest is split among the others.
 * - At Lock (people not picked) and Cancel (everyone): their whole deposit.
 * - After Send to dancers, each dancer with money left gets a DM with Refund
 *   me and Keep as credit. No answer in 7 days means credit.
 * - Refund me puts a line in #member-deposits with a Sent button; Sent tells
 *   the dancer the money is on its way.
 * - Credit is offered at their next sign-up (Use my credit).
 *
 * The bot never moves money itself. Owing money (a share bigger than the
 * deposit) is shown to directors only.
 */
import { ButtonStyle, ComponentType, MessageFlags, type MessagePayload } from "../discord/types";
import type { DanceRecord, SignupView } from "./dance";
import type { CastRecord } from "./lock";

export type SettleKind = "final" | "unpicked" | "cancelled";

type DanceLike = Pick<DanceRecord, "id" | "name" | "deposit"> & { test?: boolean };

export interface SettleRow {
  userId: string;
  name: string;
  paidCents: number;
  shareCents: number;
  /** What they get back (as a refund or credit). Below 0: they owe. */
  leftCents: number;
  /** How they paid, for whoever sends a refund: "Venmo (Mia Park)", "Zelle", "credit". */
  how: string;
  /** "left the dance before the end", for a row a director should notice. */
  note?: string;
}

export interface Settlement {
  danceId: string;
  danceName: string;
  test?: boolean;
  kind: SettleKind;
  depositCents: number;
  /** A Diamonds set cancelled after its role was made: worked out like Finish, worded as a cancel. */
  cancelled?: true;
  /** The studio cost it was worked out from (Finish only). */
  costCents?: number;
  rows: SettleRow[];
  /** Said they paid, but no director has confirmed it: left out. */
  unconfirmed: { userId: string; name: string }[];
  createdAt: string;
  /** The table in #member-deposits. */
  post?: { channelId: string; messageId: string };
  sent?: { by: string; at: string; dmFailed: string[] };
  /** The 7 days are up: everyone who didn't choose got credit. */
  closedAt?: string;
}

/** What a dancer chose. One key per dancer, so two dancers choosing at once never collide. */
export interface Choice {
  choice: "refund" | "credit";
  at: string;
  /** The dancer, or "timeout" after 7 days. */
  by: string;
  /** The "Refund to send" line in #member-deposits. */
  refundPost?: { channelId: string; messageId: string };
  /** A director pressed Sent. */
  sent?: { by: string; at: string };
}

export interface CreditEntry {
  /** Unique, so writing the same entry twice changes nothing: "final:<dance>", "use:<dance>". */
  id: string;
  danceId: string;
  danceName: string;
  /** Positive: credit kept. Negative: credit used. */
  cents: number;
  at: string;
  /** From or for a test dance: only ever counts toward test dances. */
  test?: boolean;
}

export const CHOICE_DAYS = 7;

export const money = (cents: number) => {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const s = abs % 100 === 0 ? `$${abs / 100}` : `$${(abs / 100).toFixed(2)}`;
  return neg ? `-${s}` : s;
};

function howPaid(v: SignupView): string {
  if (v.receipt?.by === "credit") return "credit";
  if (v.receipt?.venmo) return `Venmo (${v.receipt.venmo.payer})`;
  if (v.signup.paid?.method === "zelle") return "Zelle";
  if (v.signup.paid?.method === "venmo") return "Venmo";
  return "not recorded";
}

/**
 * What a dancer has put toward the deposit, in cents. A confirmed deposit
 * counts as the deposit, except that a Venmo payment bigger than what was due
 * counts in full: the extra comes back with the rest. Never less than the
 * deposit once it's confirmed, so a deposit paid in two goes is never cut.
 * No receipt: only the credit they used.
 */
export function paidCents(v: SignupView | undefined, depositCents: number, creditCents = 0): number {
  if (!v?.receipt) return creditCents;
  const venmo = v.receipt.venmo?.cents ?? 0;
  // A deposit changed after this receipt: it counts for what was asked then (Edit dance).
  const counted = v.receipt.depositCents ?? depositCents;
  const topUps = (v.receipt.topUps ?? []).reduce((s, t) => s + t.cents, 0);
  return Math.max(counted, creditCents + venmo) + topUps;
}

/** What a dancer was asked for when they paid: the deposit then, or now if it hasn't changed since. */
export function askedCents(v: SignupView | undefined, depositCents: number): number {
  return v?.receipt?.depositCents ?? v?.signup.paid?.depositCents ?? depositCents;
}

/** "paid $5 more than the deposit", for the row a director should notice. */
function extraNote(paid: number, depositCents: number): string | undefined {
  return paid > depositCents ? `paid ${money(paid - depositCents)} more than the deposit: check it wasn't for someone else` : undefined;
}

/**
 * At Finish. Shares: someone with a set payment pays that; the rest of the
 * cost is split evenly among the other final dancers. Anyone who paid but
 * left the dance after it was locked gets their whole deposit back.
 */
export function settleFinal(
  dance: DanceLike,
  cast: CastRecord,
  views: SignupView[],
  costCents: number,
  now: Date,
  /** Already settled at Lock (not picked): never settled twice. */
  settledAtLock: string[] = [],
  /** Credit each dancer put toward the deposit without paying the rest: counts as paid. */
  creditUsed: Record<string, number> = {},
): Settlement {
  const deposit = dance.deposit * 100;
  const byId = new Map(views.map((v) => [v.signup.userId, v]));
  const fixed = cast.final.filter((id) => cast.pays[id] !== undefined);
  const even = cast.final.filter((id) => cast.pays[id] === undefined);
  const fixedTotal = fixed.reduce((s, id) => s + Math.round(cast.pays[id]! * 100), 0);
  // A deposit Edit dance took to $0 after people paid (dance.paidBeforeFree): nobody owes a share, and
  // whoever paid gets it all back, refund or credit (Alina, Dec 24). Only they are listed.
  const free = deposit === 0;
  const evenShare = even.length && !free ? Math.round(Math.max(0, costCents - fixedTotal) / even.length) : 0;
  const rows: SettleRow[] = [];
  const unconfirmed: Settlement["unconfirmed"] = [];
  for (const id of cast.final) {
    const v = byId.get(id);
    const name = cast.names[id] ?? v?.signup.name ?? id;
    const share = free ? 0 : cast.pays[id] !== undefined ? Math.round(cast.pays[id]! * 100) : evenShare;
    const paid = paidCents(v, deposit, creditUsed[id]);
    if (free && !paid && !v?.signup.paid) continue;
    const pending = !v?.receipt && !!v?.signup.paid;
    if (pending) unconfirmed.push({ userId: id, name });
    const extra = extraNote(paid, Math.max(deposit, askedCents(v, deposit)));
    rows.push({
      userId: id,
      name,
      paidCents: paid,
      shareCents: share,
      leftCents: paid - share,
      how: v ? (v.receipt ? howPaid(v) : creditUsed[id] ? "credit" : howPaid(v)) : "not signed up",
      ...(pending ? { note: "payment not confirmed yet" } : extra ? { note: extra } : {}),
    });
  }
  for (const v of views) {
    const uid = v.signup.userId;
    const paidSoFar = paidCents(v, deposit, creditUsed[uid]);
    if (!paidSoFar || cast.final.includes(uid) || !cast.pool.includes(uid) || settledAtLock.includes(uid)) continue;
    rows.push({
      userId: uid,
      name: cast.names[uid] ?? v.signup.name,
      paidCents: paidSoFar,
      shareCents: 0,
      leftCents: paidSoFar,
      how: v.receipt ? howPaid(v) : "credit",
      note: "left the dance before the end",
    });
  }
  return {
    danceId: dance.id,
    danceName: dance.name,
    ...(dance.test ? { test: true } : {}),
    kind: "final",
    ...(cast.cancelled ? { cancelled: true as const } : {}),
    depositCents: deposit,
    costCents,
    rows,
    unconfirmed,
    createdAt: now.toISOString(),
  };
}

/** At Lock (people not picked) or Cancel (everyone): the whole deposit back. */
export function settleWhole(
  dance: DanceLike,
  kind: "unpicked" | "cancelled",
  views: SignupView[],
  dancing: string[],
  now: Date,
  creditUsed: Record<string, number> = {},
): Settlement {
  const deposit = dance.deposit * 100;
  const out = views.filter((v) => !dancing.includes(v.signup.userId));
  const paidSoFar = (v: SignupView) => paidCents(v, deposit, creditUsed[v.signup.userId]);
  return {
    danceId: dance.id,
    danceName: dance.name,
    ...(dance.test ? { test: true } : {}),
    kind,
    depositCents: deposit,
    rows: out
      .filter((v) => paidSoFar(v) > 0)
      .map((v) => {
        const paid = paidSoFar(v);
        const extra = extraNote(paid, Math.max(deposit, askedCents(v, deposit)));
        return { userId: v.signup.userId, name: v.signup.name, paidCents: paid, shareCents: 0, leftCents: paid, how: v.receipt ? howPaid(v) : "credit", ...(extra ? { note: extra } : {}) };
      }),
    unconfirmed: out.filter((v) => !v.receipt && v.signup.paid).map((v) => ({ userId: v.signup.userId, name: v.signup.name })),
    createdAt: now.toISOString(),
  };
}

/** A short fingerprint of the numbers: Send to dancers is refused if they changed since the table was posted. */
export function digest(s: Pick<Settlement, "rows" | "costCents">): string {
  const text = JSON.stringify([s.costCents ?? null, s.rows.map((r) => [r.userId, r.paidCents, r.shareCents, r.leftCents])]);
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

/* -------------------------------------------------------------------------- */
/* Custom ids                                                                  */
/* -------------------------------------------------------------------------- */

export type MoneyAction = "send" | "refund" | "credit" | "sent";

/** "money|action|danceId|kind|extra": extra is the digest (send) or the dancer (sent). */
export function moneyCustomId(action: MoneyAction, danceId: string, kind: SettleKind, extra?: string): string {
  return ["money", action, danceId, kind, ...(extra ? [extra] : [])].join("|");
}

export function parseMoneyCustomId(id: string): { action: MoneyAction; danceId: string; kind: SettleKind; extra?: string } | null {
  const [prefix, action, danceId, kind, extra] = id.split("|");
  if (prefix !== "money" || !danceId) return null;
  if (!["send", "refund", "credit", "sent"].includes(action ?? "")) return null;
  if (!["final", "unpicked", "cancelled"].includes(kind ?? "")) return null;
  return { action: action as MoneyAction, danceId, kind: kind as SettleKind, ...(extra ? { extra } : {}) };
}

/* -------------------------------------------------------------------------- */
/* Messages                                                                    */
/* -------------------------------------------------------------------------- */

const row = (...components: unknown[]) => ({ type: ComponentType.ACTION_ROW, components });
const btn = (label: string, custom_id: string, style: number, disabled = false) => ({
  type: ComponentType.BUTTON,
  style,
  label,
  custom_id,
  ...(disabled ? { disabled } : {}),
});

function heading(s: Settlement): string {
  const test = s.test ? "🧪 Test dance. " : "";
  if (s.kind === "final" && s.cancelled) {
    return `${test}**${s.danceName}** was cancelled after its role was made. Studios already booked came to ${money(s.costCents ?? 0)} (from the booking sheet), shared by the final dancers. Here's what each dancer gets back:`;
  }
  if (s.kind === "final") {
    return `${test}**${s.danceName}** is finished. Studios came to ${money(s.costCents ?? 0)} (from the booking sheet). Here's what each dancer gets back:`;
  }
  if (s.kind === "unpicked") return `${test}**${s.danceName}**'s lineup was locked. These people weren't picked, so they get their whole deposit back:`;
  return `${test}**${s.danceName}** was cancelled, so everyone gets their whole deposit back:`;
}

function rowLine(s: Settlement, r: SettleRow): string {
  const who = `${r.name} (<@${r.userId}>)`;
  const note = r.note ? ` (${r.note})` : "";
  if (s.kind !== "final") return `• ${who}: ${money(r.leftCents)}, paid by ${r.how}${note}`;
  if (r.leftCents < 0) return `• ${who}: paid ${money(r.paidCents)}, share ${money(r.shareCents)}, **owes ${money(-r.leftCents)}** (not sent to them)${note}`;
  return `• ${who}: paid ${money(r.paidCents)}, share ${money(r.shareCents)}, gets back **${money(r.leftCents)}**${r.leftCents === 0 ? " (nothing to send)" : ""}${note}`;
}

/** The table in #member-deposits that a director reads before anything goes to dancers. */
/** Discord's limit, with room to spare. A table that can't be shown whole can't be sent. */
const TABLE_MAX = 1950;

export function tablePayload(s: Settlement): MessagePayload {
  const full = tableText(s, false);
  if (full.length <= TABLE_MAX) return tableMessage(s, full, true);
  const compact = tableText(s, true);
  if (compact.length <= TABLE_MAX) return tableMessage(s, compact, true);
  return tableMessage(
    s,
    `${heading(s)}\n${s.rows.length} people: too many for one message, so the bot can't show the whole table and won't send it. Settle this one by hand.`,
    false,
  );
}

function tableMessage(s: Settlement, content: string, sendable: boolean): MessagePayload {
  const getting = s.rows.filter((r) => r.leftCents > 0);
  return {
    content,
    components: sendable && !s.sent && getting.length ? [row(btn("Send to dancers", moneyCustomId("send", s.danceId, s.kind, digest(s)), ButtonStyle.PRIMARY))] : [],
    allowed_mentions: { parse: [] },
  };
}

function compactLine(s: Settlement, r: SettleRow): string {
  return r.leftCents < 0 ? `• ${r.name}: owes ${money(-r.leftCents)}` : `• ${r.name}: ${money(r.leftCents)}${s.kind === "final" ? ` (share ${money(r.shareCents)})` : ""}`;
}

function tableText(s: Settlement, compact: boolean): string {
  const getting = s.rows.filter((r) => r.leftCents > 0);
  const lines = [
    heading(s),
    ...s.rows.map((r) => (compact ? compactLine(s, r) : rowLine(s, r))),
    ...(s.rows.length === 0 ? ["Nobody: no confirmed deposits."] : []),
    ...(s.unconfirmed.length
      ? [`Said they paid, but not confirmed, so left out: ${s.unconfirmed.map((u) => `${u.name} (<@${u.userId}>)`).join(", ")}. Confirm their deposit and settle them by hand.`]
      : []),
    "",
  ];
  if (s.sent) {
    lines.push(`✅ Sent to dancers by <@${s.sent.by}>.${s.sent.dmFailed.length ? ` Couldn't DM ${s.sent.dmFailed.map((id) => `<@${id}>`).join(", ")} (DMs closed): tell them yourself.` : ""}`);
  } else if (getting.length) {
    lines.push(
      `**Read this first.** Pressing **Send to dancers** DMs each of the ${getting.length} people getting money back, like this:`,
      `> ${dmText(s, getting[0]!).split("\n").join("\n> ")}`,
      "If a number is wrong, fix it first (the booking sheet, or Manually adjust payment) and the table is redrawn.",
    );
  } else {
    lines.push("Nobody has money to get back, so there's nothing to send.");
  }
  return lines.join("\n");
}

function dmText(s: Settlement, r: SettleRow): string {
  const choose = `Would you like it back, or kept as credit for your next dance? If you don't choose within ${CHOICE_DAYS} days, it's kept as credit. ${REFUND_PROMISE}`;
  // Someone who paid more than the deposit: their money, not "your deposit".
  const paid = r.paidCents > s.depositCents ? `the ${money(r.paidCents)} you paid` : `your ${money(r.paidCents)} deposit`;
  if (s.kind === "final" && s.cancelled) {
    return `**${s.danceName}** was cancelled. Studios already booked came to ${money(s.costCents ?? 0)}, so your share is ${money(r.shareCents)}. ${money(r.leftCents)} of ${paid} is left.\n${choose}`;
  }
  if (s.kind === "final") {
    return `**${s.danceName}** is done! 🎉 Studios came to ${money(s.costCents ?? 0)}, so your share is ${money(r.shareCents)}. ${money(r.leftCents)} of ${paid} is left.\n${choose}`;
  }
  if (s.kind === "unpicked") return `You weren't picked for **${s.danceName}** this time, so ${r.paidCents > s.depositCents ? `the ${money(r.leftCents)} you paid is` : `your ${money(r.leftCents)} deposit is`} yours.\n${choose}`;
  return `**${s.danceName}** was cancelled, so ${r.paidCents > s.depositCents ? `the ${money(r.leftCents)} you paid is` : `your ${money(r.leftCents)} deposit is`} yours.\n${choose}`;
}

/** The DM a dancer gets after Send to dancers. */
export function leftoverDm(s: Settlement, r: SettleRow): MessagePayload {
  return {
    content: dmText(s, r),
    components: [
      row(
        btn("Refund me", moneyCustomId("refund", s.danceId, s.kind), ButtonStyle.SECONDARY),
        btn("Keep as credit", moneyCustomId("credit", s.danceId, s.kind), ButtonStyle.SUCCESS),
      ),
    ],
    allowed_mentions: { parse: [] },
  };
}

/** The DM once they've chosen. */
export function choiceDonePayload(s: Settlement, r: SettleRow, c: Choice): MessagePayload {
  const what =
    c.choice === "refund"
      ? `You asked for your ${money(r.leftCents)} back. ${REFUND_PROMISE} You'll get a message when it's on its way.`
      : `${money(r.leftCents)} is kept as credit${c.by === "timeout" ? ` (no answer in ${CHOICE_DAYS} days)` : ""}. It's offered when you next sign up for a dance.`;
  return { content: `${dmText(s, r).split("\n")[0]}\n${what}`, components: [], allowed_mentions: { parse: [] } };
}

/** Alina's promise (Dec 23): a refund goes out within 1-5 days of the dancer asking. */
export const REFUND_DAYS = 5;
export const REFUND_PROMISE = "Refunds are sent within 1-5 days.";

/** "Mon Dec 28": the last day to send a refund asked for at `askedAt`, in RISK's time zone. */
export function sendByLabel(askedAt: string): string {
  // Calendar days in New York, so a clock change can't move it by a day.
  const [y, m, d] = new Date(askedAt).toLocaleDateString("en-CA", { timeZone: "America/New_York" }).split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + REFUND_DAYS, 12))
    .toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })
    .replace(",", "");
}

/** A "Refund to send" line in #member-deposits. `askedAt`: when they pressed Refund me. */
export function refundToSendPayload(s: Settlement, r: SettleRow, sent?: Choice["sent"], askedAt?: string): MessagePayload {
  return {
    content: `${s.test ? "🧪 Test dance. " : ""}💸 **Refund to send:** ${r.name} (<@${r.userId}>) ${money(r.leftCents)} from ${s.danceName}. They paid by ${r.how}.${
      sent ? `\n✅ Sent by <@${sent.by}>. They've been told.` : askedAt && !Number.isNaN(Date.parse(askedAt)) ? ` **Send by ${sendByLabel(askedAt)}.**` : ""
    }`,
    components: sent ? [] : [row(btn("Sent", moneyCustomId("sent", s.danceId, s.kind, r.userId), ButtonStyle.SUCCESS))],
    allowed_mentions: { parse: [] },
  };
}

export function refundOnItsWayDm(s: Settlement, r: SettleRow): MessagePayload {
  return { content: `Your ${money(r.leftCents)} refund from **${s.danceName}** is on its way. 💸`, allowed_mentions: { parse: [] } };
}

/** Monday's summary in #member-deposits. */
export function weeklySummaryPayload(sum: {
  depositsIn: { count: number; cents: number };
  refundsToSend: { name: string; userId: string; cents: number; dance: string }[];
  creditsHeld: { count: number; cents: number };
}): MessagePayload {
  const refunds = sum.refundsToSend.slice(0, 20);
  return {
    content: [
      "**Dance money this week**",
      `• Deposits in: ${sum.depositsIn.count} (${money(sum.depositsIn.cents)})`,
      `• Refunds still to send: ${sum.refundsToSend.length}${sum.refundsToSend.length ? ` (${money(sum.refundsToSend.reduce((s, r) => s + r.cents, 0))})` : ""}`,
      ...refunds.map((r) => `   ${r.name} (<@${r.userId}>) ${money(r.cents)} from ${r.dance}`),
      ...(sum.refundsToSend.length > refunds.length ? [`   …and ${sum.refundsToSend.length - refunds.length} more`] : []),
      `• Credits held: ${sum.creditsHeld.count} people (${money(sum.creditsHeld.cents)})`,
    ].join("\n"),
    allowed_mentions: { parse: [] },
  };
}

/** What Sign up shows about credit, and how much of the deposit is still to pay. */
export function creditLine(depositCents: number, balanceCents: number, usedCents: number): string | null {
  if (usedCents > 0) {
    const rest = depositCents - usedCents;
    return rest > 0 ? `💳 ${money(usedCents)} of your credit is used here, so pay the other ${money(rest)}.` : `💳 Paid with your credit.`;
  }
  if (balanceCents <= 0) return null;
  return balanceCents >= depositCents
    ? `💳 You have ${money(balanceCents)} credit, which covers this deposit. Press **Use my credit**.`
    : `💳 You have ${money(balanceCents)} credit. Press **Use my credit**, then pay the other ${money(depositCents - balanceCents)}.`;
}

export const ephemeralNote = (content: string): MessagePayload => ({ content, flags: MessageFlags.EPHEMERAL, allowed_mentions: { parse: [] } });
