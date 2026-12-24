/**
 * Start a dance as a form (flag `dance_start_form`): the rules, no I/O.
 *
 * A pinned button in #dance-leader-bot opens page 1, the required answers.
 * Submitting it shows the usual preview with Post, Edit details
 * (page 2), Edit and Discard. Directors first choose a Majors dance or a
 * Diamonds set; the form is the same, with the questions that differ swapped.
 * Discord allows five questions a form and can't open a form straight from
 * another, which is why page 2 hangs off the preview.
 */
import { ButtonStyle, ComponentType, InteractionResponseType, TextInputStyle } from "../discord/types";
import { practiceRange, practicesCovered, type DanceRecord } from "./dance";

export type StartKind = "majors" | "diamonds";

export type StartAction =
  | "go" // the pinned Start a dance button
  | "new" // a director's Majors dance / Diamonds set choice (arg: kind)
  | "p1n" // page 1 submitted for a new dance (arg: kind)
  | "edit" // Edit on the preview: page 1 again (arg: draft id)
  | "p1e" // page 1 submitted for a draft (arg: draft id)
  | "more" // Extras: page 2 (arg: draft id)
  | "details" // Edit details: asks Dance basics (page 1) or Extras (page 2) (arg: draft id)
  | "p2" // page 2 submitted (arg: draft id)
  | "dep" // the deposit picked, after page 1 of a Majors dance (arg: "new" or the draft id, then ~ and the step's id)
  | "back" // back to the preview from Edit's deposit step, changing nothing (arg: draft id)
  | "fix"; // Fix it after a refusal: the form again with what they typed

const ACTIONS: readonly StartAction[] = ["go", "new", "p1n", "edit", "p1e", "more", "p2", "dep", "back", "fix", "details"];

/** The pinned post's key (see discord/pinnedPost.ts). */
export const START_PIN_KEY = "dance-start";

export function startCustomId(action: StartAction, arg = "-"): string {
  return `dstart|${action}|${arg}`;
}

export function parseStartCustomId(customId: string): { action: StartAction; arg: string } | null {
  const [prefix, action, arg] = customId.split("|");
  if (prefix !== "dstart" || !arg || !ACTIONS.includes(action as StartAction)) return null;
  return { action: action as StartAction, arg };
}

export const START_PIN_TEXT =
  "Starting a dance? Press Start a dance and fill in the form.";

export function startPinComponents(): unknown[] {
  return [row(button("Start a dance", startCustomId("go"), ButtonStyle.PRIMARY))];
}

/** A director's choice, shown only to them, once Diamonds sets are on. */
export function kindChooserPayload(): { content: string; components: unknown[]; flags: number } {
  return {
    content: "Which are you starting?",
    components: [
      row(
        button("Majors dance", startCustomId("new", "majors"), ButtonStyle.PRIMARY),
        button("Diamonds set", startCustomId("new", "diamonds"), ButtonStyle.SECONDARY),
      ),
    ],
    flags: 64, // EPHEMERAL
  };
}

/* -------------------------------------------------------------------------- */
/* Answers                                                                     */
/* -------------------------------------------------------------------------- */

export const FIELD = {
  name: "name",
  deadline: "deadline",
  dates: "dates",
  deposit: "deposit",
  cast: "cast",
  artist: "artist",
  coLeaders: "coleads",
  support: "support",
  when2dance: "w2d",
  dump: "dump",
  openTo: "opento",
  post: "post",
} as const;

/** Page 1, as typed: nothing is read into dates or numbers yet. */
export interface Page1 {
  name: string;
  /** YYYY-MM-DD, from the dropdown. */
  deadline: string;
  /** "Jan 10 to Feb 22". */
  dates: string;
  /**
   * "0" to "35", from the dropdown. A Majors dance picks it on the step after
   * page 1, once the number of dancers is known, so it's "" until then.
   */
  deposit: string;
  /** Majors only. */
  cast?: string;
  /** Diamonds only, and required: the #perf-opportunities post link. */
  post?: string;
}

/** Page 2, as given. Every answer is optional. */
export interface Page2 {
  artist?: string;
  coLeaderIds: string[];
  supportingLeaderId?: string;
  usesWhen2dance: boolean;
  dump?: string;
  /** Diamonds only. */
  openTo?: "diamonds" | "anyone";
  /** Older drafts only: the post link is on page 1 now. */
  post?: string;
}

/** What the bot keeps for Fix it, after it refused a page. */
export interface FixRecord {
  page: 1 | 2;
  kind: StartKind;
  /** The draft a page-2 answer (or a page-1 edit) belongs to. */
  draftId?: string;
  page1?: Page1;
  page2?: Page2;
}

