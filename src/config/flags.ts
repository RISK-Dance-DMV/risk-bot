import type { Env } from "../env";

/**
 * Feature flags. Today these read KV so they can be flipped without a deploy
 * (design doc s6.5: "a Config edit, not an emergency deploy").
 *
 * TODO: back this with the Config sheet once the data seam exists. Keep every
 * caller behind isEnabled() so that swap is one function.
 */
export type Flag =
  | "applications"
  | "email_sends"
  | "bookings"
  | "trainee_program"
  | "trainee_list"
  | "attendance"
  | "cycle_closeout"
  | "graduation"
  | "auditions"
  | "quiet_pings"
  | "simulate_votes"
  | "diamonds"
  | "diamonds_dm_log"
  | "diamonds_register_post"
  | "diamonds_set_hold"
  | "diamonds_intensive_reminder"
  | "dances"
  | "dance_lineup"
  | "dance_lock"
  | "dance_calendar"
  | "dance_when2dance"
  | "dance_venmo"
  | "dance_finish"
  | "dance_money"
  | "dance_diamonds"
  | "dance_start_form"
  | "dance_w2d_any_highlight"
  | "dance_leader_welcome"
  | "dance_signup_lineup"
  | "dance_thread_directors"
  | "dance_stage_posts"
  | "dance_deposit_edit"
  | "dance_pick_add"
  | "dance_early_reminder"
  | "dance_schedule_posts"
  | "booking_sheet_auto"
  | "booking_sheet_paid"
  | "dance_loft_checkin"
  | "activity_clock"
  | "activity_youtube"
  | "activity_steps"
  | "subunit_sync"
  | "activity_removal"
  | "clubs_forms"
  | "director_roles"
  | "mm_videos"
  | "member_reminder";

