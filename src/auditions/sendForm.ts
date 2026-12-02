/**
 * Review & send — the one way a result reaches someone, shared by trainee
 * auditions and Diamonds.
 *
 * The whole message opens in an editable box, prefilled with every director's
 * feedback already combined. Whoever presses it reads exactly what the person
 * will get, rewrites it into one voice if they want, and submitting sends what
 * is in the box. The form carries a digest of what it was opened on, so the
 * send refuses if a vote, a score or anyone's feedback moved while it was open
 * (see `readBackDigest` in ./send).
 *
 * Applications use the same idea for their feedback box; their whole email is
 * then read once more when the draft is approved.
 */
import {
  ComponentType,
  InteractionResponseType,
  MODAL_TEXT_LIMIT,
  TextInputStyle,
} from "../discord/types";

/** The one box on the form. "note" because trainee forms already open used it. */
export const SEND_FORM_INPUT = "note";

/**
 * The Review & send form, or why it can't open.
 *
 * Refused rather than cut when the message is longer than a form box holds:
 * opening it shortened would send the shortened version without anyone
 * noticing the end had gone.
 */
export function sendForm(
  customId: string,
  body: string,
  /** Shown as the box's label instead of the usual one — at most 45 characters. */
  warning?: string,
): { ok: true; modal: unknown } | { ok: false; reason: string } {
  if (body.length > MODAL_TEXT_LIMIT) {
    return {
      ok: false,
      reason:
        `The message is ${body.length} characters, and a Discord form holds ` +
        `${MODAL_TEXT_LIMIT}, so it can't open without cutting the end off. ` +
        `Shorten the feedback first, then press Review & send again.`,
    };
  }
  return {
    ok: true,
    modal: {
      type: InteractionResponseType.MODAL,
      data: {
        custom_id: customId,
        title: "Review before sending",
        components: [
          {
            type: ComponentType.ACTION_ROW,
            components: [
              {
                type: ComponentType.TEXT_INPUT,
                custom_id: SEND_FORM_INPUT,
                style: TextInputStyle.PARAGRAPH,
                label: (warning ?? "Sent to them as a DM — edit freely").slice(0, 45),
                max_length: MODAL_TEXT_LIMIT,
                required: true,
                value: body,
              },
            ],
          },
        ],
      },
    },
  };
}
