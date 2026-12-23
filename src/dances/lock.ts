/**
 * Dance leader tools, build step 3: scheduling, locking the lineup, and the
 * dance role. Pure.
 *
 * The spec is "4. Schedule and confirm, by hand" and "5. Lock the lineup" in
 * the "One process" tab of the Majors doc. Once the channel is made (step 2),
 * the pinned panel becomes the scheduling panel: a "What to do now" list, the
 * green Lock lineup & create dance role, and, under "Only if the lineup needs
 * to change", Final dancers, Add a dancer not on the list, Manually adjust
 * payment and Cancel dance. Everything there is for the dance's leaders and
 * directors.
 *
 * Locking gives the final dancers the dance role, moves the channel to
 * Confirmed Dances, posts "Lineup locked", and lists unpicked people's
 * deposits for a director to pay back (settling money by itself is step 8).
 * After locking, changing Final dancers moves the role at once.
 *
 * This file imports only types from dance.ts and plain helpers from
 * lineup.ts, so dance.ts can use it.
 */
import { addDays } from "../days";
import { ButtonStyle, ComponentType, MessageFlags, type MessagePayload } from "../discord/types";
import type { DanceRecord } from "./dance";
import { adName, inCategory, leaderIds, pings, type DanceJobMarks, type LineupRecord } from "./lineup";

/** Who's in the dance from the channel on, under its own key. */
export interface CastRecord {
  danceId: string;
  /** Everyone who can be ticked in Final dancers: the approved lineup plus anyone added. */
  pool: string[];
  /** Who's dancing now. */
  final: string[];
  names: Record<string, string>;
  /** Dollars a dancer pays instead of an even share (0 = nothing). Used when money is settled. */
  pays: Record<string, number>;
  /** The dance role, once made. Saved as soon as it exists, so a retry reuses it. */
  roleId?: string;
  /** Set while Lock is running: a second Lock, Cancel and lineup changes wait. */
  lockingAt?: string;
  locked?: { by: string; at: string };
  cancelled?: { by: string; at: string };
  /* Step 7 (finish.ts). Absent on records from before it, which read as "not yet". */
  /** The bot moved the channel to Active Dances (on the first rehearsal day). */
  activeAt?: string;
  /** The final check was posted in the thread, after the channel reached Promoting Dances. */
  finalCheck?: { at: string; messageId?: string; /** Posting it failed: the next check tries again. */ failed?: boolean };
  /**
   * The category the 15-minute check last saw the channel in. Finished only
   * counts when the channel newly arrives there, so a dance already in
   * Finished when step 7 was switched on is left alone, and a failed move back
   * isn't retried every 15 minutes.
   */
  seenIn?: string;
  /**
   * A Diamonds set (diamondSet.ts): the cast starts from the sign-ups rather
   * than a lineup, and every write takes in anyone who signed up since.
   */
  set?: true;
  /** The leader confirmed the dancers and booked studios: exactly who danced. Cleared if Final dancers change after. */
  confirmed?: { by: string; at: string; final: string[] };
  /** The dance is over: role deleted, channel in Finished Dances. `by` is "channel" when someone dragged it there. */
  finished?: { by: string; at: string };
  updatedAt: string;
}

/** The cast as it starts: everyone in the approved lineup is in. */
export function castFromLineup(lineup: LineupRecord, now: Date): CastRecord {
  const picked = lineup.approved?.picked ?? lineup.picked;
  return {
    danceId: lineup.danceId,
    pool: [...picked],
    final: [...picked],
    names: { ...lineup.names },
    pays: {},
    updatedAt: now.toISOString(),
  };
}

export function isLocked(cast: CastRecord | null | undefined): boolean {
  return !!cast?.locked;
}

export function isClosed(cast: CastRecord | null | undefined): boolean {
  return !!cast?.locked || !!cast?.cancelled;
}

/** Who was added and removed between two Final dancers lists. */
export function castDiff(before: string[], after: string[]): { added: string[]; removed: string[] } {
  return {
    added: after.filter((id) => !before.includes(id)),
    removed: before.filter((id) => !after.includes(id)),
  };
}

/**
 * One Final dancers dropdown's ticks: the pool stays, Final dancers becomes
 * what's ticked. People past the dropdown's 25 aren't on it, so they stay as
 * they were.
 */
