/**
 * Start a dance as a form (flag `dance_start_form`): the presses and the
 * pinned post. The rules and the forms themselves are in startForm.ts; the
 * draft, the preview and Post are the same ones `/dance new` uses, so
 * everything after Post is unchanged.
 *
 * Who may do what (the same as `/dance new` and `/dance diamonds`):
 *   Start a dance                 directors, Dance Leaders, Trial Leaders
 *   Diamonds set                  directors, while Diamonds sets are on
 *   Edit details (Dance basics / Extras)   the leader who started it, or a director
 */
import { getDirectorIds, isDirector } from "../config/directors";
import { isEnabled } from "../config/flags";
import { getTimeZone } from "../config/settings";
import { ensurePinned, isTrackedPin, removePinned, type PinnedSpec } from "../discord/pinnedPost";
import { deleteMessage } from "../discord/rest";
import { ephemeral, formField, json } from "../discord/respond";
import { InteractionResponseType, MessageFlags, type Interaction } from "../discord/types";
import type { Env } from "../env";
import { getDiamondsRoleId } from "../diamonds/config";
import { localToday } from "./bookings";
import { checkNewDance, previewPayload, type DanceRecord, type NewDanceInput } from "./dance";
import { checkSignupPost, getDance, getDanceSettings, saveDraft, updateDraft } from "./danceFlow";
import {
  DATES_HELP,
  FIELD,
  kindChooserPayload,
  kindOf,
  page1From,
  depositStepPayload,
  detailsChooserPayload,
  page1Modal,
  page2From,
  page2Modal,
  parseStartCustomId,
  postBlocker,
  refusalPayload,
  splitDates,
  startCustomId,
  startPinComponents,
  START_PIN_KEY,
  START_PIN_TEXT,
  type FixRecord,
  type Page1,
  type Page2,
  type StartKind,
} from "./startForm";

const OFF = "Starting a dance from here is switched off for now.";
const NOT_LEADER = "Only Dance Leaders and Trial Leaders can start a dance. Ask a director if you'd like to lead one.";
const fixKey = (userId: string) => `dance-form-fix:${userId}`;

export function startPinSpec(env: Env): PinnedSpec {
  return {
    key: START_PIN_KEY,
    guildId: env.GUILD_DANCE_ID,
    channelName: env.CH_DANCE_LEADER_BOT,
    defaultText: START_PIN_TEXT,
    components: startPinComponents(),
    marker: startCustomId("go"),
  };
}

/** `/dance setup start_button_switched_on`: posts and pins the button, or takes it down. */
export async function switchStartButton(env: Env, on: boolean): Promise<{ ok: boolean; line: string }> {
  if (!on) {
    await removePinned(env, START_PIN_KEY);
    return { ok: true, line: "The Start a dance button is off, and its pinned post is gone. `/dance new` still works." };
  }
  const r = await ensurePinned(env, startPinSpec(env));
  const dancesOn = await isEnabled(env, "dances");
  const off = dancesOn ? "" : " The dance tools themselves are off, so pressing it says so until they're on.";
  if (r.state === "posted" && !r.pinned) {
    return { ok: false, line: `The Start a dance button is on and posted in <#${r.channelId}>, but pinning it failed (${r.pinError}). Give the bot Pin Messages there, or pin it by hand.${off}` };
  }
  return {
    ok: dancesOn,
    line: `The Start a dance button is on${r.state === "posted" ? `, pinned in <#${r.channelId}>` : ", and its pinned post is already up"}. If someone deletes the post, the bot puts it back within 15 minutes.${off}`,
  };
}

/** The 15-minute timer: puts the post back if someone deleted it. */
export async function keepStartPin(env: Env): Promise<void> {
  if (!(await isEnabled(env, "dances")) || !(await isEnabled(env, "dance_start_form"))) return;
  await ensurePinned(env, startPinSpec(env), { repostOnly: true });
}

/* -------------------------------------------------------------------------- */
/* Presses                                                                     */
/* -------------------------------------------------------------------------- */

interface Who {
  id: string;
  director: boolean;
  leader: boolean;
  trialLeader: boolean;
}

async function whoIs(env: Env, interaction: Interaction): Promise<Who | null> {
  const user = interaction.member?.user ?? interaction.user;
  if (!user) return null;
  const roles = interaction.member?.roles ?? [];
  const settings = await getDanceSettings(env);
  return {
    id: user.id,
    director: isDirector(await getDirectorIds(env), user.id),
    leader: !!settings.danceLeaderRoleId && roles.includes(settings.danceLeaderRoleId),
    trialLeader: !!settings.trialLeaderRoleId && roles.includes(settings.trialLeaderRoleId),
  };
}

