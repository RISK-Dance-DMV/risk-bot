/**
 * Dance leader tools, build step 1: the part that reads and writes. See
 * dance.ts for the rules and the words.
 *
 * Storage, and why it's split up: KV has no compare-and-set, so a record two
 * people can write at once loses one of the writes. Here nothing has two
 * writers:
 *
 *   dance:<id>                   the dance. Only the leader's own presses write it.
 *   dance-signup:<id>:<user>     one dancer's sign-up. Only that dancer writes it.
 *   dance-receipt:<id>:<user>    a director confirming the money. Only directors write it.
 */
import { getDirectorIds } from "../config/directors";
import { normalizeChannelName } from "../discord/channelName";
import {
  addThreadMember,
  createPrivateThread,
  createThreadOnMessage,
  editMessage,
  listGuildChannels,
  pinMessage,
  postMessage,
  postMessageWithFileFrom,
  postToChannelByName,
  reactors,
  resolveChannelId,
} from "../discord/rest";
import type { Env } from "../env";
import {
  cardPayload,
  danceIdFor,
  depositCheckPayload,
  depositReceivedPayload,
  panelPayload,
  parseMessageLink,
  reactorsPayload,
  signupPostPayload,
  threadWelcome,
  type DanceRecord,
  type ReceiptRecord,
  type SignupRecord,
  type SignupView,
} from "./dance";

/* -------------------------------------------------------------------------- */
/* Settings                                                                    */
/* -------------------------------------------------------------------------- */

export interface DanceSettings {
  test: boolean;
  danceLeaderRoleId: string | null;
  trialLeaderRoleId: string | null;
  /** The Artistic Director(s), added to every leader thread. */
  adIds: string[];
  when2danceUrl: string | null;
}

const KEY = {
  test: "config:dances.test",
  danceLeaderRole: "config:role.dance_leader",
  trialLeaderRole: "config:role.trial_leader",
  adIds: "config:dances.ad_ids",
  when2danceUrl: "config:dances.when2dance_url",
};

const idOrNull = (raw: string | null) => (raw && /^\d{5,25}$/.test(raw.trim()) ? raw.trim() : null);

export async function getDanceSettings(env: Env): Promise<DanceSettings> {
  const [test, dl, tl, ads, w2d] = await Promise.all([
    env.KV.get(KEY.test, { cacheTtl: 60 }),
    env.KV.get(KEY.danceLeaderRole),
    env.KV.get(KEY.trialLeaderRole),
    env.KV.get(KEY.adIds),
    env.KV.get(KEY.when2danceUrl),
  ]);
  return {
    test: test === "true" || test === "1",
    danceLeaderRoleId: idOrNull(dl),
    trialLeaderRoleId: idOrNull(tl),
    adIds: (ads ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => /^\d{5,25}$/.test(s)),
    when2danceUrl: w2d && /^https:\/\//.test(w2d.trim()) ? w2d.trim() : null,
  };
}

/** What `/dance setup` can change. Only what was given is written. */
export async function saveDanceSettings(
  env: Env,
  changes: {
    test?: boolean;
    danceLeaderRoleId?: string;
    trialLeaderRoleId?: string;
    adIds?: string[];
    when2danceUrl?: string;
  },
): Promise<void> {
  const writes: Promise<void>[] = [];
  if (changes.test !== undefined) writes.push(env.KV.put(KEY.test, changes.test ? "true" : "false"));
  if (changes.danceLeaderRoleId) writes.push(env.KV.put(KEY.danceLeaderRole, changes.danceLeaderRoleId));
  if (changes.trialLeaderRoleId) writes.push(env.KV.put(KEY.trialLeaderRole, changes.trialLeaderRoleId));
  if (changes.adIds?.length) writes.push(env.KV.put(KEY.adIds, changes.adIds.join(",")));
  if (changes.when2danceUrl) writes.push(env.KV.put(KEY.when2danceUrl, changes.when2danceUrl));
  await Promise.all(writes);
}

export function signupChannel(env: Env, settings: Pick<DanceSettings, "test">): string {
  return settings.test ? env.CH_DANCE_COORDINATION_TEST : env.CH_DANCE_COORDINATION;
}

export const DANCE_CATEGORIES = [
  "Confirming Dances",
  "Confirmed Dances",
  "Active Dances",
  "Promoting Dances",
  "Finished Dances",
];

