/**
 * Edit dance > Deposit (flag `dance_deposit_edit`). Pure: the rules and the messages.
 *
 *   The dropdown       the same amounts as Start a dance, the current one picked.
 *   After people paid  allowed (Alina, Dec 24): every receipt and "said they paid"
 *                      keeps the deposit it was for (danceFlow.keepAskedDeposit), so
 *                      settling counts what they really paid. #member-deposits lists
 *                      who owes more; their Sign up asks for the rest by Venmo, and a
 *                      director ties that payment to them (a top-up). Lowered: the
 *                      extra comes back when the dance is finished. $0 too (Alina,
 *                      Dec 24): directors are told who paid, and each is asked
 *                      refund or credit when it's finished (dance.paidBeforeFree).
 *   Refused            as any edit (danceEdit.ts).
 */
import { ComponentType, MessageFlags, type MessagePayload } from "../discord/types";
import { danceCustomId, DEPOSIT_MAX, type DanceRecord, type SignupView } from "./dance";
import { depositOptions } from "./startForm";
import { editRefusal, type EditRole, type EditState } from "./danceEdit";

export type { EditRole as DepositEditRole } from "./danceEdit";

/** Why the deposit can't change now, or null if it can. */
export function depositEditRefusal(dance: Pick<DanceRecord, "diamonds" | "stage">, role: EditRole, state: EditState): string | null {
  // It can change after people have paid (Alina, Dec 24): what they paid is kept, and directors are told who owes more.
  return editRefusal(dance, role, state);
}

/** Everyone who has put money toward this deposit, confirmed or not. */
export function whoPaid(views: SignupView[], creditUsed: Record<string, number>): { userId: string; how: string }[] {
  const out: { userId: string; how: string }[] = [];
  for (const v of views) {
    const id = v.signup.userId;
    if (v.receipt) out.push({ userId: id, how: v.receipt.by === "credit" ? "paid with credit" : "paid (received)" });
    else if (v.signup.paid) out.push({ userId: id, how: `says they paid by ${v.signup.paid.method === "zelle" ? "Zelle" : "Venmo"}` });
    else if ((creditUsed[id] ?? 0) > 0) out.push({ userId: id, how: "used credit toward it" });
  }
  return out;
}

/** The amount picked, or null if it isn't one the bot allows. */
export function parseDeposit(value: string | undefined): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= DEPOSIT_MAX ? n : null;
}

const row = (...components: unknown[]) => ({ type: ComponentType.ACTION_ROW, components });

/** Change deposit: the dropdown, only for whoever pressed. */
export function depositEditPayload(dance: Pick<DanceRecord, "id" | "name" | "deposit" | "castSize">, signedUp: number): MessagePayload {
  return {
    content: [
      `**Change the deposit for ${dance.name}.** It's **${dance.deposit ? `$${dance.deposit}` : "$0"}** per dancer now.`,
      ...(dance.castSize ? [`Under each amount is what it covers for your ${dance.castSize} paying dancer${dance.castSize === 1 ? "" : "s"}.`] : []),
      ...(signedUp ? [`-# ${signedUp} ${signedUp === 1 ? "person has" : "people have"} signed up. Anyone who already paid keeps what they paid; directors are told who owes more.`] : []),
    ].join("\n"),
    components: [
      row({
        type: ComponentType.STRING_SELECT,
        custom_id: danceCustomId("depsave", dance.id),
        placeholder: "Pick the deposit",
        min_values: 1,
        max_values: 1,
        options: depositOptions(dance.deposit, dance.castSize),
      }),
    ],
    flags: MessageFlags.EPHEMERAL,
    allowed_mentions: { parse: [] },
  };
}

const dollars = (n: number) => (n ? `$${n}` : "$0 (no deposit)");

/** What the person who changed it sees. */
export function depositChangedReply(dance: Pick<DanceRecord, "name">, from: number, to: number): string {
  if (from === to) return `The deposit for **${dance.name}** is already ${dollars(to)}. Nothing changed.`;
  return `✅ The deposit for **${dance.name}** is now **${dollars(to)}** per dancer (was ${dollars(from)}). The control panel and every Sign up view show the new amount.`;
}

/** In the leader thread, so co-leaders see it too. */
export function depositChangedThreadPayload(dance: Pick<DanceRecord, "name" | "test">, from: number, to: number, by: string): MessagePayload {
  return {
    content: [
      `${dance.test ? "🧪 " : ""}💸 <@${by}> changed the deposit for **${dance.name}** from ${dollars(from)} to **${dollars(to)}** per dancer.`,
      "-# Dancers who already signed up aren't messaged: let them know.",
    ].join("\n"),
    allowed_mentions: { parse: [] },
  };
}

/** In #member-deposits: who paid the old amount and owes more, so directors can tell them. */
export function depositChangedDirectorsPayload(
  dance: Pick<DanceRecord, "name" | "test">,
  from: number,
  to: number,
  by: string,
  paid: { owe: { userId: string; cents: number }[]; over: string[] } = { owe: [], over: [] },
): MessagePayload {
  const money = (c: number) => `$${(c / 100).toFixed(2).replace(/\.00$/, "")}`;
  const who = (ids: string[]) => ids.map((id) => `<@${id}>`).join(", ");
  return {
    content: [
      `${dance.test ? "🧪 Test dance. " : ""}💸 The deposit for **${dance.name}** was changed from ${dollars(from)} to **${dollars(to)}** by <@${by}>.`,
      ...(paid.owe.length
        ? [
            `**Paid the old amount and owe more (${paid.owe.length}):** let them know. Their Sign up shows what's left to Venmo, and a Venmo payment from them is asked about here: pick them and it's added.`,
            ...paid.owe.map((o) => `• <@${o.userId}>: ${money(o.cents)} more`),
          ]
        : []),
      ...(paid.over.length && to === 0
        ? [`**Already paid (${paid.over.length}):** ${who(paid.over)}. With no deposit now, each is asked when the dance is finished whether they want it refunded or kept as credit.`]
        : paid.over.length
          ? [`**Paid the old, higher amount (${paid.over.length}):** ${who(paid.over)}. The extra comes back when the dance is finished.`]
          : []),
      ...(!paid.owe.length && !paid.over.length ? ["Nobody had paid that the bot could see. If a payment of the old amount comes in, check it against the new one."] : []),
      "-# A Zelle payment of the difference: note it, and settle it by hand when the dance is finished.",
    ].join("\n"),
    allowed_mentions: { parse: [] },
  };
}
