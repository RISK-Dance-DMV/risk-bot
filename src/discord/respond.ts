/** Interaction helpers: response builders, and readers for inbound payloads. */
import {
  InteractionResponseType,
  MessageFlags,
  type Interaction,
  type MessagePayload,
} from "./types";

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function ephemeral(content: string): { type: number; data: MessagePayload } {
  return {
    type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
    data: { content, flags: MessageFlags.EPHEMERAL },
  };
}

export const deferredUpdate = { type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE };

/** Reads one text input out of a modal submission. */
export function modalValue(interaction: Interaction, inputId: string): string {
  for (const row of interaction.data?.components ?? []) {
    for (const component of row.components ?? []) {
      if (component.custom_id === inputId) return component.value ?? "";
    }
  }
  return "";
}

/**
 * One field of a modal, whichever way it was laid out: a text box in an action
 * row, or anything inside a label (a text box, a dropdown, a member picker, a
 * radio group). Text and radio answers come back in `value`, dropdowns and
 * pickers in `values`.
 */
export function formField(interaction: Interaction, id: string): { value?: string; values: string[] } {
  for (const row of interaction.data?.components ?? []) {
    const inLabel = row.component;
    if (inLabel?.custom_id === id) return { ...(typeof inLabel.value === "string" ? { value: inLabel.value } : {}), values: inLabel.values ?? [] };
    for (const c of row.components ?? []) {
      if (c.custom_id === id) return { ...(typeof c.value === "string" ? { value: c.value } : {}), values: [] };
    }
  }
  return { values: [] };
}

/** Who ran the command or pressed the button: a member in a server, a user in a DM. */
export function callerId(interaction: Interaction): string | undefined {
  return interaction.member?.user?.id ?? interaction.user?.id;
}
