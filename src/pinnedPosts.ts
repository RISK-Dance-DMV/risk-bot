/**
 * Every pinned button post the bot keeps (see discord/pinnedPost.ts), and the
 * directors' Edit the pinned post form for them.
 */
import { getDirectorIds, isDirector } from "./config/directors";
import { editPinnedModal, parsePinnedCustomId, pinnedText, PINNED_TEXT_INPUT_ID, setPinnedText, type PinnedSpec } from "./discord/pinnedPost";
import { ephemeral, formField, json } from "./discord/respond";
import type { Interaction } from "./discord/types";
import type { Env } from "./env";
import { START_PIN_KEY } from "./dances/startForm";
import { keepStartPin, startPinSpec } from "./dances/startFormFlow";
import { REGISTER_PIN_KEY } from "./diamonds/registerPost";
import { keepRegisterPin, registerPinSpec } from "./diamonds/registerPostFlow";
import { keepReelPin } from "./videos/videosFlow";

function specFor(env: Env, key: string): PinnedSpec | null {
  if (key === START_PIN_KEY) return startPinSpec(env);
  if (key === REGISTER_PIN_KEY) return registerPinSpec(env);
  return null;
}

/** The 15-minute timer: each post that's switched on, put back if it was deleted. */
export async function keepPinnedPosts(env: Env): Promise<void> {
  // One post failing to come back mustn't stop the others.
  await Promise.allSettled([keepStartPin(env), keepRegisterPin(env), keepReelPin(env)]);
}

/** Edit the pinned post (directors): the button opens the form; the form saves. */
export function routePinnedInteraction(env: Env, interaction: Interaction): Promise<Response> | null {
  const parsed = parsePinnedCustomId(interaction.data?.custom_id ?? "");
  if (!parsed) return null;
  return (async () => {
    const userId = (interaction.member?.user ?? interaction.user)?.id;
    if (!userId || !isDirector(await getDirectorIds(env), userId)) return json(ephemeral("Only directors can change the pinned post."));
    const spec = specFor(env, parsed.key);
    if (!spec) return json(ephemeral("That post isn't one the bot keeps any more."));
    if (parsed.action === "edit") return json(editPinnedModal(spec.key, await pinnedText(env, spec)));
    const text = formField(interaction, PINNED_TEXT_INPUT_ID).value ?? "";
    try {
      const done = await setPinnedText(env, spec, text);
      const words = text.trim() ? "your words" : "the bot's own words again";
      return json(
        ephemeral(
          done === "edited"
            ? `Saved. The pinned post now shows ${words}, and keeps them if the bot ever has to post it again.`
            : `Saved. The post isn't up right now; it will show ${words} when it is.`,
        ),
      );
    } catch (err) {
      return json(ephemeral(`Saved, but changing the post failed: ${err instanceof Error ? err.message : String(err)}`));
    }
  })();
}
