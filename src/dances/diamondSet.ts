/**
 * Diamonds sets on the dance tools. Pure.
 *
 * The spec is the "Diamonds spec" tab of the Majors doc. A Diamonds set (an
 * INFINITE set, say) runs on the same card, leader thread and pinned panel as
 * a Majors dance, but the bot does only four jobs: sign-ups (deposit and
 * when2dance), booked studio costs, roles, and activity credit.
 *
 *   /dance diamonds            directors only. Sign-ups go in an existing
 *                              #perf-opportunities post (or a new one).
 *                              Open to Diamonds only, or anyone.
 *   Final dancers              starts with everyone who signed up, ticked.
 *   Create dance role          the set role (the same "lock" as Majors, with
 *                              no channel): everyone ticked gets it.
 *   Add a song                 a role like "INFINITE · Bad" for some of the
 *                              set's dancers, only for pinging. Never money.
 *   Final check → I confirm    then Finish dance deletes every role and
 *     → Finish dance           settles the money, as for Majors.
 *
 * No channel, no AD, no lineup approval, no category moves, no reminders.
 * This file imports only types from dance.ts and helpers from lock.ts, so
 * dance.ts can use it.
 */
import { ButtonStyle, ComponentType, MessageFlags, type MessagePayload } from "../discord/types";
import type { BookingSnapshot, PanelCost } from "./bookings";
import type { DanceRecord } from "./dance";
import { castLinesFor, FINAL_MAX, LEADER_RESOURCES_CHANNEL as LEADER_RESOURCES, sheetButton, type CastRecord, type LockAction } from "./lock";

/** What /dance new saved about a Diamonds set. */
export interface SetSetup {
  /** Who may sign up: Diamonds only (the default), or anyone in the dance server. */
  openTo: "diamonds" | "anyone";
  /** The #perf-opportunities post (or any channel) the sign-up goes in, when the director gave one. */
  postChannelId?: string;
}

/** One song in a set: its own role, for pinging some of the set's dancers. */
export interface SongRecord {
  id: string;
  name: string;
  /** Saved the moment it exists, so a retry reuses it. */
  roleId?: string;
  /** Who has the song's role: always final dancers. */
  members: string[];
  by: string;
  at: string;
}

/** What the set's card and panel are drawn with. */
export interface SetView {
  /** The cast as stored, or null before anything was saved. Sign-ups are laid on when drawing. */
  cast: CastRecord | null;
  songs: SongRecord[];
  bookingUrl: string | null;
  /** The booking sheet as last read (step 4), or null while that's off. */
  bookings?: BookingSnapshot | null;
}

export type SetAction =
  | "fcheck" // Final check: opens the confirm step on the panel
  | "songadd" // Add a song: opens the name form
  | "songnew" // that form
  | "songedit" // Edit a song: which one?
  | "songpick" // that dropdown: opens the song's dancers
  | "songsel" // a song's dancers dropdown (user slot = the song's id)
  | "songdel"; // Remove this song (user slot = the song's id)

export const SET_ACTIONS: readonly SetAction[] = ["fcheck", "songadd", "songnew", "songedit", "songpick", "songsel", "songdel"];

export const SET_STAGES = ["Sign-ups", "Roles", "Final check", "Done"] as const;
export type SetStage = (typeof SET_STAGES)[number];
export const SET_STAGE_EMOJI: Record<SetStage, string> = { "Sign-ups": "📝", Roles: "🎭", "Final check": "✅", Done: "🎬" };

/** The forum the sign-up goes in when the director gives no post. */
export const PERF_FORUM = "perf-opportunities";

/** Discord: a role name is at most 100 characters. */
const ROLE_NAME_MAX = 100;
export const SONG_NAME_MAX = 40;
/** Discord: 5 rows a message, and the panel's rows are spoken for, but a set rarely has many songs. */
export const SONGS_MAX = 25;
export const SONG_INPUT_ID = "song";

/** Two dropdowns of 25: a set open to anyone can pass 25 sign-ups. Past 50, Add a dancer still works. */
export const SET_MENUS = 2;
export const SET_LIST_MAX = FINAL_MAX * SET_MENUS;

/** The ids split into dropdown pages of 25, at most two. */
export function pages(ids: string[]): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length && out.length < SET_MENUS; i += FINAL_MAX) out.push(ids.slice(i, i + FINAL_MAX));
  return out.length ? out : [[]];
}

