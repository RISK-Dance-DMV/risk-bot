# RISK bot

Cloudflare Worker + Apps Script. Currently implements **rank 6 — draft → approve
→ publish**, **rank 21 — form registration**, **rank 22 — application intake**,
**rank 23 — decision**, **rank 24 — interview** and **rank 27 — email** from
design doc v11, plus the slice of rank 0a they need.

## What's here

| Piece | File |
| --- | --- |
| Column addressing + header verification | `src/applications/fields.ts` |
| Video link extraction + share-access check | `src/applications/videos.ts` |
| Sheet deep links | `src/applications/sheetLink.ts` |
| Card rendering (dancer card / one-liner) | `src/applications/card.ts` |
| Intake orchestration + card state | `src/applications/intake.ts` |
| Daily backstop | `src/applications/backstop.ts` |
| 14-day stale-card sweep | `src/applications/stale.ts` |
| Audition submissions → card updates | `src/applications/auditions.ts` |
| Votes, final outcome, feedback | `src/applications/decision.ts` · `vote.ts` |
| `/form register` | `src/commands/formRegister.ts` |
| Command gating (three layers) | `src/commands/gate.ts` |
| Draft → approve → publish | `src/drafts/draft.ts` · `service.ts` |
| Interviews | `src/applications/interview.ts` · `interviewSlot.ts` |
| Email templates + sending | `src/email/templates.ts` · `service.ts` |
| Audit trail | `src/audit.ts` |
| Worker routes | `src/index.ts` |
| Discord REST, Ed25519 verify | `src/discord/` |
| Form trigger + sheet reads | `apps-script/Code.gs` |

**Deliberately not built:** rank 25 (digests), so nothing chases an interview
stuck at `offered`. Capacity-based waitlisting — the waitlist button exists, the
"we're full" logic doesn't. Also not built, despite appearing in §27's endpoint
list: `readDirectory` / `writeDirectory` (rank 2/3); that list is the Apps Script
surface inventory, not rank 27's work — `registerForm` came from it at rank 21 for
the same reason. No `/form status` — the register command prints the resulting
config, and reading it back later isn't wired. No autocomplete, no `/features`, no
Sheets data seam — the flag registry reads KV (`src/config/flags.ts`).

## Audition methods

Column **AL** ("Chosen audition method") splits the flow:

| Answer | Card state | Behaviour |
| --- | --- | --- |
| Existing dance video submission and interview | `open` | Reviewable on arrival. No videos in AM–AP is flagged as a problem. |
| RISK Audition process | `awaiting` | Waits on the separate audition form. No videos is expected, not flagged. Shows a closing date. |
| anything else / blank | `open` | Classified `unknown`, flagged on the card with the raw answer shown. Never guessed at. |

An `awaiting` card with no audition submission after
`config:application_audition_days` (default 14) is **closed** by the daily sweep:
the message edits in place to a visible closed state and gains a **[Reopen]**
button, which restarts the clock. This is the one auto-transition in intake —
doc §25 says nothing auto-lapses, so it was kept reversible deliberately.

**How a submission gets back to the card.** The audition form's `onFormSubmit`
notifies the Worker, which matches the submission to an application **by email** —
the audition form's email column is resolved once at registration and stored, not
re-guessed on every read. A match flips `awaiting` → `submitted`. A submission
that arrives after the card already closed reopens it as `submitted`, since the
audition did happen, just late.

A submission that matches no application, carries no email, or matches someone who
chose the video-submission route is reported to #directors-bot-confirmation once —
never silently dropped, because the visible consequence would be their card
closing on schedule.

## Rank 24 — interview

```
[Interview] → modal → draft → [Approve] sends it → interview-offered
           → they reply → [Interview Confirmed] → calendar invite → interview-scheduled
```

`interview-offered` means **we told them** — the draft-to-schedule email was
sent. The status advances only when the invitation actually goes out through
rank 6 + 27, never when it's merely written.

**There's a third state the doc doesn't list: `drafted`.** It's the gap between
writing an invitation and it going out, named for what has happened rather than
what's intended. Without it, an offer nobody approved looks identical to one that
was sent — the exact failure §24's gate exists to prevent.

| Card shows | Means |
| --- | --- |
| Interview **drafted** | ⚠️ not offered yet — approve the draft to send it |
| Interview **offered** | invitation emailed, waiting on their reply |
| Interview **scheduled** | calendar invite sent |

**The modal uses all five components** — availability (prefilled from column AQ,
reference only), date, start time, minutes, and an optional note. Date and time
are **separate explicit fields**, not the free text the doc implies, because a
calendar event can't be built from "sometime Saturday afternoon". The note is
appended to the rendered template rather than merged, so a template without a
`{{note}}` field still works and a blank note doesn't count as unfilled.