export function routeStartInteraction(env: Env, interaction: Interaction): Promise<Response> | null {
  const parsed = parseStartCustomId(interaction.data?.custom_id ?? "");
  if (!parsed) return null;
  return handleStart(env, interaction, parsed.action, parsed.arg);
}

async function handleStart(env: Env, interaction: Interaction, action: string, arg: string): Promise<Response> {
  // Read together: Discord gives a press 3 seconds.
  const [dancesOn, formOn, who, timeZone] = await Promise.all([
    isEnabled(env, "dances"),
    isEnabled(env, "dance_start_form"),
    whoIs(env, interaction),
    getTimeZone(env),
  ]);
  if (!dancesOn || !formOn) {
    // A pinned post left behind after the button was switched off goes when someone presses it.
    if (!formOn && action === "go" && interaction.message?.id && interaction.channel_id) {
      await removeStrayPin(env, interaction.channel_id, interaction.message.id).catch(() => {});
    }
    return json(ephemeral(OFF));
  }
  if (!who) return json(ephemeral("Something went wrong on our side. Try again in a minute."));
  const today = localToday(new Date(), timeZone);

  if (action === "go") {
    if (!who.director && !who.leader && !who.trialLeader) return json(ephemeral(NOT_LEADER));
    if (who.director && (await isEnabled(env, "dance_diamonds"))) {
      return json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: kindChooserPayload() });
    }
    return json(page1Modal("majors", startCustomId("p1n", "majors"), today));
  }

  if (action === "new") {
    const kind: StartKind = arg === "diamonds" ? "diamonds" : "majors";
    const refusal = await mayStart(env, who, kind);
    if (refusal) return json(ephemeral(refusal));
    return json(page1Modal(kind, startCustomId("p1n", kind), today));
  }

  if (action === "p1n") {
    const kind: StartKind = arg === "diamonds" ? "diamonds" : "majors";
    const refusal = await mayStart(env, who, kind);
    if (refusal) return json(ephemeral(refusal));
    const page1 = readPage1(interaction, kind);
    const page2 = newPage2(kind);
    const settings = await getDanceSettings(env);
    if (kind === "majors") {
      // Checked now with a stand-in deposit, so the deposit step never ends in a refusal.
      const built = buildDraft(kind, { ...page1, deposit: "0" }, page2, { test: settings.test, leaderId: who.id }, undefined, today);
      if (!built.ok) return refuse(env, who.id, built.reason, { page: 1, kind, page1 });
      const step = await keepForDeposit(env, who.id, { page: 1, kind, page1 });
      return json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: depositStepPayload(`new~${step}`, built.fields.castSize!) });
    }
    const post = await checkSignupPost(env, page1.post ?? "", "link a different post");
    if (!post.ok) return refuse(env, who.id, post.reason, { page: 1, kind, page1 });
    const built = buildDraft(kind, page1, page2, { test: settings.test, leaderId: who.id }, post.channelId, today);
    if (!built.ok) return refuse(env, who.id, built.reason, { page: 1, kind, page1 });
    const draft = await saveDraft(env, {
      ...built.fields,
      leaderId: who.id,
      trial: who.trialLeader && !who.leader && !who.director,
      test: settings.test,
    });
    return json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: await preview(env, draft) });
  }

  // The deposit, picked after page 1 of a new Majors dance. Only now is the draft saved.
  // Each deposit step has its own id, so two forms open at once never mix their answers.
  const [target, step] = action === "dep" ? arg.split("~") : [arg, undefined];
  if (action === "dep" && target === "new") {
    const refusal = await mayStart(env, who, "majors");
    if (refusal) return json(ephemeral(refusal));
    const pending = await takeForDeposit(env, who.id, step);
    if (!pending?.page1 || pending.draftId) return json(ephemeral("The bot couldn't find your answers (it keeps them for an hour). Press **Start a dance** again."));
    const page1 = { ...pending.page1, deposit: pickedValue(interaction) };
    const settings = await getDanceSettings(env);
    const built = buildDraft("majors", page1, newPage2("majors"), { test: settings.test, leaderId: who.id }, undefined, today);
    if (!built.ok) return refuse(env, who.id, built.reason, { page: 1, kind: "majors", page1 });
    const draft = await saveDraft(env, {
      ...built.fields,
      leaderId: who.id,
      trial: who.trialLeader && !who.leader && !who.director,
      test: settings.test,
    });
    const { flags: _f, ...data } = await preview(env, draft);
    return json({ type: InteractionResponseType.UPDATE_MESSAGE, data });
  }

  if (action === "fix") {
    const fix = (await env.KV.get(fixKey(who.id), "json")) as FixRecord | null;
    if (!fix) return json(ephemeral("The bot couldn't find what you typed (it keeps it for an hour). Press **Start a dance** again."));
    if (fix.page === 2 && fix.draftId && fix.page2) return json(page2Modal(fix.kind, fix.draftId, fix.page2));
    const id = fix.draftId ? startCustomId("p1e", fix.draftId) : startCustomId("p1n", fix.kind);
    return json(page1Modal(fix.kind, id, today, fix.page1));
  }

  // Everything else works on a draft.
  const dance = await getDance(env, target ?? "");
  if (!dance) return json(ephemeral("This preview has expired: drafts last a day. Press **Start a dance** again."));
  if (dance.leaderId !== who.id && !who.director) return json(ephemeral("Only the leader who started this can change it."));
  if (dance.stage !== "draft") return json(ephemeral("This dance has already been posted, so the form can't change it now."));
  const kind = kindOf(dance);

  if (action === "edit") return json(page1Modal(kind, startCustomId("p1e", dance.id), today, page1From(dance, env.GUILD_DANCE_ID)));
  if (action === "more") return json(page2Modal(kind, dance.id, page2From(dance, env.GUILD_DANCE_ID)));
  if (action === "details") return json({ type: InteractionResponseType.UPDATE_MESSAGE, data: detailsChooserPayload(kind === "diamonds", dance.id) });

  if (action === "p1e") {
    const page1 = readPage1(interaction, kind);
    const page2 = page2From(dance, env.GUILD_DANCE_ID);
    if (kind === "majors") {
      // On to the deposit, with their own number of dancers; the draft changes once it's picked.
      const built = buildDraft(kind, { ...page1, deposit: "0" }, page2, { test: dance.test, leaderId: dance.leaderId }, undefined, checkDay(today, dance, page1));
      if (!built.ok) return refuse(env, who.id, built.reason, { page: 1, kind, draftId: dance.id, page1 });
      const id = await keepForDeposit(env, who.id, { page: 1, kind, draftId: dance.id, page1 });
      const { flags: _f, ...data } = depositStepPayload(`${dance.id}~${id}`, built.fields.castSize!, dance.deposit, startCustomId("back", dance.id));
      return json({ type: InteractionResponseType.UPDATE_MESSAGE, data });
    }
    const post = await checkSignupPost(env, page1.post ?? "", "link a different post");
    if (!post.ok) return refuse(env, who.id, post.reason, { page: 1, kind, draftId: dance.id, page1 });
    const built = buildDraft(kind, page1, page2, { test: dance.test, leaderId: dance.leaderId }, post.channelId, checkDay(today, dance, page1));
    if (!built.ok) return refuse(env, who.id, built.reason, { page: 1, kind, draftId: dance.id, page1 });
    return saveAndShow(env, { ...replaceFields(dance, built.fields) });
  }

  // Back to the preview from the deposit step, changing nothing.
  if (action === "back") {
    const { flags: _f, ...data } = await preview(env, dance);
    return json({ type: InteractionResponseType.UPDATE_MESSAGE, data });
  }

  if (action === "dep") {
    // Edit's answers, kept while the deposit was picked. Never guessed if they're gone.
    const pending = await takeForDeposit(env, who.id, step);
    if (!pending?.page1 || pending.draftId !== dance.id) {
      return json(ephemeral("The bot couldn't find your changes (it keeps them for an hour). Press **Edit details** on the preview again, then **Dance basics**."));
    }
    const page1 = { ...pending.page1, deposit: pickedValue(interaction) };
    const built = buildDraft(kind, page1, page2From(dance, env.GUILD_DANCE_ID), { test: dance.test, leaderId: dance.leaderId }, dance.diamonds?.postChannelId, checkDay(today, dance, page1));
    if (!built.ok) return refuse(env, who.id, built.reason, { page: 1, kind, draftId: dance.id, page1 });
    return saveAndShow(env, { ...replaceFields(dance, built.fields) });
  }

  if (action === "p2") {
    const page2 = readPage2(interaction, kind);
    // The post link is on page 1 now, so the draft's own stays.
    const page1 = page1From(dance);
    const built = buildDraft(kind, page1, page2, { test: dance.test, leaderId: dance.leaderId }, dance.diamonds?.postChannelId, checkDay(today, dance, page1));
    if (!built.ok) return refuse(env, who.id, built.reason, { page: 2, kind, draftId: dance.id, page2 });
    return saveAndShow(env, replaceFields(dance, built.fields));
  }

  return json(ephemeral("Something went wrong on our side. Try again in a minute."));
}

