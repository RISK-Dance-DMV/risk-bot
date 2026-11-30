/**
 * A card with a thread under it — the shape applications, trainee auditions
 * and Diamonds all use for one person's review.
 *
 * Each of the three had its own copy of "post the card, then try to start a
 * thread on it, and keep the card if the thread fails". This is that, once,
 * plus the step Diamonds added: when the person already has a thread, the
 * card goes into it, so their whole process reads top to bottom in one place.
 */
import type { Env } from "../env";
import { createThreadOnMessage, postMessage, postToChannelByName } from "./rest";
import type { MessagePayload } from "./types";

export interface PostedCard {
  id: string;
  /** Where the card is: the thread it went into, or the channel. */
  channelId: string;
  /** The person's thread: the one it went into, or the one started on it. */
  threadId?: string;
}

/**
 * Posts a card, into `thread` if there is one, otherwise to the channel with a
 * thread started on it.
 *
 * **Best-effort about the thread, strict about the card.** A card without a
 * thread still works, and losing the card because the thread failed would be
 * the worse trade — so a thread that can't be started is logged and left out,
 * and a thread that can't be posted into (deleted, or locked) falls back to a
 * fresh card and thread in the channel. A card that can't be posted at all
 * throws, so the caller can say so.
 */
export async function postCard(
  env: Env,
  where: {
    guildId: string;
    channel: string;
    /** The person's existing thread, if they have one. */
    thread?: string;
    /** Name for a new thread. Discord caps it at 100 characters. */
    threadName: string;
  },
  payload: MessagePayload,
): Promise<PostedCard> {
  if (where.thread) {
    try {
      const posted = await postMessage(env, where.thread, payload);
      return { id: posted.id, channelId: where.thread, threadId: where.thread };
    } catch (err) {
      console.error("couldn't post into the thread; starting a new one", where.thread, err);
    }
  }

  const posted = await postToChannelByName(env, where.guildId, where.channel, payload);
  let threadId: string | undefined;
  try {
    threadId = await createThreadOnMessage(env, posted.channelId, posted.id, where.threadName);
  } catch (err) {
    console.error("couldn't start a thread on the card", posted.id, err);
  }
  return { id: posted.id, channelId: posted.channelId, ...(threadId ? { threadId } : {}) };
}
