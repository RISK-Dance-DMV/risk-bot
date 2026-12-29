/**
 * Dance leader tools, build step 2: picking the lineup with the AD. Pure.
 *
 * The spec is "3. Pick the lineup with the AD" in the "One process" tab of the
 * Majors doc, with one change Alina asked for: Pick dancers is on the panel
 * from the moment sign-ups open, so leaders don't wait for the deadline.
 *
 *   Pick dancers            leaders, the AD and directors; anyone signed up or
 *                           who reacted to the dump post. Any number: the
 *                           lineup needn't match the paying-dancers number.
 *   Talk lineup over        leaders and directors, once anyone is picked: posts
 *     with the AD           the lineup in the thread and tags the AD.
 *   Approve lineup          the AD or a director, never one of this dance's leaders (except a director on a test dance).
 *                           Changing the picks afterwards needs a new approval.
 *   Create channel &        leaders and directors, once approved: the channel
 *     post lineup           in Confirming Dances, and the lineup posted there.
 *
 * This file imports only types from dance.ts, so dance.ts can use it.
 */
import { addDays } from "../days";
export { addDays };
import { ButtonStyle, ComponentType, MessageFlags, type MessagePayload } from "../discord/types";
import type { DanceRecord, SignupView } from "./dance";

/** The lineup, kept under its own key so sign-ups never overwrite it. */
export interface LineupRecord {
  danceId: string;
  /** Who's in, by user id, in the order they were picked. */
  picked: string[];
  /** Names as last seen, so messages can be read without a lookup. */
  names: Record<string, string>;
  updatedAt: string;
  updatedBy: string;
  /** When Talk lineup over with the AD was last pressed. */
  sentToAdAt?: string;
  /** The 24-hour nudge to the AD, once per Talk. */
  nudgedAt?: string;
  /**
   * Signed up, but unticked in Pick dancers: never added back by a sign-up.
   * Ticking them again takes them off this list.
   */
  dropped?: string[];
  /** Who approved which lineup. A different lineup needs approving again. */
  approved?: { by: string; at: string; picked: string[] };
  /** Set while Create channel is running, so a double press can't make two. */
  creatingAt?: string;
  channel?: { id: string; name: string; at: string };
}

/** Someone the leader could pick. */
export interface Candidate {
  id: string;
  name: string;
  signedUp: boolean;
  /** What a signed-up dancer still has to do, in words. Empty when done. */
  missing: string[];
  /** Reacted to the dump post. */
  interested: boolean;
  /** Dances in the last 6 months (locked lineups), when it could be counted. */
  dances?: number;
  /** Heart or Spade role = Major (even with Club too), Club role = Club; absent with none or unreadable. */
  group?: "Major" | "Club";
}

/** Major beats Club (Heart or Spade, even with Club too); none of them = nothing. */
export function groupOf(roles: readonly string[], ids: { hearts: string | null; spades: string | null; clubs: string | null }): "Major" | "Club" | undefined {
  if ((ids.hearts && roles.includes(ids.hearts)) || (ids.spades && roles.includes(ids.spades))) return "Major";
  if (ids.clubs && roles.includes(ids.clubs)) return "Club";
  return undefined;
}

/** How far back Pick dancers counts someone's dances. */
export const DANCE_COUNT_DAYS = 183;

export function emptyLineup(danceId: string): LineupRecord {
  return { danceId, picked: [], names: {}, updatedAt: "", updatedBy: "" };
}

/** A lineup a leader, the AD or a director saved, rather than one shown with sign-ups ticked. */
export function isSavedByPerson(lineup: LineupRecord | null | undefined): boolean {
  return !!lineup?.updatedBy && lineup.updatedBy !== "sign-up";
}

/** Whether the lineup as it stands now is the one a director approved. */
export function isApproved(lineup: LineupRecord | null | undefined): boolean {
  if (!lineup?.approved || lineup.picked.length === 0) return false;
  const a = [...lineup.approved.picked].sort().join(",");
  const b = [...lineup.picked].sort().join(",");
  return a === b;
}

