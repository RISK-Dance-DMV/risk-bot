/**
 * Change deposit, after a dance is posted (flag `dance_deposit_edit`,
 * `/director roles deposit_edit`). Pure: the rules and the messages.
 *
 *   Change deposit     a button on the sign-up control panel (Majors and Clubs,
 *                      not Diamonds sets), until the lineup channel is made.
 *                      The dance's leaders and directors.
 *   The dropdown       the same amounts as Start a dance, the current one picked.
 *   Refused            once anyone has paid, says they paid, used credit, or a
 *                      Venmo payment for it waits in #member-deposits; and for
 *                      90 seconds after a change (KV reads can be a minute old):
 *                      nobody's money changes (Alina's call to make otherwise).
 *   After a change     the panel and every Sign up view show the new amount; a
 *                      note in the leader thread and one in #member-deposits,
 *                      so a payment of the old amount still on its way is caught.
 *                      Dancers aren't messaged: the leader is asked to tell them.
 */
import { ComponentType, MessageFlags, type MessagePayload } from "../discord/types";
import { danceCustomId, DEPOSIT_MAX, type DanceRecord, type SignupView } from "./dance";
import { depositOptions } from "./startForm";

/** How long after a change another one waits: KV reads can be a minute old. */
export const DEPOSIT_SETTLE_MS = 90_000;

export type DepositEditRole = { leader: boolean; director: boolean };

/** Why the deposit can't change now, or null if it can. */
export function depositEditRefusal(
  dance: Pick<DanceRecord, "diamonds" | "stage">,
  role: DepositEditRole,
  state: {
    /** The lineup channel exists (from then on the panel is the scheduling panel). */
    channel: boolean;
    locked: boolean;
    cancelled: boolean;
    views: SignupView[];
    /** Credit each dancer put toward this deposit, in cents. */
    creditUsed: Record<string, number>;
    /** Venmo payments naming this dance, waiting for a director in #member-deposits. */
    waitingVenmo?: number;
    /** When the deposit was last changed: another change waits until reads have caught up. */
    changedAt?: string;
    now?: Date;
  },
): string | null {
  if (!role.leader && !role.director) return "Only this dance's leaders and directors can change the deposit.";
  if (dance.diamonds) return "A Diamonds set's deposit can't be changed here yet. Ask a director.";
  if (dance.stage !== "signups") return "This dance hasn't been posted yet. Use **Edit details** on the preview.";
  if (state.cancelled) return "This dance was cancelled, so its deposit can't change.";
  if (state.locked || state.channel) return "The lineup is already posted, so the deposit can't change now. Ask a director.";
  if (state.changedAt && state.now && state.now.getTime() - Date.parse(state.changedAt) < DEPOSIT_SETTLE_MS) {
    return "The deposit was just changed. Wait a minute and press **Change deposit** again, so the bot sees the new amount first.";
  }
  const paid = whoPaid(state.views, state.creditUsed);
  if (state.waitingVenmo) {
    paid.push({ userId: "", how: `${state.waitingVenmo} Venmo payment${state.waitingVenmo === 1 ? "" : "s"} for this dance waiting for a director in #member-deposits` });
  }
  if (paid.length) {
    return [
      "**The deposit can't change now:** someone has already paid.",
      ...paid.map((p) => (p.userId ? `• <@${p.userId}>: ${p.how}` : `• ${p.how}`)),
      "-# Changing it would change what they owe or get back. Ask a director to sort it out.",
    ].join("\n");
  }
  return null;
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
      `Under each amount is what it covers for your ${dance.castSize} paying dancer${dance.castSize === 1 ? "" : "s"}.`,
      ...(signedUp ? [`-# ${signedUp} ${signedUp === 1 ? "person has" : "people have"} signed up. They aren't messaged, so tell them about the change.`] : []),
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

/** In #member-deposits: a payment of the old amount may still be on its way. */
export function depositChangedDirectorsPayload(dance: Pick<DanceRecord, "name" | "test">, from: number, to: number, by: string): MessagePayload {
  return {
    content: `${dance.test ? "🧪 Test dance. " : ""}💸 The deposit for **${dance.name}** was changed from ${dollars(from)} to **${dollars(to)}** by <@${by}>. Nobody had paid that the bot could see. If a payment of the old amount comes in, check it against the new one.`,
    allowed_mentions: { parse: [] },
  };
}
