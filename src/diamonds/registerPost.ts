/**
 * The Diamonds audition's pinned post in #diamonds-bot (flag
 * `diamonds_register_post`): **Register** and **Where am I in the process?**
 * as buttons, so a dancer never has to type `/diamonds register` or
 * `/diamonds status`. Pure: ids, words and the form. registerPostFlow.ts does
 * the pressing.
 *
 * Auditions are always open, so the post isn't tied to any dates: once a
 * director switches it on, it stays pinned (put back if deleted).
 */
import { ButtonStyle, ComponentType, InteractionResponseType, TextInputStyle } from "../discord/types";
import type { Cohort } from "./audition";

export const REGISTER_PIN_KEY = "diamonds-register";

export type RegisterAction = "go" | "save" | "where";
const PREFIX = "dreg";
const ACTIONS: RegisterAction[] = ["go", "save", "where"];

export function registerCustomId(action: RegisterAction): string {
  return `${PREFIX}|${action}|-`;
}

export function parseRegisterCustomId(value: string): RegisterAction | null {
  const [prefix, action] = value.split("|");
  if (prefix !== PREFIX) return null;
  return ACTIONS.includes(action as RegisterAction) ? (action as RegisterAction) : null;
}

/** Form field ids. */
export const REG_FIELD = { cover: "cover", how: "how" } as const;

export const REGISTER_PIN_TEXT =
  "💎 **Diamonds auditions are always open.**\n" +
  "Press **Register** to start. If you're new to Diamonds, have the link to your Round 0 cover ready: " +
  "a piece of your own choice, and one from the last six months is fine. " +
  "Returning Diamonds don't need a cover.\n" +
  "Press **Where am I in the process?** any time to see your round, what it's waiting on, and how many days you have left.";

export function registerPinComponents(): unknown[] {
  return [
    {
      type: ComponentType.ACTION_ROW,
      components: [
        { type: ComponentType.BUTTON, style: ButtonStyle.PRIMARY, label: "Register", custom_id: registerCustomId("go") },
        { type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, label: "Where am I in the process?", custom_id: registerCustomId("where") },
      ],
    },
  ];
}

/**
 * The Register form. A newcomer gives their cover link and picks For real or
 * Practice only; a returning Diamond (they hold the role) owes no cover, so
 * they see only the second question.
 */
export function registerModal(cohort: Cohort): unknown {
  const how = {
    type: ComponentType.LABEL,
    label: "How do you want to do it?",
    description: "Practice: feedback on all three rounds, no pass or fail, nothing recorded.",
    component: {
      type: ComponentType.RADIO_GROUP,
      custom_id: REG_FIELD.how,
      required: true,
      options: [
        { label: "For real", value: "real", default: true },
        { label: "Practice only", value: "practice" },
      ],
    },
  };
  const cover = {
    type: ComponentType.LABEL,
    label: "Link to your Round 0 cover",
    description: "Any piece; one from the last six months is fine. Make sure anyone with the link can open it.",
    component: {
      type: ComponentType.TEXT_INPUT,
      custom_id: REG_FIELD.cover,
      style: TextInputStyle.SHORT,
      required: true,
      max_length: 400,
      placeholder: "https://",
    },
  };
  return {
    type: InteractionResponseType.MODAL,
    data: {
      custom_id: registerCustomId("save"),
      title: "Register for Diamonds",
      components: cohort === "new" ? [cover, how] : [how],
    },
  };
}

/** Said when the buttons are pressed while switched off. */
export const REGISTER_OFF = "Registering with the buttons is switched off for now. Ask a director.";
/** Said in place of a raw error. The error itself goes to the logs. */
export const REGISTER_ERROR = "Something went wrong on our side and this may not have gone through. Try again in a minute, or tell a director.";
/** Where am I, for someone who hasn't registered. */
export const NOT_REGISTERED = "You're not registered yet. Press **Register** on the pinned post in #diamonds-bot.";
