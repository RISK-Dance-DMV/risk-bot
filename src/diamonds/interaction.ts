/**
 * What the Diamonds commands and the pinned post's buttons share about the
 * person pressing: who they are, which cohort their roles put them in, and how
 * a deferred reply is sent back. One copy, so the buttons and the commands
 * never answer differently.
 */
import { getSubunitRoleId } from "../config/directors";
import { editOriginalResponse, followUp } from "../discord/rest";
import { splitPayload } from "../discord/split";
import { MessageFlags, type Interaction, type MessagePayload } from "../discord/types";
import type { Env } from "../env";
import type { Cohort } from "./audition";

/**
 * Replaces a deferred response with what the work produced.
 *
 * Two jobs the bare edit didn't do. Content over Discord's 2000-character limit
 * goes out as the edit plus ephemeral follow-ups, with any buttons under the
 * last part, so a result with long feedback can still be read back. And if
 * Discord refuses the reply anyway, the refusal is shown in its place — a
 * failure inside `waitUntil` has nowhere else to go, and left alone it leaves
 * "Risky Bot is thinking…" on screen for good.
 */
export async function answer(env: Env, interaction: Interaction, payload: MessagePayload): Promise<void> {
  const [first, ...rest] = splitPayload(payload);
  try {
    await editOriginalResponse(env, interaction.application_id, interaction.token, first!);
    for (const part of rest) {
      await followUp(env, interaction.application_id, interaction.token, {
        ...part,
        flags: MessageFlags.EPHEMERAL,
      });
    }
  } catch (err) {
    console.error("diamonds reply", err);
    const reason = err instanceof Error ? err.message : String(err);
    try {
      await editOriginalResponse(env, interaction.application_id, interaction.token, {
        content: `❌ Discord wouldn't show the reply: ${reason.slice(0, 1500)}`,
        components: [],
      });
    } catch (again) {
      console.error("diamonds reply fallback", again);
    }
  }
}

export function displayNameOf(interaction: Interaction): string {
  const user = interaction.member?.user ?? interaction.user;
  return interaction.member?.nick ?? user?.global_name ?? user?.username ?? "";
}

/**
 * Returning or new, read off the clicker's own roles.
 *
 * Off the roles rather than asked, because the answer decides whether Round 0
 * wants a video from them — and someone who gets it wrong about themselves
 * either films something nobody needed or misses the one thing Round 0 asked
 * for. With no Diamonds role configured everyone is new, which is the safe way
 * round: it asks for a video that won't be held against them.
 */
export async function cohortOf(env: Env, interaction: Interaction): Promise<Cohort> {
  const roleId = await getSubunitRoleId(env, "Diamonds");
  if (!roleId) return "new";
  return (interaction.member?.roles ?? []).includes(roleId) ? "returning" : "new";
}