/** The checklist `/dance setup` shows: each line ok or not. */
export async function setupChecklist(
  env: Env,
  flagOn: boolean,
): Promise<{ ok: boolean; line: string }[]> {
  const settings = await getDanceSettings(env);
  const out: { ok: boolean; line: string }[] = [
    {
      ok: flagOn,
      line: flagOn
        ? "Dance tools are switched on (`config:features.dances`)."
        : "Dance tools are switched off. Turn on `config:features.dances` in the bot's Cloudflare storage.",
    },
    {
      ok: true,
      line: settings.test
        ? `🧪 Test mode is on: new dances are test dances, and sign-ups go to #${env.CH_DANCE_COORDINATION_TEST}.`
        : `Test mode is off: sign-ups go to #${env.CH_DANCE_COORDINATION}.`,
    },
    {
      ok: !!settings.danceLeaderRoleId,
      line: settings.danceLeaderRoleId
        ? `Dance Leader role: <@&${settings.danceLeaderRoleId}>.`
        : "Dance Leader role isn't set. Use `/dance setup dance_leader_role:`.",
    },
    {
      ok: !!settings.trialLeaderRoleId,
      line: settings.trialLeaderRoleId
        ? `Trial Leader role: <@&${settings.trialLeaderRoleId}>.`
        : "Trial Leader role isn't set. Use `/dance setup trial_leader_role:`.",
    },
    {
      ok: settings.adIds.length > 0,
      line: settings.adIds.length
        ? `Artistic Director: ${settings.adIds.map((id) => `<@${id}>`).join(", ")}.`
        : "Artistic Director isn't set, so leader threads won't include them. Use `/dance setup artistic_director:`.",
    },
    {
      ok: !!settings.when2danceUrl,
      line: settings.when2danceUrl
        ? `when2dance link: ${settings.when2danceUrl}`
        : "when2dance link isn't set, so Sign up can't link to it. Use `/dance setup when2dance_link:`.",
    },
  ];

  try {
    const channels = await listGuildChannels(env, env.GUILD_DANCE_ID);
    const has = (name: string, type: number) =>
      channels.some((c) => c.type === type && normalizeChannelName(c.name) === normalizeChannelName(name));
    for (const name of [env.CH_DANCE_LEADER_BOT, env.CH_MEMBER_DEPOSITS, signupChannel(env, settings)]) {
      const found = has(name, 0);
      out.push({ ok: found, line: found ? `#${name} found.` : `#${name} not found.` });
    }
    const missingCats = DANCE_CATEGORIES.filter((name) => !has(name, 4));
    out.push({
      ok: missingCats.length === 0,
      line: missingCats.length
        ? `Categories not found: ${missingCats.join(", ")}. (Not used until the next steps.)`
        : "All five dance categories found.",
    });
  } catch (err) {
    out.push({ ok: false, line: `Couldn't read the server's channels: ${err instanceof Error ? err.message : String(err)}` });
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Records                                                                     */
/* -------------------------------------------------------------------------- */

const danceKey = (id: string) => `dance:${id}`;
const signupPrefix = (id: string) => `dance-signup:${id}:`;
const receiptPrefix = (id: string) => `dance-receipt:${id}:`;

export async function getDance(env: Env, id: string): Promise<DanceRecord | null> {
  return (await env.KV.get(danceKey(id), "json")) as DanceRecord | null;
}

async function putDance(env: Env, dance: DanceRecord): Promise<void> {
  // A draft nobody posts goes away by itself after a day.
  await env.KV.put(
    danceKey(dance.id),
    JSON.stringify(dance),
    dance.stage === "draft" ? { expirationTtl: 24 * 60 * 60 } : undefined,
  );
}

export async function getSignup(env: Env, danceId: string, userId: string): Promise<SignupRecord | null> {
  return (await env.KV.get(`${signupPrefix(danceId)}${userId}`, "json")) as SignupRecord | null;
}

async function putSignup(env: Env, signup: SignupRecord): Promise<void> {
  await env.KV.put(`${signupPrefix(signup.danceId)}${signup.userId}`, JSON.stringify(signup));
}

export async function getReceipt(env: Env, danceId: string, userId: string): Promise<ReceiptRecord | null> {
  return (await env.KV.get(`${receiptPrefix(danceId)}${userId}`, "json")) as ReceiptRecord | null;
}

async function listKeys(env: Env, prefix: string): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix, ...(cursor ? { cursor } : {}) });
    names.push(...page.keys.map((k) => k.name));
    cursor = page.list_complete ? undefined : (page as { cursor?: string }).cursor;
  } while (cursor);
  return names;
}

/**
 * Everyone signed up, with their receipts. KV lists can be up to a minute
 * behind, so `fresh` (whatever was just written) wins over what the list says.
 */