**Timezones are Apps Script's problem.** The Worker passes the literal date and
time the director typed; Apps Script builds the event in the calendar's own
timezone rather than converting twice. Optional `INTERVIEW_CALENDAR_ID` script
property, defaulting to the RISK account's own calendar.

**`[Interview Confirmed]` opens its own modal**, prefilled with the time you
offered — because the time they actually agree to often isn't it. Confirming an
unchanged time is three taps; changing it records `moved from …` on the card and
builds the event at the new time.

**`[Interview]` only appears after a unanimous yes.** The vote decides whether to
interview; a rejected or still-undecided card offers nothing, and the button
disappears once an outcome is recorded.

**Both steps are gated on `email_sends`** — the invitation is an email, and the
calendar invite emails them too. With the flag off, `[Interview Confirmed]`
records nothing and says so; the status stays `interview-offered`.

Redrafting is allowed at any point before it's scheduled — the button relabels to
*Redraft interview*. The superseded draft stays pending in #audition-review; skip
it by hand.

## Rank 27 — email

**The only truly irreversible action in the system.** Off by default and gated
twice: `features.email_sends`, and a human clicking `[Approve]` on a draft
showing the exact text.

Templates are sheet rows — `template_key | subject | body | notes` — with merge
fields written `{{name}}`. Point Apps Script at them:

| Script property | |
| --- | --- |
| `TEMPLATES_SHEET_ID` | spreadsheet holding the templates |
| `TEMPLATES_SHEET_NAME` | tab name, defaults to `Templates` |

### What each template may use

Keys and field names match loosely — case, underscores and hyphens don't matter,
so `interview_invitation` and `{{NAME}}` both work. **Any `{{…}}` the code
doesn't fill refuses the draft**, so a template can't go out half-rendered.

| Template | Fields available |
| --- | --- |
| `interview invitation` | `{{name}}` `{{slot}}` |
| `acceptance` | `{{name}}` `{{subunits}}` `{{feedback}}` `{{community_invite}}` `{{dance_invite}}` |
| `rejection with feedback` | `{{name}}` `{{feedback}}` |
| `rejection without feedback` | `{{name}}` |
| `waitlist notice` | `{{name}}` `{{subunits}}` `{{feedback}}` |

Invites are **minted per acceptance** and expire after `config:invite_days`
(default 10), so no stale link sits in a template. The two guilds need distinct
field names — `{{community_invite}}` and `{{dance_invite}}` — because identical
placeholders can't be filled differently. Minting needs `CREATE_INSTANT_INVITE`
and a target channel per guild (`CH_COMMUNITY_INVITE`, `CH_DANCE_INVITE`).

Sending goes through **rank 6**, with an email target instead of a channel:

```ts
const rendered = await renderForSend(env, "interview invitation", { name, slot });
if (!rendered.ok) return rendered.reason;

await createDraft(env, {
  kind: "interview invitation",
  content: rendered.body,
  target: { kind: "email", to: applicantEmail, subject: rendered.subject },
  confirmation: { guild: "community", channel: "audition-review" },
});
```

Same three buttons, same click gate. `[Edit]` edits the **body**; the subject
comes from the template, so changing it means editing the template.

**Rendering happens in the Worker, not Apps Script.** The doc names one
`sendTemplated` endpoint; this splits it into `readTemplates` + `sendEmail`,
because `[Edit]` requires the rendered text to exist *before* the send and to be
changeable. A director eyeballing a template that Apps Script would render later
isn't eyeballing the message.

**An unfilled merge field refuses the whole draft.** A template rendering to
`Hi {{name}}` would otherwise go to a real applicant looking exactly like that,
once. It fails before the draft exists, naming the field.

Consumer Gmail allows **100 recipients/day**. Every send returns the remaining
quota, and the bot warns in #directors-bot-confirmation at 10 left — while
there's still room to finish a round. Send failures post there too.

With the flag off, `[Approve]` on an email draft declines and the draft stays
pending. That's the intended shape: create drafts, eyeball them for a cycle, then
turn it on.

## Rank 6 — draft → approve → publish

Every message intended for humans goes through this. **No feature flag** — a
draft that couldn't be created would mean the feature above it fails silently,
which is the opposite of the point.

```ts
await createDraft(env, {
  kind: "cycle announcement",
  content: "JUN–JUL starts Saturday.",
  target: { guild: "dance", channel: "announcements" },
  confirmation: { guild: "dance", channel: "coaches-bot-confirmation" },
  referencesAt: "2026-09-12T00:00:00Z", // optional; drives the 48h re-ping
});
```