const DEFAULTS: Record<Flag, boolean> = {
  applications: false,
  /**
   * "The only truly irreversible action in the system." Gates every send, and
   * every status transition that assumes an email went out. Turn on last.
   */
  email_sends: false,
  /**
   * Trainee auditions. The doc makes this depend on trainee_program (rank 7),
   * which isn't built — so the loop runs without a cycle to attribute rows to,
   * and records no cycle_id rather than inventing one.
   */
  /**
   * The booking window: which sessions need a room, and recording the ones
   * that got one. Trainee sessions only — dance bookings are typed straight
   * into the sheet and aren't read yet.
   */
  bookings: false,
  /**
   * Cycles, the availability poll and the schedule. The doc makes auditions
   * depend on this; rank 12 was built first and runs without it, recording no
   * cycle_id rather than inventing one.
   */
  trainee_program: false,
  /**
   * The trainee list: the morning check of who holds the Club role, and
   * `/coach list`, `/coach add` and `/coach edit`. Coaches only — nothing in
   * it reaches a trainee.
   */
  trainee_list: false,
  /**
   * The attendance checklist after each session, and its reminder a day later,
   * run by the 15-minute timer. Coaches only. Needs trainee_program on, and
   * the trainee list to pick people from.
   */
  attendance: false,
  /**
   * Closing a cycle with a card: the day after its last day, coaches tick who
   * completed and who is excused, and [Close cycle] adds one to each
   * trainee's counts. Off, `/cycle close` just closes, counting nothing.
   * Needs trainee_program on.
   */
  cycle_closeout: false,
  /**
   * Graduation: a card with Review & send for each graduate, which takes the
   * Club role off, gives the Graduate role in the community server and DMs
   * them. Off, graduating only changes the trainee list, as before.
   */
  graduation: false,
  auditions: false,
  /**
   * Test-only. Puts two buttons on a trainee review card that cast every
   * director's ballot at once, so a settled vote or a split can be exercised
   * without three people. Off, and meant to stay off outside testing.
   */
  simulate_votes: false,
  /**
   * Test-only. Announcements still post, and still say what happened - they
   * just stop @-mentioning anyone. For rehearsing the flow without three
   * people's phones going off. Off, and meant to stay off in a real season:
   * the whole point of an announcement is that it reaches someone.
   */
  quiet_pings: false,
  /**
   * The Diamonds comp audition (DIAMONDS.md). Off until the announcement goes
   * out — while it's off every `/diamonds` subcommand refuses, including the
   * ones a dancer runs, which is what stops anyone registering for a process
   * that hasn't been announced yet.
   */
  diamonds: false,
  /**
   * A copy of every DM the bot sends a Diamonds dancer, and of the replies that
   * carry their audition (registering, Start, taking practice), in their
   * "Name · Diamonds" thread in #audition-review,
   * so directors can read exactly what each dancer was told. No pings, no live
   * buttons. A dancer with no thread yet gets one started by the first copy.
   */
  diamonds_dm_log: false,
  diamonds_register_post: false,
  /**
   * A Diamond whose membership runs out while they're cast in a running
   * Diamonds set keeps the role until it's finished (src/diamonds/setHold.ts).
   * `/director diamonds config set_hold_switched_on`.
   */
  diamonds_set_hold: false,
  /**
   * On the 15th of every odd month, reminds the Diamonds directors in
   * #directors-bot-confirmation to book the intensive about six weeks out
   * (`src/diamonds/intensives.ts`). Switched with `/director diamonds config
   * intensive_reminder_switched_on`.
   */
  diamonds_intensive_reminder: false,
  /**
   * Dance leader tools: `/dance`, the dance card and leader thread, sign-ups
   * and deposits. While off, every `/dance` subcommand and dance button
   * refuses, so nothing new appears for leaders or dancers.
   */
  dances: false,
  /**
   * Dance tools build step 2: Pick dancers, Talk lineup over with the AD,
   * Approve lineup and Create channel & post lineup on the panel, and the
   * morning job (deadline reminder, deadline tag, AD nudge). Needs `dances`.
   */
  dance_lineup: false,
  /**
   * Dance tools build step 3: the scheduling panel, Lock lineup & create
   * dance role, Final dancers / Add a dancer / Manually adjust payment /
   * Cancel dance, the 2-day schedule reminder and the lock nudges. Needs
   * `dance_lineup`.
   */
  dance_lock: false,
  /**
   * Dance tools build step 4: the booking sheet read every 15 minutes (by an
   * Apps Script timer), the RISK Dances calendar, the running cost on the
   * panel and the over-budget tag, and (with `dance_schedule_posts`) rehearsal
   * changes posted next morning.
   * Needs `dances`.
   */
  dance_calendar: false,
  /**
   * Dance tools build step 5: the bot checks each signed-up dancer's
   * when2dance tab every 15 minutes (the Cloudflare timer) and ticks their
   * box once something in the dance's dates changes. Dancers tell the bot
   * which tab is theirs once. Off, dancers tick it themselves, as in step 1.
   * Needs `dances`.
   */
  dance_when2dance: false,
  /**
   * Dance tools build step 6: every 15 minutes (the Cloudflare timer) the bot
   * reads the last 3 days of Venmo "paid you" emails in RISK's Gmail (through
   * Apps Script), ticks deposits it can match, and asks directors in
   * #member-deposits about the rest. Replaces the Paid by Venmo button; test
   * dances get Simulate Venmo payment. Needs `dances`.
   */
  dance_venmo: false,
  /**
   * Dance tools build step 7: every 15 minutes the bot looks at which
   * category each locked dance's channel is in. On the first rehearsal day it
   * moves Confirmed to Active; in Promoting it posts the final check (the
   * leader confirms the dancers and booked studios); in Finished, once
   * confirmed, it deletes the dance role (else moves it back to Promoting).
   * Adds Finish dance to the panel. Needs `dances`, `dance_lineup`, `dance_lock`.
   */
  dance_finish: false,
  /**
   * Dance tools build step 8: settling money. At Finish, Lock (not picked) and
   * Cancel the bot posts a table in #member-deposits; a director presses Send
   * to dancers, then each dancer chooses Refund me or Keep as credit (credit
   * after 7 days). Refunds get a Sent button. Credit is offered at the next
   * sign-up. Monday summary. Needs `dances`.
   */
  dance_money: false,
  /**
   * Diamonds sets on the dance tools: `/dance diamonds` (directors
   * only), sign-ups in a #perf-opportunities post, Create dance role straight
   * from the sign-ups, songs with their own roles, and Final check / Finish
   * dance on the panel. No channel, no AD, no category moves. Needs `dances`;
   * money, Venmo, when2dance and the calendar follow their own switches.
   */
  dance_diamonds: false,
  /**
   * The booking sheet looking after itself, each morning: a new season tab
   * (January to June, July to December) a week before the season starts, and
   * old season tabs hidden once every row says Paid, Settled or Free. Never deletes
   * a tab or changes a cell in an existing one. Needs Apps Script's
   * `tidyBookingSheet` deployed.
   */
  booking_sheet_auto: false,
  /**
   * The booking sheet's Paid column for the bot's own dances, once a day:
   * Covered (deposits confirmed so far cover the studios booked so far),
   * Short (they don't) or Settled (finished, and every refund or credit
   * done). Only into an empty cell or one the bot filled that nobody changed.
   * Test, cancelled and no-deposit dances are left alone. Needs the Apps
   * Script with `tidyBookingSheet` statuses deployed, and the three values in
   * the Paid dropdown.
   */
  booking_sheet_paid: false,
  /**
   * Three days before a dance's first Dance Loft rehearsal in the booking
   * sheet (Studio & Room starting "DL"), its leader and co-leaders get the
   * check-in message to paste to dancers, by DM (the leader thread if a DM
   * fails). Once per dance.
   */
  dance_loft_checkin: false,
  /**
   * Start a dance as a form: a pinned button in #dance-leader-bot opens a
   * pop-up (page 1 required answers, page 2 optional), instead of typing
   * `/dance new`. The command keeps working. Needs `dances`.
   */
  dance_start_form: false,
  /**
   * The when2dance check ticks a dancer as soon as their tab has anything
   * highlighted in the dance's dates, old or new, instead of waiting for a
   * change; Sign up loses "My when2dance is already up to date". Needs
   * `dance_when2dance`. `/dance setup when2dance_any_highlight`.
   */
  dance_w2d_any_highlight: false,
  /**
   * A DM for anyone newly given Dance Leader or Trial Leader, pointing at the
   * Dance Leader Guidelines and the pinned Start a dance post. Checked every
   * 15 minutes; switching on notes current holders so they get nothing. Needs `dances`.
   */
  dance_leader_welcome: false,
  /**
   * Sign-ups join the lineup: the first Sign up press ticks the dancer in
   * Pick dancers, until a director has approved the lineup; the panel lists
   * who reacted on the dump post but hasn't signed up. Needs `dance_lineup`.
   * Switched on with `/dance setup signups_join_lineup`, which also saves when
   * (only sign-ups from then on join).
   */
  dance_signup_lineup: false,
  dance_thread_directors: false,
  /** A short post in the leader thread whenever the card's stage changes. `/director roles stage_posts`. */
  dance_stage_posts: false,
  /**
   * Edit dance on a posted dance's sign-up panel: basics, extras and the deposit
   * (the deposit and name only until anyone pays). `/director roles edit_dance`.
   * Named for the deposit, the first thing it could change.
   */
  dance_deposit_edit: false,
  /**
   * Pick dancers can add someone who never signed up (Alina, Dec 27): they're
   * picked, signed up, and tagged in the sign-up thread to fill in when2dance
   * and pay. `/director roles add_to_lineup`.
   */
  dance_pick_add: false,
  /**
   * A second when2dance-and-deposit reminder in the sign-up thread, 3 days
   * before the deadline, on top of the day-before one. Skipped for a dance up
   * less than 2 days. `/director roles early_reminder`.
   */
  dance_early_reminder: false,
  /**
   * The morning post in the dance channel tagging the cast when a rehearsal in
   * the booking sheet is added, moved or cancelled. Off (Alina, Dec 29): it
   * cluttered the channel, and leaders tell their dancers themselves. The
   * calendar, costs and reminders don't depend on it. Off, the bot still notes
   * each morning's state, so switching it on later doesn't post old changes.
   * `/director roles schedule_posts`.
   */
  dance_schedule_posts: false,
  /** The activity clock, part 9a: watch only (fills the Member Directory, /activity list, /status). */
  activity_clock: false,
  /**
   * M&M credit from RISK's YouTube crew lines (Videography, Editing, Social
   * Media), and "Primarily M&M" rows on the clock. Needs `activity_clock`.
   */
  activity_youtube: false,
  /**
   * The activity clock, part 9b: the directors' monthly heads-up (with Pause),
   * the Inactive role and pings in #inactive-members at 6 and 8 months, and
   * automatic unpausing. Needs `activity_clock`.
   */
  activity_steps: false,
  /**
   * The Member Directory's subunit column follows the Heart/Spade/Club/Diamond
   * roles: written when the bot changes a role, asked about each morning otherwise.
   */
  subunit_sync: false,
  /**
   * The activity clock, part 9c: removal from the dance server (a kick) at the
   * deadline or at 3 unexcused missed cycles, after the directors' 3-day list
   * with Stop. Needs `activity_clock` and `activity_steps`.
   */
  activity_removal: false,
  /**
   * Clubs auditions as buttons and forms: Propose my audition, Submit my
   * video and Ask for more time on the messages trainees already get, each
   * opening a pop-up. `/clubs` keeps working. Needs `auditions`.
   */
  clubs_forms: false,
  /**
   * Who's a director comes from the Director role (community server) instead
   * of the typed list, and Diamonds scoring is limited to the Diamonds
   * Director role (dance server). The bot copies both roles' holders every 15
   * minutes (src/config/directorRoles.ts). Off: the typed list, as before.
   */
  director_roles: false,
  /**
   * M&M videos (src/videos/): rows in the RISK Content Spreadsheet for reels
   * from the Submit a reel form, dances arriving in Promoting and ♦
   * performances arriving in Finished, the pinned Submit a reel button, and
   * the Sunday list of what's not posted yet. `/dance videos switched_on`.
   */
  mm_videos: false,
  /** The quarterly reminder to members: a draft for directors on the 1st of Jan/Apr/Jul/Oct (src/reminders/, `/director reminder`). */
  member_reminder: false,
};

export async function isEnabled(env: Env, flag: Flag): Promise<boolean> {
  // Cached at the edge for a minute, for the same reason as the director list:
  // it's read before every reply. Flipping a flag takes up to a minute.
  const raw = await env.KV.get(`config:features.${flag}`, { cacheTtl: 60 });
  if (raw === null) return DEFAULTS[flag];
  return raw === "true" || raw === "1";
}