export function setFinal(cast: CastRecord, ticked: string[], now: Date, shown?: string[]): CastRecord {
  // `shown`: who was on the dropdown pressed. Anyone else (signed up since it was drawn) stays as they were.
  const onMenu = (id: string, i: number) => (shown ? shown.includes(id) : i < FINAL_MAX);
  const final = cast.pool.filter((id, i) => (onMenu(id, i) ? ticked.includes(id) : cast.final.includes(id)));
  return { ...cast, final, updatedAt: now.toISOString() };
}

/** Add a dancer not on the list: into the pool and Final dancers. */
export function addDancers(cast: CastRecord, people: { id: string; name: string }[], now: Date): CastRecord {
  const pool = [...cast.pool];
  const final = [...cast.final];
  const names = { ...cast.names };
  for (const p of people) {
    if (!pool.includes(p.id)) pool.push(p.id);
    if (!final.includes(p.id)) final.push(p.id);
    names[p.id] = p.name;
  }
  return { ...cast, pool, final, names, updatedAt: now.toISOString() };
}

/** Reads "25", "$12.50", "0" as dollars; anything else (or over $1,000) is refused. */
export function parseDollars(raw: string): number | null {
  const m = raw.trim().replace(/^\$/, "").match(/^(\d{1,4})(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  const n = Number(`${m[1]}.${m[2] ?? "0"}`);
  return n <= 1000 ? n : null;
}

/** Whole dollars as "$35", or "$35.50" (dollars, not cents: money.ts has cents). */
export const dollars = (n: number) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`);

/** How long a Lock in progress holds off other changes. */
export const LOCK_HOLD_MS = 2 * 60_000;

export function isLocking(cast: CastRecord | null | undefined, now: Date): boolean {
  return !!cast?.lockingAt && !cast.locked && now.getTime() - Date.parse(cast.lockingAt) < LOCK_HOLD_MS;
}

/* -------------------------------------------------------------------------- */
/* Custom ids                                                                  */
/* -------------------------------------------------------------------------- */

export type LockAction =
  | "lock" // Lock lineup & create dance role: asks to confirm (a Diamonds set's Create dance role doesn't)
  | "lockyes" // confirmed
  | "final" // the Final dancers dropdown on the panel
  | "add" // opens the server-wide person picker
  | "addsel" // the person picker
  | "adjust" // opens the who-pays-differently dropdown
  | "adjsel" // that dropdown: opens the amount form
  | "adjsave" // the amount form (user slot = the dancer)
  | "cancel" // asks to confirm
  | "cancelyes" // confirmed
  | "confirm" // step 7: I confirm the dancers and booked studios are accurate
  | "finish" // step 7: Finish dance, asks to confirm
  | "finishyes"; // step 7: confirmed

/* -------------------------------------------------------------------------- */
/* The panel                                                                   */
/* -------------------------------------------------------------------------- */

const mention = (ids: string[]) => ids.map((id) => `<@${id}>`).join(", ");

/** "Jan 3", from an ISO time (read as a UTC date). */
export function dayLabel(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

const btn = (label: string, custom_id: string, style: number) => ({ type: ComponentType.BUTTON, style, label, custom_id });
const row = (...components: unknown[]) => ({ type: ComponentType.ACTION_ROW, components });
/** A grey button that opens the booking sheet, when its link is set. */
export const sheetButton = (bookingUrl: string | null) =>
  bookingUrl ? [{ type: ComponentType.BUTTON, style: ButtonStyle.LINK, label: "Booking sheet", emoji: { name: "📒" }, url: bookingUrl }] : [];

/** Discord: 25 options in a dropdown. */
export const FINAL_MAX = 25;

export function finalMenu(cast: CastRecord, customId: string, placeholder = "Final dancers: untick anyone who dropped out"): unknown {
  const pool = cast.pool.slice(0, FINAL_MAX);
  return row({
    type: ComponentType.STRING_SELECT,
    custom_id: customId,
    placeholder,
    min_values: 0,
    max_values: Math.max(1, pool.length),
    options: (pool.length ? pool : ["none"]).map((id) => ({
      label: (cast.names[id] ?? id).slice(0, 100),
      value: id,
      ...(cast.final.includes(id) ? { default: true } : {}),
    })),
    ...(pool.length ? {} : { disabled: true }),
  });
}

/** #dance-leader-resources in the dance server: the when2dance guide, how to book a studio, logins. The one place its id is kept (the new channel, Dec 22). */
export const LEADER_RESOURCES_CHANNEL = "1585082124724084776";

function bookingLine(dance: Pick<DanceRecord, "name">, bookingUrl: string | null): string {
  const sheet = bookingUrl ? `[booking sheet](${bookingUrl})` : "booking sheet";
  return `Book studios (how-to in <#${LEADER_RESOURCES_CHANNEL}>) and log each one in the ${sheet} with Dance = ${dance.name}.`;
}

/**
 * The scheduling stage's how-to (Alina, Dec 22): leaders schedule however they
 * like; these are the foolproof steps. Logging booked studios isn't optional.
 * Details that change (spaces, prices, how to book) stay in the resources channel.
 */
export function schedulingSteps(dance: Pick<DanceRecord, "name" | "noWhen2dance">, channelId: string, bookingUrl: string | null): string[] {
  const sheet = bookingUrl ? `[booking sheet](${bookingUrl})` : "booking sheet";
  return [
    `Schedule however works for you. Whatever you do, **log every booked studio in the ${sheet}**: costs and the calendar come from it. For a foolproof way:`,
    // The when2dance guide, booking how-tos and logins all live in #dance-leader-resources (Alina, Dec 23).
    dance.noWhen2dance
      ? "1️⃣ **Pick times** most dancers can make (ask in the channel)."
      : `1️⃣ **Pick times** most dancers can make on when2dance. How-to: <#${LEADER_RESOURCES_CHANNEL}>`,
    `2️⃣ **Find a space**: the sheet's Spaces tab has spaces (free ones too), prices and where to book each. How to book and logins: <#${LEADER_RESOURCES_CHANNEL}>`,
    "3️⃣ **Book it and log it** in the sheet the same day.",
    `4️⃣ **Post it** in <#${channelId}> (date, time, studio) and ask dancers to confirm.`,
    "5️⃣ **Plans change?** Cancel in time and delete its row (or fix the date or time if it moved).",
    "• **When every dancer has confirmed**, press **Lock lineup & create dance role**.",
  ];
}

/**
 * `compact`: counts instead of names, for when the control panel's intro and
 * a big lineup together would pass Discord's limit. The names are still ticked
 * in the Final dancers list under the panel.
 */
export function castLinesFor(cast: CastRecord, compact = false): string[] {
  const differs = Object.entries(cast.pays).filter(([id]) => cast.final.includes(id));
  if (compact) {
    return [
      `**Final dancers (${cast.final.length})**: ticked in the Final dancers list below.`,
      ...(differs.length ? [`Pays differently: ${differs.length} ${differs.length === 1 ? "dancer" : "dancers"}.`] : []),
    ];
  }
  return [
    `**Final dancers (${cast.final.length})**: ${cast.final.length ? mention(cast.final) : "nobody"}`,
    ...(differs.length ? [`Pays differently: ${differs.map(([id, n]) => `<@${id}> ${dollars(n)}`).join(", ")}`] : []),
    ...(cast.pool.length > FINAL_MAX ? [`-# Only the first ${FINAL_MAX} fit in the Final dancers list.`] : []),
  ];
}

/**
 * The pinned panel once the channel exists. `customId` builds each control's
 * id, so this file doesn't depend on dance.ts's custom-id helpers.
 */
export function schedulingPanel(
  dance: Pick<DanceRecord, "name">,
  cast: CastRecord,
  channelId: string,
  bookingUrl: string | null,
  customId: (a: LockAction) => string,
  /** Step 4: the money line, once the booking sheet has been read. */
  cost?: { line: string; warning?: string },
  /** Counts instead of names, so the panel with its intro fits Discord's limit. */
  compact = false,
  /**
   * A $0 dance with no studio booked for it: no cost line and no Manually
   * adjust payment, which mean nothing there. A booked studio brings them back.
   */
  free = false,
): MessagePayload {
  const castLines = (c: CastRecord) => castLinesFor(c, compact);
  // The cost has its own line under the heading, so it reads as a sentence.
  const costLines = cost && !free ? [cost.line] : [];
  const warning = cost?.warning ? [cost.warning] : [];
  if (cast.cancelled) {
    return {
      content: [`## ❌ Cancelled by <@${cast.cancelled.by}>`, "", ...castLines(cast)].join("\n"),
      components: [],
      allowed_mentions: { parse: [] },
    };
  }
  const changeList = [
    "• **Final dancers**: untick anyone who dropped out. It saves right away.",
    "• **Add a dancer not on the list**: for a replacement who never signed up.",
    ...(free ? [] : ["• **Manually adjust payment**: for someone who pays less, or nothing (a backup dancer, a director helping out). Everyone else splits the rest evenly."]),
  ];
  const changeRow = (...extra: object[]) =>
    row(btn("Add a dancer not on the list", customId("add"), ButtonStyle.SECONDARY), ...(free ? [] : [btn("Manually adjust payment", customId("adjust"), ButtonStyle.SECONDARY)]), ...extra);
  if (cast.finished) {
    return {
      content: [
        `## 🎬 Finished ${cast.finished.by === "channel" ? "(the channel was moved to Finished Dances)" : `by <@${cast.finished.by}>`}`,
        ...costLines,
        "The dance role is deleted.",
        "",
        ...castLines(cast),
      ].join("\n"),
      components: [],
      allowed_mentions: { parse: [] },
    };
  }
  if (cast.locked && cast.finalCheck) {
    const confirmed = cast.confirmed;
    return {
      content: [
        "## ✅ Final check",
        ...costLines,
        ...warning,
        "",
        ...castLines(cast),
        "",
        "👉 **What to do now**",
        ...(confirmed
          ? [
              `• Confirmed by <@${confirmed.by}> on ${dayLabel(confirmed.at)}.`,
              "• When promoting is done, press **Finish dance** (or drag the channel to Finished Dances). It deletes the dance role.",
            ]
          : [
              "• Check **Final dancers** below: untick anyone who didn't dance, and add anyone missing.",
              `• Check every booked studio is in the ${bookingUrl ? `[booking sheet](${bookingUrl})` : "booking sheet"} with Dance = ${dance.name}.`,
              `• Then press **I confirm the dancers and booked studios are accurate**.${free ? "" : " Refunds and credits are worked out from exactly this."}`,
            ]),
        "",
        "🛠️ **Only if the lineup needs to change** (the role follows right away):",
        ...changeList,
        ...(confirmed ? ["-# Changing Final dancers after confirming means confirming again."] : []),
      ].join("\n"),
      components: [
        row(
          ...(confirmed ? [] : [btn("I confirm the dancers and booked studios are accurate", customId("confirm"), ButtonStyle.SUCCESS)]),
          { ...btn("Finish dance", customId("finish"), ButtonStyle.PRIMARY), ...(confirmed ? {} : { disabled: true }) },
          ...sheetButton(bookingUrl),
        ),
        finalMenu(cast, customId("final")),
        changeRow(),
      ],
      allowed_mentions: { parse: [] },
    };
  }
  if (cast.locked) {
    return {
      content: [
        `## 🔒 Locked by <@${cast.locked.by}>`,
        "The final dancers have the dance role.",
        ...costLines,
        ...warning,
        "",
        ...castLines(cast),
        "",
        "👉 **What to do now**",
        `• ${bookingLine(dance, bookingUrl)}`,
        "• Talk to the Artistic Director (AD) here.",
        "",
        "🛠️ **Only if the lineup needs to change** (the role follows right away):",
        ...changeList,
      ].join("\n"),
      components: [
        finalMenu(cast, customId("final")),
        changeRow(...sheetButton(bookingUrl)),
      ],
      allowed_mentions: { parse: [] },
    };
  }
  return {
    content: [
      `## 📅 Scheduling in <#${channelId}>`,
      ...costLines,
      ...warning,
      "",
      ...castLines(cast),
      "",
      "👉 **What to do now: scheduling**",
      ...schedulingSteps(dance, channelId, bookingUrl),
      "",
      "🛠️ **Only if the lineup needs to change:**",
      ...changeList,
      "• **Cancel dance**: if the dance isn't happening.",
    ].join("\n"),
    components: [
      row(btn("Lock lineup & create dance role", customId("lock"), ButtonStyle.SUCCESS), ...sheetButton(bookingUrl)),
      finalMenu(cast, customId("final")),
      changeRow(),
      row(btn("Cancel dance", customId("cancel"), ButtonStyle.DANGER)),
    ],
    allowed_mentions: { parse: [] },
  };
}

/** The card's stage and Next line from the channel on. */
export function castStage(
  dance: Pick<DanceRecord, "leaderId" | "test">,
  cast: CastRecord | null,
  channelId: string,
  adIds: string[],
  bookingUrl: string | null = null,
): { stage: "Scheduling" | "Lock" | "Final check" | "Done"; next: string } {
  if (cast?.cancelled) return { stage: "Done", next: `Cancelled by <@${cast.cancelled.by}>.${inCategory("Finished Dances")}` };
  if (cast?.finished) {
    return { stage: "Done", next: `Finished${cast.finished.by === "channel" ? "" : ` by <@${cast.finished.by}>`} on ${dayLabel(cast.finished.at)}. Great work! 🎉${inCategory("Finished Dances")}` };
  }
  if (cast?.locked && cast.finalCheck) {
    return cast.confirmed
      ? {
          stage: "Final check",
          next: `Confirmed by <@${cast.confirmed.by}>. Next: <@${dance.leaderId}>, when promoting is done, press **Finish dance** in the thread (or drag the channel to Finished Dances).${inCategory("Promoting Dances")}`,
        }
      : {
          stage: "Final check",
          next: `Next: <@${dance.leaderId}>, check the final dancers and booked studios in the thread below, then press **I confirm**.${inCategory("Promoting Dances")}`,
        };
  }
  // Locked: the card sits on Lock until step 7's final check (when the dance moves to Promoting).
  if (cast?.locked) {
    return {
      stage: "Lock",
      next: `Next: <@${dance.leaderId}>, to ensure that member assignments are fair, discuss your choices with ${adName(dance, adIds)}. Then enjoy your rehearsals and have a great dance! When you start posting the dance, a director usually moves its channel to Promoting Dances, and the bot takes it from there.${inCategory(cast.activeAt ? "Active Dances" : "Confirmed Dances")}`,
    };
  }
  return {
    stage: "Scheduling",
    next: `Next: <@${dance.leaderId}>, schedule in <#${channelId}> and log booked studios in the ${bookingUrl ? `[booking sheet](${bookingUrl})` : "booking sheet"}. Lock the lineup once dancers confirm.${inCategory("Confirming Dances")}`,
  };
}

/* -------------------------------------------------------------------------- */
/* Messages                                                                    */
/* -------------------------------------------------------------------------- */

/** The ephemeral pickers behind the grey buttons. */
export function addPickerPayload(customId: string): MessagePayload {
  return {
    content: "Start typing their name and pick them. They're added to Final dancers (and get the role at once if the lineup is locked).",
    components: [row({ type: ComponentType.USER_SELECT, custom_id: customId, placeholder: "Anyone in the server", min_values: 1, max_values: 5 })],
    flags: MessageFlags.EPHEMERAL,
    allowed_mentions: { parse: [] },
  };
}

export function adjustPickerPayload(cast: CastRecord, customId: string): MessagePayload {
  const final = cast.final.slice(0, FINAL_MAX);
  if (final.length === 0) return { content: "There are no final dancers yet.", flags: MessageFlags.EPHEMERAL, allowed_mentions: { parse: [] } };
  return {
    content: "Who pays differently? Pick them, then type what they pay. $0 means they aren't charged. Everyone else splits the rest of the cost evenly.",
    components: [
      row({
        type: ComponentType.STRING_SELECT,
        custom_id: customId,
        placeholder: "Pick a dancer",
        min_values: 1,
        max_values: 1,
        options: final.map((id) => ({
          label: (cast.names[id] ?? id).slice(0, 100),
          value: id,
          ...(cast.pays[id] !== undefined ? { description: `Pays ${dollars(cast.pays[id]!)} now` } : {}),
        })),
      }),
    ],
    flags: MessageFlags.EPHEMERAL,
    allowed_mentions: { parse: [] },
  };
}

export const PAY_INPUT_ID = "amount";

export function adjustModal(dance: Pick<DanceRecord, "name">, name: string, customId: string, current?: number): unknown {
  return {
    type: 9, // MODAL
    data: {
      custom_id: customId,
      title: `What ${name} pays`.slice(0, 45),
      components: [
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.TEXT_INPUT,
              custom_id: PAY_INPUT_ID,
              style: 1,
              label: `Dollars for ${dance.name} (0 = not charged)`.slice(0, 45),
              required: true,
              max_length: 8,
              ...(current !== undefined ? { value: String(current) } : {}),
            },
          ],
        },
      ],
    },
  };
}

