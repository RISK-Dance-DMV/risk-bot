import type { Env } from "../env";
import { matchChannel, type ChannelLike } from "./channelName";
import { splitPayload } from "./split";
import type { MessagePayload } from "./types";

const API = "https://discord.com/api/v10";
const CHANNEL_CACHE_TTL = 6 * 60 * 60; // seconds

export class DiscordError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`Discord ${status}: ${body}`);
  }
}

async function discordFetch(
  env: Env,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const doFetch = () =>
    fetch(`${API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });

  let res = await doFetch();
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get("Retry-After") ?? "1");
    await new Promise((r) => setTimeout(r, Math.min(retryAfter, 5) * 1000));
    res = await doFetch();
  }
  return res;
}

/**
 * Channel names live in config; IDs never do (design doc s2). Resolved lazily and
 * cached in KV, with `fresh` forcing a re-resolve after a 404.
 *
 * Matching ignores leading and trailing emoji and separators, and as a last
 * resort decoration in the middle too, so decorating a channel in Discord
 * doesn't quietly break delivery - see channelName.ts.
 */
export async function resolveChannelId(
  env: Env,
  guildId: string,
  name: string,
  fresh = false,
): Promise<string> {
  const cacheKey = `chan:${guildId}:${name}`;
  if (!fresh) {
    const hit = await env.KV.get(cacheKey);
    if (hit) return hit;
  }

  const res = await discordFetch(env, `/guilds/${guildId}/channels`);
  if (!res.ok) throw new DiscordError(res.status, await res.text());

  // Only channels a message can be posted in (text and announcement), so a
  // voice channel or category with the same words is never picked.
  const postable = ((await res.json()) as (ChannelLike & { type?: number })[]).filter(
    (c) => c.type === undefined || c.type === 0 || c.type === 5,
  );
  const match = matchChannel(postable, name);
  if (!match.ok) throw new Error(`${match.reason} in guild ${guildId}`);

  await env.KV.put(cacheKey, match.id, { expirationTtl: CHANNEL_CACHE_TTL });
  return match.id;
}

export async function postMessage(
  env: Env,
  channelId: string,
  payload: MessagePayload,
): Promise<{ id: string }> {
  const res = await discordFetch(env, `/channels/${channelId}/messages`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  return (await res.json()) as { id: string };
}

/** Post by channel name, re-resolving once if the cached ID has gone stale. */
export async function postToChannelByName(
  env: Env,
  guildId: string,
  name: string,
  payload: MessagePayload,
): Promise<{ id: string; channelId: string }> {
  let channelId = await resolveChannelId(env, guildId, name);
  try {
    const msg = await postMessage(env, channelId, payload);
    return { ...msg, channelId };
  } catch (err) {
    if (!(err instanceof DiscordError) || err.status !== 404) throw err;
    await env.KV.delete(`chan:${guildId}:${name}`);
    channelId = await resolveChannelId(env, guildId, name, true);
    const msg = await postMessage(env, channelId, payload);
    return { ...msg, channelId };
  }
}

export async function editMessage(
  env: Env,
  channelId: string,
  messageId: string,
  payload: MessagePayload,
): Promise<void> {
  const res = await discordFetch(env, `/channels/${channelId}/messages/${messageId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
}

/**
 * Opens a thread on a message, so everything said about one applicant stays
 * attached to their card instead of scattering through the channel.
 *
 * Seven days is Discord's maximum auto-archive, and posting in a thread
 * unarchives it - so an active discussion never disappears mid-conversation.
 *
 * Needs CREATE_PUBLIC_THREADS, and SEND_MESSAGES_IN_THREADS to say anything in
 * one afterwards.
 */
export async function createThreadOnMessage(
  env: Env,
  channelId: string,
  messageId: string,
  name: string,
): Promise<string> {
  const res = await discordFetch(
    env,
    `/channels/${channelId}/messages/${messageId}/threads`,
    {
      method: "POST",
      body: JSON.stringify({
        name: name.slice(0, 100),
        auto_archive_duration: 10080,
      }),
    },
  );
  if (!res.ok) throw new DiscordError(res.status, await res.text());

  const thread = (await res.json()) as { id: string };
  return thread.id;
}

/**
 * Creates a fresh invite for one named person.
 *
 * Single-use and time-limited on purpose. The acceptance email says "7 days or
 * you forfeit your spot", and this is what makes that true rather than a polite
 * request: miss the window and the link is dead, and it can't be forwarded to
 * someone else in the meantime.
 *
 * A fixed link in config can do neither, which is why minting is the default.
 *
 * Needs CREATE_INSTANT_INVITE on the target channel.
 */
export async function createInvite(
  env: Env,
  channelId: string,
  maxAgeSeconds: number,
): Promise<string> {
  const res = await discordFetch(env, `/channels/${channelId}/invites`, {
    method: "POST",
    body: JSON.stringify({
      max_age: Math.floor(maxAgeSeconds),
      max_uses: 1,
      unique: true,
      temporary: false,
    }),
  });
  if (!res.ok) throw new DiscordError(res.status, await res.text());

  const invite = (await res.json()) as { code: string };
  return `https://discord.gg/${invite.code}`;
}

/**
 * Fail loudly (design doc s6.2). Never throws - an alert that throws hides the
 * original failure.
 */
export async function alertDirectors(env: Env, content: string): Promise<void> {
  try {
    await postToChannelByName(
      env,
      env.GUILD_COMMUNITY_ID,
      env.CH_DIRECTORS_CONFIRMATION,
      { content, allowed_mentions: { parse: [] } },
    );
  } catch (err) {
    console.error("alertDirectors failed", err, "original:", content);
  }
}

/**
 * Replace a deferred interaction response. Uses the webhook route, which is valid
 * for the full 15-minute token lifetime.
 */
export async function editOriginalResponse(
  env: Env,
  applicationId: string,
  token: string,
  payload: MessagePayload,
): Promise<void> {
  const res = await fetch(
    `${API}/webhooks/${applicationId}/${token}/messages/@original`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  if (!res.ok) throw new DiscordError(res.status, await res.text());
}

/**
 * A new ephemeral message on an interaction that has already been answered.
 *
 * Not editOriginalResponse: after a DEFERRED_UPDATE_MESSAGE, `@original` is the
 * message the component lives on — the card — so patching it would overwrite
 * the card with the note.
 */
export async function followUp(
  env: Env,
  applicationId: string,
  token: string,
  payload: MessagePayload,
): Promise<void> {
  const res = await fetch(`${API}/webhooks/${applicationId}/${token}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
}

/**
 * DMs a member, best-effort.
 *
 * Returns false rather than throwing when the DM can't be delivered — members
 * routinely have DMs from server members turned off, and that is not a failure
 * of the thing that wanted to tell them something. Callers fall back to saying
 * it somewhere the person can actually see.
 *
 * Content over Discord's 2000-character limit is sent as several messages in
 * order, with any buttons under the last one. Without that, a long result was
 * refused by Discord and reported here as closed DMs.
 */
export async function sendDirectMessage(
  env: Env,
  userId: string,
  payload: MessagePayload,
): Promise<boolean> {
  try {
    const res = await discordFetch(env, "/users/@me/channels", {
      method: "POST",
      body: JSON.stringify({ recipient_id: userId }),
    });
    const channel = (await res.json()) as { id?: string };
    if (!channel.id) return false;
    for (const part of splitPayload(payload)) {
      await postMessage(env, channel.id, part);
    }
    return true;
  } catch (err) {
    console.error("DM failed", userId, err);
    return false;
  }
}

/**
 * Adds a role to a guild member. The bot's own role must sit above the role it
 * is granting, which is a server setting, not something a token can fix — so a
 * 403 here means the role hierarchy, not the permission bit.
 */
export async function addRole(
  env: Env,
  guildId: string,
  userId: string,
  roleId: string,
): Promise<void> {
  const res = await discordFetch(env, `/guilds/${guildId}/members/${userId}/roles/${roleId}`, {
    method: "PUT",
  });
  // Checked, because every caller treats "didn't throw" as "the role is on". A
  // 403 here is the role hierarchy, and before this it was reported as success.
  if (!res.ok) throw new DiscordError(res.status, await res.text());
}

/** The counterpart to addRole, and subject to the same role-hierarchy rule. */
export async function removeRole(
  env: Env,
  guildId: string,
  userId: string,
  roleId: string,
): Promise<void> {
  const res = await discordFetch(env, `/guilds/${guildId}/members/${userId}/roles/${roleId}`, {
    method: "DELETE",
  });
  // A 404 means they've left the server, so the role is already off them —
  // the thing the caller wanted is true. Anything else is a refusal, and saying
  // "the role has come off" after one is the failure nobody would notice.
  if (!res.ok && res.status !== 404) throw new DiscordError(res.status, await res.text());
}

/**
 * Archives a thread — Discord's "closed". Not destructive: the thread stays
 * readable, drops out of the active list, and posting to it reopens it.
 */
export async function archiveThread(env: Env, threadId: string): Promise<void> {
  await discordFetch(env, `/channels/${threadId}`, {
    method: "PATCH",
    body: JSON.stringify({ archived: true }),
  });
}

/** Renames a channel or thread (Discord allows two renames per channel every 10 minutes). */
export async function renameChannel(env: Env, channelId: string, name: string): Promise<void> {
  await discordFetch(env, `/channels/${channelId}`, { method: "PATCH", body: JSON.stringify({ name: name.slice(0, 100) }) });
}

/** A member's current role ids, or null when they can't be read. */
export async function memberRoles(
  env: Env,
  guildId: string,
  userId: string,
): Promise<string[] | null> {
  try {
    const res = await discordFetch(env, `/guilds/${guildId}/members/${userId}`);
    if (!res.ok) return null;
    const member = (await res.json()) as { roles?: string[] };
    return member.roles ?? [];
  } catch {
    return null;
  }
}

/** A member's server name (nickname, then display name, then username), or null when it can't be read. */
export async function memberName(env: Env, guildId: string, userId: string): Promise<string | null> {
  try {
    const res = await discordFetch(env, `/guilds/${guildId}/members/${userId}`);
    if (!res.ok) return null;
    const m = (await res.json()) as { nick?: string | null; user?: { username?: string; global_name?: string | null } };
    return m.nick || m.user?.global_name || m.user?.username || null;
  } catch {
    return null;
  }
}

/**
 * Every member of a guild, 1000 at a time.
 *
 * Needs the Server Members Intent switched on in the Developer Portal; without
 * it Discord answers 403, which is thrown as a DiscordError for the caller to
 * explain. Nothing else in the bot needs this — everywhere else a role is read
 * off the one person who clicked.
 */
export async function listGuildMembers(env: Env, guildId: string): Promise<unknown[]> {
  const members: unknown[] = [];
  let after = "0";
  // A hard stop well past any real server, so a bad cursor can't loop forever.
  for (let page = 0; page < 50; page++) {
    const res = await discordFetch(env, `/guilds/${guildId}/members?limit=1000&after=${after}`);
    if (!res.ok) throw new DiscordError(res.status, await res.text());
    const batch = (await res.json()) as { user?: { id: string } }[];
    members.push(...batch);
    const last = batch.at(-1)?.user?.id;
    if (batch.length < 1000 || !last) break;
    after = last;
  }
  return members;
}

export interface FetchedPoll {
  question?: { text?: string };
  answers?: { answer_id: number; poll_media?: { text?: string } }[];
  expiry?: string;
  results?: {
    is_finalized?: boolean;
    answer_counts?: { id: number; count: number }[];
  };
}

/**
 * Who has posted in a channel or thread since a moment, newest 100 messages.
 * Used to check a discussion actually happened before a split is decided.
 */
export async function authorsSince(env: Env, channelId: string, since: Date): Promise<Set<string>> {
  // A snowflake for the moment: milliseconds since Discord's epoch, shifted.
  const after = ((BigInt(since.getTime()) - 1420070400000n) << 22n).toString();
  const res = await discordFetch(env, `/channels/${channelId}/messages?after=${after}&limit=100`);
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  const messages = (await res.json()) as { author?: { id: string; bot?: boolean } }[];
  return new Set(messages.filter((m) => m.author && !m.author.bot).map((m) => m.author!.id));
}

/**
 * The newest message people wrote or the bot posted in a channel (system
 * notices such as "pinned a message" skipped), from the last 10, or null.
 */
export async function latestMessage(env: Env, channelId: string): Promise<{ id: string; components?: unknown[]; author?: { id: string; bot?: boolean } } | null> {
  const res = await discordFetch(env, `/channels/${channelId}/messages?limit=10`);
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  const messages = (await res.json()) as { id: string; type?: number; components?: unknown[]; author?: { id: string; bot?: boolean } }[];
  // 0 = a plain message, 19 = a reply.
  return messages.find((m) => m.type === undefined || m.type === 0 || m.type === 19) ?? null;
}

/**
 * The bot's own polls in a channel since a moment, newest 100 messages: what
 * trainees can actually see, so a poll is never posted twice.
 */
export async function botPollsSince(
  env: Env,
  channelId: string,
  since: Date,
): Promise<{ id: string; question: string; answers: string[]; timestamp: string }[]> {
  const after = ((BigInt(since.getTime()) - 1420070400000n) << 22n).toString();
  const res = await discordFetch(env, `/channels/${channelId}/messages?after=${after}&limit=100`);
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  const messages = (await res.json()) as {
    id: string;
    timestamp?: string;
    author?: { id: string; bot?: boolean };
    poll?: FetchedPoll;
  }[];
  return messages
    .filter((m) => m.author?.bot && m.author.id === env.DISCORD_APPLICATION_ID && m.poll?.question?.text)
    .map((m) => ({
      id: m.id,
      question: m.poll?.question?.text ?? "",
      answers: (m.poll?.answers ?? []).map((a) => a.poll_media?.text ?? ""),
      timestamp: m.timestamp ?? "",
    }));
}

/** One message, for reading a poll's results off it. */
export async function getMessage(
  env: Env,
  channelId: string,
  messageId: string,
): Promise<{ id: string; content?: string; poll?: FetchedPoll }> {
  const res = await discordFetch(env, `/channels/${channelId}/messages/${messageId}`);
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  return (await res.json()) as { id: string; content?: string; poll?: FetchedPoll };
}

/**
 * Who voted for one answer.
 *
 * A native poll's counts are just numbers; a session needs the list of people,
 * both to pre-fill attendance and because §8 wants the signal filtered to
 * trainees rather than everyone who saw the message.
 */
export async function pollAnswerVoters(
  env: Env,
  channelId: string,
  messageId: string,
  answerId: number,
): Promise<{ id: string; username?: string; global_name?: string }[]> {
  const res = await discordFetch(
    env,
    `/channels/${channelId}/polls/${messageId}/answers/${answerId}?limit=100`,
  );
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  const body = (await res.json()) as {
    users?: { id: string; username?: string; global_name?: string }[];
  };
  return body.users ?? [];
}

/**
 * Ends a poll early.
 *
 * Discord finalises results on expiry; without this an "I've seen enough"
 * would have to wait out the full week to read them.
 */
export async function expirePoll(
  env: Env,
  channelId: string,
  messageId: string,
): Promise<void> {
  const res = await discordFetch(env, `/channels/${channelId}/polls/${messageId}/expire`, {
    method: "POST",
  });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
}

/* -------------------------------------------------------------------------- */
/* Dances (dance leader tools)                                                 */
/* -------------------------------------------------------------------------- */

/**
 * A private thread in a channel: only the people added to it (and anyone with
 * Manage Threads) can see it. Discord can't hang a private thread off a
 * message, so the dance card links to it instead.
 *
 * Needs CREATE_PRIVATE_THREADS in the channel.
 */
export async function createPrivateThread(
  env: Env,
  channelId: string,
  name: string,
): Promise<string> {
  const res = await discordFetch(env, `/channels/${channelId}/threads`, {
    method: "POST",
    body: JSON.stringify({
      name: name.slice(0, 100),
      type: 12, // PRIVATE_THREAD
      invitable: false,
      auto_archive_duration: 10080,
    }),
  });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  return ((await res.json()) as { id: string }).id;
}

/** Takes someone off a thread (a private thread then stops showing for them). */
export async function removeThreadMember(env: Env, threadId: string, userId: string): Promise<void> {
  const res = await discordFetch(env, `/channels/${threadId}/thread-members/${userId}`, { method: "DELETE" });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
}

/** Adds someone to a thread, so a private thread shows up for them. */
export async function addThreadMember(env: Env, threadId: string, userId: string): Promise<void> {
  const res = await discordFetch(env, `/channels/${threadId}/thread-members/${userId}`, {
    method: "PUT",
  });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
}

/**
 * The channel's pinned messages, newest first (the first page, up to 50).
 * Needs View Channel and Read Message History.
 */
export async function listPins(env: Env, channelId: string): Promise<{ id: string; components?: unknown[] }[]> {
  const res = await discordFetch(env, `/channels/${channelId}/messages/pins?limit=50`);
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  const body = (await res.json()) as { items?: { message: { id: string; components?: unknown[] } }[] };
  return (body.items ?? []).map((i) => i.message);
}

/** Deletes a message. Already gone counts as done. */
export async function deleteMessage(env: Env, channelId: string, messageId: string): Promise<void> {
  const res = await discordFetch(env, `/channels/${channelId}/messages/${messageId}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new DiscordError(res.status, await res.text());
}

/** Pins a message. Needs Pin Messages (or Manage Messages) where it is. */
export async function pinMessage(env: Env, channelId: string, messageId: string): Promise<void> {
  const res = await discordFetch(env, `/channels/${channelId}/pins/${messageId}`, {
    method: "PUT",
  });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
}

/**
 * Who reacted to a message with one emoji, one page of up to 100. Bots come
 * back as "bot:<id>" so paging still works; callers drop them.
 * Needs READ_MESSAGE_HISTORY where the message is.
 */
export async function reactors(
  env: Env,
  channelId: string,
  messageId: string,
  emoji: string,
  after?: string,
): Promise<string[]> {
  const res = await discordFetch(
    env,
    `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}?limit=100${after ? `&after=${after}` : ""}`,
  );
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  // Bots are dropped after paging, so a page of 100 still means "maybe more".
  const users = (await res.json()) as { id: string; bot?: boolean }[];
  return users.map((u) => (u.bot ? `bot:${u.id}` : u.id));
}

/**
 * Who reacted with one emoji, one page of up to 100, with the names Discord
 * shows for them (not server nicknames). Bots are flagged, not dropped, so
 * paging still works.
 */
export async function reactionUsers(
  env: Env,
  channelId: string,
  messageId: string,
  emoji: string,
  after?: string,
): Promise<{ id: string; name: string; bot: boolean }[]> {
  const res = await discordFetch(
    env,
    `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}?limit=100${after ? `&after=${after}` : ""}`,
  );
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  const users = (await res.json()) as { id: string; bot?: boolean; username?: string; global_name?: string | null }[];
  return users.map((u) => ({ id: u.id, name: u.global_name || u.username || u.id, bot: !!u.bot }));
}

/**
 * Creates a text channel under a category. With no permission overwrites
 * given, Discord gives it the category's permissions.
 */
export async function createTextChannel(
  env: Env,
  guildId: string,
  name: string,
  parentId: string,
  topic?: string,
): Promise<{ id: string; name: string }> {
  const res = await discordFetch(env, `/guilds/${guildId}/channels`, {
    method: "POST",
    body: JSON.stringify({ name, type: 0, parent_id: parentId, ...(topic ? { topic } : {}) }),
  });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  return (await res.json()) as { id: string; name: string };
}

/** Creates a role (no permissions of its own). Returns its id. */
export async function createRole(env: Env, guildId: string, name: string): Promise<string> {
  const res = await discordFetch(env, `/guilds/${guildId}/roles`, {
    method: "POST",
    body: JSON.stringify({ name, permissions: "0", mentionable: true }),
  });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  return ((await res.json()) as { id: string }).id;
}

/** Deletes a channel or thread. Already gone counts as done. */
export async function deleteChannel(env: Env, channelId: string): Promise<void> {
  const res = await discordFetch(env, `/channels/${channelId}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new DiscordError(res.status, await res.text());
}

/** Deletes a role. A 404 means it's already gone, which is what was wanted. */
export async function deleteRole(env: Env, guildId: string, roleId: string): Promise<void> {
  const res = await discordFetch(env, `/guilds/${guildId}/roles/${roleId}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new DiscordError(res.status, await res.text());
}

/**
 * Moves a channel into another category. Its own permissions stay as they
 * are (nothing is synced), so moving never changes who can see it.
 */
export async function moveChannel(env: Env, channelId: string, parentId: string): Promise<void> {
  const res = await discordFetch(env, `/channels/${channelId}`, {
    method: "PATCH",
    body: JSON.stringify({ parent_id: parentId }),
  });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
}

/** Every channel and category in a guild, by name and type. */
export async function listGuildChannels(
  env: Env,
  guildId: string,
): Promise<{ id: string; name: string; type: number; topic?: string | null; parent_id?: string | null }[]> {
  const res = await discordFetch(env, `/guilds/${guildId}/channels`);
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  return (await res.json()) as { id: string; name: string; type: number; topic?: string | null; parent_id?: string | null }[];
}

/**
 * Posts a message with one file attached, copied from a URL.
 *
 * Used for Zelle screenshots: the link Discord gives a modal upload expires,
 * so the bot fetches the file and posts its own copy where it'll be checked.
 */
export async function postMessageWithFileFrom(
  env: Env,
  channelId: string,
  payload: MessagePayload,
  file: { url: string; filename: string },
): Promise<{ id: string }> {
  const download = await fetch(file.url);
  if (!download.ok) throw new Error(`Couldn't fetch the upload (${download.status}).`);
  const form = new FormData();
  form.append(
    "payload_json",
    JSON.stringify({ ...payload, attachments: [{ id: 0, filename: file.filename }] }),
  );
  form.append("files[0]", await download.blob(), file.filename);
  const res = await fetch(`${API}/channels/${channelId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}` },
    body: form,
  });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  return (await res.json()) as { id: string };
}

/** One channel, as the bot sees it: a 403 means the bot can't view it, a 404 that it's gone. */
export async function getChannel(
  env: Env,
  channelId: string,
): Promise<{ id: string; name: string; type: number; guild_id?: string; parent_id?: string | null; thread_metadata?: { archived?: boolean; locked?: boolean } }> {
  const res = await discordFetch(env, `/channels/${channelId}`);
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  return (await res.json()) as { id: string; name: string; type: number; guild_id?: string; parent_id?: string | null; thread_metadata?: { archived?: boolean; locked?: boolean } };
}

/**
 * A new post in a forum channel, with its first message. In a forum the first
 * message's id is the post's (thread's) id. Needs Send Messages there.
 */
export async function createForumPost(env: Env, forumId: string, name: string, payload: MessagePayload): Promise<{ id: string }> {
  const res = await discordFetch(env, `/channels/${forumId}/threads`, {
    method: "POST",
    body: JSON.stringify({ name: name.slice(0, 100), message: payload }),
  });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  return (await res.json()) as { id: string };
}

/** Reopens an archived thread or forum post, so the bot can reply in it. A locked one stays shut. */
export async function unarchiveThread(env: Env, threadId: string): Promise<void> {
  const res = await discordFetch(env, `/channels/${threadId}`, { method: "PATCH", body: JSON.stringify({ archived: false }) });
  if (!res.ok) throw new DiscordError(res.status, await res.text());
}

/** Removes someone from a server (a kick: they can come back with an invite). "gone": they'd already left. */
export async function kickMember(env: Env, guildId: string, userId: string, reason: string): Promise<"kicked" | "gone"> {
  const res = await discordFetch(env, `/guilds/${guildId}/members/${userId}`, {
    method: "DELETE",
    headers: { "X-Audit-Log-Reason": encodeURIComponent(reason).slice(0, 512) },
  });
  if (res.status === 404) return "gone";
  if (!res.ok) throw new DiscordError(res.status, await res.text());
  return "kicked";
}