/** Everyone in the dance's leadership: they run Pick, Talk and Create channel. */
export function leaderIds(dance: Pick<DanceRecord, "leaderId" | "coLeaderIds" | "supportingLeaderId">): string[] {
  return [...new Set([dance.leaderId, ...dance.coLeaderIds, ...(dance.supportingLeaderId ? [dance.supportingLeaderId] : [])])];
}

export type LineupRole = { director: boolean; ad: boolean; leader: boolean };

export function canPick(r: LineupRole): boolean {
  return r.leader || r.ad || r.director;
}

export function canTalk(r: LineupRole): boolean {
  return r.leader || r.director;
}

/**
 * The AD or a director, and never the dance's own leaders: nobody approves
 * themselves. On a test dance a director may approve their own, so one
 * person can try the whole flow.
 */
export function canApprove(r: LineupRole, test = false): boolean {
  return (r.director || r.ad) && (!r.leader || (test && r.director));
}

export function canCreateChannel(r: LineupRole): boolean {
  return r.leader || r.director;
}

/**
 * Everyone who could be picked: signed up first (done, then still to do),
 * then those who only reacted, then anyone already picked who is neither
 * (they stay pickable, so unticking them is always possible).
 */
export function candidates(
  views: SignupView[],
  missingFor: (v: SignupView) => string[],
  interested: { id: string; name: string }[],
  lineup: LineupRecord | null,
): Candidate[] {
  const out = new Map<string, Candidate>();
  for (const v of views) {
    out.set(v.signup.userId, {
      id: v.signup.userId,
      name: v.signup.name,
      signedUp: true,
      missing: missingFor(v),
      interested: false,
    });
  }
  for (const p of interested) {
    const have = out.get(p.id);
    if (have) have.interested = true;
    else out.set(p.id, { id: p.id, name: p.name, signedUp: false, missing: [], interested: true });
  }
  for (const id of lineup?.picked ?? []) {
    if (!out.has(id)) out.set(id, { id, name: lineup?.names[id] ?? id, signedUp: false, missing: [], interested: false });
  }
  const rank = (c: Candidate) => (c.signedUp ? (c.missing.length ? 1 : 0) : c.interested ? 2 : 3);
  return [...out.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** Discord: 25 options a dropdown, 5 dropdowns a message. */
export const PER_MENU = 25;
export const MAX_MENUS = 5;

function candidateNote(c: Candidate): string {
  const count = (c.group ? `${c.group} · ` : "") + (c.dances === undefined ? "" : `${c.dances} dance${c.dances === 1 ? "" : "s"} · `);
  if (c.signedUp) return count + (c.missing.length ? `⚠️ Signed up, still to do: ${c.missing.join(", ")}` : "✅ Signed up, all done");
  if (c.interested) return `${count}🤍 Reacted, hasn't signed up`;
  return `${count}Picked earlier`;
}

/**
 * Applies one dropdown's ticks: whoever was on that dropdown is replaced by
 * what's ticked there now; picks on the other dropdowns stay.
 */
export function applyMenu(
  lineup: LineupRecord,
  onMenu: Candidate[],
  ticked: string[],
  by: string,
  now: Date,
  /**
   * Who that dropdown showed ticked. Given, only they can be unticked: someone
   * who joined by signing up after the dropdown was drawn stays in.
   */
  shownTicked?: string[],
): LineupRecord {
  const menuIds = new Set(onMenu.map((c) => c.id));
  const added = onMenu.filter((c) => ticked.includes(c.id)).map((c) => c.id);
  const canUntick = (id: string) => menuIds.has(id) && (!shownTicked || shownTicked.includes(id));
  // People who stay keep their place; new picks go at the end.
  const stay = lineup.picked.filter((id) => !canUntick(id) || added.includes(id));
  const picked = [...stay, ...added.filter((id) => !lineup.picked.includes(id))];
  const names = { ...lineup.names };
  for (const c of onMenu) if (ticked.includes(c.id)) names[c.id] = c.name;
  // Unticked now (it was picked, or it was on the menu and left off): a later sign-up mustn't put them back.
  const unticked = onMenu.filter((c) => !ticked.includes(c.id) && canUntick(c.id)).map((c) => c.id);
  // Shown ticked and now not: dropped even if this copy of the lineup didn't have them (a sign-up not listed yet).
  const wasPicked = (id: string) => lineup.picked.includes(id) || (lineup.dropped ?? []).includes(id) || !!shownTicked?.includes(id);
  const dropped = [...new Set([...(lineup.dropped ?? []).filter((id) => !added.includes(id)), ...unticked.filter(wasPicked)])];
  return { ...lineup, picked, names, ...(dropped.length || lineup.dropped ? { dropped } : {}), updatedAt: now.toISOString(), updatedBy: by };
}

/**
 * Sign-ups join the lineup: everyone who signed up since the switch was
 * turned on, isn't picked yet and wasn't unticked, in the order they signed
 * up. Only for Pick dancers and its saves, and only until a person first saves
 * the lineup: the panel, the card and Talk use the saved lineup alone (Alina,
 * Dec 23). Null when nothing changes.
 *
 * Nothing writes this on a sign-up: the panel and Pick dancers show it, and
 * it's saved by the leader's next Pick dancers change or Talk, so a sign-up
 * never rewrites the lineup a leader or director is changing.
 */
export function absorbSignups(
  lineup: LineupRecord,
  signups: { userId: string; name: string; signedUpAt: string }[],
  since: string,
  now: Date,
): LineupRecord | null {
  if (lineup.channel || lineup.approved || lineup.sentToAdAt) return null;
  // Once a person has saved the lineup, it's theirs (Alina, Dec 23): later sign-ups are listed under
  // Signed up and left for the leader to tick, not ticked for them.
  if (isSavedByPerson(lineup)) return null;
  const skip = new Set([...lineup.picked, ...(lineup.dropped ?? [])]);
  const joining = signups
    .filter((s) => s.signedUpAt >= since && !skip.has(s.userId))
    .sort((a, b) => a.signedUpAt.localeCompare(b.signedUpAt));
  if (!joining.length) return null;
  const names = { ...lineup.names };
  for (const s of joining) names[s.userId] = s.name;
  return {
    ...lineup,
    picked: [...lineup.picked, ...new Set(joining.map((s) => s.userId))],
    names,
    updatedAt: now.toISOString(),
    updatedBy: "sign-up",
  };
}

/** The panel's list of people who reacted on the dump post but haven't pressed Sign up. */
export function interestedLines(interested: string[], signedUp: string[], compact = false, leaders: string[] = []): string[] {
  const signed = new Set(signedUp);
  const reacted = new Set(interested);
  const waiting = interested.filter((id) => !signed.has(id));
  // The other way round too (Alina, Dec 24): signed up without reacting. The leaders lead it, so they're left out.
  const unreacted = signedUp.filter((id) => !reacted.has(id) && !leaders.includes(id));
  // A long list gives way to the to-do lines, which leaders act on.
  const list = (ids: string[], more: string) => (ids.length ? (compact || ids.length > 15 ? `${ids.length} people${more}` : ids.map((id) => `<@${id}>`).join(", ")) : "Nobody.");
  return [
    `🔥 **Reacted on the dump post, not signed up yet (${waiting.length})**`,
    list(waiting, ": see Pick dancers."),
    ...(unreacted.length ? [`🤍 **Signed up, didn't react on the dump post (${unreacted.length})**`, list(unreacted, ".")] : []),
  ];
}

/** The Pick dancers dropdowns, only for the person who pressed it. */
export function pickerPayload(
  dance: Pick<DanceRecord, "id" | "name" | "castSize">,
  cands: Candidate[],
  lineup: LineupRecord | null,
  customId: (page: number) => string,
  /**
   * Sign-ups shown ticked but not saved yet: a button saves them as they are, since a
   * dropdown closed without a change sends nothing to the bot. Takes one of the five rows.
   */
  saveId?: string,
  /** Add a dancer who didn't sign up (flag dance_pick_add): shares the button row. */
  addId?: string,
): MessagePayload {
  const picked = new Set(lineup?.picked ?? []);
  const pages: Candidate[][] = [];
  const maxMenus = saveId || addId ? MAX_MENUS - 1 : MAX_MENUS;
  for (let i = 0; i < cands.length && pages.length < maxMenus; i += PER_MENU) pages.push(cands.slice(i, i + PER_MENU));
  const left = cands.length - pages.flat().length;
  // Alina's wording and layout (Dec 23).
  const lines = [
    `### 👯 Pick dancers for ${dance.name}`,
    `**${picked.size} picked**${dance.castSize ? ` · you planned ${dance.castSize} paying dancer${dance.castSize === 1 ? "" : "s"}, but any number is fine` : ""}`,
    "",
    ...(cands.length
      ? [
          "Select everyone who you'd like to add to the lineup.",
          "",
          "**Please prioritize:**",
          "1. Scheduling",
          "2. How often a dancer has danced in the last 6 months",
          "3. Majors > Clubs",
          "",
          "-# Sign ups may keep rolling in, so feel free to keep editing the lineup before you lock it.",
        ]
      : ["Nobody has signed up or reacted to the dump post yet."]),
    ...(left > 0 ? [`Only the first ${PER_MENU * maxMenus} fit here; ${left} more aren't shown.`] : []),
    ...(saveId ? ["", "Happy with who's ticked? Press **Save this lineup**."] : []),
    ...(addId ? ["", "-# Someone who didn't sign up? **Add a dancer** picks anyone in the server: they're signed up and tagged in the sign-up thread to finish."] : []),
  ];
  const buttons = [
    ...(saveId ? [{ type: ComponentType.BUTTON, style: ButtonStyle.SUCCESS, label: "Save this lineup", custom_id: saveId }] : []),
    ...(addId ? [{ type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, label: "Add a dancer", custom_id: addId }] : []),
  ];
  return {
    content: lines.join("\n"),
    components: [...pages.map((page, i) => ({
      type: ComponentType.ACTION_ROW,
      components: [
        {
          type: ComponentType.STRING_SELECT,
          custom_id: customId(i),
          placeholder: pages.length > 1 ? `Dancers ${i * PER_MENU + 1} to ${i * PER_MENU + page.length}` : "Tick who's in",
          min_values: 0,
          max_values: page.length,
          options: page.map((c) => ({
            label: c.name.slice(0, 100) || c.id,
            value: c.id,
            description: candidateNote(c).slice(0, 100),
            ...(picked.has(c.id) ? { default: true } : {}),
          })),
        },
      ],
    })),
    ...(buttons.length ? [{ type: ComponentType.ACTION_ROW, components: buttons }] : [])],
    flags: MessageFlags.EPHEMERAL,
    allowed_mentions: { parse: [] },
  };
}

export type LineupButton = "pick" | "talk" | "approve" | "channel";

/** Which lineup buttons the panel shows right now. */
export function lineupButtons(lineup: LineupRecord | null): LineupButton[] {
  if (lineup?.channel) return [];
  const out: LineupButton[] = ["pick"];
  if ((lineup?.picked.length ?? 0) > 0 && !isApproved(lineup)) out.push("talk");
  if (lineup?.sentToAdAt && lineup.picked.length > 0 && !isApproved(lineup)) out.push("approve");
  if (isApproved(lineup)) out.push("channel");
  return out;
}

export const BUTTON_LABEL: Record<LineupButton, string> = {
  pick: "Pick dancers",
  talk: "Talk lineup over with the AD",
  approve: "Approve lineup",
  channel: "Create channel & post lineup",
};

const BUTTON_STYLE: Record<LineupButton, number> = {
  pick: ButtonStyle.PRIMARY,
  talk: ButtonStyle.SECONDARY,
  approve: ButtonStyle.SUCCESS,
  channel: ButtonStyle.SUCCESS,
};

export function lineupButtonRow(which: LineupButton[], customId: (b: LineupButton) => string): unknown {
  return {
    type: ComponentType.ACTION_ROW,
    components: which.map((b) => ({ type: ComponentType.BUTTON, style: BUTTON_STYLE[b], label: BUTTON_LABEL[b], custom_id: customId(b) })),
  };
}

const mention = (ids: string[]) => ids.map((id) => `<@${id}>`).join(", ");

/** Discord allows 100 ids in allowed_mentions.users. */
const MAX_PING_IDS = 100;

/**
 * Who a message may notify. A test dance notifies nobody, so testing never
 * bothers anyone; the names still show, just without a ping.
 */
export function pings(dance: Pick<DanceRecord, "test">, ids: string[]): { parse: string[]; users?: string[] } {
  if (dance.test || ids.length === 0) return { parse: [] };
  return { parse: [], users: [...new Set(ids)].slice(0, MAX_PING_IDS) };
}

/**
 * The AD, as a message names them. On a test dance a placeholder stands where
 * the tag would go, so the AD isn't pulled into a test.
 */
export function adName(dance: Pick<DanceRecord, "test">, adIds: string[]): string {
  if (dance.test) return "**@Artistic Director** (not tagged on test dances)";
  return adIds.length ? mention(adIds) : "Directors";
}

/** Alina's line (Dec 23), said once, on the panel's Proposed lineup. */
export const AD_FAIRNESS = "To ensure that member assignments are fair, we ask that leaders discuss their choices with the Artistic Director (AD).";

/** The lineup part of the pinned panel. */
export function panelLineupLines(lineup: LineupRecord | null): string[] {
  const picked = lineup?.picked ?? [];
  const status = lineup?.channel
    ? `Posted in <#${lineup.channel.id}>.`
    : isApproved(lineup)
      ? `Approved by <@${lineup!.approved!.by}>. Next: **Create channel & post lineup**.`
      : lineup?.approved
        ? "Changed since it was approved, so it needs approving again."
        : lineup?.sentToAdAt
          ? "With the AD. Waiting for **Approve lineup** (the AD or a director)."
          : picked.length
            ? `Next: **Talk lineup over with the AD** (Artistic Director). ${AD_FAIRNESS}`
            : "Press **Pick dancers** whenever you're ready. You don't have to wait for the deadline.";
  // The "Everyone who presses Sign up is added here" hint sits under Signed up on the panel (Alina, Dec 23).
  return [`## 👯 Proposed lineup (${picked.length})`, status, ...(picked.length ? [mention(picked)] : [])];
}

/**
 * Where the dance channel should be by now, after the card's Next line, so the
 * card's stage names line up with the channel categories leaders see.
 */
export function inCategory(category: string): string {
  return `\n📁 **Channel category:** ${category}`;
}

/** The card's stage and Next line once the lineup has started. */
export function lineupStage(
  dance: Pick<DanceRecord, "leaderId" | "test">,
  lineup: LineupRecord | null,
  adIds: string[],
): { stage: "Lineup" | "Scheduling"; next: string } | null {
  if (lineup?.channel) {
    return {
      stage: "Scheduling",
      next: `Next: <@${dance.leaderId}>, post logistics in <#${lineup.channel.id}> and log any booked studios in the booking sheet. Lock the lineup once dancers confirm.${inCategory("Confirming Dances")}`,
    };
  }
  if (!lineup || lineup.picked.length === 0) return null;
  if (isApproved(lineup)) return { stage: "Lineup", next: `Next: <@${dance.leaderId}>, press **Create channel & post lineup** in the thread.` };
  if (lineup.sentToAdAt) {
    return { stage: "Lineup", next: `Next: ${dance.test || adIds.length ? adName(dance, adIds) : "a director"}, approve the lineup.` };
  }
  return {
    stage: "Lineup",
    next: `Next: <@${dance.leaderId}>, when the lineup looks right, press **Talk lineup over with the AD** in the thread below.`,
  };
}

/** Talk lineup over with the AD: the lineup in the thread, tagging the AD. */
export function talkPayload(
  dance: Pick<DanceRecord, "name" | "test">,
  lineup: LineupRecord,
  adIds: string[],
  by: string,
  panelUrl: string,
): MessagePayload {
  return {
    content: [
      `${adName(dance, adIds)}: <@${by}> would like to talk over the **${dance.name}** lineup.`,
      "",
      `👯 **Lineup (${lineup.picked.length}):** ${mention(lineup.picked)}`,
      "",
      "Talk it over here.",
      "- Either of you can change it with **Pick dancers** on the control panel.",
      "- When it's right, the AD or a director presses **Approve lineup** there.",
      // A blank line ends the list, so the link isn't read as part of the last bullet.
      ...(panelUrl ? ["", ...panelLink(panelUrl)] : []),
    ].join("\n"),
    allowed_mentions: pings(dance, adIds),
  };
}

/** After Approve lineup: tags the leaders, with the next button on it. */
export function approvedPayload(
  dance: Pick<DanceRecord, "name" | "test" | "leaderId" | "coLeaderIds" | "supportingLeaderId">,
  lineup: LineupRecord,
  by: string,
  panelUrl: string,
): MessagePayload {
  const leaders = leaderIds(dance);
  return {
    content: [
      `✅ ${mention(leaders)}: your **${dance.name}** lineup (${lineup.picked.length}) was approved by <@${by}>!`,
      "**Next:** press **Create channel & post lineup** on your control panel.",
      ...panelLink(panelUrl),
    ].join("\n"),
    allowed_mentions: pings(dance, leaders),
  };
}

/**
 * The lineup, posted in the new channel. A test dance lists the dancers
 * without pinging them, so nobody outside the test is notified.
 */
export function lineupPostPayload(
  dance: Pick<DanceRecord, "name" | "test" | "leaderId" | "coLeaderIds" | "supportingLeaderId">,
  picked: string[],
): MessagePayload {
  return {
    content: [
      ...(dance.test ? ["🧪 Test dance, so nobody is pinged."] : []),
      `## 🎉 ${dance.name} lineup!`,
      mention(picked),
      "",
      `**Led by:** ${mention(leaderIds(dance))}`,
      "Rehearsal times will be sorted out here.",
    ].join("\n"),
    allowed_mentions: pings(dance, picked),
  };
}

function slug(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * The channel's name: lowercase with dashes. If it's taken, the artist goes in
 * front (#snsd-genie); "-2", "-3"… only as a last resort.
 */
export function channelNameFor(name: string, taken: string[], artist?: string): string {
  const base = slug(name).slice(0, 90) || "dance";
  const used = new Set(taken.map((t) => t.toLowerCase()));
  if (!used.has(base)) return base;
  const art = artist ? slug(artist) : "";
  // A test dance keeps "test-" in front: test-snsd-genie.
  const [pre, rest] = base.startsWith("test-") ? ["test-", base.slice(5)] : ["", base];
  const withArtist = art && !rest.startsWith(`${art}-`) ? `${pre}${art}-${rest}`.slice(0, 90) : "";
  if (withArtist && !used.has(withArtist)) return withArtist;
  const root = withArtist || base;
  for (let n = 2; ; n++) if (!used.has(`${root}-${n}`)) return `${root}-${n}`;
}

/* -------------------------------------------------------------------------- */
/* The morning job                                                             */
/* -------------------------------------------------------------------------- */

/** What the morning job has already done for a dance, so it does each once. */
export interface DanceJobMarks {
  remindedAt?: string;
  /** The earlier reminder, EARLY_REMINDER_DAYS before the deadline (flag dance_early_reminder). */
  earlyRemindedAt?: string;
  deadlineTaggedAt?: string;
  /** Step 3: the 2-day schedule reminder. */
  scheduleReminderAt?: string;
  /** Step 3: YYYY-MM-DD of the last lock nudge, so it's once a day. */
  lockNudgeDay?: string;
  /** When the sign-up post was changed to say the deadline has passed. */
  postClosedAt?: string;
}

export type MorningAction = "early" | "remind" | "closed" | "deadline" | "nudge";

/** The earlier reminder goes out this many days before the deadline (flag dance_early_reminder). */
export const EARLY_REMINDER_DAYS = 3;
/**
 * No earlier reminder for a dance that has been up less than this many days:
 * nobody is tagged about a dance they first saw yesterday, and a dance posted
 * close to its deadline gets only the day-before one.
 */
export const EARLY_REMINDER_MIN_POSTED_DAYS = 2;

/** How many days after the deadline the leaders may still be tagged to pick. */
export const DEADLINE_TAG_DAYS = 3;


/** One day before an ISO date. */
export function dayBefore(iso: string): string {
  return addDays(iso, -1);
}

export function morningActions(
  dance: Pick<DanceRecord, "deadline" | "stage"> & Partial<Pick<DanceRecord, "createdAt" | "postedAt">>,
  lineup: LineupRecord | null,
  marks: DanceJobMarks,
  now: Date,
  /** Step 2's parts (the deadline tag, the AD nudge) only while it's on; the reminder and the post change always. */
  lineupOn = true,
  /** The earlier reminder (flag dance_early_reminder). */
  earlyOn = false,
): MorningAction[] {
  if (dance.stage !== "signups") return [];
  const today = now.toISOString().slice(0, 10);
  const out: MorningAction[] = [];
  // Only in the first days after the deadline, so switching this on doesn't edit long-finished dances' posts.
  if (today > dance.deadline && today <= addDays(dance.deadline, DEADLINE_TAG_DAYS) && !marks.postClosedAt) out.push("closed");
  if (lineup?.channel) return out;
  if (earlyOn && today === addDays(dance.deadline, -EARLY_REMINDER_DAYS) && !marks.earlyRemindedAt && !marks.remindedAt) {
    // Older records have no postedAt: when the draft was made stands in for it.
    const posted = Date.parse(dance.postedAt ?? dance.createdAt ?? "");
    if (!(now.getTime() - posted < EARLY_REMINDER_MIN_POSTED_DAYS * 24 * 3600_000)) out.push("early");
  }
  if (today === dayBefore(dance.deadline) && !marks.remindedAt) out.push("remind");
  if (!lineupOn) return out;
  // Only in the first days after the deadline, so switching step 2 on never
  // tags the leaders of dances whose lineups were picked by hand long ago.
  if (today > dance.deadline && today <= addDays(dance.deadline, DEADLINE_TAG_DAYS) && !marks.deadlineTaggedAt && !lineup?.sentToAdAt) {
    out.push("deadline");
  }
  if (
    lineup?.sentToAdAt &&
    !isApproved(lineup) &&
    lineup.picked.length > 0 &&
    now.getTime() - Date.parse(lineup.sentToAdAt) >= 24 * 3600_000 &&
    !(lineup.nudgedAt && lineup.nudgedAt > lineup.sentToAdAt)
  ) {
    out.push("nudge");
  }
  return out;
}

/** The day-before-deadline reminder, in the sign-up thread; with daysLeft, the earlier one. */
export function reminderPayload(
  dance: Pick<DanceRecord, "name" | "test">,
  todo: { id: string; missing: string[] }[],
  deadlineLabel: string,
  daysLeft = 1,
): MessagePayload | null {
  if (todo.length === 0) return null;
  const ids = todo.map((t) => t.id);
  const when = daysLeft === 1 ? "tomorrow" : `in ${daysLeft} days`;
  return {
    content: [
      `${dance.test ? "🧪 Test dance, so nobody is pinged.\n" : ""}The **${dance.name}** deadline is ${when} (${deadlineLabel}). Still to do:`,
      ...todo.map((t) => `• <@${t.id}>: ${t.missing.join(", ")}`),
      "",
      "Press **Sign up** above to see what's left.",
    ].join("\n"),
    allowed_mentions: pings(dance, ids),
  };
}

/** The deadline passed: tags the leaders in the thread with Pick dancers. */
export function deadlineTagPayload(
  dance: Pick<DanceRecord, "name" | "test" | "leaderId" | "coLeaderIds" | "supportingLeaderId">,
  signedUp: number,
  panelUrl: string,
  /** Stage posts are on (flag dance_stage_posts): this is the Lineup one at the deadline. */
  stageLine = false,
): MessagePayload {
  const leaders = leaderIds(dance);
  return {
    content: [
      // This is the Lineup stage post at the deadline (Alina, Dec 23): the refresh after it posts none.
      ...(stageLine ? ["📍 **Now: 👯 Lineup**"] : []),
      `${mention(leaders)}: the **${dance.name}** sign-up deadline has passed (${signedUp} signed up). Press **Pick dancers** on your control panel, then talk the lineup over with the AD. Sign-ups stay open, so late sign-ups still show up in the list.`,
      ...panelLink(panelUrl),
    ].join("\n"),
    allowed_mentions: pings(dance, leaders),
  };
}

/** A day after Talk with no approval: tags the AD once more. */
export function nudgePayload(dance: Pick<DanceRecord, "name" | "test">, lineup: LineupRecord, adIds: string[], panelUrl: string): MessagePayload {
  return {
    content: [
      `${adName(dance, adIds)}: the **${dance.name}** lineup (${lineup.picked.length}) has been waiting a day for approval. Press **Approve lineup** on the control panel when it's right.`,
      ...panelLink(panelUrl),
    ].join("\n"),
    allowed_mentions: pings(dance, adIds),
  };
}

/** "🎛️ Go to your control panel": every tagging message points back to the pinned panel, where the buttons are. */
export function panelLink(panelUrl: string): string[] {
  return panelUrl ? [`🎛️ [Go to the control panel](${panelUrl})`] : [];
}

/** Add a dancer who didn't sign up: the server-wide person picker, only for whoever pressed. */
export function addPickPayload(customId: string): MessagePayload {
  return {
    content: [
      "**Add a dancer who didn't sign up.** Start typing their name and pick them (up to 5).",
      "-# They're picked for the lineup and signed up, and tagged in the sign-up thread to fill in when2dance and pay the deposit.",
    ].join("\n"),
    components: [{ type: ComponentType.ACTION_ROW, components: [{ type: ComponentType.USER_SELECT, custom_id: customId, placeholder: "Anyone in the server", min_values: 1, max_values: 5 }] }],
    flags: MessageFlags.EPHEMERAL,
    allowed_mentions: { parse: [] },
  };
}

/**
 * In the sign-up thread, for people a leader added who never pressed Sign up:
 * what's left for them, with their Sign up button. A test dance pings nobody.
 */
export function addedToLineupPayload(
  dance: Pick<DanceRecord, "name" | "artist" | "test" | "deposit" | "noWhen2dance">,
  ids: string[],
  by: string,
  signupId: string,
): MessagePayload {
  const asks = [...(dance.noWhen2dance ? [] : ["fill out when2dance"]), ...(dance.deposit ? [`pay the $${dance.deposit} deposit`] : [])];
  return {
    content: [
      `${dance.test ? "🧪 Test dance, so nobody is pinged. " : ""}✨ ${ids.map((id) => `<@${id}>`).join(" ")}: <@${by}> added you to the proposed lineup for **${dance.artist ? `${dance.name} (${dance.artist})` : dance.name}**, so you're signed up.`,
      asks.length ? `Press **Show my sign-up** to ${asks.join(" and ")}.` : "There's nothing else to do.",
      "-# Not dancing in it? Tell the leader.",
    ].join("\n"),
    components: asks.length ? [{ type: ComponentType.ACTION_ROW, components: [{ type: ComponentType.BUTTON, style: ButtonStyle.PRIMARY, label: "Show my sign-up", custom_id: signupId }] }] : [],
    allowed_mentions: pings(dance, ids),
  };
}
