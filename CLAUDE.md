# RISK Bot — working rules

The RISK dance group's Discord bot: applications, trainee auditions, training
cycles and the Diamonds audition. Its maintainer works on it often from a
phone and is not a programmer — explain in plain words, show what a dancer or
director will actually see, and ask before deciding anything that changes how
the process works.

## Where the truth is

- **The code and its tests are the truth.** The docs below lag behind it.
- `README.md` — the applications side (intake, decisions, interviews, email)
  and what each file does.
- `DIAMONDS.md` — the Diamonds spec and the reasons behind it. `DIAMONDS-FLOW.md`,
  `DIAMONDS-RUBRIC.md` and `DIAMONDS-TEST.md` walk through it. `DIAMONDS-MESSAGES.md`
  is out of date: the wording review lives in a Claude Doc ("Diamonds: Every
  Message the Bot Sends") and was applied in PR #16.
- The original design doc (v11, "ranks") is outside the repo. README section
  numbers (§25, §27…) refer to it.

## How it runs

- **A Cloudflare Worker, not Node.** Nothing Node-only (`googleapis` included)
  in `src/`. Code must run on fetch + WebCrypto.
- **Storage is Cloudflare KV.** No compare-and-set, about one write per second
  per key, and reads can be up to ~60s stale. Anything two directors can do at
  once must merge, not overwrite: see `putMerged` / `putPatched` in
  `src/diamonds/flow.ts`. Moving Diamonds to D1 is planned.
- **Google Sheets are read through Apps Script** (`src/appsScript.ts` ↔
  `apps-script/Code.gs`), never a service account. All sheet access goes
  through that bridge.
- **Deploys are automatic.** Every push to `main` runs typecheck, tests and
  `wrangler deploy` (`.github/workflows/deploy.yml`). Daily jobs run on
  Cloudflare's timer (`DAILY_BATCHES` in `src/index.ts`, `[triggers]` in
  `wrangler.toml`), one batch a minute: applications 13:20, trainees 13:21,
  Diamonds 13:40, drafts 13:41, dances 13:42, activity (clock, steps,
  removal, and the quarterly member reminder) 13:43 UTC. A failure is posted to directors. The GitHub workflows
  for them are by-hand only. Another Cloudflare timer runs every 15 minutes (`[triggers]` in
  `wrangler.toml`, `scheduled` in `src/index.ts`): the attendance checklist,
  which must follow a session's end closely, the dance when2dance check, the dance Venmo check, the dance category check (step 7), putting back any pinned button post someone deleted (`src/pinnedPosts.ts`), the welcome DM for new Dance Leaders and Trial Leaders (`src/dances/leaderWelcomeFlow.ts`, flag `dance_leader_welcome`), copying the Director and Diamonds Director roles' holders (`src/config/directorRoles.ts`, flag `director_roles`), and the M&M videos check with its Sunday list and Friday reminder (`src/videos/videosFlow.ts`, flag `mm_videos`). The dance booking
  sheet has its own 15-minute timer in Apps Script, which calls
  `/hooks/dance-bookings`.
- **Slash commands are GUILD commands, never global.** After changing a
  definition in `src/commands/definitions.ts`, re-register by dispatching the
  deploy workflow with `register=true`:
  `gh api -X POST repos/RISK-Dance-DMV/risk-bot/actions/workflows/deploy.yml/dispatches -f ref=main -f 'inputs[register]=true'`
  `test/definitions.test.ts` checks every handled subcommand is registered.

## Map