/** Lock lineup & create dance role asks first, as Cancel and Finish do: one press pings everyone and moves money. */
export function lockConfirmPayload(dance: Pick<DanceRecord, "name">, customId: string): MessagePayload {
  return {
    content: [
      `Lock the **${dance.name}** lineup?`,
      "• Everyone in **Final dancers** gets the dance role and is pinged in the dance channel.",
      "• The channel moves to Confirmed Dances.",
      "• Anyone not picked has their deposit listed in #member-deposits, to be given back or kept as credit.",
      "You can still change Final dancers afterwards.",
    ].join("\n"),
    components: [row(btn("Yes, lock the lineup", customId, ButtonStyle.SUCCESS))],
    flags: MessageFlags.EPHEMERAL,
    allowed_mentions: { parse: [] },
  };
}

export function cancelConfirmPayload(dance: Pick<DanceRecord, "name" | "diamonds">, customId: string, roleMade = false): MessagePayload {
  return {
    content: dance.diamonds && roleMade
      ? `Cancel **${dance.name}**? The set and song roles are deleted. Studios already booked are shared by the final dancers and the rest of each deposit goes back, worked out in #member-deposits for a director to check. Nobody gets activity credit for it. This can't be undone from the bot.`
      : dance.diamonds
      ? `Cancel **${dance.name}**? The deposits are listed in #member-deposits to be given back. This can't be undone from the bot.`
      : `Cancel **${dance.name}**? The channel moves to Finished Dances and the deposits are listed in #member-deposits to be given back. This can't be undone from the bot.`,
    components: [row(btn("Yes, cancel the dance", customId, ButtonStyle.DANGER))],
    flags: MessageFlags.EPHEMERAL,
    allowed_mentions: { parse: [] },
  };
}

