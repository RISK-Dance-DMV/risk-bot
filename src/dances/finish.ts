/**
 * Dance leader tools, build step 7: the categories after Lock, the final
 * check, and finishing. Pure.
 *
 * The spec is "6. During the dance" and "7. Final check, then finished" in the
 * "One process" tab of the Majors doc. Every 15 minutes (the Cloudflare timer)
 * the bot looks at which category each locked dance's channel is in:
 *
 * - Confirmed Dances, on or after the first rehearsal day in the booking
 *   sheet: the bot moves it to Active Dances (once; dragging it earlier is fine).
 * - Promoting Dances: the bot posts the final check in the leader thread, once.
 * - Finished Dances: if the leader confirmed the final check, the dance is
 *   finished (role deleted). If not, the bot moves it back to Promoting and
 *   tags the leader again.
 *
 * Finish dance on the panel does the same as dragging to Finished. Settling
 * the money is step 8; here finishing only deletes the role.
 */
import { ButtonStyle, ComponentType, MessageFlags, type MessagePayload } from "../discord/types";
import { normalizeChannelName } from "../discord/channelName";
import { rehearsalLabel, totalCost, type Rehearsal } from "./bookings";
import { holdsMoney, type DanceRecord } from "./dance";
import { leaderIds, pings } from "./lineup";
import { dollars, type CastRecord } from "./lock";

export const ACTIVE_CATEGORY = "Active Dances";
export const PROMOTING_CATEGORY = "Promoting Dances";

export type Where = "confirming" | "confirmed" | "active" | "promoting" | "finished" | "other";

/** Which of the dance categories a category name is, ignoring emojis and decoration ("🎬・Finished Dances"). */
export function whereIs(categoryName: string | undefined): Where {
  if (!categoryName) return "other";
  const bare = normalizeChannelName(categoryName).replace(/[^\p{L}\p{N}]+/gu, "");
  const known: Record<string, Where> = {
    confirmingdances: "confirming",
    confirmeddances: "confirmed",
    activedances: "active",
    promotingdances: "promoting",
    finisheddances: "finished",
  };
  return known[bare] ?? "other";
}

export type FinishAction = "activate" | "final-check" | "finish" | "bounce";

/**
 * What the 15-minute check does for one dance, given where its channel is.
 * `today` and `firstRehearsal` are dates ("2027-01-10") in the crew's time zone.
 */
export function finishAction(
  cast: CastRecord | null,
  where: Where,
  today: string,
  firstRehearsal: string | undefined,
): FinishAction | null {
  if (!cast?.locked || cast.cancelled || cast.finished) return null;
  switch (where) {
    case "confirming":
    case "confirmed":
      return !cast.activeAt && !cast.finalCheck && firstRehearsal && today >= firstRehearsal ? "activate" : null;
    case "promoting":
      return cast.finalCheck && !cast.finalCheck.failed ? null : "final-check";
    case "finished":
      // Only on arriving: not for a dance first seen there (finished by hand
      // before step 7), nor again after a move back that failed.
      if (!cast.seenIn || cast.seenIn === "finished") return null;
      return cast.confirmed ? "finish" : "bounce";
    default:
      return null;
  }
}

/**
 * Who danced, for the dance counts: Final dancers. Once confirmed it can't
 * change without the confirmation being undone, so it's exactly what the
 * leader confirmed.
 */
export function dancedBy(cast: CastRecord): string[] {
  return cast.final;
}

const mention = (ids: string[]) => ids.map((id) => `<@${id}>`).join(", ");
const row = (...components: unknown[]) => ({ type: ComponentType.ACTION_ROW, components });

/** How many studio lines the final check lists before "…and N more". */
export const STUDIO_LINES_MAX = 15;

export function studioLines(rehearsals: Rehearsal[] | null, bookingUrl: string | null): string[] {
  const sheet = bookingUrl ? `[booking sheet](${bookingUrl})` : "booking sheet";
  if (!rehearsals) return [`**Booked studios**: the bot hasn't read the ${sheet} for this dance, so check it by hand.`];
  if (rehearsals.length === 0) return [`**Booked studios**: none in the ${sheet} with this dance's name. If you booked any, add them there first.`];
  const shown = rehearsals.slice(0, STUDIO_LINES_MAX).map((r) => `• ${rehearsalLabel(r)} · ${dollars(r.cost)}`);
  return [
    `**Booked studios** (from the ${sheet}), ${dollars(totalCost(rehearsals))} in all:`,
    ...shown,
    ...(rehearsals.length > shown.length ? [`…and ${rehearsals.length - shown.length} more`] : []),
  ];
}

/**
 * The final check, posted in the leader thread when the channel reaches
 * Promoting (and again if it was dragged to Finished too early). A test dance
 * tags nobody.
 */