| Area | Where |
| --- | --- |
| Worker routes, Discord verify | `src/index.ts`, `src/discord/` |
| Applications | `src/applications/`, `src/drafts/`, `src/email/` |
| Trainee auditions (`/clubs`, and `/coach reopen`; the same steps as buttons and forms, flag `clubs_forms`, in `clubsButtons.ts` · `clubsForms.ts`) | `src/trainees/` |
| Trainee list (morning check, `/coach list` · `add` · `edit`; `/coach setup` holds the trainee switches) | `src/trainees/roster.ts` (rules) · `rosterFlow.ts` · `coachHandlers.ts` |
| Training cycles: dates and next cycle (`cycle.ts`, `cycleFlow.ts`) · what trainees see about the schedule (`announce.ts`) · attendance checklist (`attendance.ts` rules, `attendanceFlow.ts`) · closing a cycle and counting who completed (`closeout.ts` rules, `closeoutFlow.ts`) · `/cycle` (`cycleHandlers.ts`) | `src/cycles/` |
| Diamonds: rules (pure) · flow (does things) · cards/messages · buttons and commands | `src/diamonds/audition.ts` · `flow.ts` · `card.ts` · `handlers.ts` |
| Diamonds pinned Register and Where am I in the process? buttons, with the Register form (flag `diamonds_register_post`, `/director diamonds config register_buttons_switched_on`) | `src/diamonds/registerPost.ts` (rules) · `registerPostFlow.ts` |
| Dance leader tools (`/dance`, the dance card, sign-ups, deposits): rules · flow · buttons and commands. Spec: "One process" and "Build plan" tabs of the Majors Claude Doc | `src/dances/dance.ts` · `danceFlow.ts` · `danceHandlers.ts` |
| Start a dance as a form (pinned button in #dance-leader-bot, two-page pop-up, flag `dance_start_form`) · pinned button posts any part can keep (`src/discord/pinnedPost.ts`, `src/pinnedPosts.ts`) | `src/dances/startForm.ts` (rules) · `startFormFlow.ts` |
| Dance lineup (step 2: Pick dancers, AD approval, the dance channel, the morning job) | `src/dances/lineup.ts` (rules) · `lineupFlow.ts` |
| Dance lock (step 3: scheduling panel, Lock lineup & dance role, Final dancers, Cancel, lock nudges) | `src/dances/lock.ts` (rules) · `lockFlow.ts` |
| Dance booking sheet (step 4: RISK Calendar, running cost, rehearsal-change posts) | `src/dances/bookings.ts` (rules) · `bookingsFlow.ts` · Apps Script `readBookings`, `syncDanceCalendar`, `danceBookingsTick` |
| Booking sheet looking after itself (season tabs and hiding, flag `booking_sheet_auto`; Paid column Covered/Short/Settled, `booking_sheet_paid`; Dance Loft check-in DM, `dance_loft_checkin`). Spec: "Booking revamp spec" tab of the studio booking Claude Doc | `src/dances/bookingSheet.ts` (rules) · `bookingSheetFlow.ts` · Apps Script `tidyBookingSheet` |
| Dance when2dance check (step 5: which tab is theirs, ticking on a change) | `src/dances/when2dance.ts` (rules) · `when2danceFlow.ts` · Apps Script `readWhen2dance` |
| Dance Venmo check (step 6: Venmo emails from Gmail, matching, #member-deposits asks, Simulate Venmo payment) | `src/dances/venmo.ts` (rules) · `venmoFlow.ts` · Apps Script `readVenmo` |
| Dance final check (step 7: moving to Active, the final check at Promoting, Finish dance) | `src/dances/finish.ts` (rules) · `finishFlow.ts` |
| Dance money (step 8: the table in #member-deposits, Send to dancers, Refund me / Keep as credit, Sent, credit at sign-up, Monday summary) | `src/dances/money.ts` (rules) · `moneyFlow.ts` |
| Activity clock (step 9a, watch only: Member Directory Discord/Last Active columns, `/activity list` · `link` · `setup`, `/status`): rules · flow · commands. Apps Script `readDirectory`, `writeDirectory` | `src/activity/clock.ts` · `clockFlow.ts` · `clockHandlers.ts` |
| Inactive steps (step 9b: directors' heads-up with Pause, Inactive role, pings in #inactive-members, automatic unpause) | `src/activity/steps.ts` (rules) · `stepsFlow.ts` |
| Removal (step 9c: the directors' 3-day list with Stop, the kick, Clubs at 3 unexcused misses) | `src/activity/removal.ts` (rules) · `removalFlow.ts` |
| Subunit sync (Directory subunit column follows the roles; written on audition pass and graduation, asked about otherwise) | `src/activity/subunits.ts` (rules) · `subunitsFlow.ts` |
| Shared by trainees and Diamonds: asking for time, read-back digest and one-send-at-a-time, the Review & send form | `src/auditions/extensions.ts`, `send.ts`, `sendForm.ts` |
| A card with a thread under it | `src/discord/cards.ts` |
| Long messages split for Discord | `src/discord/split.ts` |
| M&M videos (flag `mm_videos`, `/dance videos`): rows in the RISK Content Spreadsheet for Submit a reel form answers, dances arriving in Promoting and ♦ performances arriving in Finished; a tab per year; the pinned Submit a reel button, re-posted on Fridays; uploads moved into the M&M Drive folder; the Sunday 6 PM list of what has no Upload Date and isn't Dropped (Edit Status means edited: raw reels start at Editor Needed, edited ones at Completed). Apps Script `readContent`, `addContent` | `src/videos/videos.ts` (rules) · `videosFlow.ts` |
| Quarterly reminder to members (lead a dance, Diamonds, M&M): a draft in #directors-bot-confirmation on the 1st of Jan/Apr/Jul/Oct with Post it and Edit the words, nudge after 3 days, never posts by itself (flag `member_reminder`, `/director reminder`) | `src/reminders/quarterly.ts` (rules, words) · `quarterlyFlow.ts` |
| Feature flags, directors, settings · who's a director by role (`/director roles`, flag `director_roles`: Director role = directors, Diamonds Director role = who scores Diamonds) | `src/config/` · `directorRoles.ts` |

## Hard constraints

- **Never put a secret in a file, a shell command, or a commit.** If a step
  needs one, stop and tell the maintainer to do it themselves.
- **Every feature flag defaults to OFF.** New features ship behind one, so they
  can be tried and switched off without a deploy.
- **Nothing reaches a dancer without a director reading it first.** Results go
  out only through Review & send: the whole message in an editable box, a
  digest of what was read carried with it, refused if anything moved.
- **Dancers are mid-audition.** Every change must work for records written by
  older code (e.g. Round 0's single shared `document`). Say what happens to
  people already in progress before merging.
- Build one rank at a time. If a task seems to need a later rank's feature,
  stop and say so.

## How we work

- **Short spec first** for anything that changes behaviour: a few lines of how
  it should work, which the maintainer marks right or wrong before code is written.
- **One feature per pull request, opened straight against `main`.** Never stack
  PRs on each other's branches — merging those lands in the wrong branch.
- **An independent review before every merge** (a fresh agent given the diff,
  not your conclusions), findings fixed, then a plain risk summary for the maintainer:
  what changes for dancers and directors, and what to check once it's live.
- **Tests:** `npm test` (includes random-sequence tests). Every pull request
  runs typecheck and tests automatically (`.github/workflows/check.yml`). For more runs:
  `FUZZ_SEEDS=2000 npx vitest run test/diamondsFuzz.test.ts`; add
  `FUZZ_STATS=1` to see which steps ran. New behaviour gets a test, and a step
  in the fuzz test when it's something directors or dancers do.