/** "Lineup locked", in the dance channel. A test dance pings nobody. */
export function lockedPostPayload(dance: Pick<DanceRecord, "name" | "test" | "leaderId" | "coLeaderIds" | "supportingLeaderId">, cast: CastRecord, roleId: string): MessagePayload {
  return {
    content: [
      ...(dance.test ? ["🧪 Test dance, so nobody is pinged."] : []),
      `## 🔒 ${dance.name} lineup locked!`,
      mention(cast.final),
      "",
      `You now have the <@&${roleId}> role.`,
      `**Led by:** ${mention(leaderIds(dance))}`,
    ].join("\n"),
    allowed_mentions: pings(dance, cast.final),
  };
}

/** "Kim removed, Ivy added": a note in the thread so the AD sees changes. No pings. */
export function castChangeNote(names: Record<string, string>, diff: { added: string[]; removed: string[] }, by: string): MessagePayload | null {
  const parts = [
    ...diff.removed.map((id) => `${names[id] ?? `<@${id}>`} removed`),
    ...diff.added.map((id) => `${names[id] ?? `<@${id}>`} added`),
  ];
  if (parts.length === 0) return null;
  return { content: `${parts.join(", ")} (by <@${by}>).`, allowed_mentions: { parse: [] } };
}

/** Deposits to give back, for a director in #member-deposits. Step 8 settles these by itself. */
export function depositsOwedPayload(
  dance: Pick<DanceRecord, "name" | "test">,
  reason: "locked" | "cancelled",
  owed: { id: string; name: string; amount: number; how: string }[],
): MessagePayload | null {
  if (owed.length === 0) return null;
  return {
    content: [
      `${dance.test ? "🧪 Test dance. " : ""}**${dance.name}** ${reason === "locked" ? "lineup was locked. These people weren't picked" : "was cancelled"}, so their deposits become credit for their next dance (a refund only if they ask):`,
      ...owed.map((o) => `• ${o.name} (<@${o.id}>): ${dollars(o.amount)}, ${o.how}`),
      "",
      "-# Until the bot keeps credit by itself, note these down, and refund by hand anyone who asks.",
    ].join("\n"),
    allowed_mentions: { parse: [] },
  };
}