/**
 * "Jan 10 to Feb 22" into its two ends, as typed. Also takes a dash with
 * spaces round it ("Jan 10 - Feb 22"), an en or em dash, "until" and
 * "through". A bare hyphen isn't a separator, so "2027-01-10" stays whole.
 */
export function splitDates(text: string): { starts: string; ends: string } | null {
  const parts = text
    .trim()
    // "Jan 10-Feb 22" too: a hyphen between a number and a month's letters.
    .split(/\s+(?:to|until|till|through|thru)\s+|\s*[–—]\s*|\s+-\s+|(?<=\d)\s*-\s*(?=[A-Za-z])/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length !== 2) return null;
  return { starts: parts[0]!, ends: parts[1]! };
}

export const DATES_HELP = 'Write the rehearsal dates as first to last, like "Jan 10 to Feb 22".';

/**
 * $0, $5 up to $35. A draft's own amount is kept in the list if it's in between.
 *
 * With a number of paying dancers (Majors), each amount says what it covers
 * under it, as `/dance new`'s deposit suggestions do. A pop-up can't redo the
 * sums while someone types, so a Majors dance picks it on the step after
 * page 1 (depositStepPayload).
 */
export function depositOptions(
  current?: number,
  castSize?: number,
): { label: string; value: string; description?: string; default?: boolean }[] {
  const amounts = [0, 5, 10, 15, 20, 25, 30, 35];
  if (current !== undefined && !amounts.includes(current)) amounts.push(current);
  amounts.sort((a, b) => a - b);
  return amounts.map((n) => ({
    label: n === 0 ? "$0 (free studios only)" : `$${n}`,
    value: String(n),
    ...(castSize && n > 0 ? { description: depositEstimate(n, castSize) } : {}),
    ...(current === n ? { default: true } : {}),
  }));
}