export async function listSignups(
  env: Env,
  danceId: string,
  fresh: { signup?: SignupRecord; receipt?: ReceiptRecord } = {},
): Promise<SignupView[]> {
  const ids = new Set<string>();
  for (const key of await listKeys(env, signupPrefix(danceId))) ids.add(key.slice(signupPrefix(danceId).length));
  if (fresh.signup) ids.add(fresh.signup.userId);
  const views = await Promise.all(
    [...ids].map(async (userId) => {
      const signup =
        fresh.signup?.userId === userId ? fresh.signup : await getSignup(env, danceId, userId);
      if (!signup) return null;
      const receipt =
        fresh.receipt?.userId === userId ? fresh.receipt : await getReceipt(env, danceId, userId);
      return { signup, ...(receipt ? { receipt } : {}) } as SignupView;
    }),
  );
  return views
    .filter((v): v is SignupView => !!v)
    .sort((a, b) => a.signup.signedUpAt.localeCompare(b.signup.signedUpAt));
}

/* -------------------------------------------------------------------------- */
/* Starting a dance                                                            */
/* -------------------------------------------------------------------------- */

export async function saveDraft(
  env: Env,
  fields: Omit<DanceRecord, "id" | "createdAt" | "stage">,
  now = new Date(),
): Promise<DanceRecord> {
  const random = crypto.getRandomValues(new Uint32Array(1))[0]!.toString(36).padStart(4, "0");
  const dance: DanceRecord = {
    ...fields,
    id: danceIdFor(fields.name, random),
    createdAt: now.toISOString(),
    stage: "draft",
  };
  await putDance(env, dance);
  return dance;
}

export async function discardDraft(env: Env, dance: DanceRecord): Promise<void> {
  if (dance.stage === "draft") await env.KV.delete(danceKey(dance.id));
}

/**
 * Posts the card, the private thread with its pinned panel, and the sign-up
 * message. The card is the one thing that must work; the rest is done step by
 * step and saved as it goes, and anything that fails is reported rather than
 * hidden.
 */
export async function publishDance(
  env: Env,
  draft: DanceRecord,
  now = new Date(),
): Promise<{ dance: DanceRecord; problems: string[] }> {
  const problems: string[] = [];
  const settings = await getDanceSettings(env);
  let dance: DanceRecord = { ...draft, stage: "signups", postedAt: now.toISOString() };

  const card = await postToChannelByName(env, env.GUILD_DANCE_ID, env.CH_DANCE_LEADER_BOT, cardPayload(dance, 0, now));
  dance.card = { channelId: card.channelId, messageId: card.id };
  await putDance(env, dance);

  const members = [
    ...new Set([dance.leaderId, ...dance.coLeaderIds, ...(dance.supportingLeaderId ? [dance.supportingLeaderId] : []), ...settings.adIds]),
  ];
  try {
    const threadId = await createPrivateThread(env, card.channelId, `${dance.name} · leader thread`);
    dance.threadId = threadId;
    for (const id of members) {
      try {
        await addThreadMember(env, threadId, id);
      } catch (err) {
        problems.push(`Couldn't add <@${id}> to the thread (${String(err)}).`);
      }
    }
    const panel = await postMessage(env, threadId, panelPayload(dance, [], now));
    dance.panel = { channelId: threadId, messageId: panel.id };
    try {
      await pinMessage(env, threadId, panel.id);
    } catch (err) {
      problems.push(`Couldn't pin the panel (${String(err)}). The bot may need Pin Messages.`);
    }
    await postMessage(env, threadId, threadWelcome(dance, members));
    await putDance(env, dance);
    await editMessage(env, card.channelId, card.id, cardPayload(dance, 0, now));
  } catch (err) {
    problems.push(`Couldn't open the private thread (${String(err)}). The bot may need Create Private Threads in #${env.CH_DANCE_LEADER_BOT}.`);
  }

  const channel = signupChannel(env, settings);
  try {
    const post = await postToChannelByName(env, env.GUILD_DANCE_ID, channel, signupPostPayload(dance));
    dance.signupPost = { channelId: post.channelId, messageId: post.id };
    await putDance(env, dance);
    try {
      const threadId = await createThreadOnMessage(env, post.channelId, post.id, `${dance.name} sign-ups`);
      dance.signupPost.threadId = threadId;
      await putDance(env, dance);
      const reacted = await dumpReactors(env, dance.dumpUrl);
      const tag = reactorsPayload(dance, reacted);
      if (tag) await postMessage(env, threadId, tag);
    } catch (err) {
      problems.push(`Couldn't start the sign-up thread or tag the dump reactions (${String(err)}).`);
    }
  } catch (err) {
    problems.push(`Couldn't post the sign-up message in #${channel} (${String(err)}).`);
  }

  await putDance(env, dance);
  return { dance, problems };
}