The draft posts to the confirmation channel with three buttons:

| Button | Effect |
| --- | --- |
| `[Approve]` | publishes verbatim |
| `[Edit]` | modal prefilled with the draft, publishes the edited text |
| `[Discard]` | logged, publishes nothing |

Once actioned the draft message repaints with the outcome, the buttons go, and
approved drafts link to what was published. Every click is recorded with who made
it. `custom_id`s are persistent, so a draft still works long after the 15-minute
interaction token has expired.

A draft still unactioned **48h before the date it references** re-pings its
confirmation channel — once, not daily. `config:draft_reping_hours` (default 48);
the sweep runs from `.github/workflows/drafts-sweep.yml`.

Two things to know:

- **Discord channels only.** Publishing an *email* through the same
  draft-and-click gate is rank 27, and isn't built. Rank 24's interview
  invitation needs that, so rank 24 still can't ship complete.
- **Audit goes to KV, not the Audit Log sheet.** Writing that sheet needs the
  service-account client that doesn't exist yet. Everything is behind `audit()`,
  so it's one function to redirect.
- **Double-click race.** A draft is taken out of `pending` before anything is
  published, so a second click is declined. KV is eventually consistent, so two
  clicks in the same instant can still both win. Small window, real one.

## Rank 23 — decision

`[Yes] [No] [Need to discuss] [Leave feedback]`. Every click is recorded with who
made it, and the tally shows on the card. A hold is not a vote — it blocks
settlement without counting toward either side.

**When the buttons appear** depends on whether there is anything to decide on:

| Card state | Buttons |
| --- | --- |
| `awaiting` (RISK process, nothing submitted) | Hidden. The card says voting opens when the audition arrives. |
| `submitted` (RISK process, audition in) | Live |
| `open` (existing links) | Live from the first post |
| `closed` | Hidden |

**A split vote** locks Yes/No/Discuss, mentions the directors in a *separate*
message (editing the card would notify nobody), and puts **[Final Yes] / [Final
No]** on it. The conversation happens wherever it happens; one director records
the result, and it's attributed to them on the card. Both buttons stay visible
afterwards, so pressing the other one corrects a misclick — there's no undo to
find.

**Unanimous** means every director has voted the same way, at least
`config:decision_min_votes` (default 2) of them, with no hold outstanding —
doc §11's open question 3 answered with its own suggested default.

### The terminal step

`[WELCOME TO RISK]` `[Reject from RISK]` `[Waitlist]`. Each one drafts the
matching §27 email and records the outcome; nothing is sent until someone
approves that draft, so the card reads *"acceptance drafted, not sent yet"* until
it actually goes.

Reachable **two ways**, which is doc open question 3 (*"does direct acceptance
into Hearts/Spades still exist?"*) answered **yes**:

- straight after a unanimous vote, skipping the interview
- after an interview has been scheduled

A unanimous **no** offers only Reject and Waitlist — no welcome button to
mis-tap. All three stay visible after one is chosen, so a wrong click is
corrected by pressing another.

Which rejection template gets used depends on **column P**: a clear *yes* gets
`rejection with feedback`, anything else gets `rejection without feedback`. The
quieter template is the safer one to pick wrongly.

**Waitlist is a button, not a queue.** Capacity-based waitlisting — auto-flagging
when the roster is full — needs a number that doesn't exist yet and belongs with
rank 1's roster counts.

**Feedback** is a modal, stored per director and **hidden until every director has
written theirs**, so nobody is anchored by what came before. Submitting an empty
box withdraws yours. Until then the card shows only `2 of 3 in`.

Directors are an explicit list, not a role:

```bash
npx wrangler kv:key put --binding=KV config:director_ids "111,222,333" --preview false
```

Doc §2 rules out privileged intents, and enumerating a role's members over REST
needs `GUILD_MEMBERS` — so "all directors have submitted" has no denominator
without a stated roster. An explicit ID list is also a stricter check than a role,
never a permission bit standing in for "director". With it unset, the buttons
decline and say so rather than silently accepting votes that can never settle.

## The two forms

They're separate forms, and they're wired up differently on purpose.

**The application form** is addressed by its response sheet URL, not registered.
It doesn't rotate, so opening the form, proving RISK owns it and tracking its
history buys nothing. Set the `APPLICATION_SHEET_URL` script property to the
sheet link **with the responses tab selected** — the tab is picked by the `gid` in
that URL — then run `installApplicationTrigger()` once from the Apps Script
editor. It prints the tab it found and the C/D/E headers so you can eyeball them
there rather than discovering a mismatch on the first real applicant.

**The audition form** rotates twice a year (doc §26), so it goes through
registration:

```
/form register type:audition url:<audition form url>
```

Directors only, in #directors-bot-confirmation. Gated three ways per doc §2:
`default_member_permissions: 0` hides it, hand-added overrides in Server Settings
→ Integrations grant it, and **the handler's role check is the real gate** — no
permission bit is used as a proxy for "director".

Registration inspects before it commits, so a refusal writes nothing and installs
no trigger. It refuses when:

- the form wasn't created by the RISK account (a trigger can't be installed on a
  form RISK doesn't own — the owner's address is named in the refusal)
