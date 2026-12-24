/**
 * Edit dance, after a dance is posted (flag `dance_deposit_edit`, switched by
 * `/director roles edit_dance`). Pure: the rules and the messages.
 *
 *   Edit dance        a button on the sign-up control panel (Majors and Clubs,
 *                     not Diamonds sets), until the lineup channel is made.
 *                     The dance's leaders and directors. It asks which part:
 *   Dance basics      the start form's page 1: name, deadline, dates, paying dancers.
 *   Extras            artist, when2dance yes/no, dance dump post.
 *   Deposit           the start form's deposit dropdown (depositEdit.ts).
 *   Refused           after the lineup channel, a lock or a cancel; for 90 seconds
 *                     after any change (KV reads can be a minute old). The name and
 *                     the deposit also once anyone has paid: Venmo notes name the dance.
 *   After a change    card, panel and sign-up post redrawn; a note in the leader
 *                     thread. Dancers aren't messaged.
 */
import { ButtonStyle, ComponentType, MessageFlags, type MessagePayload } from "../discord/types";
import { danceCustomId, title, type DanceRecord, type SignupView } from "./dance";
import { pings } from "./lineup";

/** How long after a change another one waits: KV reads can be a minute old. */
export const EDIT_SETTLE_MS = 90_000;

export type EditRole = { leader: boolean; director: boolean };

export interface EditState {
  /** The lineup channel exists (from then on the panel is the scheduling panel). */
  channel: boolean;
  locked: boolean;
  cancelled: boolean;
  views: SignupView[];
  /** Credit each dancer put toward this deposit, in cents. */
  creditUsed: Record<string, number>;
  /** Venmo payments naming this dance, waiting for a director in #member-deposits. */
  waitingVenmo?: number;
  /** When the dance was last edited: another change waits until reads have caught up. */
  changedAt?: string;
  now?: Date;
}

/** Why this dance can't be edited now, or null if it can (the name and deposit have a money check too). */
export function editRefusal(dance: Pick<DanceRecord, "diamonds" | "stage">, role: EditRole, state: EditState): string | null {
  if (!role.leader && !role.director) return "Only this dance's leaders and directors can change it.";
  if (dance.diamonds) return "A Diamonds set can't be changed here yet. Ask a director.";
  if (dance.stage !== "signups") return "This dance hasn't been posted yet. Use **Edit details** on the preview.";
  if (state.cancelled) return "This dance was cancelled, so it can't change.";
  if (state.locked || state.channel) return "The lineup is already posted, so the dance's details can't change now. Ask a director.";
  if (state.changedAt && state.now && state.now.getTime() - Date.parse(state.changedAt) < EDIT_SETTLE_MS) {
    return "This dance was just changed. Wait a minute and try again, so the bot sees the last change first.";
  }
  return null;
}

const row = (...components: unknown[]) => ({ type: ComponentType.ACTION_ROW, components });
const button = (label: string, custom_id: string, style: number = ButtonStyle.PRIMARY) => ({ type: ComponentType.BUTTON, style, label, custom_id });

/** Edit dance: which part, only for whoever pressed. */
export function editChooserPayload(dance: Pick<DanceRecord, "id" | "name" | "artist">, signedUp: number): MessagePayload {
  return {
    content: [
      `**What would you like to change in ${title(dance)}?**`,
      "**Dance basics:** name, sign-up deadline, rehearsal dates and number of paying dancers.",
      "**Extras:** artist, when2dance and the dance dump post.",
      "**Deposit:** the deposit per dancer. Anyone who already paid keeps what they paid; directors are told who owes more.",
      ...(signedUp ? [`-# ${signedUp} ${signedUp === 1 ? "person has" : "people have"} signed up. They aren't messaged about changes, so let them know.`] : []),
    ].join("\n"),
    components: [
      row(button("Dance basics", danceCustomId("edbasics", dance.id)), button("Extras", danceCustomId("edextras", dance.id)), button("Deposit", danceCustomId("depedit", dance.id))),
    ],
    flags: MessageFlags.EPHEMERAL,
    allowed_mentions: { parse: [] },
  };
}

