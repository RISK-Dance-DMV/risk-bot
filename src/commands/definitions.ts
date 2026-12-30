/**
 * Slash command definitions (design doc s2).
 *
 * Layer 1 of three: default_member_permissions "0" hides the command from
 * everyone. Layer 2 is director/coach overrides added by hand in Server Settings
 * -> Integrations. Layer 3 is the role check in the handler, which is the real
 * one - see commands/gate.ts.
 */

/**
 * Design doc §2.s permission list, plus what the build actually needs:
 * VIEW_CHANNEL and EMBED_LINKS to post a card at all, CREATE_INSTANT_INVITE for
 * acceptance emails, and SEND_MESSAGES_IN_THREADS for the per-applicant threads.
 */
export const INVITE_PERMISSIONS = "563259459595347";

export const ApplicationCommandOptionType = {
  SUB_COMMAND: 1,
  SUB_COMMAND_GROUP: 2,
  STRING: 3,
  INTEGER: 4,
  BOOLEAN: 5,
  USER: 6,
  ROLE: 8,
  CHANNEL: 7,
  NUMBER: 10,
} as const;

export const FORM_COMMAND = {
  name: "form",
  description: "Register the application or audition form",
  default_member_permissions: "0",
  dm_permission: false,
  options: [
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "register",
      description: "Point the bot at a newly created form",
      options: [
        {
          type: ApplicationCommandOptionType.STRING,
          name: "type",
          description: "Which form this is",
          required: true,
          // The application sheet is addressed by URL in Apps Script rather than
          // registered, because that form doesn't rotate. Audition forms do.
          choices: [{ name: "audition", value: "audition" }],
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "url",
          description: "The form's URL — it must have been created by the RISK account",
          required: true,
        },
      ],
    },
  ],
} as const;

export const WAITLIST_COMMAND = {
  name: "waitlist",
  description: "Bring waitlisted applicants back round",
  default_member_permissions: "0",
  dm_permission: false,
  options: [
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "open",
      description: "A spot opened — show who's waiting for it",
      options: [
        {
          type: ApplicationCommandOptionType.STRING,
          name: "subunit",
          description: "Which subunit has room",
          required: true,
          choices: [
            { name: "Spades", value: "Spades" },
            { name: "Hearts", value: "Hearts" },
            { name: "Clubs", value: "Clubs" },
          ],
        },
      ],
    },
  ],
} as const;

/**
 * Rank 12, the trainee's side. Registered in the **dance** guild, and
 * deliberately visible to everyone: every subcommand is something a trainee
 * does, so hiding it behind default_member_permissions "0" would hide it from
 * the people it's for. The channel, #trainee-bot, is checked in the handler.
 *
 * Named after the trainee unit, the way /diamonds is. It was /audition until
 * Diamonds became an audition too; the coach-only `reopen` moved to /coach so
 * that a trainee typing /clubs sees only what they can use.
 */