/** "8 dancers: $200 total, about 1 to 3 studio practices". */
export function depositEstimate(deposit: number, castSize: number): string {
  const { low, high } = practicesCovered(deposit, castSize);
  const covers = practiceRange(low, high);
  return `${castSize} dancer${castSize === 1 ? "" : "s"}: $${deposit * castSize} total, ${covers}`;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function label(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return `${DAY_NAMES[d.getUTCDay()]} ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/**
 * The next 25 days, today first, in the group's time zone (`today` is local
 * noon, from localToday). A draft's deadline outside them is put first, so
 * Edit never loses it.
 */
export function deadlineOptions(today: Date, current?: string): { label: string; value: string; default?: boolean }[] {
  const days: string[] = [];
  for (let i = 0; i < 25; i++) {
    const d = new Date(today);
    d.setUTCDate(d.getUTCDate() + i);
    days.push(d.toISOString().slice(0, 10));
  }
  if (current && !days.includes(current)) days.unshift(current), days.pop();
  const todayIso = today.toISOString().slice(0, 10);
  return days.map((iso) => ({
    label: iso === todayIso ? `${label(iso)} (today)` : label(iso),
    value: iso,
    ...(current === iso ? { default: true } : {}),
  }));
}

/* -------------------------------------------------------------------------- */
/* The forms                                                                   */
/* -------------------------------------------------------------------------- */

function text(id: string, labelText: string, opts: { description?: string; placeholder?: string; value?: string; required?: boolean; max?: number }) {
  return {
    type: ComponentType.LABEL,
    label: labelText,
    ...(opts.description ? { description: opts.description } : {}),
    component: {
      type: ComponentType.TEXT_INPUT,
      custom_id: id,
      style: TextInputStyle.SHORT,
      required: opts.required ?? true,
      ...(opts.max ? { max_length: opts.max } : {}),
      ...(opts.placeholder ? { placeholder: opts.placeholder } : {}),
      ...(opts.value ? { value: opts.value } : {}),
    },
  };
}

function select(id: string, labelText: string, options: { label: string; value: string; default?: boolean }[], description?: string) {
  return {
    type: ComponentType.LABEL,
    label: labelText,
    ...(description ? { description } : {}),
    component: { type: ComponentType.STRING_SELECT, custom_id: id, options, required: true, min_values: 1, max_values: 1 },
  };
}

function members(id: string, labelText: string, max: number, current: string[], description?: string) {
  return {
    type: ComponentType.LABEL,
    label: labelText,
    ...(description ? { description } : {}),
    component: {
      type: ComponentType.USER_SELECT,
      custom_id: id,
      required: false,
      min_values: 0,
      max_values: max,
      ...(current.length ? { default_values: current.slice(0, max).map((id) => ({ id, type: "user" })) } : {}),
    },
  };
}

function radio(id: string, labelText: string, options: { label: string; value: string; description?: string; default?: boolean }[]) {
  return {
    type: ComponentType.LABEL,
    label: labelText,
    component: { type: ComponentType.RADIO_GROUP, custom_id: id, options, required: true },
  };
}

/** Page 1: only what every dance needs. */
export function page1Modal(kind: StartKind, customId: string, today: Date, prefill?: Partial<Page1>, title?: string): unknown {
  const diamonds = kind === "diamonds";
  const deposit = prefill?.deposit !== undefined && prefill.deposit !== "" ? Number(prefill.deposit) : undefined;
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: customId,
      title: title ?? (diamonds ? "Start a Diamonds set" : "Start a dance"),
      components: [
        text(FIELD.name, diamonds ? "Set name" : "Dance name", { placeholder: diamonds ? "INFINITE" : "Genie", value: prefill?.name, max: 60 }),
        select(FIELD.deadline, "Sign-up deadline", deadlineOptions(today, prefill?.deadline || undefined)),
        text(FIELD.dates, "Rehearsal dates, first to last", {
          description: "A rough range is fine. Dancers will mark when they're free across these dates.",
          placeholder: "Jan 10 to Feb 22",
          value: prefill?.dates,
          max: 60,
        }),
        // A Majors dance picks its deposit on the next step, where each amount
        // can say what it covers for this number of dancers.
        ...(diamonds
          ? [
              select(FIELD.deposit, "Deposit per dancer", depositOptions(Number.isInteger(deposit) ? deposit : undefined), "Studio costs are split evenly across everyone in the set."),
              text(FIELD.post, "#perf-opportunities post", {
                description: "A link to the post the sign-ups go in.",
                placeholder: "https://discord.com/channels/...",
                value: prefill?.post,
                max: 200,
              }),
            ]
          : [
              text(FIELD.cast, "Dancers who split studio costs", {
                description: "Backups and helpers usually don't pay. You pick the deposit next.",
                placeholder: "8",
                value: prefill?.cast,
                max: 2,
              }),
            ]),
      ],
    },
  };
}

/** Page 2: the optional answers. */
export function page2Modal(
  kind: StartKind,
  draftId: string,
  prefill: Page2,
  /** A posted dance's Edit dance > Extras: its own form id, and no co-leaders or supporting leader. */
  posted?: { customId: string },
): unknown {
  const diamonds = kind === "diamonds";
  const w2d = radio(FIELD.when2dance, "Are dancers filling in when2dance?", [
    { label: "Yes", value: "yes", ...(prefill.usesWhen2dance ? { default: true } : {}) },
    { label: "No", value: "no", ...(!prefill.usesWhen2dance ? { default: true } : {}) },
  ]);
  const coLeaders = members(FIELD.coLeaders, "Co-leaders", 2, prefill.coLeaderIds, diamonds ? "Another director, or the Diamonds coach." : undefined);
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: posted?.customId ?? startCustomId("p2", draftId),
      title: posted ? "Edit dance: extras" : "Optional details",
      components: posted
        ? [
            text(FIELD.artist, "Artist", { description: "Shown beside the dance's name.", placeholder: "SNSD", value: prefill.artist, required: false, max: 40 }),
            w2d,
            text(FIELD.dump, "Dance dump post", {
              description: "Optional. Your dance dump post's link: the panel lists who reacted but hasn't signed up.",
              value: prefill.dump,
              required: false,
              max: 200,
            }),
          ]
        : diamonds
        ? [
            radio(FIELD.openTo, "Who can sign up?", [
              { label: "Diamonds only", value: "diamonds", ...(prefill.openTo !== "anyone" ? { default: true } : {}) },
              { label: "Anyone in the dance server", value: "anyone", ...(prefill.openTo === "anyone" ? { default: true } : {}) },
            ]),
            coLeaders,
            w2d,
          ]
        : [
            text(FIELD.artist, "Artist", { description: "Shown beside the dance's name.", placeholder: "SNSD", value: prefill.artist, required: false, max: 40 }),
            coLeaders,
            members(
              FIELD.support,
              "Supporting leader",
              1,
              prefill.supportingLeaderId ? [prefill.supportingLeaderId] : [],
              "Trial leaders need one before they can post.",
            ),
            w2d,
            text(FIELD.dump, "Dance dump post", {
              description: "Optional. Your dance dump post's link, if you made one: everyone who reacted gets tagged.",
              value: prefill.dump,
              required: false,
              max: 200,
            }),
          ],
    },
  };
}

/** A draft's page 1, back as the form shows it, for Edit. */
export function page1From(dance: DanceRecord, guildId?: string): Page1 {
  // With the year, so reading it back never moves a date into another year.
  const short = (iso: string) => {
    const d = new Date(`${iso}T12:00:00Z`);
    return `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()} ${d.getUTCFullYear()}`;
  };
  return {
    name: dance.name.replace(/^test-/i, ""),
    deadline: dance.deadline,
    dates: `${short(dance.startsOn)} to ${short(dance.endsOn)}`,
    deposit: String(dance.deposit),
    ...(dance.castSize !== undefined ? { cast: String(dance.castSize) } : {}),
    ...(dance.diamonds?.postChannelId && guildId ? { post: `https://discord.com/channels/${guildId}/${dance.diamonds.postChannelId}` } : {}),
  };
}