/** The Final dancers dropdowns: one per 25 people. */
function finalMenus(cast: CastRecord, customId: (page: number) => string, placeholder: string): unknown[] {
  const all = pages(cast.pool);
  return all.map((page, i) =>
    ({
      type: ComponentType.ACTION_ROW,
      components: [
        {
          type: ComponentType.STRING_SELECT,
          custom_id: customId(i),
          placeholder: all.length > 1 ? `${placeholder} (${i * FINAL_MAX + 1} to ${i * FINAL_MAX + page.length})`.slice(0, 150) : placeholder,
          min_values: 0,
          max_values: Math.max(1, page.length),
          options: (page.length ? page : ["none"]).map((id) => ({
            label: (cast.names[id] ?? id).slice(0, 100),
            value: id,
            ...(cast.final.includes(id) ? { default: true } : {}),
          })),
          ...(page.length ? {} : { disabled: true }),
        },
      ],
    }),
  );
}

const mention = (ids: string[]) => ids.map((id) => `<@${id}>`).join(", ");
const row = (...components: unknown[]) => ({ type: ComponentType.ACTION_ROW, components });
const btn = (label: string, custom_id: string, style: number, disabled = false) => ({
  type: ComponentType.BUTTON,
  style,
  label,
  custom_id,
  ...(disabled ? { disabled: true } : {}),
});

/* -------------------------------------------------------------------------- */
/* Links and names                                                             */
/* -------------------------------------------------------------------------- */

/**
 * A link to a forum post, a thread or a channel, with or without a message
 * on the end: https://discord.com/channels/<guild>/<channel>[/<message>].
 */
export function parseChannelLink(url: string): { guildId: string; channelId: string } | null {
  const m = url.trim().match(/^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d{5,25})\/(\d{5,25})(?:\/\d{5,25})?\/?$/);
  return m ? { guildId: m[1]!, channelId: m[2]! } : null;
}

/** "INFINITE · Bad", cut to Discord's limit. */
export function songRoleName(setName: string, song: string): string {
  return `${setName} · ${song}`.slice(0, ROLE_NAME_MAX);
}

/** A new song's name: tidied, not empty, not too long, and not one the set already has. */
export function checkSongName(raw: string, songs: SongRecord[]): { ok: true; name: string } | { ok: false; reason: string } {
  const name = raw.replace(/\s+/g, " ").trim();
  if (!name) return { ok: false, reason: "The song needs a name." };
  if (name.length > SONG_NAME_MAX) return { ok: false, reason: `Keep the song's name under ${SONG_NAME_MAX} characters.` };
  if (songs.some((s) => s.name.toLowerCase() === name.toLowerCase())) return { ok: false, reason: `This set already has a song called **${name}**. Use Edit a song to change who's in it.` };
  if (songs.length >= SONGS_MAX) return { ok: false, reason: `A set can have up to ${SONGS_MAX} songs.` };
  return { ok: true, name };
}

/* -------------------------------------------------------------------------- */
/* The cast                                                                    */
/* -------------------------------------------------------------------------- */

/** A set's cast before anything is saved: nobody yet, sign-ups are laid on. */
export function startCast(danceId: string, now: Date): CastRecord {
  return { danceId, pool: [], final: [], names: {}, pays: {}, set: true, updatedAt: now.toISOString() };
}

/**
 * Lays on everyone who signed up and isn't in the cast yet. Before the role
 * is made they come in ticked (everyone who signs up is in until a director
 * unticks them); after, they come in unticked, so nobody gets the role
 * without a director ticking them. Returns the same object when nothing changed.
 */
export function mergeSignups(cast: CastRecord, signups: { userId: string; name: string }[], now: Date): CastRecord {
  const fresh = signups.filter((s) => !cast.pool.includes(s.userId));
  if (fresh.length === 0) return cast;
  const names = { ...cast.names };
  for (const s of fresh) names[s.userId] = names[s.userId] ?? s.name;
  const ids = fresh.map((s) => s.userId);
  const closed = !!cast.locked || !!cast.cancelled || !!cast.finished;
  return {
    ...cast,
    pool: [...cast.pool, ...ids],
    final: closed ? cast.final : [...cast.final, ...ids],
    names,
    updatedAt: now.toISOString(),
  };
}

/** Signed up after the role was made and not ticked yet. */
function lateSignups(cast: CastRecord, signedUp: string[]): string[] {
  return cast.locked ? signedUp.filter((id) => !cast.final.includes(id)) : [];
}

/* -------------------------------------------------------------------------- */
/* The card                                                                    */
/* -------------------------------------------------------------------------- */