- the form has no linked response spreadsheet
- no column looks like an email, so submissions could never be matched to an
  application

On success it installs the trigger, records the previous form's ID and the dates
it was live, and writes the new config.

Both triggers guard on the **sheet id**, not the tab name, so renaming a tab
doesn't silently stop intake.

## Dance leader tools (build step 1)

Spec: the "One process" and "Build plan" tabs of the Majors Claude Doc. Step 1
is starting a dance and sign-ups; later steps (lineup, lock, calendar,
automatic when2dance and Venmo checks, money) build on it.

- `/dance new` (Dance Leaders, Trial Leaders, directors; in #dance-leader-bot)
  needs the name, deadline, dates, paying dancers and deposit. While the
  leader picks the deposit, its suggestions show how many practices each amount
  covers for their paying dancers. Co-leaders, a supporting leader (required
  for trial leaders) and the dump link (to tag who reacted) are optional.
  `uses_when2dance` (default yes) can be set to no: dancers then have no
  when2dance step, and with no deposit too, pressing Sign up is all it takes.
  It shows a preview before anything is posted. **Post** puts the card in
  #dance-leader-bot, opens a private thread for the leader(s) and the AD with
  a pinned panel, and posts the sign-up message in #dance-coordination with a
  thread that tags whoever reacted 🔥 or 🤍 on the dump post, if given. The
  sign-up message links the when2dance sheet.
- **Sign up** (anyone) shows that dancer the dates to fill in and their
  to-dos (when2dance and the deposit, whichever the dance uses). Until steps 5 and 6, they tick when2dance and Venmo themselves (only what the dance uses);
  **Paid by Zelle** takes a screenshot. Every payment goes to the private
  #member-deposits (in the community server), where a director presses **Received**.
- **Lineup (build step 2)**, behind `config:features.dance_lineup`
  (`/dance setup lineup_switched_on`). The pinned panel has **Pick dancers**
  from the moment sign-ups open: dropdowns of everyone signed up or who
  reacted to the dump, any number. **Talk lineup over with the AD** posts it
  in the thread and tags the AD; **Approve lineup** is for the AD or a director, never
  the dance's own leaders, and changing the picks afterwards needs approving
  again. **Create channel & post lineup** makes the channel in Confirming
  Dances (`-2` if the name is taken) and posts the lineup (no pings on a test
  dance). The lineup lives in `dance-lineup:<id>`. The morning job
  (`/jobs/dances-daily`, 13:40 UTC on Cloudflare's timer) reminds people the day before the
  deadline, tags the leaders once the deadline has passed, and nudges the AD
  once a day after Talk if it isn't approved. On a **test dance** nobody is
  pinged by any dance message, the AD isn't added to the leader thread, and a
  placeholder (**@Artistic Director**) stands where the AD would be tagged.
- **Lock (build step 3)**, behind `config:features.dance_lock`
  (`/dance setup lock_switched_on`, and `booking_sheet_link` for the panel's
  link). Once the channel is made, the pinned panel becomes the scheduling
  panel: "What to do now", the green **Lock lineup & create dance role**, and
  under "Only if the lineup needs to change" **Final dancers** (a dropdown that
  saves at once), **Add a dancer not on the list** (anyone in the server),
  **Manually adjust payment** (what one dancer pays; used when money is
  settled) and **Cancel dance** (before the lock only; channel to Finished
  Dances). Lock makes a role named after the dance, gives it to the final
  dancers, moves the channel to Confirmed Dances, posts "Lineup locked", and
  lists unpicked people's deposits in #member-deposits to pay back by hand.
  After the lock the role follows Final dancers, with a note in the thread.
  The cast lives in `dance-cast:<id>`. The morning job adds a reminder two
  days after the channel and, from the first rehearsal day (the dance's start
  date until the booking sheet is read) while not locked, a daily nudge to the
  leaders, with the AD from the third day.
- **Booking sheet → calendar (build step 4)**, behind
  `config:features.dance_calendar` (`/dance setup calendar_switched_on`; needs
  `booking_sheet_link`). Every 15 minutes an Apps Script timer
  (`installDanceCalendarTrigger()`, run once) calls `/hooks/dance-bookings`:
  the Worker reads every tab with a Dance and a Date column (`readBookings`),
  and puts each row from the last 3 months on as an event in the **RISK
  Calendar** Google Calendar (`syncDanceCalendar`; the calendar is found by
  name, or by the `DANCE_CALENDAR_ID` script property). Events are titled
  "Genie rehearsal · Dance Loft", "(test)" for test dances, and each ongoing
  dance gets a colour no other ongoing dance has (`dance-calendar:colours`).
  Only events the bot made are touched, never older than 3 months. Dates with
  no year take the tab's year; a weekday that doesn't fit makes the row
  unreadable, and a bot dance's unreadable rows are pointed out on its panel.
  Times with no AM/PM are PM unless that ends before it starts. A column whose header starts
  "Where" (next to Studio & Room, for free spaces) is used for the calendar title and location
  when filled (same event, renamed). A "Type" column (after Dance) saying Filming makes the
  event "IRIS filming · Katzen"; blank or Rehearsal is a rehearsal. A filming still counts
  toward cost and the final check, but not as the first rehearsal (Active Dances, lock nudges)
  unless it is the only row. Each bot
  dance's rows (by name, from a month before its dates) are kept in
  `dance-bookings:<id>`: the panel's first line shows "Cost $230 of $200 ⚠"
  (deposit × dancers who pay), and the leaders are tagged once in the thread
  the first time it goes over (`dance-overbudget:<id>`). Since Dec 29 leaders tell their dancers
  about changes, so the posts below are off (flag `dance_schedule_posts`, `/director roles
  schedule_posts`). Off, each morning's schedule is still noted, so switching on posts only
  changes since the last morning. With it on, the morning job posts rehearsals that moved,
  were added or were cancelled since the dancers were last told in the dance
  channel (`dance-told:<id>`), tagging the role once locked and the final
  dancers before. A dance that was already scheduling when step 4 came on
  only has its schedule noted the first morning; one whose channel is made
  after gets its first rehearsals posted as new. While a dance has a row the
  bot can't read, its post waits. A sheet that reads as empty changes
  nothing. Lock nudges start on the first booked rehearsal. "Today" is the
  crew's date (`config:timezone`).
- **Automatic when2dance check (build step 5)**, behind
  `config:features.dance_when2dance` (`/dance setup when2dance_switched_on`;
  needs `when2dance_link`). when2dance has one tab per person, a column per
  day ("Sun 3/21" on row 2) and a row per half hour; free times are coloured
  in. When a dance is posted the bot notes what every tab looks like for the
  dance's dates (`dance-w2d-base:<id>:<tab>`, via Apps Script
  `readWhen2dance`), so old highlights don't count. A dancer says which tab is
  theirs once, at Sign up ("Is **Mimi** your tab?", guessed from their server
  name, or a dropdown of every tab), kept in `w2d-tab:<user>` for every dance;
  "Not my tab" changes it. The Cloudflare 15-minute timer reads the tabs of
  dancers still waiting and ticks `dance-dates:<id>:<user>` once something in
  the dance's dates changed. Fills the TEMPLATE tab already has on a row
  (shading) don't count as coloured, and hidden tabs are left out. A date
  that moved column (the sheet rolling over a month) starts again from what's
  there instead of ticking; dates that newly appear are noted as they are. A
  tab made after the dance was posted (`dance-w2d-names:<id>`) counts from
  blank; one that was there but missed at posting counts from the bot's first
  look. A saved tab that's renamed or deleted makes Sign up ask again.
  **Make my tab** copies TEMPLATE under the dancer's first name (or whole
  server name if that's taken), places it A to Z, marks it with their
  Discord id (a second press gives the same tab back), saves it as theirs and
  links it, and adds them A to Z to "Select People" (a checkbox in column A,
  the name in column B; only those two columns move down). Apps Script
  `createWhen2danceTab` is the only write to when2dance. "My
  when2dance is already up to date" ticks it by hand. The list of tab names
  (`w2d-tabs`) is re-read every 15 minutes while any sign-ups are open. Off,
  dancers tick it themselves as in step 1.
- **Automatic Venmo check (build step 6)**, behind
  `config:features.dance_venmo` (`/dance setup venmo_switched_on`). Every 15
  minutes (the Cloudflare timer) Apps Script `readVenmo` hands over the Venmo
  "paid you" emails in RISK's Gmail from the last 3 days. Each is read (who
  paid, how much, the note) and handled once (`venmo-seen:<payment>`, by
  Venmo's transaction id). The note names the dance (capitals, spaces and
  dashes ignored; the longest name wins). The payer is matched to a signed-up
  dancer: a Venmo name tied to someone before (`venmo-name:<name>`), else the
  same full name, else the only one with that first name. A full deposit is
  ticked (`dance-receipt`, by "venmo") with a line in #member-deposits.
  Anything else (no dance in the note, no matching dancer, less than the
  deposit, a second payment) is posted there for a director to pick the dance
  and who paid (`venmo-pay:<payment>`); that ticks it, signs the person up if
  they hadn't pressed Sign up, and remembers their Venmo name. **Not a
  deposit** clears it. With the check on, Sign up has no Paid by Venmo, and
  test dances get **Simulate Venmo payment** (a form with name, amount and
  note, run through the same matching, against test dances only). Apps Script
  needs Gmail permission once: run `authorizeVenmo` in the editor.