/** A draft's page 2, back as the form shows it. */
export function page2From(dance: DanceRecord, guildId: string): Page2 {
  return {
    ...(dance.artist ? { artist: dance.artist } : {}),
    coLeaderIds: dance.coLeaderIds,
    ...(dance.supportingLeaderId ? { supportingLeaderId: dance.supportingLeaderId } : {}),
    usesWhen2dance: !dance.noWhen2dance,
    ...(dance.dumpUrl ? { dump: dance.dumpUrl } : {}),
    ...(dance.diamonds ? { openTo: dance.diamonds.openTo } : {}),
    ...(dance.diamonds?.postChannelId ? { post: `https://discord.com/channels/${guildId}/${dance.diamonds.postChannelId}` } : {}),
  };
}

export function kindOf(dance: Pick<DanceRecord, "diamonds">): StartKind {
  return dance.diamonds ? "diamonds" : "majors";
}

/** Whether Post can be offered yet: a trial leader needs a supporting leader first. */
export function postBlocker(dance: Pick<DanceRecord, "trial" | "supportingLeaderId">): string | null {
  return dance.trial && !dance.supportingLeaderId
    ? "Trial leaders need a supporting leader. Press **Edit details**, then **Extras**, and pick one."
    : null;
}

/**
 * The step after page 1 of a Majors dance: the deposit, as a dropdown in the
 * message, each amount with what it covers for their number of dancers. The
 * dance isn't saved until one is picked.
 */
export function depositStepPayload(arg: string, castSize: number, current?: number, backId?: string): { content: string; components: unknown[]; flags: number } {
  return {
    content:
      `**Last step: the deposit per dancer.**\n` +
      `Under each amount is what it covers for your ${castSize} dancer${castSize === 1 ? "" : "s"}.\n` +
      "Nothing is posted yet: you'll see a preview next.",
    components: [
      row({
        type: ComponentType.STRING_SELECT,
        custom_id: startCustomId("dep", arg),
        placeholder: "Pick the deposit",
        min_values: 1,
        max_values: 1,
        options: depositOptions(current, castSize),
      }),
      ...(backId ? [row(button("Back to the preview", backId))] : []),
    ],
    flags: 64, // EPHEMERAL
  };
}

/** Edit details: which of the two pages to change. Back returns to the preview unchanged. */
export function detailsChooserPayload(diamonds: boolean, draftId: string): { content: string; components: unknown[] } {
  return {
    content: [
      "**What would you like to change?**",
      diamonds
        ? "**Dance basics:** the set's name, sign-up deadline, dates, deposit and #perf-opportunities post."
        : "**Dance basics:** the dance's name, sign-up deadline, dates, number of paying dancers and deposit.",
      diamonds
        ? "**Extras:** who can sign up, co-leaders and when2dance."
        : "**Extras:** when2dance, co-leaders, supporting leader, dance dump post and artist.",
    ].join("\n"),
    components: [
      row(
        button("Dance basics", startCustomId("edit", draftId), ButtonStyle.PRIMARY),
        button("Extras", startCustomId("more", draftId), ButtonStyle.PRIMARY),
        button("Back to the preview", startCustomId("back", draftId)),
      ),
    ],
  };
}

/** A refusal, in plain words, with a Fix it button that reopens the form as they left it. */
export function refusalPayload(reason: string): { content: string; components: unknown[]; flags: number } {
  return {
    content: `${reason}\n\nPress **Fix it** to change your answers. Everything you typed is still there.`,
    components: [row(button("Fix it", startCustomId("fix"), ButtonStyle.PRIMARY))],
    flags: 64, // EPHEMERAL
  };
}

function button(labelText: string, customId: string, style: number = ButtonStyle.SECONDARY) {
  return { type: ComponentType.BUTTON, style, label: labelText, custom_id: customId };
}

function row(...components: unknown[]) {
  return { type: ComponentType.ACTION_ROW, components };
}