/** "~~📝 Sign-ups~~ → **👉 🎭 Roles** → ✅ Final check → 🎬 Done". */
export function setProgressLine(current: SetStage): string {
  const at = SET_STAGES.indexOf(current);
  return SET_STAGES.map((s, i) => {
    const label = `${SET_STAGE_EMOJI[s]} ${s}`;
    if (i < at) return `~~${label}~~`;
    if (i === at) return `**👉 ${label}**`;
    return label;
  }).join("  →  ");
}

export function setStage(dance: Pick<DanceRecord, "leaderId" | "name">, cast: CastRecord | null, signedUp: number, bookingUrl: string | null): { stage: SetStage; next: string } {
  const sheet = bookingUrl ? `[booking sheet](${bookingUrl})` : "booking sheet";
  if (cast?.cancelled) return { stage: "Done", next: `Cancelled by <@${cast.cancelled.by}>.` };
  if (cast?.finished) return { stage: "Done", next: `Finished by <@${cast.finished.by}>. Great work! 🎉` };
  if (cast?.locked && cast.finalCheck) {
    return cast.confirmed
      ? { stage: "Final check", next: `Confirmed by <@${cast.confirmed.by}>. Next: <@${dance.leaderId}>, press **Finish dance** in the thread below.` }
      : { stage: "Final check", next: `Next: <@${dance.leaderId}>, check the final dancers and booked studios in the thread below, then press **I confirm**.` };
  }
  if (cast?.locked) {
    return {
      stage: "Roles",
      next: `Next: log every booked studio in the ${sheet} with Dance = ${dance.name}. Add songs if you need them. When the set is done, press **Final check** in the thread below.`,
    };
  }
  return {
    stage: "Sign-ups",
    next: `Next: <@${dance.leaderId}>, once the dancers are set, untick anyone who isn't dancing and press **Create dance role** in the thread below (${signedUp} signed up so far).`,
  };
}

export function setCardPayload(
  dance: Pick<DanceRecord, "leaderId" | "coLeaderIds" | "name" | "test" | "threadId">,
  heading: string,
  signedUp: number,
  view: SetView | undefined,
): MessagePayload {
  const { stage, next } = setStage(dance, view?.cast ?? null, signedUp, view?.bookingUrl ?? null);
  return {
    content: [
      `**${heading}** · 💎 Diamonds set · Led by ${mention([dance.leaderId, ...dance.coLeaderIds])}${dance.test ? " · 🧪 test dance" : ""}`,
      "",
      setProgressLine(stage),
      "",
      next,
      ...(dance.threadId ? ["", `Leader thread: <#${dance.threadId}>`] : []),
    ].join("\n"),
    allowed_mentions: { parse: [] },
  };
}

/* -------------------------------------------------------------------------- */
/* The panel                                                                   */
/* -------------------------------------------------------------------------- */

function setIntro(dance: Pick<DanceRecord, "name">, bookingUrl: string | null, short: boolean): string[] {
  const sheet = bookingUrl ? `[booking sheet](${bookingUrl})` : "booking sheet";
  const head = `# 🎛️ ${dance.name}: control panel`;
  if (short) return [head, `-# Come back to this pinned message for every next step. Log booked studios in the ${sheet} with Dance = ${dance.name}.`, ""];
  return [
    head,
    "**This pinned message is your control panel.** Come back here to do every next step in the bot.",
    "",
    "**Why log it here?** 1️⃣ Everyone with the set role stays active in RISK. 2️⃣ Deposits, payments and studio costs stay clear.",
    `🏠 **Booking a studio:** 1️⃣ how-to in <#${LEADER_RESOURCES}> 2️⃣ log it in the ${sheet} with Dance = ${dance.name}, rehearsals for just one song too. The cost is split evenly across the whole set.`,
    "",
  ];
}

export interface SetPanelWords {
  /** "Fri Jan 9", and whether it's passed. */
  deadline: string;
  deadlinePassed: boolean;
  /** "Jan 10 to Mar 14". */
  timeline: string;
  /** Mentions of who's done, in sign-up order. */
  ready: string[];
  /** "• @x: deposit" lines for who still has something to do. */
  todo: string[];
  /** Everyone signed up, by id. */
  signedUp: string[];
}

/** The money line (step 4), or nothing for a $0 set with nothing booked. */
function costLines(cost: PanelCost | undefined, free: boolean): { line: string[]; warning: string[] } {
  return { line: cost && !free ? [cost.line] : [], warning: cost?.warning ? [cost.warning] : [] };
}