/* -------------------------------------------------------------------------- */
/* The morning job                                                             */
/* -------------------------------------------------------------------------- */

export type LockMarks = Pick<DanceJobMarks, "scheduleReminderAt" | "lockNudgeDay">;

export type LockMorningAction = "schedule-reminder" | "lock-nudge" | "lock-nudge-ad";


/**
 * Two days after the channel: remind the leader to schedule. From the first
 * rehearsal day, while not locked: nudge the leader daily, and the AD too from
 * the third day. Until the booking sheet is read (step 4), the first rehearsal
 * day is the start of the dance's date range.
 */
/** The schedule reminder is only for fresh channels, so switching step 3 on doesn't remind old dances. */
export const SCHEDULE_REMINDER_DAYS = 4;

export function lockMorningActions(
  dance: Pick<DanceRecord, "startsOn" | "endsOn">,
  lineup: LineupRecord | null,
  cast: CastRecord | null,
  marks: LockMarks,
  now: Date,
  firstRehearsal?: string,
): LockMorningAction[] {
  if (!lineup?.channel || isClosed(cast)) return [];
  const today = now.toISOString().slice(0, 10);
  const out: LockMorningAction[] = [];
  const channelDay = lineup.channel.at.slice(0, 10);
  if (!marks.scheduleReminderAt && today >= addDays(channelDay, 2) && today <= addDays(channelDay, SCHEDULE_REMINDER_DAYS)) {
    out.push("schedule-reminder");
  }
  const first = firstRehearsal ?? dance.startsOn;
  // Nudges stop once the dance's dates are over: a dance that never locked
  // isn't chased forever.
  if (today >= first && today <= dance.endsOn && marks.lockNudgeDay !== today) {
    out.push(today >= addDays(first, 2) ? "lock-nudge-ad" : "lock-nudge");
  }
  return out;
}