export function finalCheckPayload(
  dance: Pick<DanceRecord, "name" | "test" | "leaderId" | "coLeaderIds" | "supportingLeaderId">,
  cast: CastRecord,
  rehearsals: Rehearsal[] | null,
  bookingUrl: string | null,
  panelUrl: string,
  again = false,
  /** Stage posts are on (flag dance_stage_posts): this message is the Final check one, so it opens with the stage. */
  stageLine = false,
): MessagePayload {
  const leaders = leaderIds(dance);
  const opening = again
    ? `**${dance.name}** was moved to Finished Dances before the final check, so the bot moved it back to Promoting.`
    : `**${dance.name}** moved to Promoting.`;
  const head = [
    // The stage post for Final check is this message (Alina, Dec 23): one post for the moment, not two.
    ...(stageLine ? ["📍 **Now: ✅ Final check**"] : []),
    `${mention(leaders)}: ${opening} Please check the final dancers and booked studios. **Your confirmation settles the money**: nobody is refunded until you confirm.`,
    "",
    `**Final dancers (${cast.final.length})**: ${cast.final.length ? mention(cast.final) : "nobody"}`,
  ];
  const tail = [
    "",
    "Then press **I confirm the dancers and booked studios are accurate** on your control panel. Someone missing or extra? Change Final dancers there first.",
    ...(panelUrl ? [`🎛️ [Go to your control panel](${panelUrl})`] : []),
  ];
  // Over Discord's limit: studio lines go first, so the way to the confirm
  // button (the tail) always shows.
  let studios = studioLines(rehearsals, bookingUrl);
  const join = () => [...head, ...studios, ...tail].join("\n");
  while (join().length > 2000 && studios.length > 1) studios = [...studios.slice(0, -2), "…and more in the booking sheet"];
  const content = join();
  return {
    content: content.length > 2000 ? `${content.slice(0, 1990)}…` : content,
    // The confirm button is on the control panel (Alina, Dec 22); only the sheet link rides here.
    components: bookingUrl ? [row({ type: ComponentType.BUTTON, style: ButtonStyle.LINK, label: "Booking sheet", emoji: { name: "📒" }, url: bookingUrl })] : [],
    allowed_mentions: pings(dance, leaders),
  };
}

/** In the thread once confirmed. No pings. */
export function confirmedNote(cast: CastRecord, by: string, cost: number | null): MessagePayload {
  const final = cast.confirmed?.final ?? cast.final;
  return {
    content: [
      `✅ <@${by}> confirmed the final dancers (${final.length}) and booked studios${cost !== null ? ` (${dollars(cost)})` : ""}. This dance now counts towards the final dancers' activity.`,
      cast.set
        ? "Press **Finish dance** on the panel when you're ready: it deletes the set and song roles and works out the money."
        : "When promoting is done, press **Finish dance** on the panel, or drag the channel to Finished Dances.",
    ].join("\n"),
    allowed_mentions: { parse: [] },
  };
}

/** In the thread once finished. No pings. */
export function finishedNote(dance: Pick<DanceRecord, "name"> & { deposit?: number; paidBeforeFree?: boolean; diamonds?: unknown }, by: string, problems: string[], settling = false, stageLine = false): MessagePayload {
  const who = by === "channel" ? "The channel was moved to Finished Dances, so" : `<@${by}> finished it:`;
  return {
    content: [
      // A dance's Done stage post is this message (Alina, Dec 23). A Diamonds set keeps its own stage post.
      ...(stageLine && !dance.diamonds ? ["📍 **Now: 🎬 Done**"] : []),
      `🎬 **${dance.name}** is finished. ${who} the ${dance.diamonds ? "set and song roles are" : "dance role is"} deleted.`,
      dance.deposit !== undefined && !holdsMoney({ deposit: dance.deposit, paidBeforeFree: dance.paidBeforeFree })
        ? null
        : settling
        ? "-# The deposits are worked out in #member-deposits, where a director checks them before each dancer is asked: refund or credit."
        : "-# Settling deposits (refunds and credit) comes in a later bot update. Until then, a director settles them by hand.",
      ...(problems.length ? [`⚠️ But: ${problems.join("; ")}.`] : []),
    ]
      .filter((l): l is string => l !== null)
      .join("\n"),
    allowed_mentions: { parse: [] },
  };
}

export function finishConfirmPayload(dance: Pick<DanceRecord, "name" | "diamonds">, customId: string): MessagePayload {
  return {
    content: dance.diamonds
      ? `Finish **${dance.name}**? The set role and every song role are deleted, and the deposits are worked out. Only do this once the set is done.`
      : `Finish **${dance.name}**? The dance role is deleted and the channel moves to Finished Dances. Only do this once promoting is done.`,
    components: [row({ type: ComponentType.BUTTON, style: ButtonStyle.PRIMARY, label: "Yes, finish the dance", custom_id: customId })],
    flags: MessageFlags.EPHEMERAL,
    allowed_mentions: { parse: [] },
  };
}