function songLines(songs: SongRecord[], compact: boolean): string[] {
  if (songs.length === 0) return [];
  if (compact) return [`🎵 **Songs (${songs.length})**: ${songs.map((s) => `${s.name} (${s.members.length})`).join(", ")}`];
  return ["🎵 **Songs**", ...songs.map((s) => `• **${s.name}** (${s.members.length})${s.roleId ? ` <@&${s.roleId}>` : ""}: ${s.members.length ? mention(s.members) : "nobody yet"}`)];
}

/**
 * The pinned panel of a Diamonds set. `cast` is the stored cast with the
 * sign-ups already laid on (mergeSignups). `customId` builds each control's id.
 */
export function setPanelPayload(
  dance: Pick<DanceRecord, "name" | "deposit" | "noWhen2dance" | "diamonds">,
  cast: CastRecord,
  songs: SongRecord[],
  words: SetPanelWords,
  bookingUrl: string | null,
  customId: (a: LockAction | SetAction, extra?: string) => string,
  cost: PanelCost | undefined,
  free: boolean,
  bookingsRead: { cost: number; count: number } | null,
  /** Edit dance (flag dance_deposit_edit): shown until the role is made. */
  editId?: string,
): MessagePayload {
  const { line: costLine, warning } = costLines(cost, free);
  const openTo = dance.diamonds?.openTo === "anyone" ? "open to anyone in the server" : "Diamonds only";
  const changeList = [
    "• **Final dancers**: untick anyone who isn't dancing. It saves right away.",
    "• **Add a dancer not on the list**: for someone who never signed up.",
    ...(free ? [] : ["• **Manually adjust payment**: for someone who pays less, or nothing. Everyone else splits the rest evenly."]),
  ];
  const changeRow = row(
    btn("Add a dancer not on the list", customId("add"), ButtonStyle.SECONDARY),
    ...(free ? [] : [btn("Manually adjust payment", customId("adjust"), ButtonStyle.SECONDARY)]),
  );
  // Once the role exists: a set that falls through can still be called off.
  const cancelLine = "• **Cancel dance**: if the set falls through. The roles are deleted; studios already booked are shared by the final dancers and the rest of the deposits goes back.";
  const cancelRow = row(btn("Cancel dance", customId("cancel"), ButtonStyle.DANGER));
  const menu = (placeholder: string) => finalMenus(cast, (i) => customId("final", i ? `p${i + 1}` : undefined), placeholder);

  let body: (compact: boolean) => string[];
  let components: unknown[];

  if (cast.cancelled) {
    body = (c) => [`## ❌ Cancelled by <@${cast.cancelled!.by}>`, "", ...castLinesFor(cast, c)];
    components = [];
  } else if (cast.finished) {
    body = (c) => [`## 🎬 Finished by <@${cast.finished!.by}>`, ...costLine, "The set and song roles are deleted.", "", ...castLinesFor(cast, c), ...songLines(songs, true)];
    components = [];
  } else if (cast.locked && cast.finalCheck) {
    const confirmed = cast.confirmed;
    const sheet = bookingUrl ? `[booking sheet](${bookingUrl})` : "booking sheet";
    const studios = bookingsRead ? `${bookingsRead.count} booked studio${bookingsRead.count === 1 ? "" : "s"} in the ${sheet}` : `the ${sheet}`;
    body = (c) => [
      "## ✅ Final check",
      ...costLine,
      ...warning,
      "",
      ...castLinesFor(cast, c),
      "",
      "👉 **What to do now**",
      ...(confirmed
        ? [`• Confirmed by <@${confirmed.by}>.`, "• Press **Finish dance** when you're ready. It deletes the set and song roles and works out the money."]
        : [
            "• Check **Final dancers** below: untick anyone who didn't dance, and add anyone missing.",
            `• Check ${studios}: every studio for ${dance.name} should be there with Dance = ${dance.name}.`,
            `• Then press **I confirm the dancers and booked studios are accurate**.${free ? "" : " Refunds and credits are worked out from exactly this."}`,
          ]),
      "",
      "🛠️ **Only if the dancers need to change** (the roles follow right away):",
      ...changeList,
      ...(confirmed ? ["-# Changing Final dancers after confirming means confirming again."] : []),
      cancelLine,
    ];
    components = [
      row(
        ...(confirmed ? [] : [btn("I confirm the dancers and booked studios are accurate", customId("confirm"), ButtonStyle.SUCCESS)]),
        btn("Finish dance", customId("finish"), ButtonStyle.PRIMARY, !confirmed),
        ...sheetButton(bookingUrl),
      ),
      ...menu("Final dancers: untick anyone who didn't dance"),
      changeRow,
      cancelRow,
    ];
  } else if (cast.locked) {
    const late = lateSignups(cast, words.signedUp);
    body = (c) => [
      `## 🎭 Roles · ${cast.roleId ? `<@&${cast.roleId}>` : dance.name} made by <@${cast.locked!.by}>`,
      ...costLine,
      ...warning,
      "",
      ...castLinesFor(cast, c),
      ...(late.length ? [`🆕 **Signed up since the role was made (${late.length})**: ${c ? "" : `${mention(late)}. `}Tick them in Final dancers to give them the role.`] : []),
      "",
      ...songLines(songs, c),
      ...(songs.length ? [""] : []),
      "👉 **What to do now**",
      `• Log every booked studio in the ${bookingUrl ? `[booking sheet](${bookingUrl})` : "booking sheet"} with Dance = ${dance.name}.`,
      `• **Songs** (only if you need them): **Add a song** makes a role like ${dance.name} · Bad for the dancers you tick, just for pinging. Dancers can be in more than one song.`,
      "• When the set is done, press **Final check**.",
      "",
      "🛠️ **Only if the dancers change** (the roles follow right away):",
      ...changeList,
      cancelLine,
    ];
    components = [
      row(
        btn("Final check", customId("fcheck"), ButtonStyle.PRIMARY),
        btn("Add a song", customId("songadd"), ButtonStyle.SECONDARY, songs.length >= SONGS_MAX),
        ...(songs.length ? [btn("Edit a song", customId("songedit"), ButtonStyle.SECONDARY)] : []),
        ...sheetButton(bookingUrl),
      ),
      ...menu("Final dancers: untick anyone who isn't dancing"),
      changeRow,
      cancelRow,
    ];
  } else {
    body = (c) => [
      `## 📝 Sign-ups · deadline ${words.deadline}${words.deadlinePassed ? " (passed)" : ""} · ${dance.deposit ? `$${dance.deposit} deposit` : "no deposit"}${dance.noWhen2dance ? " · no when2dance" : ""} · ${openTo}`,
      `Projected dance timeline: ${words.timeline}`,
      ...costLine,
      ...warning,
      "",
      `✅ **Done (${words.ready.length})**`,
      words.ready.length ? (c ? `${words.ready.length} people` : words.ready.join(", ")) : "Nobody yet.",
      "",
      `⏳ **Signed up, still to do (${words.todo.length})**`,
      ...(words.todo.length ? (c ? [`${words.todo.length} people: press Sign up in the post to see what's left.`] : words.todo) : ["Nobody."]),
      "",
      "👉 **What to do now**",
      "• Everyone who signs up starts ticked in **Final dancers** below. Untick anyone who isn't dancing.",
      `• Then press **Create dance role**: everyone ticked gets the ${dance.name} role.`,
      "",
      "🛠️ **Only if needed:**",
      "• **Add a dancer not on the list**: for someone who never signed up.",
      ...(free ? [] : ["• **Manually adjust payment**: for someone who pays less, or nothing."]),
      ...(editId ? ["• **Edit dance**: the set's name, dates, deposit, who can sign up, co-leaders or when2dance."] : []),
      "• **Cancel dance**: if the set isn't happening.",
      ...(cast.pool.length > SET_LIST_MAX ? [`-# Only the first ${SET_LIST_MAX} fit in the Final dancers lists.`] : []),
    ];
    components = [
      row(
        btn("Create dance role", customId("lock"), ButtonStyle.SUCCESS, cast.final.length === 0),
        ...(editId ? [{ type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, label: "Edit dance", custom_id: editId }] : []),
        ...sheetButton(bookingUrl),
      ),
      ...menu("Final dancers: untick anyone who isn't dancing"),
      changeRow,
      row(btn("Cancel dance", customId("cancel"), ButtonStyle.DANGER)),
    ];
  }

  return { content: fit(dance, bookingUrl, body), components, allowed_mentions: { parse: [] } };
}