export function scheduleReminderPayload(
  dance: Pick<DanceRecord, "name" | "test" | "leaderId" | "coLeaderIds" | "supportingLeaderId">,
  channelId: string,
  panelUrl: string,
  bookingUrl: string | null = null,
): MessagePayload {
  const leaders = leaderIds(dance);
  return {
    content: [
      `${mention(leaders)}: how's scheduling going for **${dance.name}**?`,
      "",
      "**What to do now:**",
      `• Book studios (how-to and logins in <#${LEADER_RESOURCES_CHANNEL}>) and log every one in the ${bookingUrl ? `[booking sheet](${bookingUrl})` : "booking sheet"}.`,
      `• Post your rehearsal times in <#${channelId}> and ask dancers to confirm.`,
      "• When every dancer has confirmed, press **Lock lineup & create dance role**.",
      ...(panelUrl ? [`🎛️ [Go to your control panel](${panelUrl})`] : []),
    ].join("\n"),
    allowed_mentions: pings(dance, leaders),
  };
}

export function lockNudgePayload(
  dance: Pick<DanceRecord, "name" | "test" | "leaderId" | "coLeaderIds" | "supportingLeaderId"> & { deposit?: number },
  withAd: boolean,
  adIds: string[],
  panelUrl: string,
): MessagePayload {
  const leaders = leaderIds(dance);
  return {
    content: [
      `${mention(leaders)}${withAd ? ` (and ${adName(dance, adIds)})` : ""}: rehearsals for **${dance.name}** have started, but the lineup isn't locked yet.`,
      `Until it is, the dance won't get a server role${dance.deposit ? ", and deposit refunds are held back from those not in the lineup" : ""}.`,
      "",
      "**Next:** when every dancer has confirmed, press **Lock lineup & create dance role** on your control panel.",
      ...(panelUrl ? [`🎛️ [Go to your control panel](${panelUrl})`] : []),
    ].join("\n"),
    allowed_mentions: pings(dance, [...leaders, ...(withAd ? adIds : [])]),
  };
}