- **Categories after Lock, the final check, finishing (build step 7)**, behind
  `config:features.dance_finish` (`/dance setup finish_switched_on`). Every 15
  minutes (the Cloudflare timer) the bot reads which category each locked
  dance's channel is in (`finish.ts` rules, `finishFlow.ts`). On the first
  rehearsal day in the booking sheet it moves Confirmed to Active, once. In
  Promoting it posts the final check in the leader thread, once: Final
  dancers, booked studios, a YouTube Members reminder, and **I confirm the
  dancers and booked studios are accurate**. Confirming marks Final dancers as
  exactly who danced (the dance counts use them); changing who dances or pays
  after that means confirming again. Finished counts only when a channel
  arrives there, so dances finished by hand before step 7 are left alone. **Finish
  dance** on the panel (greyed out until confirmed), or dragging the channel
  to Finished once confirmed, deletes the dance role. Dragged to Finished
  before confirming, the bot moves it back to Promoting and tags the leader
  again. Settling the money is step 8.
- **Settling money (build step 8)**, behind `config:features.dance_money`
  (`/dance setup money_switched_on`). At Finish (step 7), Lock (people not
  picked) and Cancel, the bot posts a table in #member-deposits
  (`money.ts` rules, `moneyFlow.ts`, `dance-settle:<dance>:<kind>`): each
  dancer's deposit, share of the booking-sheet cost (set payments first, the
  rest split evenly among final dancers) and what's left. Nothing reaches a
  dancer until a director presses **Send to dancers**, which is refused (and
  the table redrawn) if the numbers changed. Each dancer with money left gets
  a DM with **Refund me** / **Keep as credit** (`dance-choice:…`; first choice
  stands; credit after 7 days). Refund me posts "Refund to send" with **Sent**,
  which tells the dancer it's on its way. Credit (`dance-credit:<user>:<entry>`, one
  key per entry; test-dance credit only counts on test dances) is offered at the next Sign up as **Use my credit**; part
  credit means the Venmo check expects only the rest. Owing money is shown to
  directors only. Mondays: a summary in #member-deposits.