export const CLUBS_COMMAND = {
  name: "clubs",
  description: "Propose and submit your Clubs audition",
  dm_permission: false,
  options: [
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "propose",
      description: "Put a song forward for a coach to approve",
      options: [
        {
          type: ApplicationCommandOptionType.STRING,
          name: "subunit",
          description: "Which subunit you're auditioning for",
          required: true,
          choices: [
            { name: "Hearts", value: "Hearts" },
            { name: "Spades", value: "Spades" },
          ],
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "song",
          description: "Song name and artist",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "link",
          description: "Link to the song or the choreography",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "timestamp",
          description: "Which part of it, e.g. 1:12-1:45",
          required: false,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "submit",
      description: "Hand in your audition video",
      options: [
        {
          type: ApplicationCommandOptionType.STRING,
          name: "link",
          description: "Link to your video — check it's viewable by anyone with the link",
          required: true,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "extend",
      description: "Ask a coach for more time",
      options: [
        {
          type: ApplicationCommandOptionType.INTEGER,
          name: "days",
          description: "How many extra days you need",
          required: true,
          min_value: 1,
          max_value: 30,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "reason",
          description: "Why you need longer",
          required: true,
        },
      ],
    },
  ],
} as const;

/**
 * What coaches do for trainees, outside running a cycle (that's /cycle).
 * Hidden like /cycle: visible only to roles granted it by hand in Server
 * Settings -> Integrations, and gated again in the handler.
 */
export const COACH_COMMAND = {
  name: "coach",
  description: "Coaches: look after trainees",
  default_member_permissions: "0",
  dm_permission: false,
  options: [
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "reopen",
      description: "Reopen a trainee's audition that closed as missed",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "trainee",
          description: "Whose audition to reopen",
          required: true,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "list",
      description: "Everyone on the trainee list, with their cycles",
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "add",
      description: "Put someone with the Club role on the trainee list now",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "trainee",
          description: "Who to add",
          required: true,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "edit",
      description: "Change a trainee's cycles, start date or status",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "trainee",
          description: "Whose record",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.INTEGER,
          name: "completed",
          description: "Cycles completed",
          required: false,
          min_value: 0,
          max_value: 99,
        },
        {
          type: ApplicationCommandOptionType.INTEGER,
          name: "skipped",
          description: "Cycles skipped, excused or not",
          required: false,
          min_value: 0,
          max_value: 99,
        },
        {
          type: ApplicationCommandOptionType.INTEGER,
          name: "excused",
          description: "How many of the skipped cycles were excused",
          required: false,
          min_value: 0,
          max_value: 99,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "started",
          description: "Start date, as YYYY-MM-DD",
          required: false,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "status",
          description: "Still training, graduated, or quit",
          required: false,
          choices: [
            { name: "Active", value: "active" },
            { name: "Graduated", value: "graduated" },
            { name: "Quit", value: "quit" },
          ],
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "setup",
      description: "Directors: switch trainee features on or off, or see how they're set",
      options: [
        {
          type: ApplicationCommandOptionType.BOOLEAN,
          name: "forms_switched_on",
          description: "Clubs audition buttons and pop-up forms instead of /clubs commands",
          required: false,
        },
      ],
    },
  ],
} as const;

/**
 * Commands that were registered once and have since been renamed. The
 * register script deletes them from the guild, so nobody sees both names.
 * Their handlers keep answering the old name for a while, for anyone whose
 * Discord still shows it.
 */
export const RETIRED_DANCE_GUILD_COMMANDS = ["audition", "majors"] as const;

/**
 * Rank 7's bootstrap. Hidden from everyone by default_member_permissions — it
 * sets the anchor every later cycle is computed from, so it is not something to
 * leave discoverable in a channel trainees can see.
 */
export const CYCLE_COMMAND = {
  name: "cycle",
  description: "Set up the training cycle",
  default_member_permissions: "0",
  dm_permission: false,
  options: [
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "start",
      description: "Record a cycle that's already running, if it was set up outside the bot",
      options: [
        {
          type: ApplicationCommandOptionType.STRING,
          name: "starts",
          description: "First day, e.g. Jan 16 or 2027-01-16",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "ends",
          description: "Last day, e.g. Mar 13 or 2027-03-13",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "focus",
          description: "What this cycle trains",
          required: true,
          choices: [
            { name: "Isolations & Body Control", value: "Isolations & Body Control" },
            { name: "Power & Dynamics", value: "Power & Dynamics" },
            { name: "Lines & Pictures", value: "Lines & Pictures" },
            { name: "Groove", value: "Groove" },
            { name: "Footwork", value: "Footwork" },
          ],
        },
        {
          type: ApplicationCommandOptionType.USER,
          name: "coach",
          description: "Who's coaching it",
          required: false,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "choreo",
          description: "What they're learning",
          required: false,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "next",
      description: "Set the next cycle's dates — I'll remind coaches to plan it before it starts",
      options: [
        {
          type: ApplicationCommandOptionType.STRING,
          name: "starts",
          description: "First day, e.g. Jan 16 or 2027-01-16",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "ends",
          description: "Last day, e.g. Mar 13 or 2027-03-13",
          required: true,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "place",
      description: "Set or change where a session is — booked or not, any time before it",
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "booked",
      description: "Show which sessions still need a room, and mark one booked",
      options: [],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "poll-close",
      description: "End the availability poll now and show what it said",
      options: [],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "close",
      description: "Close a cycle, running or mid-setup — asks which if more than one is open",
      options: [],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "poll",
      description: "Ask the trainees: builds the next cycle's poll for you to tweak",
      options: [
        {
          type: ApplicationCommandOptionType.STRING,
          name: "starts",
          description: "First day of the cycle, if before the first practice — e.g. Jan 16",
          required: false,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "ends",
          description: "Last day of the cycle, if after the last practice — e.g. Mar 13",
          required: false,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "schedule",
      description: "Lay the cycle's sessions out across its dates",
      options: [
        {
          type: ApplicationCommandOptionType.STRING,
          name: "focus",
          description: "Override the cycle's focus for this schedule",
          required: false,
          choices: [
            { name: "Isolations & Body Control", value: "Isolations & Body Control" },
            { name: "Power & Dynamics", value: "Power & Dynamics" },
            { name: "Lines & Pictures", value: "Lines & Pictures" },
            { name: "Groove", value: "Groove" },
            { name: "Footwork", value: "Footwork" },
          ],
        },
      ],
    },
  ],
} as const;

/**
 * Shared by the three director subcommands that act on one round.
 *
 * Defaulted rather than required, because under rolling rounds the round is
 * read off the dancer's own record — a director assigning a piece is almost
 * always assigning the round that person is already waiting in.
 */
const ROUND_OPTION = {
  type: ApplicationCommandOptionType.STRING,
  name: "round",
  description: "Which round (defaults to the one they're in)",
  required: false,
  choices: [
    { name: "Round 0", value: "0" },
    { name: "Round 1", value: "1" },
    { name: "Round 2", value: "2" },
  ],
} as const;

/**
 * The Diamonds comp audition (DIAMONDS.md).
 *
 * No default_member_permissions, same reasoning as /clubs: five of these
 * subcommands are for the people auditioning, and hiding the command would
 * hide it from them. The director-only ones are gated in the handler, which is
 * the real layer — along with the channel, which must be #diamonds-bot.
 *
 * Neither `start` nor `submit` takes a round. The round is derived from the
 * dancer's own record: someone who has to know they're in Round 1 to submit is
 * someone the process has already failed.
 */
const DIAMONDS_SUBCOMMANDS = [
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "register",
      description: "Put your name down for this Diamonds audition",
      options: [
        {
          type: ApplicationCommandOptionType.STRING,
          name: "cover",
          description: "Link to your Round 0 cover — your own piece; one from the last six months is fine",
          required: false,
        },
        {
          type: ApplicationCommandOptionType.BOOLEAN,
          name: "practice",
          description: "Do all three rounds for feedback only — no pass or fail, nothing recorded",
          required: false,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "start",
      description: "Get your piece and start your window — the clock starts when you press it",
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "submit",
      description: "Submit your video for the round you're in",
      options: [
        {
          type: ApplicationCommandOptionType.STRING,
          name: "link",
          description: "A link to the video",
          required: true,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "status",
      description: "Where you stand, and what happens next",
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "withdraw",
      description: "Take yourself off the list",
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "config",
      description: "Directors: what this will run on — read before the flag",
      options: [
        {
          type: ApplicationCommandOptionType.BOOLEAN,
          name: "copy_messages_switched_on",
          description: "Copy every message a dancer is sent into their thread in #audition-review (on or off)",
          required: false,
        },
        {
          type: ApplicationCommandOptionType.BOOLEAN,
          name: "register_buttons_switched_on",
          description: "Pin Register and Where am I in the process? buttons in #diamonds-bot (on or off)",
          required: false,
        },
        {
          type: ApplicationCommandOptionType.BOOLEAN,
          name: "set_hold_switched_on",
          description: "Keep the Diamond role until the end of a Diamonds set they're cast in (on or off)",
          required: false,
        },
        {
          type: ApplicationCommandOptionType.BOOLEAN,
          name: "intensive_reminder_switched_on",
          description: "Remind directors to book each intensive, about 6 weeks ahead (on or off)",
          required: false,
        },
        {
          type: ApplicationCommandOptionType.ROLE,
          name: "diamond_role",
          description: "The Diamond role, given on a pass (also used by Diamonds sets and the activity clock)",
          required: false,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "schedule",
      description: "Directors: set when auditions opened (YYYY-MM-DD)",
      options: [
        {
          type: ApplicationCommandOptionType.STRING,
          name: "opens",
          description: "First day anyone can register and submit Round 0",
          required: false,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "add",
      description: "Directors: put someone on the list without them registering",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "dancer",
          description: "Who to add",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "cohort",
          description: "Returning Diamonds skip Round 0's cover",
          required: true,
          choices: [
            { name: "Newcomer — owes a Round 0 cover", value: "new" },
            { name: "Returning Diamond — owes nothing", value: "returning" },
          ],
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "resend",
      description: "Directors: DM someone the written feedback from a result they've already had",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "dancer",
          description: "Who to send it to",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "round",
          description: "Which round's feedback (defaults to Round 0)",
          required: false,
          choices: [
            { name: "Round 0", value: "0" },
            { name: "Round 1", value: "1" },
            { name: "Round 2", value: "2" },
          ],
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "extend",
      description: "Directors: more days on someone's window (reopens one that just closed) or their 60 days",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "dancer",
          description: "Whose window",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.INTEGER,
          name: "days",
          description: "Days to add: to a window, from when it closed; to 60 days already over, from today",
          required: true,
          min_value: 1,
          max_value: 21,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "reason",
          description: "Why — kept on the record",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "what",
          description: "Their current window (default), or their 60 days",
          required: false,
          choices: [
            { name: "Their window", value: "window" },
            { name: "Their 60 days", value: "run" },
          ],
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "grant",
      description: "Directors: record an existing Diamond's membership, no audition",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "dancer",
          description: "Who",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "until",
          description: "YYYY-MM-DD they must re-audition by — leave blank to derive it from today",
          required: false,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "assign",
      description: "Directors: put one person's piece up, with what it's testing",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "dancer",
          description: "Who it's for",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "piece",
          description: "A link to the piece, or the song",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "section",
          description: "Which part to learn — a timestamp range like 0:45–1:30, or words",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "target",
          description: "Round 1: the one specific thing this tests — \"elbows collapse\", not \"execution\"",
          required: false,
        },
        {
          type: ApplicationCommandOptionType.NUMBER,
          name: "starting-score",
          description: "Round 1: 0-10, where that one thing sits today. Fixed here, for good",
          required: false,
          min_value: 0,
          max_value: 10,
        },
        { ...ROUND_OPTION, description: "Which round (defaults to Round 1)" },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "assign-all",
      description: "Directors: one piece to everyone who hasn't started — Round 2's",
      options: [
        {
          type: ApplicationCommandOptionType.STRING,
          name: "piece",
          description: "A link to the piece, or the song",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "section",
          description: "Which part to learn — a timestamp range like 0:45–1:30, or words",
          required: true,
        },
        { ...ROUND_OPTION, description: "Which round (defaults to Round 2)" },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "score",
      description: "Directors: your sealed ballot on whichever round is waiting",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "dancer",
          description: "Who you're scoring",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "verdict",
          description: "Round 0: does this person belong in the process? No numbers",
          required: false,
          choices: [
            { name: "Pass — through to Round 1", value: "pass" },
            { name: "Fail — not this cycle", value: "fail" },
          ],
        },
        {
          type: ApplicationCommandOptionType.NUMBER,
          name: "target-score",
          description: "Round 1: 0-10 for the one named thing, now",
          required: false,
          min_value: 0,
          max_value: 10,
        },
        {
          type: ApplicationCommandOptionType.NUMBER,
          name: "technicality",
          description: "Round 2: 0-10",
          required: false,
          min_value: 0,
          max_value: 10,
        },
        {
          type: ApplicationCommandOptionType.NUMBER,
          name: "execution",
          description: "Round 2: 0-10",
          required: false,
          min_value: 0,
          max_value: 10,
        },
        {
          type: ApplicationCommandOptionType.NUMBER,
          name: "performance",
          description: "Round 2: 0-10",
          required: false,
          min_value: 0,
          max_value: 10,
        },
        {
          type: ApplicationCommandOptionType.NUMBER,
          name: "musicality",
          description: "Round 2: 0-10",
          required: false,
          min_value: 0,
          max_value: 10,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "result",
      description: "Directors: read a settled result back, then send it",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "dancer",
          description: "Who it's for",
          required: true,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "feedback",
      description: "Directors: leave feedback — any time, before or after your ballot",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "dancer",
          description: "Who it's for",
          required: true,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "reset",
      description: "Directors: let someone do a round again, with a fresh start",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "dancer",
          description: "Whose round",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "round",
          description: "Which round",
          required: true,
          choices: [
            { name: "Round 0", value: "0" },
            { name: "Round 1", value: "1" },
            { name: "Round 2", value: "2" },
          ],
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "piece",
          description: "A new piece to swap in at the same time (leave blank to keep theirs)",
          required: false,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "section",
          description: "With a new piece: which part to learn",
          required: false,
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "undo-result",
      description: "Directors: take back a result sent by mistake, to fix and send again",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "dancer",
          description: "Whose result",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "round",
          description: "Which round's result",
          required: true,
          choices: [
            { name: "Round 0", value: "0" },
            { name: "Round 1", value: "1" },
            { name: "Round 2", value: "2" },
          ],
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "status-change",
      description: "Directors: change someone's audition by hand",
      options: [
        {
          type: ApplicationCommandOptionType.USER,
          name: "dancer",
          description: "Whose audition",
          required: true,
        },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "action",
          description: "What to change",
          required: true,
          choices: [{ name: "Switch practice to a real audition", value: "practice-to-real" }],
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "roster",
      description: "Directors: who's where, who's waiting on you, what's still owed",
    },
] as const;

/** The /diamonds subcommands that are directors' (moved to `/director diamonds`). */
export const DIAMONDS_DIRECTOR_SUBCOMMANDS = [
  "config",
  "schedule",
  "add",
  "resend",
  "extend",
  "grant",
  "assign",
  "assign-all",
  "score",
  "result",
  "feedback",
  "reset",
  "undo-result",
  "status-change",
  "roster",
] as const;

const isDirectorSub = (name: string) => (DIAMONDS_DIRECTOR_SUBCOMMANDS as readonly string[]).includes(name);

/**
 * The Diamonds audition, the dancers' side: register, start, submit, status,
 * withdraw. Visible to everyone; the channel (#diamonds-bot) is checked in the
 * handler. The directors' side is `/director diamonds`, hidden from members,
 * the way coaches' actions moved from /clubs to /coach.
 */
export const DIAMONDS_COMMAND = {
  name: "diamonds",
  description: "The Diamonds audition — register, start your window, submit",
  dm_permission: false,
  options: DIAMONDS_SUBCOMMANDS.filter((one) => !isDirectorSub(one.name)),
};

/**
 * `/director`: everything only directors do, grouped by area so other areas
 * can join later. Hidden from everyone by default_member_permissions, allowed
 * for directors under Server Settings → Integrations, and checked again in each
 * handler. Today: `/director diamonds …`, the Diamonds audition's director
 * subcommands, run in #diamonds-bot as before.
 */
export const DIRECTOR_COMMAND = {
  name: "director",
  description: "Directors only",
  default_member_permissions: "0",
  dm_permission: false,
  options: [
    {
      type: ApplicationCommandOptionType.SUB_COMMAND_GROUP,
      name: "diamonds",
      description: "The Diamonds audition: scores, results, pieces, settings",
      options: DIAMONDS_SUBCOMMANDS.filter((one) => isDirectorSub(one.name)).map((one) => ({
        ...one,
        description: one.description.replace(/^Directors: /, "").replace(/^./, (c) => c.toUpperCase()),
      })),
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "roles",
      description: "Who's a director: the Director and Diamonds Director roles next to the bot's list",
      options: [
        { type: ApplicationCommandOptionType.ROLE, name: "diamonds_director_role", description: "The Diamonds Director role (dance server): who scores Diamonds", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "switched_on", description: "Let the roles decide who's a director and who scores Diamonds (off: the typed list)", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "leader_threads", description: "Add every director to each new dance's private leader thread, without a ping", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "stage_posts", description: "Post the new stage and next step in the leader thread whenever a dance's card moves on", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "edit_dance", description: "Let leaders change a posted dance: Edit dance on its sign-up panel, and /dance edit", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "add_to_lineup", description: "Let Pick dancers add someone who didn't sign up: they're signed up and tagged to finish", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "early_reminder", description: "Also remind dancers about when2dance and the deposit 3 days before the sign-up deadline", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "schedule_posts", description: "Post rehearsal changes from the booking sheet in the dance channel each morning, tagging the cast", required: false },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "reminder",
      description: "The quarterly reminder to members: lead a dance, Diamonds, M&M",
      options: [
        { type: ApplicationCommandOptionType.BOOLEAN, name: "switched_on", description: "Draft it in #directors-bot-confirmation on the 1st of Jan, Apr, Jul, Oct (on or off)", required: false },
        { type: ApplicationCommandOptionType.CHANNEL, name: "channel", description: "Where members see it when a director presses Post it", required: false, channel_types: [0, 5] },
        { type: ApplicationCommandOptionType.ROLE, name: "mention_role", description: "Tag this role with it (pick @everyone for everyone)", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "no_mention", description: "Tag nobody", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "draft_now", description: "Draft one in #directors-bot-confirmation now, for a test or to post early", required: false },
      ],
    },
  ],
};

/**
 * Dance leader tools (build step 1). Hidden from members by default: a server
 * admin allows Directors, Dance Leaders and Trial Leaders under Server
 * Settings → Integrations, and the handler checks the roles again.
 */
export const DANCE_COMMAND = {
  name: "dance",
  description: "Log your dance: keeps your dancers active, and deposits and studio costs clear",
  default_member_permissions: "0",
  dm_permission: false,
  options: [
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "new",
      description: "Start a dance: you'll see a preview before anything is posted",
      options: [
        { type: ApplicationCommandOptionType.STRING, name: "name", description: "The dance, e.g. Genie", required: true, max_length: 60 },
        { type: ApplicationCommandOptionType.STRING, name: "deadline", description: "Sign-up deadline, e.g. Jan 9", required: true },
        { type: ApplicationCommandOptionType.STRING, name: "starts", description: "First rehearsal date (projected), e.g. Jan 10", required: true },
        { type: ApplicationCommandOptionType.STRING, name: "ends", description: "Last rehearsal or filming date (projected), e.g. Feb 22", required: true },
        {
          type: ApplicationCommandOptionType.INTEGER,
          name: "paying_dancers",
          description: "How many dancers split studio costs (backups and helpers usually don't pay)",
          required: true,
          min_value: 1,
          max_value: 40,
        },
        {
          type: ApplicationCommandOptionType.INTEGER,
          name: "deposit",
          description: "Deposit per dancer, $1 to $35, or 0 for none. The list shows how many practices each covers",
          required: true,
          min_value: 0,
          max_value: 35,
          // Suggestions with the estimate, worked out from paying_dancers.
          autocomplete: true,
        },
        { type: ApplicationCommandOptionType.USER, name: "co_leader", description: "A co-leader", required: false },
        { type: ApplicationCommandOptionType.USER, name: "co_leader_2", description: "A second co-leader", required: false },
        { type: ApplicationCommandOptionType.USER, name: "supporting_leader", description: "Supporting leader (needed for trial leaders)", required: false },
        { type: ApplicationCommandOptionType.STRING, name: "dump_link", description: "Link to the dance dump post, to tag everyone who reacted", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "uses_when2dance", description: "Are dancers filling in when2dance for this dance? (default: yes)", required: false },
        { type: ApplicationCommandOptionType.STRING, name: "artist", description: "The artist, e.g. SNSD (optional; shown beside the name, and used if the channel name is taken)", required: false, max_length: 40 },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "edit",
      description: "Change a posted dance or Diamonds set (as Edit dance on its panel). Leave out what stays",
      options: [
        { type: ApplicationCommandOptionType.STRING, name: "dance", description: "The dance to change: pick it from the list", required: true, autocomplete: true },
        { type: ApplicationCommandOptionType.STRING, name: "name", description: "New name, e.g. Genie. Venmo notes with the old name still match", required: false, max_length: 60 },
        { type: ApplicationCommandOptionType.STRING, name: "deadline", description: "New sign-up deadline, e.g. Jan 9", required: false },
        { type: ApplicationCommandOptionType.STRING, name: "starts", description: "New first rehearsal date, e.g. Jan 10", required: false },
        { type: ApplicationCommandOptionType.STRING, name: "ends", description: "New last rehearsal or filming date, e.g. Feb 22", required: false },
        { type: ApplicationCommandOptionType.INTEGER, name: "paying_dancers", description: "How many dancers split studio costs", required: false, min_value: 1, max_value: 40 },
        { type: ApplicationCommandOptionType.INTEGER, name: "deposit", description: "Deposit per dancer, $1 to $35, or 0 for none. Payments so far are kept", required: false, min_value: 0, max_value: 35 },
        { type: ApplicationCommandOptionType.STRING, name: "artist", description: "The artist, e.g. SNSD, or none to take it off", required: false, max_length: 40 },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "uses_when2dance", description: "Are dancers filling in when2dance for this dance?", required: false },
        { type: ApplicationCommandOptionType.STRING, name: "dump_link", description: "Link to the dance dump post, or none to take it off", required: false },
        { type: ApplicationCommandOptionType.USER, name: "co_leader", description: "A co-leader (replaces the co-leaders now)", required: false },
        { type: ApplicationCommandOptionType.USER, name: "co_leader_2", description: "A second co-leader", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "no_co_leaders", description: "True to take off every co-leader", required: false },
        { type: ApplicationCommandOptionType.USER, name: "supporting_leader", description: "A new supporting leader (not for Diamonds sets)", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "no_supporting_leader", description: "True to take off the supporting leader", required: false },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "open_to",
          description: "Diamonds sets only: who can sign up",
          required: false,
          choices: [
            { name: "Diamonds only", value: "diamonds" },
            { name: "Anyone in the dance server", value: "anyone" },
          ],
        },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "diamonds",
      description: "Directors: start a Diamonds set (sign-ups, deposits, studio costs, roles). Preview first",
      options: [
        { type: ApplicationCommandOptionType.STRING, name: "name", description: "The set, e.g. INFINITE", required: true, max_length: 60 },
        { type: ApplicationCommandOptionType.STRING, name: "deadline", description: "Sign-up deadline, e.g. Jan 9", required: true },
        { type: ApplicationCommandOptionType.STRING, name: "starts", description: "First rehearsal date (projected), e.g. Jan 10", required: true },
        { type: ApplicationCommandOptionType.STRING, name: "ends", description: "Last rehearsal or competition date (projected), e.g. Mar 14", required: true },
        { type: ApplicationCommandOptionType.INTEGER, name: "deposit", description: "Deposit per dancer, $1 to $35, or 0 for none. Studio costs are split evenly", required: true, min_value: 0, max_value: 35 },
        { type: ApplicationCommandOptionType.STRING, name: "signup_post", description: "Link to the #perf-opportunities post the sign-ups go in (none: a new post)", required: false },
        {
          type: ApplicationCommandOptionType.STRING,
          name: "open_to",
          description: "Who can sign up (default: Diamonds only)",
          required: false,
          choices: [
            { name: "Diamonds only", value: "diamonds" },
            { name: "Anyone in the dance server", value: "anyone" },
          ],
        },
        { type: ApplicationCommandOptionType.USER, name: "co_leader", description: "A co-leader (another director, or the Diamonds coach)", required: false },
        { type: ApplicationCommandOptionType.USER, name: "co_leader_2", description: "A second co-leader", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "uses_when2dance", description: "Are dancers filling in when2dance for this set? (default: yes)", required: false },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "setup",
      description: "Directors: check what the dance tools need, and set it",
      options: [
        { type: ApplicationCommandOptionType.BOOLEAN, name: "switched_on", description: "Turn the dance tools on or off for everyone (directors can always run setup)", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "test_mode", description: "On: new dances are test dances and sign-ups go to the test channel", required: false },
        { type: ApplicationCommandOptionType.ROLE, name: "dance_leader_role", description: "The Dance Leader role", required: false },
        { type: ApplicationCommandOptionType.ROLE, name: "trial_leader_role", description: "The Trial Leader role", required: false },
        { type: ApplicationCommandOptionType.USER, name: "artistic_director", description: "The Artistic Director, added to every leader thread", required: false },
        { type: ApplicationCommandOptionType.USER, name: "artistic_director_2", description: "A second Artistic Director, if there are two", required: false },
        { type: ApplicationCommandOptionType.STRING, name: "when2dance_link", description: "Link to the when2dance sheet", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "lineup_switched_on", description: "Turn picking the lineup with the AD on or off (build step 2)", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "lock_switched_on", description: "Turn locking the lineup and the dance role on or off (build step 3)", required: false },
        { type: ApplicationCommandOptionType.STRING, name: "booking_sheet_link", description: "Link to the studio booking sheet, shown on the scheduling panel", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "calendar_switched_on", description: "Turn the booking sheet to calendar and the running cost on or off (step 4)", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "when2dance_switched_on", description: "Turn the automatic when2dance check on or off (step 5)", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "when2dance_any_highlight", description: "On: any highlight in a dance's dates ticks when2dance, old or new (no \"already up to date\" button)", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "signups_join_lineup", description: "On: Sign up ticks the dancer in the lineup until it goes to the AD; panel lists dump-post reactions", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "clear_test_dances", description: "Show every test dance and its test deposits, with one button to delete them", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "load_past_dances", description: "Match the past dances (from before the bot) to members, for Pick dancers' dance counts", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "venmo_switched_on", description: "Turn the automatic Venmo check from RISK's Gmail on or off (step 6)", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "money_switched_on", description: "Turn settling money (refunds, credit, Send to dancers) on or off (step 8)", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "finish_switched_on", description: "Turn moving to Active, the final check at Promoting and Finish dance on or off (step 7)", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "start_button_switched_on", description: "Turn the Start a dance form on or off: the bot pins its button in #dance-leader-bot", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "diamonds_switched_on", description: "Turn Diamonds sets on or off (/dance diamonds, directors only)", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "season_tabs_switched_on", description: "Booking sheet: make each new season tab a week ahead, and hide old paid-up ones", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "paid_column_switched_on", description: "Booking sheet: fill Paid with Covered, Short or Settled for the bot's dances", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "welcome_switched_on", description: "DM a welcome (Dance Leader Guidelines, the Start a dance post) to anyone newly given a leader role", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "dance_loft_checkin_switched_on", description: "DM leaders the Dance Loft check-in message 3 days before their first Dance Loft rehearsal", required: false },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "videos",
      description: "Directors: M&M videos (content sheet rows, Submit a reel, Sunday list): check or set",
      options: [
        { type: ApplicationCommandOptionType.BOOLEAN, name: "switched_on", description: "Turn M&M videos on or off", required: false },
        { type: ApplicationCommandOptionType.STRING, name: "form_link", description: "The Submit a reel Google Form link", required: false },
        { type: ApplicationCommandOptionType.CHANNEL, name: "button_channel", description: "Where to pin the Submit a reel button", required: false, channel_types: [0, 5] },
        { type: ApplicationCommandOptionType.CHANNEL, name: "reminder_channel", description: "Where the Sunday 6 PM list of unposted videos goes", required: false, channel_types: [0, 5] },
        { type: ApplicationCommandOptionType.USER, name: "tessie", description: "Who the Sunday list tags", required: false },
        { type: ApplicationCommandOptionType.STRING, name: "sheet_link", description: "The content spreadsheet (default: RISK Content Spreadsheet)", required: false },
        { type: ApplicationCommandOptionType.STRING, name: "drive_folder", description: "The Drive folder reel uploads are moved into (default: the M&M folder)", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "send_list_now", description: "Post the list of unposted videos now, to check it", required: false },
      ],
    },
  ],
};

/**
 * `/activity` (was `/majors`): the activity clock, inactive steps and removal. Directors only; the handler
 * checks again.
 */
export const ACTIVITY_COMMAND = {
  name: "activity",
  description: "The activity clock (directors)",
  default_member_permissions: "0",
  dm_permission: false,
  options: [
    { type: ApplicationCommandOptionType.SUB_COMMAND, name: "list", description: "Everyone on the activity clock, furthest along first" },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "link",
      description: "Say which Member Directory row is someone's",
      options: [
        { type: ApplicationCommandOptionType.USER, name: "member", description: "The person", required: true },
        { type: ApplicationCommandOptionType.STRING, name: "row", description: "Their name in the Member Directory", required: true, autocomplete: true },
      ],
    },
    {
      type: ApplicationCommandOptionType.SUB_COMMAND,
      name: "setup",
      description: "Check the activity clock's setup, or change it",
      options: [
        { type: ApplicationCommandOptionType.BOOLEAN, name: "switched_on", description: "Turn the activity clock (watch only) on or off", required: false },
        { type: ApplicationCommandOptionType.STRING, name: "directory_link", description: "The Member Directory sheet's link", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "run_now", description: "Work out the clock now instead of waiting for the morning", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "youtube_switched_on", description: "Count M&M work from YouTube crew lines, and put Primarily M&M rows on the clock", required: false },
        { type: ApplicationCommandOptionType.STRING, name: "youtube_channel", description: "RISK's YouTube handle, like @riskdancedmv, or own for the Apps Script account's channel", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "removal_switched_on", description: "Turn removal on or off: the directors' 3-day list with Stop, then a kick from the dance server", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "subunits_switched_on", description: "Keep the Directory's subunit column in step with the Heart/Spade/Club/Diamond roles", required: false },
        { type: ApplicationCommandOptionType.BOOLEAN, name: "steps_switched_on", description: "Turn the inactive steps on or off: heads-up, pings in #inactive-members, Inactive role", required: false },
        { type: ApplicationCommandOptionType.ROLE, name: "inactive_role", description: "The Inactive role", required: false },
        { type: ApplicationCommandOptionType.CHANNEL, name: "inactive_channel", description: "Where the pings go: pick the channel (default: one named inactive-members)", required: false, channel_types: [0, 5] },
        { type: ApplicationCommandOptionType.INTEGER, name: "removal_months", description: "Months until removal; the deadline is the 1st of that month (default 9)", required: false, min_value: 8, max_value: 24 },
        { type: ApplicationCommandOptionType.STRING, name: "youtube_forget", description: "Undo the answer for a YouTube crew name, so it's asked again", required: false },
      ],
    },
  ],
};

/** `/status`: anyone checks their own activity clock. */
export const STATUS_COMMAND = {
  name: "status",
  description: "Your activity: when you were last active and how long you have",
  dm_permission: false,
};

/** The dance guild: rank 12's auditions, rank 7's cycles, and Diamonds. */
export const DANCE_GUILD_COMMANDS = [CLUBS_COMMAND, COACH_COMMAND, CYCLE_COMMAND, DIAMONDS_COMMAND, DIRECTOR_COMMAND, DANCE_COMMAND, ACTIVITY_COMMAND, STATUS_COMMAND];

/**
 * Registered in the community guild. Everything built so far — applications,
 * decisions, interviews, drafts, email — lives there; the dance guild comes in
 * with the trainee and money ranks.
 */
export const COMMUNITY_GUILD_COMMANDS = [FORM_COMMAND, WAITLIST_COMMAND];