/** Everyone who reacted 🔥 (Majors) or 🤍 (trainees) on the dump post. */
async function dumpReactors(env: Env, dumpUrl: string): Promise<string[]> {
  const link = parseMessageLink(dumpUrl);
  if (!link) return [];
  const lists = await Promise.all(
    ["🔥", "🤍"].map((emoji) => reactors(env, link.channelId, link.messageId, emoji).catch(() => [] as string[])),
  );
  return [...new Set(lists.flat())];
}

/* -------------------------------------------------------------------------- */
/* Sign-ups                                                                    */
/* -------------------------------------------------------------------------- */

/** Opens (or creates) someone's sign-up. */
export async function signUp(
  env: Env,
  dance: DanceRecord,
  user: { id: string; name: string },
  now = new Date(),
): Promise<{ view: SignupView; created: boolean }> {
  const existing = await getSignup(env, dance.id, user.id);
  const receipt = await getReceipt(env, dance.id, user.id);
  if (existing) return { view: { signup: existing, ...(receipt ? { receipt } : {}) }, created: false };
  const signup: SignupRecord = {
    danceId: dance.id,
    userId: user.id,
    name: user.name,
    signedUpAt: now.toISOString(),
  };
  await putSignup(env, signup);
  return { view: { signup, ...(receipt ? { receipt } : {}) }, created: true };
}

export async function markDates(
  env: Env,
  dance: DanceRecord,
  user: { id: string; name: string },
  now = new Date(),
): Promise<SignupView> {
  const { view } = await signUp(env, dance, user, now);
  const signup: SignupRecord = { ...view.signup, datesAt: view.signup.datesAt ?? now.toISOString() };
  await putSignup(env, signup);
  return { ...view, signup };
}

/**
 * A dancer saying they paid. Posts it to #member-deposits for a director to
 * check, with the screenshot for Zelle. Saying so twice posts twice, which is
 * right for a second Zelle screenshot and harmless otherwise.
 */
export async function markPaid(
  env: Env,
  dance: DanceRecord,
  user: { id: string; name: string },
  method: "zelle" | "venmo",
  screenshot?: { url: string; filename: string },
  now = new Date(),
): Promise<SignupView> {
  const { view } = await signUp(env, dance, user, now);
  if (view.receipt) return view;
  const payload = depositCheckPayload(dance, user.id, method);
  if (method === "zelle" && screenshot) {
    const channelId = await resolveChannelId(env, env.GUILD_DANCE_ID, env.CH_MEMBER_DEPOSITS);
    await postMessageWithFileFrom(env, channelId, payload, screenshot);
  } else {
    await postToChannelByName(env, env.GUILD_DANCE_ID, env.CH_MEMBER_DEPOSITS, payload);
  }
  const signup: SignupRecord = { ...view.signup, paid: { method, at: now.toISOString() } };
  await putSignup(env, signup);
  return { ...view, signup };
}

/** A director confirming a deposit arrived. Directors only; checked here too. */
export async function receive(
  env: Env,
  dance: DanceRecord,
  userId: string,
  by: string,
  now = new Date(),
): Promise<
  | { ok: true; receipt: ReceiptRecord; message: ReturnType<typeof depositReceivedPayload>; signup: SignupRecord | null }
  | { ok: false; reason: string }
> {
  const directorIds = await getDirectorIds(env);
  if (!directorIds.includes(by)) return { ok: false, reason: "Only directors can confirm deposits." };
  const existing = await getReceipt(env, dance.id, userId);
  const signup = await getSignup(env, dance.id, userId);
  const receipt: ReceiptRecord = existing ?? { danceId: dance.id, userId, by, at: now.toISOString() };
  if (!existing) await env.KV.put(`${receiptPrefix(dance.id)}${userId}`, JSON.stringify(receipt));
  return {
    ok: true,
    receipt,
    signup,
    message: depositReceivedPayload(dance, userId, signup?.paid?.method, receipt.by),
  };
}

/**
 * Brings the card and the pinned panel up to date. Best-effort: a stale panel
 * is fixed by the next press, and must never fail a dancer's sign-up.
 */
export async function refreshDance(
  env: Env,
  dance: DanceRecord,
  fresh: { signup?: SignupRecord; receipt?: ReceiptRecord } = {},
  now = new Date(),
): Promise<void> {
  try {
    const views = await listSignups(env, dance.id, fresh);
    if (dance.card) await editMessage(env, dance.card.channelId, dance.card.messageId, cardPayload(dance, views.length, now));
    if (dance.panel) await editMessage(env, dance.panel.channelId, dance.panel.messageId, panelPayload(dance, views, now));
  } catch (err) {
    console.error("refreshDance failed", dance.id, err);
  }
}