async function mayStart(env: Env, who: Who, kind: StartKind): Promise<string | null> {
  if (kind === "diamonds") {
    if (!who.director) return "Only directors can start a Diamonds set.";
    if (!(await isEnabled(env, "dance_diamonds"))) return "Diamonds sets are switched off for now.";
    return null;
  }
  return who.director || who.leader || who.trialLeader ? null : NOT_LEADER;
}

async function refuse(env: Env, userId: string, reason: string, fix: FixRecord): Promise<Response> {
  await env.KV.put(fixKey(userId), JSON.stringify(fix), { expirationTtl: 60 * 60 });
  return json({ type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data: refusalPayload(reason) });
}

/** The draft with the form's answers in place of its old ones; who started it, its id and its stage stay. */
function replaceFields(dance: DanceRecord, fields: DraftFields): DanceRecord {
  const { artist: _a, dumpUrl: _d, castSize: _c, supportingLeaderId: _s, noWhen2dance: _n, diamonds: _set, ...kept } = dance;
  // A name typed again goes through the same test-mode prefix as a new one.
  return { ...kept, ...fields };
}

/**
 * The day answers are checked against. A deadline the draft already had is
 * never refused for having passed since (a draft started this morning still
 * takes its optional details tonight); a new one must be today or later.
 */
