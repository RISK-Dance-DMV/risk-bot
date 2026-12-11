/**
 * Sending a result — the two guards trainee auditions and Diamonds share.
 *
 * Both flows read the result back to a director before it goes, and both work
 * the outcome out again at the moment of sending. Between the two, another
 * director can vote, rescore or add a note, and the send would go out with an
 * outcome — and roles — that nobody read. And two presses of Send close
 * together (a double tap, or both directors) could both pass the "not sent yet"
 * check and both DM. These are the fixes for both, once.
 *
 *   read-back   the button carries a digest of what was read; the send
 *               recomputes it and refuses on any difference
 *   one at a time   a short-lived marker per result; a second press while one
 *               is going is refused
 *
 * What each flow sends, and to whom, stays with the flow.
 */
import type { Env } from "../env";

/**
 * A digest of what decides the message: the outcome and the written feedback.
 * FNV-1a twice over, 16 hex characters. Change detection, not security.
 *
 * Not the full text, which can carry dates that move every second. Joined with
 * "|", which is how Diamonds' original digest was built, so read-backs already
 * open when this moved here still match.
 */
export function readBackDigest(...parts: (string | number)[]): string {
  const text = parts.join("|");
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x811c9dc5) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

/** Said when the result moved after it was read back. Nothing has been sent. */
export function readBackStale(what: string, again: string): string {
  return (
    `⏳ **Out of date — nothing was sent.** ${what} changed after this was read ` +
    `back (a vote, a score or the written feedback moved). Press **${again}** ` +
    `again to read the latest version and send it.`
  );
}

/**
 * Runs `send` unless another send of the same result is already going.
 *
 * KV has no compare-and-set, so this is a marker rather than a true lock — but
 * the presses it matters for come from the same people seconds apart, which is
 * the case it closes. The marker expires on its own after a minute, so a send
 * that dies part-way can't block the next try for long.
 */
export async function oneSendAtATime<T>(
  env: Env,
  key: string,
  busy: T,
  send: () => Promise<T>,
): Promise<T> {
  const marker = `sending:${key}`;
  if (await env.KV.get(marker)) return busy;
  await env.KV.put(marker, new Date().toISOString(), { expirationTtl: 60 });
  try {
    return await send();
  } finally {
    // Never allowed to replace the answer. KV allows about one write a second
    // per key and a delete counts as one, so clearing the marker milliseconds
    // after setting it — a quick refusal, or a fast send — can be refused. Left
    // alone, that error replaced the real result: a send that went out reported
    // as failed. The marker expires on its own within a minute anyway.
    try {
      await env.KV.delete(marker);
    } catch (err) {
      console.error("couldn't clear the send marker; it expires on its own", marker, err);
    }
  }
}

/** KV refuses a second write to one key within about a second; wait and try again. */
export async function withRetry<T>(write: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await write();
    } catch (err) {
      if (attempt >= 3) throw err;
      await new Promise((r) => setTimeout(r, 1100 * (attempt + 1)));
    }
  }
}
