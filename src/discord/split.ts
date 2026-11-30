/**
 * Discord's message length limit, and splitting text to fit it.
 *
 * A message over 2000 characters is refused outright — a 400, not a truncation —
 * so anything that carries a director's free-text writing (a result's feedback
 * can run to two notes of up to 4000 characters each) has to be cut into parts
 * before it is sent. Cutting is done at the most natural boundary that fits:
 * a blank line, then a line break, then a space, and only as a last resort in
 * the middle of a word.
 */
import type { MessagePayload } from "./types";

export const MESSAGE_LIMIT = 2000;

/** Splits text into parts of at most `limit` characters, in order. */
export function splitContent(text: string, limit = MESSAGE_LIMIT): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const window = rest.slice(0, limit + 1);
    let cut = -1;
    let skip = 0;
    for (const sep of ["\n\n", "\n", " "]) {
      const at = window.lastIndexOf(sep);
      // Ignore a boundary right at the start: it would make an empty part.
      if (at > 0) {
        cut = at;
        skip = sep.length;
        break;
      }
    }
    if (cut === -1) {
      cut = limit;
      skip = 0;
    }
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut + skip).replace(/^\n+/, "");
  }
  if (rest.length > 0 || parts.length === 0) parts.push(rest);
  return parts;
}

/**
 * One payload as however many messages its content needs.
 *
 * Everything that isn't text — components, embeds, a poll — goes on the last
 * part, so a button sits under the end of what it acts on. Flags and
 * allowed_mentions apply to every part.
 */
export function splitPayload(payload: MessagePayload, limit = MESSAGE_LIMIT): MessagePayload[] {
  const content = payload.content ?? "";
  if (content.length <= limit) return [payload];

  const { content: _content, components, embeds, poll, ...shared } = payload;
  const texts = splitContent(content, limit);
  return texts.map((text, index) =>
    index === texts.length - 1
      ? { ...shared, content: text, components, embeds, poll }
      : { ...shared, content: text },
  );
}