export type Editable = Pick<DanceRecord, "name" | "artist" | "deadline" | "startsOn" | "endsOn" | "castSize" | "noWhen2dance" | "dumpUrl" | "deposit">;

const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** What changed, one line each, in plain words. */
export function changeLines(before: Editable, after: Editable): string[] {
  const out: string[] = [];
  if (before.name !== after.name) out.push(`**Name:** ${before.name} → ${after.name}`);
  if ((before.artist ?? "") !== (after.artist ?? "")) out.push(`**Artist:** ${before.artist || "none"} → ${after.artist || "none"}`);
  if (before.deadline !== after.deadline) out.push(`**Sign-up deadline:** ${day(before.deadline)} → ${day(after.deadline)}`);
  if (before.startsOn !== after.startsOn || before.endsOn !== after.endsOn) {
    out.push(`**Rehearsal dates:** ${day(before.startsOn)} to ${day(before.endsOn)} → ${day(after.startsOn)} to ${day(after.endsOn)}`);
  }
  if (before.castSize !== after.castSize) out.push(`**Paying dancers:** ${before.castSize ?? "not set"} → ${after.castSize ?? "not set"}`);
  if (!!before.noWhen2dance !== !!after.noWhen2dance) out.push(`**when2dance:** ${before.noWhen2dance ? "no" : "yes"} → ${after.noWhen2dance ? "no" : "yes"}`);
  if ((before.dumpUrl ?? "") !== (after.dumpUrl ?? "")) out.push(`**Dance dump post:** ${after.dumpUrl ? `now ${after.dumpUrl}` : "removed"}`);
  if (before.deposit !== after.deposit) out.push(`**Deposit:** $${before.deposit} → $${after.deposit} per dancer`);
  return out;
}

/** In the leader thread, so co-leaders see it too. */
export function editedThreadPayload(dance: Pick<DanceRecord, "name" | "test">, lines: string[], by: string, renamedFrom?: string): MessagePayload {
  return {
    content: [
      `${dance.test ? "🧪 " : ""}✏️ <@${by}> changed **${dance.name}**:`,
      ...lines.map((l) => `• ${l}`),
      ...(renamedFrom ? [`📒 Studios already in the booking sheet under **${renamedFrom}**: change their Dance column to **${dance.name}**, or the bot won't count them.`] : []),
      "-# Dancers who already signed up aren't messaged, except when2dance rechecks in the sign-up thread: let them know.",
    ].join("\n"),
    allowed_mentions: { parse: [] },
    flags: MessageFlags.SUPPRESS_EMBEDS,
  };
}

/** In the sign-up thread: people who'd filled in when2dance check it covers the new dates. */
export function recheckPayload(dance: Pick<DanceRecord, "name" | "artist" | "test" | "startsOn" | "endsOn">, ids: string[], why: "dates" | "on"): MessagePayload | null {
  if (!ids.length) return null;
  const range = `${day(dance.startsOn)} to ${day(dance.endsOn)}`;
  return {
    content: [
      `${dance.test ? "🧪 Test dance, so nobody is pinged. " : ""}📅 **${title(dance)}** ${why === "dates" ? `has new rehearsal dates: **${range}**.` : `now uses when2dance, for **${range}**.`}`,
      `${ids.map((id) => `<@${id}>`).join(" ")}: you'd already filled in when2dance, so check your tab covers these dates. The bot ticks you again once it sees them highlighted.`,
    ].join("\n"),
    allowed_mentions: pings(dance, ids),
  };
}

/** In #member-deposits after a rename: a Venmo note with the old name won't match by itself. */
export function renamedDirectorsPayload(dance: Pick<DanceRecord, "test">, from: string, to: string, by: string): MessagePayload {
  return {
    content: `${dance.test ? "🧪 Test dance. " : ""}✏️ **${from}** was renamed **${to}** by <@${by}>. Nobody had paid that the bot could see. A Venmo payment with the old name in its note will be asked about here.`,
    allowed_mentions: { parse: [] },
  };
}