- **The activity clock, part 9a (watch only)**, behind
  `config:features.activity_clock` (`/activity setup switched_on`). Each morning
  (`/jobs/dances-daily`) the bot reads the Member Directory through Apps Script
  (`readDirectory`: only Name, subunit, status, Last Active and Discord leave
  Google), links each row to a member (a filled Discord cell is believed; a
  blank one is filled with the @username only on an exact, unique name match),
  and works out months since the later of Last Active as Dancer / as M&M.
  Credits the bot sees itself: finished dances' final dancers, holding a dance
  role (the clock stands still), the past-dances list, and closed trainee
  cycles completed. Test dances never count. It writes a Last Active date only
  forward, never over a cell it can't read ("??"), and skips any cell changed
  since it read it. On the clock: Hearts, Spades, Clubs, Diamonds
  (`config:role.<name>`), not directors, coaches or Floating rows. Directors:
  `/activity list`, `/activity link`, `/activity setup` (`directory_link`,
  `run_now`; the Diamond role is set in `/director diamonds config`); anyone: `/status`. Nobody is messaged, given a
  role or removed: that's 9b and 9c.
  Paused rows are off the clock; the month the bot first sees them not Paused
  counts like activity (KV `activity:pauses`, never written to the sheet).
  New members: joining the dance server counts like activity if it was within
  6 months (Discord's join date; not written to the sheet). A blank Current
  Activity Status becomes "Active" once the row is linked and the clock says
  active. A new joiner (2 to 90 days) the name match missed gets one post in
  #directors-bot-confirmation offering the 3 newest unmatched form rows (blank
  Discord and Last Active) as buttons (`majors|link|<id>|<row>`, directors
  only; KV `activity:link-asked`); at most 5 posts a morning.
  **M&M from YouTube** (`config:features.activity_youtube`, `/activity setup
  youtube_switched_on`, `youtube_channel`): Apps Script `readYouTube` (YouTube
  Data API v3 advanced service, the account's own channel or a handle) returns
  the last year's uploads; the crew lines (Videography, Editing, Social Media;
  label on its own line, names under it) credit Last Active as M&M in the
  month posted. A name counts only when exactly one linked Directory row fits
  (full name or first name); several → one post in #directors-bot-confirmation
  with a button each (`majors|yt|…`, KV `activity:yt-answer:<key>`/`yt-asked`); an unlinked row that also fits makes it a question too; public videos only, dated when they went public;
  none → one post per name (two names a post, a member picker and Not a member; KV `activity:yt-name:<name>`, undo with `youtube_forget`), the answer counts for every video. "Primarily M&M" rows are on the clock
  without a dance role while this is on.
  **Inactive steps (9b)** (`config:features.activity_steps`, `/activity setup
  steps_switched_on`, `inactive_role`, `inactive_channel`, `removal_months`;
  `src/activity/steps.ts` rules, `stepsFlow.ts`): no DMs. The first morning
  someone is due in a month, directors get a heads-up in
  #directors-bot-confirmation listing 5, 6, 8 and 9+ month people (anyone newly due later in the month gets their own), each with a
  **Pause** button (`majors|pause|<id>`: sets the row to Paused, skips this
  month). Three days later (New York calendar days) the bot gives the Inactive
  role at 6+ months, then pings in #inactive-members (only that role can see
  it): one post per stage and deadline, 6 and 8 months only. Deadline = the 1st
  of the month they reach `removal_months` (default 9: inactive in December →
  March 1). Each step once per round of inactivity (KV `activity:steps-done`,
  `activity:headsup`). No role, no ping: a failed role add is retried next
  month. The role comes off quietly once they're active or Paused, but only
  where the bot gave it. A Paused row locked into a new dance, or with a credit
  from a month after the pause began, is set back to Active by itself.
  Removal is 9c.
  **Removal (9c)** (`config:features.activity_removal`, `/activity setup
  removal_switched_on`; `src/activity/removal.ts` rules, `removalFlow.ts`):
  Alina's answers: removal is a kick from the dance server only, and the
  Directory status becomes "Inactive (removed from dance server)"; nobody is
  messaged. Three days before a removal date (the 9b deadline), directors get a
  list in #directors-bot-confirmation with Stop (`majors|stop|<id>`, KV
  `activity:removal-stop:<id>`: until next month's list) and Pause. A date
  already past is moved to three days after the list. Clubs: every unexcused
  miss ever counts (trainee record skipped − excused); two is fine, at three
  directors get a note with Stop, three days later the Inactive role and a
  ping with the date (the next 1st, or the one after if under two weeks), then
  the list. A Stop on a Club holds until another miss. KV `activity:removal`.
  Needs Kick Members.
  **Subunit sync** (`config:features.subunit_sync`, `/activity setup
  subunits_switched_on`; `src/activity/subunits.ts` rules, `subunitsFlow.ts`):
  the Directory's "What subunit have you been admitted into?" column follows
  the Heart/Spade/Club/Diamond roles, in the sheet's words ("Heart, Club"),
  keeping each row's order and adding new ones at the end. When the bot
  changes a role (audition pass, graduation) it marks the person
  (`activity:subunit-due:<id>`, one KV write in the send) and the next morning
  writes the cell without asking; a graduate's Club comes off, leaving the
  cell blank if they hold no other subunit. Only rows whose Discord cell names the person. Any other
  difference gets one post in #directors-bot-confirmation with **Update
  Directory** (`majors|sub|<id>`, KV `activity:subunit-asked:<id>`), at most 5
  a morning. Left alone: other words in the cell ("Primarily M&M", "Here to
  help…"), Floating rows, anyone with none of the four roles. Needs the new
  Code.gs (the column is writable).
- `/dance setup` (directors) sets the Dance Leader and Trial Leader roles, the
  Artistic Director(s), the when2dance link and test mode, and checks the
  channels. Test mode names new dances `test-…`, sends sign-ups to
  #test-dance-coordination, and never pings the dump's reactors.
- Off until `config:features.dances` is `true`. `/dance` is registered hidden
  (`default_member_permissions: "0"`); allow Directors, Dance Leaders and Trial
  Leaders under Server Settings → Integrations.

## Before this can run

1. **Fill in `src/config/columns.ts`.** C/D/E are pinned by the doc, AL and AM–AP
   are set. Every other card field is `column: null` and renders as `—` with a
   warning on the card until you set its letter. `PINNED_HEADER_MATCH` holds
   plausible guesses, not verified values — check them against the live form.

## Setup

The response sheet URL is in `wrangler.toml` under `[vars]`, not a secret —
Google controls access by sharing, and the gid is read from it so cards deep-link
to the right tab. Paste the link with the **responses tab selected**; a link
copied from a different tab sends every card's [Sheet row] button to the wrong
place at the right row number.

**Cloudflare**

```bash
npx wrangler kv namespace create KV
```

Put the returned ids in `wrangler.toml`, then set the **real** secrets — Discord
and guild IDs are not secrets and live in `wrangler.toml` under `[vars]`:

```bash
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put APPS_SCRIPT_URL
npx wrangler secret put APPS_SCRIPT_SECRET
npx wrangler secret put INBOUND_SECRET
```

A secret shadows a `[vars]` entry of the same name, so if you ever set an ID as a
secret, `npx wrangler secret delete <NAME>` it.

Set the Discord app's Interactions Endpoint URL to `https://<worker>/interactions`.

**Discord commands**

```bash
npm run register
```

Commands register to the **community** guild — everything built so far
(applications, decisions, interviews, drafts, email) runs there. The dance guild
arrives with the trainee and money ranks.

Then grant directors access in Server Settings → Integrations → RISK bot. Those
overrides hang off the command's ID, so the script uses POST (which upserts by
name and keeps the ID) rather than a bulk overwrite.