export function checkDay(today: Date, dance: DanceRecord, page1: Page1): Date {
  return page1.deadline === dance.deadline && dance.deadline < today.toISOString().slice(0, 10) ? new Date(`${dance.deadline}T12:00:00Z`) : today;
}

/** A Start a dance post still up after the button was switched off: only the bot's own, with that button. */
async function removeStrayPin(env: Env, channelId: string, messageId: string): Promise<void> {
  // The post being kept up is never deleted here: a flag read can lag a minute behind switching it on.
  if (await isTrackedPin(env, START_PIN_KEY, messageId)) return;
  await deleteMessage(env, channelId, messageId);
}

async function saveAndShow(env: Env, draft: DanceRecord): Promise<Response> {
  const dance = await updateDraft(env, draft);
  if (!dance) return json(ephemeral("This dance has already been posted, so the form can't change it now."));
  // Edits come from the preview's buttons, so the preview changes in place.
  const { flags: _f, ...data } = await preview(env, dance);
  return json({ type: InteractionResponseType.UPDATE_MESSAGE, data });
}

async function preview(env: Env, dance: DanceRecord) {
  const settings = await getDanceSettings(env);
  const noRole = dance.diamonds?.openTo === "diamonds" && !(await getDiamondsRoleId(env));
  const blocker =
    postBlocker(dance) ??
    (noRole
      ? "The Diamond role isn't set, so the bot can't tell who's a Diamond. Set it with `/director diamonds config diamond_role` in #diamonds-bot, or press **Edit details**, then **Extras**, and pick Anyone in the dance server."
      : null);
  const payload = previewPayload(dance, settings.when2danceUrl, {
    detailsId: startCustomId("details", dance.id),
    blocker,
  });
  return { ...payload, flags: (payload.flags ?? 0) | MessageFlags.EPHEMERAL };
}

/* -------------------------------------------------------------------------- */
/* Reading and checking the answers                                            */
/* -------------------------------------------------------------------------- */

export function readPage1(interaction: Interaction, kind: StartKind): Page1 {
  const value = (id: string) => (formField(interaction, id).value ?? "").trim();
  const picked = (id: string) => formField(interaction, id).values[0] ?? "";
  return {
    name: value(FIELD.name),
    deadline: picked(FIELD.deadline),
    dates: value(FIELD.dates),
    deposit: kind === "diamonds" ? picked(FIELD.deposit) : "",
    ...(kind === "majors" ? { cast: value(FIELD.cast) } : { post: value(FIELD.post) }),
  };
}

/** The deposit picked in the deposit step's dropdown (a message select, not a form). */
function pickedValue(interaction: Interaction): string {
  return interaction.data?.values?.[0] ?? "";
}

/** A new dance's page 2 before anyone has opened it. */
function newPage2(kind: StartKind): Page2 {
  return { coLeaderIds: [], usesWhen2dance: true, ...(kind === "diamonds" ? { openTo: "diamonds" as const } : {}) };
}

