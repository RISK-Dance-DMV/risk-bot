export const InteractionType = {
  PING: 1,
  APPLICATION_COMMAND: 2,
  MESSAGE_COMPONENT: 3,
  APPLICATION_COMMAND_AUTOCOMPLETE: 4,
  MODAL_SUBMIT: 5,
} as const;

export const InteractionResponseType = {
  PONG: 1,
  CHANNEL_MESSAGE_WITH_SOURCE: 4,
  DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE: 5,
  DEFERRED_UPDATE_MESSAGE: 6,
  UPDATE_MESSAGE: 7,
  APPLICATION_COMMAND_AUTOCOMPLETE_RESULT: 8,
  MODAL: 9,
} as const;

export const MessageFlags = {
  /** Hides link previews. A draft quotes its own links; it isn't posting them. */
  SUPPRESS_EMBEDS: 1 << 2,
  EPHEMERAL: 1 << 6,
} as const;

export const ComponentType = {
  ACTION_ROW: 1,
  BUTTON: 2,
  STRING_SELECT: 3,
  TEXT_INPUT: 4,
  USER_SELECT: 5,
  /** A modal field with a label above it. Holds one component. */
  LABEL: 18,
  /** A modal field that takes file uploads. Must sit inside a LABEL. */
  FILE_UPLOAD: 19,
  /** A modal field: pick exactly one of 2 to 10 round buttons. Must sit inside a LABEL. */
  RADIO_GROUP: 21,
} as const;

export const TextInputStyle = { SHORT: 1, PARAGRAPH: 2 } as const;

/** Modal fields cap at 4000 chars (design doc s6). */
export const MODAL_TEXT_LIMIT = 4000;
export const ButtonStyle = {
  PRIMARY: 1,
  SECONDARY: 2,
  SUCCESS: 3,
  DANGER: 4,
  LINK: 5,
} as const;

export interface InteractionOption {
  name: string;
  type: number;
  value?: string | number | boolean;
  options?: InteractionOption[];
  /** Autocomplete: the option the person is typing in right now. */
  focused?: boolean;
}

export interface Interaction {
  id: string;
  type: number;
  token: string;
  application_id: string;
  /** For a button press, the message the button was on. */
  message?: {
    id?: string;
    content?: string;
    /** The message's rows, as sent: a dropdown's options are read back from here. */
    components?: { components?: { custom_id?: string; options?: { value: string; label: string }[] }[] }[];
  };
  data?: {
    custom_id?: string;
    component_type?: number;
    name?: string;
    options?: InteractionOption[];
    /** String-select submissions: the chosen option values. */
    values?: string[];
    /**
     * Modal submissions: action rows wrapping the text inputs, or labels
     * wrapping one field each (file uploads arrive this way, with `values`
     * holding attachment ids).
     */
    components?: {
      components?: { custom_id?: string; value?: string }[];
      /** A radio group's value is null when nothing was picked. */
      component?: { custom_id?: string; value?: string | null; values?: string[] };
    }[];
    /** The users and members a USER option pointed at, as they are now. */
    resolved?: {
      users?: Record<string, { id: string; username?: string; global_name?: string | null; bot?: boolean }>;
      members?: Record<string, { roles?: string[]; nick?: string | null; joined_at?: string }>;
      /** Files uploaded through a modal. */
      attachments?: Record<string, { id: string; filename: string; url: string; content_type?: string; size?: number }>;
    };
  };
  member?: {
    user?: { id: string; username?: string; global_name?: string };
    roles?: string[];
    nick?: string;
  };
  user?: { id: string; username?: string; global_name?: string };
  channel_id?: string;
  guild_id?: string;
}

/** Native Discord poll, created with the message (max 10 answers). */
export interface PollRequest {
  question: { text: string };
  answers: { poll_media: { text: string } }[];
  /** Hours. */
  duration: number;
  allow_multiselect: boolean;
}

export interface MessagePayload {
  content?: string;
  poll?: PollRequest;
  embeds?: unknown[];
  components?: unknown[];
  flags?: number;
  allowed_mentions?: { parse: string[]; roles?: string[]; users?: string[] };
}