Invite the bot with your doc §2's permissions, plus `View Channel`:

```
https://discord.com/oauth2/authorize?client_id=<app id>&permissions=562984581672018&scope=bot+applications.commands
```

**Apps Script** — paste `apps-script/Code.gs` into a script owned by the RISK
account. Set script properties `APPS_SCRIPT_SECRET`, `INBOUND_SECRET`,
`WORKER_URL`, `APPLICATION_SHEET_URL`. Deploy as a web app: **Execute as me**,
**Anyone**. Don't set the `forms.*` properties by hand — `/form register` writes
those.

**Wire up the two forms.** Nothing reads a sheet until both are done:

```
run installApplicationTrigger() once from the Apps Script editor
/form register type:audition url:<audition form url>
```

`APPLICATION_SHEET_URL` appears twice on purpose — in Apps Script it's the data
source, in `wrangler.toml` it's what the `[Sheet row]` buttons link to. Same URL,
two jobs.

**GitHub Actions** — repo secrets `WORKER_URL` and `INBOUND_SECRET`.

**Turn it on** (off by default):

```bash
npx wrangler kv:key put --binding=KV config:features.applications true --preview false
```

> **KV syntax is version-dependent and fails quietly.** On wrangler 3 it's
> `kv:key` with `--preview false`; wrangler 4 uses `kv key` with `--remote`.
> Using the wrong one prints a help page and exits 0, so nothing is written and
> nothing looks wrong. Always read back what you wrote:
>
> ```bash
> npx wrangler kv:key list --binding=KV --preview false
> ```