/** Page 1 of a Majors dance, kept for an hour while the deposit is picked. Returns the step's id. */
async function keepForDeposit(env: Env, userId: string, record: FixRecord): Promise<string> {
  const id = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
  await env.KV.put(`dance-form-pending:${userId}:${id}`, JSON.stringify(record), { expirationTtl: 60 * 60 });
  return id;
}

/** The answers kept for one deposit step, taken once: a second pick finds nothing. */
async function takeForDeposit(env: Env, userId: string, id: string | undefined): Promise<FixRecord | null> {
  if (!id || !/^[a-f0-9]{10}$/.test(id)) return null;
  const key = `dance-form-pending:${userId}:${id}`;
  const record = (await env.KV.get(key, "json")) as FixRecord | null;
  if (record) await env.KV.delete(key);
  return record;
}

export function readPage2(interaction: Interaction, kind: StartKind): Page2 {
  const value = (id: string) => (formField(interaction, id).value ?? "").trim();
  const coLeaderIds = [...new Set(formField(interaction, FIELD.coLeaders).values)];
  const support = formField(interaction, FIELD.support).values[0];
  const out: Page2 = { coLeaderIds, usesWhen2dance: formField(interaction, FIELD.when2dance).value !== "no" };
  if (kind === "diamonds") {
    out.openTo = formField(interaction, FIELD.openTo).value === "anyone" ? "anyone" : "diamonds";
  } else {
    if (value(FIELD.artist)) out.artist = value(FIELD.artist);
    if (support) out.supportingLeaderId = support;
    if (value(FIELD.dump)) out.dump = value(FIELD.dump);
  }
  return out;
}

type DraftFields = Pick<DanceRecord, "name" | "deadline" | "startsOn" | "endsOn" | "deposit" | "coLeaderIds"> &
  Partial<Pick<DanceRecord, "artist" | "dumpUrl" | "castSize" | "supportingLeaderId" | "noWhen2dance" | "diamonds">>;

/**
 * Both pages' answers into a draft's fields, checked the way `/dance new`
 * checks them. A trial leader's missing supporting leader isn't refused here:
 * it's on page 2, so the preview holds Post back instead (postBlocker).
 */
export function buildDraft(
  kind: StartKind,
  page1: Page1,
  page2: Page2,
  opts: { test: boolean; leaderId: string },
  postChannelId?: string,
  today = new Date(),
): { ok: true; fields: DraftFields } | { ok: false; reason: string } {
  const dates = splitDates(page1.dates);
  if (!dates) return { ok: false, reason: DATES_HELP };
  let castSize: number | undefined;
  if (kind === "majors") {
    if (!/^\d{1,2}$/.test(page1.cast ?? "")) return { ok: false, reason: "How many dancers split studio costs? Type a number, like 8." };
    castSize = Number(page1.cast);
  }
  const input: NewDanceInput = {
    name: page1.name,
    deadline: page1.deadline,
    starts: dates.starts,
    ends: dates.ends,
    deposit: Number(page1.deposit),
    coLeaderIds: page2.coLeaderIds,
    usesWhen2dance: page2.usesWhen2dance,
    ...(castSize !== undefined ? { castSize } : {}),
    ...(kind === "majors" && page2.supportingLeaderId ? { supportingLeaderId: page2.supportingLeaderId } : {}),
    ...(kind === "majors" && page2.dump ? { dumpUrl: page2.dump } : {}),
  };
  const check = checkNewDance(input, { trial: false, test: opts.test, leaderId: opts.leaderId }, today);
  if (!check.ok) return { ok: false, reason: plain(check.reason) };
  return {
    ok: true,
    fields: {
      name: check.name,
      deadline: check.deadline,
      startsOn: check.startsOn,
      endsOn: check.endsOn,
      deposit: input.deposit,
      coLeaderIds: input.coLeaderIds,
      ...(kind === "majors" && page2.artist ? { artist: page2.artist } : {}),
      ...(input.dumpUrl ? { dumpUrl: input.dumpUrl } : {}),
      ...(castSize !== undefined ? { castSize } : {}),
      ...(input.supportingLeaderId ? { supportingLeaderId: input.supportingLeaderId } : {}),
      ...(page2.usesWhen2dance ? {} : { noWhen2dance: true }),
      ...(kind === "diamonds" ? { diamonds: { openTo: page2.openTo ?? "diamonds", ...(postChannelId ? { postChannelId } : {}) } } : {}),
    },
  };
}

/** checkNewDance speaks to `/dance new`; in a form there are boxes, not options. */
function plain(reason: string): string {
  return reason.replace(/\s*Try `Jan 9` or `2027-01-09`\./, " Pick a date from the list.").replace(/`/g, "");
}
