/**
 * Edit dance, after a dance is posted (flag `dance_deposit_edit`, switched by
 * `/director roles edit_dance`). Pure: the rules and the messages.
 *
 *   Edit dance        a button on the sign-up control panel (Majors, Clubs and
 *                     Diamonds sets), until the lineup channel (a set: its role)
 *                     is made. The dance's leaders and directors. It asks which part:
 *   Dance basics      the start form's page 1: name, deadline, dates, paying dancers
 *                     (a set: its deposit; its sign-up post can't move).
 *   Extras            the start form's page 2: artist, co-leaders, supporting leader,
 *                     when2dance, dance dump post (a set: who can sign up, co-leaders,
 *                     when2dance).
 *   Deposit           the start form's deposit dropdown (depositEdit.ts), Majors only.
 *   After paying      everything can change (Alina, Dec 24). A renamed dance keeps
 *                     its old names, so Venmo notes with them still match; a $0
 *                     deposit still settles what was paid when the dance is finished.
 *   Refused           after the lineup channel, a lock or a cancel; for 90 seconds
 *                     after any change (KV reads can be a minute old).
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
  /** When the dance was last edited: another change waits until reads have caught up. */
  changedAt?: string;
  now?: Date;
}

/** Why this dance can't be edited now, or null if it can. */
export function editRefusal(dance: Pick<DanceRecord, "diamonds" | "stage">, role: EditRole, state: EditState): string | null {
  if (!role.leader && !role.director) return "Only this dance's leaders and directors can change it.";
  if (dance.stage !== "signups") return "This dance hasn't been posted yet. Use **Edit details** on the preview.";
  if (state.cancelled) return "This dance was cancelled, so it can't change.";
  if (dance.diamonds && state.locked) return "The set's dance role is already made, so its details can't change now. Ask a director.";
  if (state.locked || state.channel) return "The lineup is already posted, so the dance's details can't change now. Ask a director.";
  if (state.changedAt && state.now && state.now.getTime() - Date.parse(state.changedAt) < EDIT_SETTLE_MS) {
    return "This dance was just changed. Wait a minute and try again, so the bot sees the last change first.";
  }
  return null;
}

const row = (...components: unknown[]) => ({ type: ComponentType.ACTION_ROW, components });
const button = (label: string, custom_id: string, style: number = ButtonStyle.PRIMARY) => ({ type: ComponentType.BUTTON, style, label, custom_id });

/** Edit dance: which part, only for whoever pressed. */
export function editChooserPayload(dance: Pick<DanceRecord, "id" | "name" | "artist" | "diamonds">, signedUp: number): MessagePayload {
  const set = !!dance.diamonds;
  return {
    content: [
      `**What would you like to change in ${title(dance)}?**`,
      set
        ? "**Dance basics:** the set's name, sign-up deadline, dates and deposit. Anyone who already paid keeps what they paid; directors are told who owes more."
        : "**Dance basics:** name, sign-up deadline, rehearsal dates and number of paying dancers.",
      set ? "**Extras:** who can sign up, co-leaders and when2dance." : "**Extras:** artist, co-leaders, supporting leader, when2dance and the dance dump post.",
      ...(set ? [] : ["**Deposit:** the deposit per dancer. Anyone who already paid keeps what they paid; directors are told who owes more."]),
      ...(signedUp ? [`-# ${signedUp} ${signedUp === 1 ? "person has" : "people have"} signed up. They aren't messaged about changes, so let them know.`] : []),
    ].join("\n"),
    components: [
      row(
        button("Dance basics", danceCustomId("edbasics", dance.id)),
        button("Extras", danceCustomId("edextras", dance.id)),
        ...(set ? [] : [button("Deposit", danceCustomId("depedit", dance.id))]),
      ),
    ],
    flags: MessageFlags.EPHEMERAL,
    allowed_mentions: { parse: [] },
  };
}

export type Editable = Pick<DanceRecord, "name" | "artist" | "deadline" | "startsOn" | "endsOn" | "castSize" | "noWhen2dance" | "dumpUrl" | "deposit" | "coLeaderIds" | "supportingLeaderId" | "diamonds">;

/** Who was added and who was taken off as a co-leader or the supporting leader (the main leader never changes). */
export function leaderChanges(before: Pick<DanceRecord, "coLeaderIds" | "supportingLeaderId">, after: Pick<DanceRecord, "coLeaderIds" | "supportingLeaderId">): { added: string[]; removed: string[] } {
  const ids = (d: Pick<DanceRecord, "coLeaderIds" | "supportingLeaderId">) => new Set([...(d.coLeaderIds ?? []), ...(d.supportingLeaderId ? [d.supportingLeaderId] : [])]);
  const was = ids(before);
  const now = ids(after);
  return { added: [...now].filter((id) => !was.has(id)), removed: [...was].filter((id) => !now.has(id)) };
}

const people = (ids: string[]) => (ids.length ? ids.map((id) => `<@${id}>`).join(", ") : "none");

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
  const co = (d: Editable) => d.coLeaderIds ?? [];
  if (co(before).join() !== co(after).join()) out.push(`**Co-leaders:** ${people(co(before))} → ${people(co(after))}`);
  if ((before.supportingLeaderId ?? "") !== (after.supportingLeaderId ?? "")) {
    out.push(`**Supporting leader:** ${people(before.supportingLeaderId ? [before.supportingLeaderId] : [])} → ${people(after.supportingLeaderId ? [after.supportingLeaderId] : [])}`);
  }
  const open = (d: Editable) => (d.diamonds?.openTo === "anyone" ? "anyone in the dance server" : "Diamonds only");
  if (before.diamonds && after.diamonds && before.diamonds.openTo !== after.diamonds.openTo) out.push(`**Who can sign up:** ${open(before)} → ${open(after)}`);
  return out;
}

/** In the leader thread, so co-leaders see it too. New leaders are tagged (not on a test dance). */
export function editedThreadPayload(dance: Pick<DanceRecord, "name" | "test">, lines: string[], by: string, renamedFrom?: string, added: string[] = [], removed: string[] = []): MessagePayload {
  return {
    content: [
      `${dance.test ? "🧪 " : ""}✏️ <@${by}> changed **${dance.name}**:`,
      ...lines.map((l) => `• ${l}`),
      ...(added.length ? [`👋 ${added.map((id) => `<@${id}>`).join(" ")}: you're now leading **${dance.name}** with everyone here. The control panel is pinned in this thread.`] : []),
      ...(removed.length ? [`${removed.map((id) => `<@${id}>`).join(" ")} ${removed.length === 1 ? "is" : "are"} no longer leading. Anyone who signed up stays signed up: untick them in **Pick dancers** if they aren't dancing.`] : []),
      ...(renamedFrom ? [`📒 Studios already in the booking sheet under **${renamedFrom}**: change their Dance column to **${dance.name}**, or the bot won't count them.`] : []),
      "-# Dancers who already signed up aren't messaged, except when2dance rechecks in the sign-up thread: let them know.",
    ].join("\n"),
    allowed_mentions: added.length ? pings(dance, added) : { parse: [] },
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

/** In #member-deposits after a rename: payments stay with the dance, and the old name still matches. */
export function renamedDirectorsPayload(dance: Pick<DanceRecord, "test">, from: string, to: string, by: string): MessagePayload {
  return {
    content: `${dance.test ? "🧪 Test dance. " : ""}✏️ **${from}** was renamed **${to}** by <@${by}>. Payments already matched stay with it, and a Venmo note with either name is matched to it.`,
    allowed_mentions: { parse: [] },
  };
}