## Notes on choices

- **No `googleapis`.** It's Node-only and doesn't run on Workers. The sheet is
  read through Apps Script, which also keeps applicant email and personal data
  behind the RISK account rather than a service account.
- **The notifier sends only a row number.** No applicant data in the webhook body.
- **`[Open row]` defers first.** The 3s interaction budget won't cover an Apps
  Script round trip. The `custom_id` carries the row, so it still works after the
  15-minute token expires.
- **Channel names, never IDs.** Resolved at use, cached in KV, re-resolved on 404.
- **Link checks are unauthenticated on purpose.** "Can someone with the link open
  this?" is the reviewer's actual question; reviewers use their own accounts, not
  RISK's. YouTube goes through oEmbed, so unlisted passes and private doesn't.
- **Unrecognised applicant types and audition methods are shown, not guessed.**
  Under-surfacing an applicant is the worse failure.
- **Card state lives in KV** (`app:carded:<row>`), which is against the grain of
  "KV is idempotency + caches". It's the pragmatic home until rank 23 gives
  applications a sheet. Noted as a TODO in `intake.ts`.
- **The close clock starts when the card is posted**, not at the form timestamp.
  A row recovered late by the backstop therefore gets its full window, which errs
  toward giving the applicant more time.

```bash
npm test && npm run typecheck
```