/** Discord's limit, with room to spare: full intro, then short intro, then counts instead of names, then cut. */
const PANEL_LIMIT = 1950;

function fit(dance: Pick<DanceRecord, "name">, bookingUrl: string | null, body: (compact: boolean) => string[]): string {
  const tries = [
    [...setIntro(dance, bookingUrl, false), ...body(false)],
    [...setIntro(dance, bookingUrl, true), ...body(false)],
    [...setIntro(dance, bookingUrl, true), ...body(true)],
  ].map((l) => l.join("\n"));
  const ok = tries.find((t) => t.length <= PANEL_LIMIT);
  if (ok) return ok;
  const lines = tries.at(-1)!.split("\n");
  while (lines.length > 1 && lines.join("\n").length > PANEL_LIMIT - 2) lines.pop();
  return `${lines.join("\n")}\n…`;
}

/* -------------------------------------------------------------------------- */
/* Songs                                                                       */
/* -------------------------------------------------------------------------- */

/** Add a song: the name form. */
export function songModal(dance: Pick<DanceRecord, "name">, customId: string): unknown {
  return {
    type: 9, // MODAL
    data: {
      custom_id: customId,
      title: `Add a song to ${dance.name}`.slice(0, 45),
      components: [
        row({
          type: ComponentType.TEXT_INPUT,
          custom_id: SONG_INPUT_ID,
          style: 1,
          label: "The song, e.g. Bad",
          required: true,
          max_length: SONG_NAME_MAX,
        }),
      ],
    },
  };
}

