/**
 * What trainees see about a cycle's schedule (piece 3, "schedule and
 * reminders"). Pure.
 *
 * The schedule goes to #club-announcements with @Club, but only after a coach
 * has read this exact message and clicked to post it. The click carries a
 * digest of what was read, and is refused if the message has changed since —
 * a place set, a session moved — the same "nothing reaches a dancer unread"
 * rule Review & send keeps for results.
 */
import { formatCycleDate, type CycleRecord, type CycleSession } from "./cycle";

/** "DL Studio 2", or nothing while the place isn't settled. */
export function placeOf(session: CycleSession): string {
  const booking = session.booking;
  if (!booking) return "";
  return `${booking.venue}${booking.room ? ` ${booking.room}` : ""}`;
}

/** The role mention, or nothing when the role isn't configured. */
export function clubMention(clubRoleId: string | null): string {
  return clubRoleId ? `<@&${clubRoleId}>` : "";
}

/**
 * Who a message may ping. Quiet mode keeps the mention text and pings nobody,
 * which is how the maintainer rehearses a flow without waking the server.
 */
export function clubMentions(
  clubRoleId: string | null,
  quiet: boolean,
): { parse: string[]; roles?: string[] } {
  return clubRoleId && !quiet ? { parse: [], roles: [clubRoleId] } : { parse: [] };
}

export function sessionLine(session: CycleSession): string {
  const place = placeOf(session);
  return (
    `• ${formatCycleDate(session.date)} · ${session.start}–${session.end}` +
    (session.lead ? ` · led by ${session.lead}` : "") +
    ` · ${place || "_place to be confirmed_"}`
  );
}

/**
 * The schedule as trainees read it. "Updated" once a version has gone out, so
 * nobody wonders which of two posts is current.
 */
export function scheduleAnnouncementText(
  cycle: CycleRecord,
  clubRoleId: string | null,
  placesChannelId: string | null,
): string {
  const updated = !!cycle.schedulePostedAt;
  const mention = clubMention(clubRoleId);
  const sessions = [...(cycle.sessions ?? [])].sort((a, b) => a.date.localeCompare(b.date));
  return [
    `📅 **${cycle.name} ${updated ? "— updated schedule" : "schedule"}**${mention ? ` ${mention}` : ""}`,
    cycle.focus ? `Focus: **${cycle.focus}**` : "",
    "",
    ...sessions.map(sessionLine),
    "",
    placesChannelId
      ? `_Places are confirmed in the thread in <#${placesChannelId}>._`
      : "_Places are confirmed as they're booked._",
  ]
    .filter((line, i, all) => line !== "" || (i > 0 && all[i - 1] !== ""))
    .join("\n");
}

/**
 * A short fingerprint of a message, carried by the button that posts it. Not
 * security — a check that what goes out is what the coach read.
 */
export function textDigest(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** The line added to the cycle's thread when a session's place is set. */
export function placeNote(session: CycleSession, previous?: string): string {
  const place = placeOf(session);
  return (
    `📍 **${formatCycleDate(session.date)}**, ${session.start}–${session.end} — ${place}` +
    (previous && previous !== place ? ` _(was ${previous})_` : "")
  );
}

/** The message the cycle's thread hangs off, in the linked channel. */
export function placesThreadStarter(cycle: CycleRecord): string {
  return [
    `📍 **${cycle.name} — sessions**`,
    "Where each session is, confirmed here as places are set.",
  ].join("\n");
}

export function placesThreadName(cycle: CycleRecord): string {
  return `${cycle.name} — sessions`;
}