/** Edit a song: which one. Only for the person who pressed. */
export function songChooserPayload(songs: SongRecord[], customId: string): MessagePayload {
  if (songs.length === 0) return { content: "This set has no songs yet. Press **Add a song** first.", flags: MessageFlags.EPHEMERAL, allowed_mentions: { parse: [] } };
  return {
    content: "Which song?",
    components: [
      row({
        type: ComponentType.STRING_SELECT,
        custom_id: customId,
        placeholder: "Pick a song",
        min_values: 1,
        max_values: 1,
        options: songs.slice(0, 25).map((s) => ({ label: s.name.slice(0, 100), value: s.id, description: `${s.members.length} dancer${s.members.length === 1 ? "" : "s"}` })),
      }),
    ],
    flags: MessageFlags.EPHEMERAL,
    allowed_mentions: { parse: [] },
  };
}

/**
 * Who's in one song: the set's final dancers, ticked if they have the song's
 * role, and Remove this song. Only for the person who pressed.
 */
export function songPickerPayload(
  dance: Pick<DanceRecord, "name">,
  cast: CastRecord,
  song: SongRecord,
  ids: { select: string; remove: string },
): MessagePayload {
  const final = cast.final.slice(0, SET_LIST_MAX);
  const role = song.roleId ? `<@&${song.roleId}>` : `**${songRoleName(dance.name, song.name)}**`;
  return {
    content: [
      `🎵 **${song.name}** · ${song.members.length} dancer${song.members.length === 1 ? "" : "s"} · ${role}`,
      final.length
        ? `Tick everyone in ${song.name}: they get the ${role} role, just for pinging. They keep the ${dance.name} role too. It saves as you go.`
        : "There are no final dancers to pick from yet.",
      ...(cast.final.length > SET_LIST_MAX ? [`-# Only the first ${SET_LIST_MAX} final dancers fit here.`] : []),
    ].join("\n"),
    components: [
      ...(final.length
        ? pages(final).map((page, i) =>
            row({
              type: ComponentType.STRING_SELECT,
              // A second page carries "~2" after the song's id.
              custom_id: i ? `${ids.select}~${i + 1}` : ids.select,
              placeholder: `Who's in ${song.name}${final.length > FINAL_MAX ? ` (${i * FINAL_MAX + 1} to ${i * FINAL_MAX + page.length})` : ""}`.slice(0, 150),
              min_values: 0,
              max_values: page.length,
              options: page.map((id) => ({ label: (cast.names[id] ?? id).slice(0, 100), value: id, ...(song.members.includes(id) ? { default: true } : {}) })),
            }),
          )
        : []),
      row(btn("Remove this song", ids.remove, ButtonStyle.DANGER)),
    ],
    flags: MessageFlags.EPHEMERAL,
    allowed_mentions: { parse: [] },
  };
}

/**
 * One song dropdown's ticks: who was on it is replaced by what's ticked;
 * anyone who wasn't on it (past the first 25) stays as they were. Only final
 * dancers can be in a song.
 */
export function setSongMembers(song: SongRecord, cast: CastRecord, shown: string[], ticked: string[]): string[] {
  const keep = song.members.filter((id) => !shown.includes(id) && cast.final.includes(id));
  const added = shown.filter((id) => ticked.includes(id) && cast.final.includes(id));
  return [...new Set([...keep, ...added])];
}
