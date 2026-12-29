/**
 * RISK bot — Apps Script side (design doc ranks 21, 22, 27).
 *
 * Owned by the RISK account. Deploy as a web app: Execute as **me**, access
 * **Anyone**. Because "Anyone" is required for the Worker to reach it, doPost
 * verifies the shared secret BEFORE doing anything else.
 *
 * Script properties (File > Project settings > Script properties):
 *   APPS_SCRIPT_SECRET    - long random string; Worker -> here
 *   INBOUND_SECRET        - long random string; here -> Worker
 *   WORKER_URL            - https://risk-bot.<subdomain>.workers.dev
 *   APPLICATION_SHEET_URL - the application responses, tab picked by its gid
 *   TEMPLATES_SHEET_ID    - spreadsheet holding the email templates
 *   TEMPLATES_SHEET_NAME  - its tab name (default "Templates")
 *   INTERVIEW_CALENDAR_ID - optional; defaults to the RISK account's own calendar
 *   DANCE_CALENDAR_ID     - optional; the RISK Dances calendar is otherwise found by its name
 *
 * The application form is addressed by that URL and wired up by running
 * installApplicationTrigger() once. The audition form rotates twice a year, so it
 * goes through /form register instead, which writes these - don't set them by hand:
 *   forms.audition, forms.audition.history
 */

var MAX_ROWS = 500;
var MAX_HISTORY = 20;

var HANDLERS = {
  application: "onApplicationFormSubmit",
  audition: "onAuditionFormSubmit",
};

var HOOK_PATHS = {
  application: "/hooks/application-submit",
  audition: "/hooks/audition-submit",
};

function props_() {
  return PropertiesService.getScriptProperties();
}

function constantTimeEquals_(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function reply_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function fail_(message) {
  throw new Error(message);
}

// ------------------------------------------------------------ form registry

function getFormConfig_(type) {
  var raw = props_().getProperty("forms." + type);
  return raw ? JSON.parse(raw) : null;
}

function getHistory_(type) {
  var raw = props_().getProperty("forms." + type + ".history");
  return raw ? JSON.parse(raw) : [];
}

/** Extracts the form id from any Google Forms URL shape. */
function formIdFromUrl_(url) {
  var m = String(url || "").match(/\/forms\/d\/(?:e\/)?([\w-]+)/);
  return m ? m[1] : null;
}

/**
 * Locates the response tab by asking each sheet which form feeds it, rather than
 * guessing at "Form Responses 1" - a spreadsheet can hold several.
 */
function findResponseSheet_(spreadsheet, formId) {
  var sheets = spreadsheet.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    var linked = null;
    try {
      linked = sheets[i].getFormUrl();
    } catch (err) {
      linked = null;
    }
    if (linked && formIdFromUrl_(linked) === formId) return sheets[i];
  }
  return null;
}

/**
 * The application responses, addressed by sheet URL rather than by registering
 * the form.
 *
 * The application form doesn't rotate the way the audition form does, so opening
 * it, proving RISK owns it and tracking its history buys nothing. The tab comes
 * from the gid in the URL, so pasting the link with the responses tab selected is
 * the whole configuration.
 */
function applicationSheet_() {
  var url = props_().getProperty("APPLICATION_SHEET_URL");
  if (!url) {
    fail_(
      "APPLICATION_SHEET_URL script property is not set — paste the response sheet's URL with the responses tab selected"
    );
  }

  var id = spreadsheetIdFrom_(url);
  if (!id) fail_("APPLICATION_SHEET_URL doesn't look like a Google Sheets URL");

  var ss = SpreadsheetApp.openById(id);
  var gidMatch = url.match(/[?#&]gid=(\d+)/);
  if (!gidMatch) return ss.getSheets()[0];

  var gid = Number(gidMatch[1]);
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].getSheetId() === gid) return sheets[i];
  }
  fail_("no tab with gid " + gid + ' in "' + ss.getName() + '"');
}

function sheetForType_(type) {
  if (type === "application") return applicationSheet_();

  var cfg = getFormConfig_(type);
  if (!cfg) fail_("no " + type + " form registered — run /form register first");
  var ss = SpreadsheetApp.openById(cfg.destinationId);
  var sheet = ss.getSheetByName(cfg.sheetName);
  if (!sheet) {
    fail_(
      "registered " + type + ' tab "' + cfg.sheetName + '" no longer exists — re-register the form'
    );
  }
  return sheet;
}

// ---------------------------------------------------------------- web app

function doPost(e) {
  var body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return reply_({ ok: false, error: "bad JSON" });
  }

  // Verify before doing anything else.
  if (!constantTimeEquals_(String(body.secret || ""), props_().getProperty("APPS_SCRIPT_SECRET"))) {
    return reply_({ ok: false, error: "unauthorized" });
  }

  var params = body.params || {};
  try {
    switch (body.action) {
      case "readApplications":
        return reply_({ ok: true, data: readRows_("application", params) });
      case "readAuditions":
        return reply_({ ok: true, data: readRows_("audition", params) });
      case "getForms":
        return reply_({ ok: true, data: getForms_() });
      case "inspectForm":
        return reply_({ ok: true, data: inspectForm_(params) });
      case "commitForm":
        return reply_({ ok: true, data: commitForm_(params) });
      case "readTemplates":
        return reply_({ ok: true, data: readTemplates_() });
      case "sendEmail":
        return reply_({ ok: true, data: sendEmail_(params) });
      case "createInterviewEvent":
        return reply_({ ok: true, data: createInterviewEvent_(params) });
      case "readBookings":
        return reply_({ ok: true, data: readBookings_(params) });
      case "tidyBookingSheet":
        return reply_({ ok: true, data: tidyBookingSheet_(params) });
      case "syncDanceCalendar":
        return reply_({ ok: true, data: syncDanceCalendar_(params) });
      case "readWhen2dance":
        return reply_({ ok: true, data: readWhen2dance_(params) });
      case "createWhen2danceTab":
        return reply_({ ok: true, data: createWhen2danceTab_(params) });
      case "readVenmo":
        return reply_({ ok: true, data: readVenmo_(params) });
      case "readDirectory":
        return reply_({ ok: true, data: readDirectory_(params) });
      case "readYouTube":
        return reply_({ ok: true, data: readYouTube_(params) });
      case "writeDirectory":
        return reply_({ ok: true, data: writeDirectory_(params) });
      case "readContent":
        return reply_({ ok: true, data: readContent_(params) });
      case "addContent":
        return reply_({ ok: true, data: addContent_(params) });
      default:
        return reply_({ ok: false, error: "unknown action: " + body.action });
    }
  } catch (err) {
    return reply_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function getForms_() {
  return {
    application: getFormConfig_("application"),
    audition: getFormConfig_("audition"),
  };
}

/**
 * params: { rows?: number[], fromRow?: number, limit?: number }
 * Returns display values so dates and numbers arrive as the text a human sees.
 */
function readRows_(type, params) {
  return readSheet_(sheetForType_(type), params);
}

function readSheet_(sheet, params) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return { headers: [], rows: [] };

  var headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0];
  var out = [];

  if (params.rows && params.rows.length) {
    for (var i = 0; i < params.rows.length; i++) {
      var r = Number(params.rows[i]);
      if (!(r >= 2) || r > lastRow) continue;
      out.push({ row: r, values: sheet.getRange(r, 1, 1, lastCol).getDisplayValues()[0] });
    }
    return { headers: headers, rows: out };
  }

  var from = Math.max(2, Number(params.fromRow || 2));
  if (from > lastRow) return { headers: headers, rows: [] };
  var limit = Math.min(Number(params.limit || MAX_ROWS), MAX_ROWS);
  var count = Math.min(limit, lastRow - from + 1);

  var block = sheet.getRange(from, 1, count, lastCol).getDisplayValues();
  for (var j = 0; j < block.length; j++) {
    out.push({ row: from + j, values: block[j] });
  }
  return { headers: headers, rows: out };
}

// ------------------------------------------------------ rank 21: registration

/**
 * Read-only inspection. Writes nothing and installs nothing, so the Worker can
 * verify headers and refuse before anything is committed.
 */
function inspectForm_(params) {
  var url = String(params.url || "");
  var formId = formIdFromUrl_(url);
  if (!formId) fail_("that doesn't look like a Google Forms URL");

  var form;
  try {
    form = FormApp.openByUrl(url);
  } catch (err) {
    fail_(
      "couldn't open the form as the RISK account. It must be created by RISK — " +
        "a trigger can't be installed on a form RISK doesn't own. (" + err + ")"
    );
  }

  // Ownership: the doc's constraint, checked before anything is written.
  var owner = null;
  try {
    owner = DriveApp.getFileById(form.getId()).getOwner();
  } catch (err) {
    owner = null;
  }
  var me = Session.getEffectiveUser().getEmail();
  var ownerEmail = owner ? owner.getEmail() : null;
  if (ownerEmail && me && ownerEmail !== me) {
    fail_(
      "that form is owned by " + ownerEmail + ", not " + me +
        ". Create the new form from the RISK account and re-run."
    );
  }

  var destinationId;
  try {
    destinationId = form.getDestinationId();
  } catch (err) {
    destinationId = null;
  }
  if (!destinationId) fail_("that form has no linked response spreadsheet yet");

  var ss = SpreadsheetApp.openById(destinationId);
  var sheet = findResponseSheet_(ss, form.getId());
  if (!sheet) {
    fail_("couldn't find the response tab for that form in " + ss.getName());
  }

  var lastCol = sheet.getLastColumn();
  var headers = lastCol > 0 ? sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0] : [];

  return {
    formId: form.getId(),
    formTitle: form.getTitle(),
    formUrl: form.getPublishedUrl(),
    destinationId: destinationId,
    spreadsheetName: ss.getName(),
    sheetName: sheet.getName(),
    headers: headers,
    responseCount: Math.max(0, sheet.getLastRow() - 1),
  };
}

/**
 * Commits a registration: installs the trigger, records the previous form's id
 * and the dates it was live, then writes the new config.
 */
function commitForm_(params) {
  var type = String(params.type || "");
  var handler = HANDLERS[type];
  if (!handler) fail_("unknown form type: " + type);
  if (type === "application") {
    fail_(
      "the application sheet is configured by the APPLICATION_SHEET_URL script property, not by registering the form — run installApplicationTrigger() once after setting it"
    );
  }
  if (!params.formId || !params.destinationId || !params.sheetName) {
    fail_("commitForm needs formId, destinationId and sheetName");
  }

  var previous = getFormConfig_(type);
  var now = new Date().toISOString();

  installTrigger_(handler, params.destinationId);

  if (previous && previous.formId !== params.formId) {
    var history = getHistory_(type);
    history.unshift({
      formId: previous.formId,
      formUrl: previous.formUrl,
      destinationId: previous.destinationId,
      registeredAt: previous.registeredAt,
      retiredAt: now,
    });
    props_().setProperty(
      "forms." + type + ".history",
      JSON.stringify(history.slice(0, MAX_HISTORY))
    );
  }

  var config = {
    formId: params.formId,
    formTitle: params.formTitle || "",
    formUrl: params.formUrl || "",
    destinationId: params.destinationId,
    sheetName: params.sheetName,
    registeredAt: now,
  };
  if (params.emailColumn) config.emailColumn = params.emailColumn;

  props_().setProperty("forms." + type, JSON.stringify(config));
  return { config: config, previous: previous };
}

function installTrigger_(handler, destinationId) {
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].getHandlerFunction() === handler) ScriptApp.deleteTrigger(existing[i]);
  }
  var ss = SpreadsheetApp.openById(destinationId);
  ScriptApp.newTrigger(handler).forSpreadsheet(ss).onFormSubmit().create();
}

/**
 * Run once from the Apps Script editor after setting APPLICATION_SHEET_URL.
 *
 * Reports the tab and the C/D/E headers it found so they can be eyeballed here,
 * rather than discovered when the first real application silently reads pronouns
 * as names. The Worker re-checks them at the start of every job regardless.
 */
function installApplicationTrigger() {
  var sheet = applicationSheet_();
  var lastCol = sheet.getLastColumn();
  var headers = lastCol > 0 ? sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0] : [];

  installTrigger_(HANDLERS.application, sheet.getParent().getId());

  var summary = {
    spreadsheet: sheet.getParent().getName(),
    tab: sheet.getName(),
    responses: Math.max(0, sheet.getLastRow() - 1),
    C_email: headers[2] || "(empty)",
    D_applicantType: headers[3] || "(empty)",
    E_name: headers[4] || "(empty)",
  };
  console.log("application intake wired up: " + JSON.stringify(summary, null, 2));
  return summary;
}

// ----------------------------------------------------------- form notifiers

/**
 * Sends only the row number - the webhook payload carries no applicant data.
 * A failure here is expected to be invisible; that is what the Worker's daily
 * backstop and reconcile exist for.
 */
function notifyWorker_(path, payload) {
  var url = props_().getProperty("WORKER_URL");
  var secret = props_().getProperty("INBOUND_SECRET");
  if (!url || !secret) {
    console.error("WORKER_URL or INBOUND_SECRET not set");
    return;
  }
  try {
    var res = UrlFetchApp.fetch(url.replace(/\/$/, "") + path, {
      method: "post",
      contentType: "application/json",
      headers: { "X-RISK-Secret": secret },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() >= 300) {
      console.error("notifier HTTP " + res.getResponseCode() + ": " + res.getContentText());
    }
  } catch (err) {
    console.error("notifier threw: " + err);
  }
}

/**
 * Both handlers guard on the tab: two forms can land in one spreadsheet, and a
 * spreadsheet trigger fires for every form feeding it. Compared by sheet id
 * rather than name, so renaming the tab doesn't silently stop intake.
 */
function handleSubmit_(type, e) {
  if (!e || !e.range) {
    console.error(type + " submit fired without a range");
    return;
  }

  var expected = null;
  try {
    expected = sheetForType_(type);
  } catch (err) {
    console.error(type + " submit: " + err);
    return;
  }
  if (e.range.getSheet().getSheetId() !== expected.getSheetId()) return;

  notifyWorker_(HOOK_PATHS[type], { row: e.range.getRow() });
}

function onApplicationFormSubmit(e) {
  handleSubmit_("application", e);
}

function onAuditionFormSubmit(e) {
  handleSubmit_("audition", e);
}

// ------------------------------------------------------------ rank 27: email

/**
 * Templates as sheet rows: template_key | subject | body | notes.
 * Rendering happens in the Worker so a director can eyeball and edit the exact
 * text before it goes anywhere.
 */
/**
 * Pulls a spreadsheet id out of whatever was pasted - a bare id or a full URL.
 *
 * A property called ...SHEET_ID invites pasting the URL from the address bar,
 * and openById's failure ("Illegal spreadsheet id or key") doesn't say that's
 * what happened.
 */
function spreadsheetIdFrom_(value) {
  var text = String(value || "").trim();
  var fromUrl = text.match(/\/spreadsheets\/d\/([\w-]+)/);
  return fromUrl ? fromUrl[1] : text;
}

function templatesSheet_() {
  var raw = props_().getProperty("TEMPLATES_SHEET_ID");
  if (!raw) fail_("TEMPLATES_SHEET_ID is not set");

  var id = spreadsheetIdFrom_(raw);
  var ss;
  try {
    ss = SpreadsheetApp.openById(id);
  } catch (err) {
    fail_(
      "couldn't open the templates spreadsheet from TEMPLATES_SHEET_ID. Paste the " +
        "sheet's URL or its id (the long string between /d/ and /edit). (" + err + ")"
    );
  }

  var name = props_().getProperty("TEMPLATES_SHEET_NAME") || "Templates";
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    var tabs = ss.getSheets().map(function (s) { return s.getName(); });
    fail_(
      'templates tab "' + name + '" not found in "' + ss.getName() +
        '". Tabs present: ' + tabs.join(", ") +
        '. Set TEMPLATES_SHEET_NAME to one of them.'
    );
  }
  return sheet;
}

function readTemplates_() {
  return readSheet_(templatesSheet_(), { fromRow: 2, limit: MAX_ROWS });
}

/**
 * Sends as the RISK account, because the deployment executes as its owner.
 *
 * Consumer Gmail allows 100 recipients/day; the remaining quota comes back with
 * every send so the Worker can warn before it runs out mid-round.
 */
function sendEmail_(params) {
  var to = String(params.to || "").trim();
  var subject = String(params.subject || "").trim();
  var body = String(params.body || "");

  if (!to) fail_("sendEmail needs a recipient");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) fail_('"' + to + '" is not an email address');
  if (!subject) fail_("sendEmail needs a subject");
  if (!body.trim()) fail_("sendEmail needs a body");

  var remaining = MailApp.getRemainingDailyQuota();
  if (remaining < 1) {
    fail_("Gmail's daily send quota is used up; try again tomorrow");
  }

  MailApp.sendEmail({ to: to, subject: subject, body: body, name: "RISK" });

  return { to: to, remainingQuota: MailApp.getRemainingDailyQuota() };
}

// -------------------------------------------------------- rank 24: interviews

/**
 * Creates the interview event and invites the applicant.
 *
 * This runs here, not through the service account: a service account cannot add
 * guests without domain-wide delegation.
 *
 * The Worker sends startsAt, an absolute instant it resolved against
 * config:timezone, so the event does not depend on this project's ambient
 * timezone setting. date/time are still accepted for an older caller, and are
 * built in the script's own timezone as before.
 */
function createInterviewEvent_(params) {
  var date = String(params.date || "");
  var time = String(params.time || "");
  // Matches DEFAULT_MINUTES in the Worker. The Worker always sends one; a
  // fallback that disagreed would book a different meeting than the card shows.
  var minutes = Number(params.durationMinutes || 60);
  var guest = String(params.guestEmail || "").trim();
  var extra = params.guests || [];

  if (!(minutes > 0 && minutes <= 480)) fail_("duration must be 1-480 minutes");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(guest)) fail_('"' + guest + '" is not an email address');

  var start;
  if (params.startsAt) {
    start = new Date(String(params.startsAt));
    if (isNaN(start.getTime())) fail_("couldn't read startsAt: " + params.startsAt);
  } else {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail_("date must be YYYY-MM-DD");
    if (!/^\d{2}:\d{2}$/.test(time)) fail_("time must be HH:MM");
    var parts = date.split("-");
    var clock = time.split(":");
    start = new Date(
      Number(parts[0]),
      Number(parts[1]) - 1,
      Number(parts[2]),
      Number(clock[0]),
      Number(clock[1]),
      0
    );
    if (isNaN(start.getTime())) fail_("couldn't build a date from " + date + " " + time);
  }
  var end = new Date(start.getTime() + minutes * 60 * 1000);

  var calendarId = props_().getProperty("INTERVIEW_CALENDAR_ID");
  var calendar = calendarId
    ? CalendarApp.getCalendarById(calendarId)
    : CalendarApp.getDefaultCalendar();
  if (!calendar) fail_("interview calendar not found: " + calendarId);

  // Everyone who should be in the room, deduped - Calendar takes one
  // comma-separated string.
  var invited = [guest];
  for (var i = 0; i < extra.length; i++) {
    var one = String(extra[i] || "").trim();
    if (one && invited.indexOf(one) === -1) invited.push(one);
  }

  var event = calendar.createEvent(String(params.title || "RISK interview"), start, end, {
    guests: invited.join(","),
    sendInvites: true,
    description: String(params.description || ""),
  });

  return {
    eventId: event.getId(),
    startsAt: start.toISOString(),
    endsAt: end.toISOString(),
    timeZone: calendar.getTimeZone(),
    guests: invited,
  };
}

// ------------------------------------- dance leader tools, step 4: bookings

/**
 * Every tab of the studio booking sheet that has a "Dance" and a "Date"
 * header, as display text. The Worker reads the dates and times: they're
 * typed by hand ("Friday, 6/5", "7:30"), and its readers are tested there.
 */
function readBookings_(params) {
  var id = spreadsheetIdFrom_(params.spreadsheet);
  if (!id) fail_("no booking sheet given");
  var ss = SpreadsheetApp.openById(id);
  var tabs = [];
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    var sheet = sheets[i];
    var lastRow = Math.min(sheet.getLastRow(), MAX_BOOKING_ROWS);
    var lastCol = Math.min(sheet.getLastColumn(), 26);
    if (lastRow < 2 || lastCol < 1) continue;
    var headers = sheet.getRange(1, 1, 1, lastCol).getDisplayValues()[0].map(function (h) {
      return String(h).trim().toLowerCase();
    });
    // The same test as findColumns in the Worker.
    if ((headers.indexOf("dance") === -1 && headers.indexOf("dance name") === -1) || headers.indexOf("date") === -1) continue;
    if (sheet.getLastRow() > MAX_BOOKING_ROWS) fail_('The tab "' + sheet.getName() + '" has more than ' + MAX_BOOKING_ROWS + " rows; the bot reads only that many. Move old rows to another file.");
    var rows = sheet.getRange(1, 1, lastRow, lastCol).getDisplayValues();
    while (rows.length > 1 && rows[rows.length - 1].join("").trim() === "") rows.pop();
    tabs.push({ tab: sheet.getName(), rows: rows });
  }
  return { tabs: tabs };
}

/**
 * The booking sheet looking after itself (bookingSheetFlow.ts in the Worker).
 *
 * params.newTabs: [{ name, copyFrom }]. Each is a copy of the tab copyFrom,
 * put first, with every typed value below the header cleared and its notes
 * removed; formulas (the Cost column), dropdowns, colours and widths stay.
 * The "ALL Members" column is left out: nothing reads it. A tab already
 * called name is left alone.
 *
 * params.hide: tab names to hide. Never the last visible tab.
 *
 * Never deletes a tab and never changes a cell in an existing tab.
 */
function tidyBookingSheet_(params) {
  var started = Date.now();
  var id = spreadsheetIdFrom_(params.spreadsheet);
  if (!id) fail_("no booking sheet given");
  // One run at a time: two at once would both make the same tab.
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) fail_("the booking sheet is being tidied by another run; try again in a minute");
  try {
    var ss = SpreadsheetApp.openById(id);
    var out = { created: [], hidden: [], statuses: [], notes: [] };
    var newTabs = params.newTabs || [];
    for (var i = 0; i < newTabs.length; i++) {
      var name = String(newTabs[i].name);
      if (ss.getSheetByName(name)) continue;
      var from = ss.getSheetByName(String(newTabs[i].copyFrom));
      if (!from) fail_('No tab called "' + newTabs[i].copyFrom + '" to copy for ' + name + ".");
      var copy = from.copyTo(ss);
      try {
        // Cleared while it still has the "Copy of" name, renamed last: a copy
        // that fails halfway is removed, never left holding the old season's
        // bookings under the new season's name.
        clearSeasonCopy_(copy, out.notes, name);
        if (copy.isSheetHidden()) copy.showSheet();
        copy.setName(name);
      } catch (e) {
        try { ss.deleteSheet(copy); } catch (e2) { /* left as "Copy of ..."; the bot doesn't read it as a season */ }
        fail_('Making "' + name + '" failed (' + e + "). Nothing was left behind; it will be tried again tomorrow.");
      }
      // First in the tab bar, or right after the Spaces tab, which always stays first.
      ss.setActiveSheet(copy);
      ss.moveActiveSheet(1);
      var spaces = ss.getSheetByName("Spaces");
      if (spaces) {
        ss.setActiveSheet(spaces);
        ss.moveActiveSheet(1);
      }
      out.created.push(name);
    }
    var hide = params.hide || [];
    for (var j = 0; j < hide.length; j++) {
      var sheet = ss.getSheetByName(String(hide[j]));
      if (!sheet) continue;
      if (!sheet.isSheetHidden()) {
        var visible = ss.getSheets().filter(function (s) { return !s.isSheetHidden(); }).length;
        if (visible <= 1) continue;
        sheet.hideSheet();
      }
      out.hidden.push(sheet.getName());
    }
    writeStatuses_(ss, params.statuses || [], out, started);
    return out;
  } finally {
    lock.releaseLock();
  }
}

/** A new season tab: formulas, dropdowns and colours kept; typed values, notes and the ALL Members column gone. */
function clearSeasonCopy_(copy, notes, name) {
  var lastRow = copy.getLastRow();
  var lastCol = copy.getLastColumn();
  if (lastRow >= 2 && lastCol >= 1) {
    var body = copy.getRange(2, 1, lastRow - 1, lastCol);
    // Formulas kept, everything typed cleared ("" empties a cell).
    body.setFormulas(body.getFormulas());
    body.clearNote();
  }
  // The copied tab may carry a filter (Winter 2027 is a Table that hides
  // Paid rows). Its rows are empty now, so the filter hides nothing, but
  // rows hidden by hand in the old tab stay hidden in a copy: show them.
  try { if (copy.getMaxRows() > 1) copy.showRows(1, copy.getMaxRows()); } catch (e) { /* filtered rows: the filter decides */ }
  var heads = copy.getRange(1, 1, 1, Math.max(lastCol, 1)).getDisplayValues()[0];
  for (var c = heads.length - 1; c >= 0; c--) {
    if (!/^all members/i.test(String(heads[c]).trim())) continue;
    try {
      copy.deleteColumn(c + 1);
    } catch (e) {
      // A Table can refuse; then the column stays, emptied, and directors are told.
      if (copy.getMaxRows() > 1) copy.getRange(2, c + 1, copy.getMaxRows() - 1, 1).clearContent();
      notes.push('In "' + name + '", the column "' + heads[c] + '" could not be removed (' + e + "); it was emptied instead.");
    }
  }
}

/**
 * Paid cells for the bot's own dances. A cell is written only if its row
 * still has the Dance and Date text the bot read, the cell is empty or still
 * holds what the bot wrote there (its note), and the Paid dropdown, if any,
 * offers the value. Each tab is read once.
 */
function writeStatuses_(ss, statuses, out, started) {
  var byTab = {};
  for (var k = 0; k < statuses.length; k++) (byTab[statuses[k].tab] = byTab[statuses[k].tab] || []).push(statuses[k]);
  var missing = {};
  for (var tabName in byTab) {
    if (Date.now() - started > CALENDAR_BUDGET_MS) {
      out.notes.push("Ran out of time filling the Paid column; the rest is done tomorrow.");
      return;
    }
    var tab = ss.getSheetByName(tabName);
    if (!tab || tab.getLastRow() < 2 || tab.getLastColumn() < 1) continue;
    var values = tab.getRange(1, 1, tab.getLastRow(), tab.getLastColumn()).getDisplayValues();
    var head = values[0].map(function (h) { return String(h).trim().toLowerCase(); });
    var paidCol = head.indexOf("paid");
    var danceCol = -1;
    for (var h = 0; h < head.length; h++) if (head[h] === "dance" || head[h] === "dance name") { danceCol = h; break; }
    var dateCol = head.indexOf("date");
    if (paidCol < 0 || danceCol < 0 || dateCol < 0) continue;
    var paidRange = tab.getRange(1, paidCol + 1, values.length, 1);
    var notesCol = paidRange.getNotes();
    var rules = paidRange.getDataValidations();
    var writes = byTab[tabName];
    for (var n = 0; n < writes.length; n++) {
      var w = writes[n];
      var r = Number(w.row) - 1;
      if (r < 1 || r >= values.length) continue;
      var line = values[r];
      // The row moved or changed since the bot read it: leave it for tomorrow.
      if (String(line[danceCol]).trim() !== String(w.dance) || String(line[dateCol]).trim() !== String(w.date)) continue;
      var now = String(line[paidCol]).trim();
      if (now && notesCol[r][0] !== BOT_STATUS_NOTE + now) continue;
      var rule = rules[r][0];
      if (rule && rule.getCriteriaType() === SpreadsheetApp.DataValidationCriteria.VALUE_IN_LIST) {
        var allowed = rule.getCriteriaValues()[0] || [];
        if (allowed.indexOf(String(w.status)) < 0) {
          missing[w.status] = true;
          continue;
        }
      }
      var cell = tab.getRange(r + 1, paidCol + 1);
      cell.setValue(String(w.status));
      cell.setNote(BOT_STATUS_NOTE + w.status);
      out.statuses.push(w.dance + " (" + tabName + " row " + w.row + "): " + w.status);
    }
  }
  var names = Object.keys(missing);
  if (names.length) out.notes.push("The Paid dropdown doesn't offer " + names.join(", ") + ", so those cells were left empty. Add Covered, Short and Settled to it.");
}

/** The note on a Paid cell the bot filled. Matches STATUS_NOTE in src/dances/bookingSheet.ts. */
var BOT_STATUS_NOTE = "Set by RISK Bot: ";

var DANCE_EVENT_TAG = "riskKey";
var MAX_BOOKING_ROWS = 3000;
/** The Worker gives up after 25 seconds; this stops well before. */
var CALENDAR_BUDGET_MS = 15000;

/**
 * Makes the bot's events on the RISK Dances calendar match params.events,
 * between params.from and params.until. Only events carrying the bot's tag
 * are touched, so events people add by hand are left alone, and so are the
 * bot's own events from before params.from (the past stays as it was).
 *
 * One run at a time (a script lock: a run that finds another going returns
 * at once), and it stops after about 15 seconds with more: true; the next run
 * carries on. The first run on a full sheet can take a few.
 */
function syncDanceCalendar_(params) {
  var started = Date.now();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) return { created: 0, updated: 0, deleted: 0, more: true, busy: true };
  try {
    var calendarId = props_().getProperty("DANCE_CALENDAR_ID");
    var calendar = calendarId ? CalendarApp.getCalendarById(calendarId) : null;
    if (!calendar) {
      var byName = CalendarApp.getCalendarsByName(String(params.calendarName || "RISK Calendar"));
      calendar = byName.length ? byName[0] : null;
    }
    if (!calendar) {
      fail_('No calendar called "' + params.calendarName + '" in the RISK Google account. Create it in Google Calendar first.');
    }
    var from = new Date(String(params.from));
    var until = new Date(String(params.until));
    if (isNaN(from.getTime()) || isNaN(until.getTime())) fail_("bad from/until");

    var existing = {};
    var extras = [];
    var handmade = [];
    var events = calendar.getEvents(from, until);
    for (var i = 0; i < events.length; i++) {
      var key = events[i].getTag(DANCE_EVENT_TAG);
      if (!key) {
        // All-day events ("Loco filming day") aren't rehearsals.
        if (!events[i].isAllDayEvent()) {
          handmade.push({ title: " " + danceWords_(events[i].getTitle()) + " ", start: events[i].getStartTime().getTime(), end: events[i].getEndTime().getTime() });
        }
        continue;
      }
      // Events that began before the window are the past: never touched.
      if (events[i].getStartTime().getTime() < from.getTime()) continue;
      if (existing[key]) extras.push(events[i]);
      else existing[key] = events[i];
    }

    var out = { created: 0, updated: 0, deleted: 0, more: false };
    var outOfTime = function () {
      if (Date.now() - started > CALENDAR_BUDGET_MS) {
        out.more = true;
        return true;
      }
      return false;
    };

    // A rehearsal someone already put on by hand (the dance's name, as whole
    // words, in its title, at an overlapping time; not all-day) isn't added,
    // and the bot's copy goes.
    var list = (params.events || []).filter(function (want) {
      var name = danceWords_(want.dance || "");
      if (name.replace(/ /g, "").length < 2) return true;
      name = " " + name + " ";
      var s = new Date(want.startsAt).getTime();
      var e = new Date(want.endsAt).getTime();
      for (var h = 0; h < handmade.length; h++) {
        if (handmade[h].title.indexOf(name) !== -1 && handmade[h].start < e && s < handmade[h].end) {
          out.handmade = (out.handmade || 0) + 1;
          return false;
        }
      }
      return true;
    });
    var wanted = {};
    for (var j = 0; j < list.length; j++) wanted[list[j].key] = true;

    for (var x = 0; x < extras.length; x++) {
      if (outOfTime()) return out;
      extras[x].deleteEvent();
      out.deleted++;
    }
    for (var k in existing) {
      if (wanted[k]) continue;
      if (outOfTime()) return out;
      existing[k].deleteEvent();
      out.deleted++;
    }
    for (var n = 0; n < list.length; n++) {
      var want = list[n];
      var start = new Date(want.startsAt);
      var end = new Date(want.endsAt);
      if (isNaN(start.getTime()) || isNaN(end.getTime())) continue;
      // Outside the window it would never be found again, and be made anew every run.
      if (start.getTime() < from.getTime() || start.getTime() >= until.getTime()) continue;
      var have = existing[want.key];
      if (have) {
        var changed = false;
        if (have.getTitle() !== want.title) { if (outOfTime()) return out; have.setTitle(want.title); changed = true; }
        if (have.getLocation() !== want.location) { if (outOfTime()) return out; have.setLocation(want.location); changed = true; }
        if (have.getDescription() !== want.description) { if (outOfTime()) return out; have.setDescription(want.description); changed = true; }
        if (have.getStartTime().getTime() !== start.getTime() || have.getEndTime().getTime() !== end.getTime()) {
          if (outOfTime()) return out;
          have.setTime(start, end);
          changed = true;
        }
        if (String(have.getColor()) !== String(want.colorId)) { if (outOfTime()) return out; have.setColor(String(want.colorId)); changed = true; }
        if (changed) out.updated++;
        continue;
      }
      if (outOfTime()) return out;
      var made = calendar.createEvent(want.title, start, end, {
        location: want.location,
        description: want.description,
      });
      try {
        made.setTag(DANCE_EVENT_TAG, want.key);
        made.setColor(String(want.colorId));
      } catch (err) {
        // Untagged, the bot would never find it again and would make another
        // every run: take it back out, and the next run tries again.
        made.deleteEvent();
        throw err;
      }
      out.created++;
    }
    return out;
  } finally {
    lock.releaseLock();
  }
}

/** Lower-case words, punctuation dropped: "Genie (SNSD)" → "genie snsd". Matched as whole words, so "Up" doesn't match "setup". */
function danceWords_(text) {
  return String(text || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Every 15 minutes: asks the Worker to read the booking sheet and update the calendar. */
function danceBookingsTick() {
  notifyWorker_("/hooks/dance-bookings", {});
}

/** Run once from the editor: starts the 15-minute booking sheet check. */
function installDanceCalendarTrigger() {
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].getHandlerFunction() === "danceBookingsTick") ScriptApp.deleteTrigger(existing[i]);
  }
  ScriptApp.newTrigger("danceBookingsTick").timeBased().everyMinutes(15).create();
  console.log("Booking sheet check runs every 15 minutes.");
}

// ------------------------------------- dance leader tools, step 5: when2dance

/** Tabs that aren't a person's: the instructions, the blank copy, and the leaders' compare tabs. */
var WHEN2DANCE_SKIP = /^(read ?me|template)$|compar|select/i;
var WHEN2DANCE_MAX_ROWS = 80;
/** The Worker gives up after 25 seconds; this stops well before. */
var WHEN2DANCE_BUDGET_MS = 15000;

/**
 * The when2dance sheet, for the Worker's check. Each person's tab has one
 * column per day, headed like "Sun 3/21" on row 2, and one row per half
 * hour from row 3; free times are coloured in.
 *
 * params.dates: the days wanted, as "M/D". params.tabs: which tabs to read
 * (omit for every tab; [] for just the list of names). For each tab read,
 * gives each wanted day found on it with its column and the rows that are
 * coloured. "Coloured" is any fill but white and but the fills the TEMPLATE
 * tab already has on that row (shaded night hours and the like). Hidden tabs
 * are left out. Only reads: nothing is changed.
 *
 * Stops after about 15 seconds with more: true; tabs not reached are left out.
 */
function readWhen2dance_(params) {
  var started = Date.now();
  var id = spreadsheetIdFrom_(params.spreadsheet);
  if (!id) fail_("no when2dance sheet given");
  var ss = SpreadsheetApp.openById(id);
  var wanted = {};
  (params.dates || []).forEach(function (d) {
    wanted[String(d)] = true;
  });
  var only = null;
  if (params.tabs) {
    only = {};
    params.tabs.forEach(function (t) {
      only[String(t)] = true;
    });
  }
  var names = [];
  var people = [];
  var template = null;
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    var name = sheets[i].getName();
    if (/^template$/i.test(name.trim())) template = sheets[i];
    if (WHEN2DANCE_SKIP.test(name.trim()) || sheets[i].isSheetHidden()) continue;
    names.push(name);
    if (!only || only[name]) people.push(sheets[i]);
  }
  var tabs = [];
  var more = false;
  if (!people.length || !Object.keys(wanted).length) return { names: names, tabs: tabs, more: more };

  // The template's own fills, row by row: not a person's colouring.
  var plain = {};
  if (template && template.getLastColumn() > 1 && template.getLastRow() >= 3) {
    var tRows = Math.min(template.getLastRow(), WHEN2DANCE_MAX_ROWS) - 2;
    var tBg = template.getRange(3, 2, tRows, template.getLastColumn() - 1).getBackgrounds();
    for (var tr = 0; tr < tBg.length; tr++) {
      plain[tr + 3] = {};
      for (var tc = 0; tc < tBg[tr].length; tc++) plain[tr + 3][String(tBg[tr][tc]).toLowerCase()] = true;
    }
  }

  for (var p = 0; p < people.length; p++) {
    var sheet = people[p];
    if (Date.now() - started > WHEN2DANCE_BUDGET_MS) {
      more = true;
      break;
    }
    var lastCol = sheet.getLastColumn();
    var lastRow = Math.min(sheet.getLastRow(), WHEN2DANCE_MAX_ROWS);
    var days = {};
    if (lastCol >= 2 && lastRow >= 3) {
      var header = sheet.getRange(2, 1, 1, lastCol).getDisplayValues()[0];
      var cols = {};
      var first = 0;
      var last = 0;
      for (var c = 0; c < header.length; c++) {
        var m = String(header[c]).match(/(\d{1,2})\/(\d{1,2})/);
        if (!m) continue;
        var label = Number(m[1]) + "/" + Number(m[2]);
        if (!wanted[label] || cols[label]) continue;
        cols[label] = c + 1;
        if (!first || c + 1 < first) first = c + 1;
        if (c + 1 > last) last = c + 1;
      }
      if (first) {
        var bg = sheet.getRange(3, first, lastRow - 2, last - first + 1).getBackgrounds();
        Object.keys(cols).forEach(function (label) {
          var col = cols[label] - first;
          var rows = [];
          for (var r = 0; r < bg.length; r++) {
            var colour = String(bg[r][col] || "").toLowerCase();
            if (!colour || colour === "#ffffff" || colour === "white") continue;
            if (plain[r + 3] && plain[r + 3][colour]) continue;
            rows.push(r + 3);
          }
          days[label] = { c: cols[label], r: rows.join(",") };
        });
      }
    }
    tabs.push({ tab: sheet.getName(), days: days });
  }
  return { names: names, tabs: tabs, more: more };
}

/**
 * Makes a dancer's when2dance tab: a copy of TEMPLATE named with the first
 * of params.names no tab has yet (Sheets ignores case), placed among the
 * people's tabs A to Z, and marked with params.userId. A tab already marked
 * with that user (made by an earlier press the Worker gave up waiting for)
 * is given back instead of making another. Also adds them to "Select
 * People". The only things the bot ever changes in when2dance. Gives back
 * every person's tab name too.
 */
function createWhen2danceTab_(params) {
  var userId = String(params.userId || "");
  if (!/^\d{5,25}$/.test(userId)) fail_("no user given");
  var wanted = (params.names || []).map(function (n) {
    return String(n || "").trim();
  }).filter(function (n) {
    return n && n.length <= 50 && !WHEN2DANCE_SKIP.test(n) && n.charAt(0) !== "'";
  });
  if (!wanted.length) fail_("that name can't be a tab");
  var id = spreadsheetIdFrom_(params.spreadsheet);
  if (!id) fail_("no when2dance sheet given");
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) fail_("the bot is busy with the sheets right now; press Make my tab again in a minute");
  try {
    var ss = SpreadsheetApp.openById(id);
    var sheets = ss.getSheets();
    var template = null;
    var taken = {};
    for (var i = 0; i < sheets.length; i++) {
      var sh = sheets[i];
      if (/^template$/i.test(sh.getName().trim())) template = sh;
      taken[sh.getName().toLowerCase()] = true;
      var marks = sh.getDeveloperMetadata();
      for (var k = 0; k < marks.length; k++) {
        if (marks[k].getKey() === "w2dOwner" && marks[k].getValue() === userId) {
          addToSelectPeople_(ss, sh.getName());
          return { tab: sh.getName(), gid: sh.getSheetId(), made: false, names: when2danceNames_(ss) };
        }
      }
    }
    if (!template) fail_("when2dance has no TEMPLATE tab to copy");
    var name = null;
    for (var w = 0; w < wanted.length; w++) {
      if (!taken[wanted[w].toLowerCase()]) {
        name = wanted[w];
        break;
      }
    }
    if (!name) return { tab: null, gid: 0, made: false, names: when2danceNames_(ss) };
    var sheet = template.copyTo(ss);
    try {
      sheet.setName(name);
      sheet.showSheet();
      sheet.addDeveloperMetadata("w2dOwner", userId);
      // A to Z among the people's tabs: before the first one that sorts after
      // it, or else just after the last person (before Comparing Schedules
      // and Select People).
      var all = ss.getSheets();
      var position = 0;
      var lastPerson = -1;
      for (var j = 0; j < all.length; j++) {
        var other = all[j];
        if (other.getSheetId() === sheet.getSheetId() || other.isSheetHidden() || WHEN2DANCE_SKIP.test(other.getName().trim())) continue;
        lastPerson = j;
        if (!position && other.getName().toLowerCase() > name.toLowerCase()) position = j + 1;
      }
      if (!position && lastPerson >= 0) position = lastPerson + 2;
      if (position) {
        ss.setActiveSheet(sheet);
        ss.moveActiveSheet(position);
      }
    } catch (err) {
      ss.deleteSheet(sheet);
      throw err;
    }
    addToSelectPeople_(ss, name);
    return { tab: name, gid: sheet.getSheetId(), made: true, names: when2danceNames_(ss) };
  } finally {
    lock.releaseLock();
  }
}

/** Every person's tab, as readWhen2dance_ lists them. */
function when2danceNames_(ss) {
  return ss.getSheets().filter(function (sh) {
    return !WHEN2DANCE_SKIP.test(sh.getName().trim()) && !sh.isSheetHidden();
  }).map(function (sh) {
    return sh.getName();
  });
}

/**
 * Adds a name to the "Select People" tab, A to Z: a checkbox in column A and
 * the name in column B. Only columns A and B move down, so the Compare
 * Schedules controls beside them stay where they are. Best-effort: the tab
 * is already made, so a problem here is only logged.
 */
function addToSelectPeople_(ss, name) {
  try {
    var sheet = null;
    var sheets = ss.getSheets();
    for (var i = 0; i < sheets.length; i++) if (/^select people$/i.test(sheets[i].getName().trim())) sheet = sheets[i];
    if (!sheet) return;
    var last = Math.max(sheet.getLastRow(), 1);
    var names = sheet.getRange(1, 2, last, 1).getDisplayValues();
    var end = 0;
    while (end < names.length && String(names[end][0]).trim() !== "") end++;
    for (var r = 0; r < end; r++) if (String(names[r][0]).trim().toLowerCase() === name.toLowerCase()) return;
    var row = end + 1;
    for (var k = 0; k < end; k++) {
      if (String(names[k][0]).trim().toLowerCase() > name.toLowerCase()) {
        row = k + 1;
        break;
      }
    }
    if (row <= end) sheet.getRange(row, 1, 1, 2).insertCells(SpreadsheetApp.Dimension.ROWS);
    sheet.getRange(row, 1).insertCheckboxes().setValue(false);
    sheet.getRange(row, 2).setValue(name);
  } catch (err) {
    console.error("couldn't add " + name + " to Select People: " + err);
  }
}

/* -------------------------------------------------------------------------- */
/* Dance tools step 6: Venmo deposits                                          */
/* -------------------------------------------------------------------------- */

/**
 * params: { days: number }
 * The Venmo "paid you" emails in this account's Gmail from the last few days
 * (at most 7), as plain text. The Worker reads and matches them; nothing here
 * changes the mailbox.
 */
function readVenmo_(params) {
  var days = Math.max(1, Math.min(7, Number(params.days) || 3));
  // Venmo's subject is "Mia Park paid $35.00 to your Venmo account. …" (older ones: "Mia Park paid you $35.00").
  var threads = GmailApp.search('from:venmo.com subject:paid newer_than:' + days + 'd', 0, 100);
  var since = Date.now() - days * 24 * 60 * 60 * 1000;
  var emails = [];
  threads.forEach(function (thread) {
    thread.getMessages().forEach(function (m) {
      if (m.getDate().getTime() < since) return;
      if (!/venmo\.com>?\s*$/i.test(m.getFrom())) return;
      // Someone paying RISK, not RISK paying someone ("You paid …").
      if (!/ paid /i.test(m.getSubject()) || /^\s*you paid/i.test(m.getSubject())) return;
      // Gmail's own check that Venmo really sent it. The bot only ticks verified
      // payments by itself; anything else goes to the directors.
      var auth = String(m.getHeader("Authentication-Results") || "");
      emails.push({
        id: m.getId(),
        date: m.getDate().toISOString(),
        subject: m.getSubject(),
        body: String(m.getPlainBody() || "").slice(0, 4000),
        verified: /dkim=pass[^;]*header\.[di]=@?([a-z0-9-]+\.)*venmo\.com/i.test(auth),
      });
    });
  });
  return { emails: emails };
}

/**
 * Run this once from the editor after pasting step 6, so Google asks for
 * permission to read Gmail. It only counts the Venmo emails it can see.
 */
function authorizeVenmo() {
  Logger.log("Venmo emails in the last 3 days: " + readVenmo_({ days: 3 }).emails.length);
}

/* -------------------------------------------------------------------------- */
/* Member Directory (activity clock, step 9)                                   */
/* -------------------------------------------------------------------------- */

/**
 * The Member Directory's columns the activity clock uses, found by their
 * header so a moved or added column doesn't break anything. Only these
 * columns are sent to the Worker: nothing else in the sheet (phone numbers,
 * birthdays, emails) leaves Google.
 */
var DIRECTORY_COLUMNS = {
  name: function (h) { return h === "name"; },
  subunit: function (h) { return h.indexOf("what subunit") === 0; },
  status: function (h) { return h === "current activity status"; },
  lastDancer: function (h) { return h === "last active as dancer"; },
  lastMM: function (h) { return h === "last active as m&m"; },
  discord: function (h) { return h === "discord"; },
};
/** The only columns writeDirectory may change. */
// Current Activity Status: the bot only ever writes "Active" into a blank cell (a new form row).
var DIRECTORY_WRITABLE = ["discord", "last active as dancer", "last active as m&m", "current activity status", "what subunit have you been admitted into?"];
var MAX_DIRECTORY_ROWS = 2000;

function directorySheet_(spreadsheet) {
  var id = spreadsheetIdFrom_(spreadsheet);
  if (!id) fail_("no Member Directory given");
  var sheets = SpreadsheetApp.openById(id).getSheets();
  for (var i = 0; i < sheets.length; i++) {
    var lastCol = sheets[i].getLastColumn();
    if (lastCol < 1) continue;
    var headers = sheets[i].getRange(1, 1, 1, lastCol).getDisplayValues()[0].map(function (h) {
      return String(h).trim().toLowerCase();
    });
    if (headers.indexOf("name") !== -1 && headers.indexOf("discord") !== -1 && headers.indexOf("last active as dancer") !== -1) {
      return { sheet: sheets[i], headers: headers };
    }
  }
  fail_('No tab in the Member Directory has "Name", "Discord" and "Last Active as Dancer" columns.');
}

function readDirectory_(params) {
  var found = directorySheet_(params.spreadsheet);
  var sheet = found.sheet;
  var cols = {};
  for (var key in DIRECTORY_COLUMNS) {
    cols[key] = -1;
    for (var c = 0; c < found.headers.length; c++) {
      if (DIRECTORY_COLUMNS[key](found.headers[c])) { cols[key] = c; break; }
    }
  }
  var lastRow = Math.min(sheet.getLastRow(), MAX_DIRECTORY_ROWS);
  var rows = [];
  if (lastRow >= 2) {
    var values = sheet.getRange(2, 1, lastRow - 1, found.headers.length).getDisplayValues();
    for (var r = 0; r < values.length; r++) {
      var out = { row: r + 2 };
      for (var k in cols) out[k] = cols[k] === -1 ? "" : String(values[r][cols[k]]);
      if (out.name.trim() || out.discord.trim()) rows.push(out);
    }
  }
  return { tab: sheet.getName(), rows: rows };
}

/**
 * Writes cells by row and column header. Each write carries what the cell
 * said, and the row's Name, when the Worker read them; it is skipped if
 * either is different now (someone edited the cell, or sorted or inserted
 * rows): a person's edit wins, and nobody's dates land in someone else's row.
 * The sheet is read once, so a long first run stays quick.
 */
function writeDirectory_(params) {
  var found = directorySheet_(params.spreadsheet);
  var sheet = found.sheet;
  var nameCol = found.headers.indexOf("name");
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) fail_("Another write to the Member Directory is running; try again in a minute.");
  try {
    var lastRow = Math.min(sheet.getLastRow(), MAX_DIRECTORY_ROWS);
    var grid = lastRow >= 2 ? sheet.getRange(1, 1, lastRow, found.headers.length).getDisplayValues() : [];
    var wrote = 0;
    var skipped = 0;
    var writes = params.writes || [];
    for (var i = 0; i < writes.length; i++) {
      var w = writes[i];
      var header = String(w.column || "").trim().toLowerCase();
      if (DIRECTORY_WRITABLE.indexOf(header) === -1) fail_("The bot may not write the column " + w.column);
      // The subunit header is matched by its start, the same way readDirectory finds it.
      var col = header.indexOf("what subunit") === 0 ? found.headers.findIndex(DIRECTORY_COLUMNS.subunit) : found.headers.indexOf(header);
      var row = Number(w.row);
      if (col === -1 || !(row >= 2) || row > grid.length) { skipped++; continue; }
      var current = grid[row - 1];
      if (String(current[col]) !== String(w.expect || "") || String(current[nameCol]).trim() !== String(w.name || "").trim()) { skipped++; continue; }
      var cell = sheet.getRange(row, col + 1);
      // Sheets turns "Nov 2026" into a date; keep it reading "Nov 2026".
      if (header === "last active as dancer" || header === "last active as m&m") cell.setNumberFormat("mmm yyyy");
      cell.setValue(String(w.value));
      current[col] = String(w.value);
      wrote++;
    }
    return { wrote: wrote, skipped: skipped };
  } finally {
    lock.releaseLock();
  }
}


/**
 * M&M credit (activity clock): RISK's YouTube uploads with their descriptions,
 * so the bot can read the crew lines (Videography, Editing, Social Media).
 * Needs the YouTube Data API v3 service: Services > + > YouTube Data API v3 > Add,
 * then run authorizeYouTube once. `channel` is a handle (@name) or a channel id;
 * blank means the channel this Google account owns.
 */
function readYouTube_(params) {
  if (typeof YouTube === "undefined") fail_("Add the YouTube Data API v3 service in Apps Script (Services > + > YouTube Data API v3), then run authorizeYouTube once.");
  var days = Math.max(1, Math.min(400, Number(params.days) || 400));
  var channel = String(params.channel || "").trim();
  var opts = !channel ? { mine: true } : /^UC[\w-]{22}$/.test(channel) ? { id: channel } : { forHandle: channel.replace(/^@?/, "@") };
  var found = YouTube.Channels.list("contentDetails", opts);
  if (!found.items || !found.items.length) fail_("YouTube channel not found: " + (channel || "this account's own channel"));
  var uploads = found.items[0].contentDetails.relatedPlaylists.uploads;
  var since = Date.now() - days * 24 * 60 * 60 * 1000;
  var videos = [];
  var token = null;
  for (var page = 0; page < 10; page++) {
    var res = YouTube.PlaylistItems.list("snippet,contentDetails,status", { playlistId: uploads, maxResults: 50, pageToken: token || undefined });
    var items = res.items || [];
    var older = false;
    for (var i = 0; i < items.length; i++) {
      var s = items[i].snippet;
      // Only public videos, dated when they went public (not when uploaded).
      if (!items[i].status || items[i].status.privacyStatus !== "public") continue;
      var published = (items[i].contentDetails && items[i].contentDetails.videoPublishedAt) || s.publishedAt;
      var at = Date.parse(published);
      if (at < since) { older = true; continue; }
      videos.push({ id: s.resourceId.videoId, title: s.title, publishedAt: published, description: String(s.description || "").slice(0, 5000) });
    }
    token = res.nextPageToken;
    if (!token || older) break;
  }
  return { videos: videos };
}

/** Run once from the editor after adding the YouTube service, so Google asks for permission. */
function authorizeYouTube() {
  var found = YouTube.Channels.list("snippet", { mine: true });
  Logger.log("YouTube channels this account owns: " + (found.items || []).map(function (c) { return c.snippet.title; }).join(", "));
}


// ------------------------------------------------------------ M&M content sheet

/**
 * M&M videos (flag mm_videos): the RISK Content Spreadsheet's "Project
 * Management" tab, found by its "Project Name" and "Upload Date" headers, and
 * the Submit a reel form's responses tab, found by "Timestamp" in A1. The
 * RISK account needs edit access to the spreadsheet.
 */
var CONTENT_COLUMNS = {
  name: "project name",
  type: "project type",
  priority: "priority",
  lead: "project lead",
  cast: "who is in this",
  editor: "editor",
  filmer: "filmer",
  editStatus: "edit status",
  filmDate: "film date",
  uploadDate: "upload date",
  notes: "notes",
  extraNotes: "additional notes",
  rawOrEdited: "raw or edited",
};
var CONTENT_CHECKBOXES = ["youtube", "instagram", "tiktok"];
var MAX_CONTENT_ROWS = 3000;

/**
 * The project tabs (every tab with "Project Name" and "Upload Date"), the one
 * new rows go in, and the form's answers tab. New rows go in the tab named
 * for `year` ("2027"); otherwise in the first project tab. With `newYear`,
 * a missing year tab is made (makeYearTab_): callers hold the script lock.
 */
function contentTabs_(spreadsheet, year, newYear) {
  var id = spreadsheetIdFrom_(spreadsheet);
  if (!id) fail_("no content spreadsheet given");
  var ss = SpreadsheetApp.openById(id);
  var sheets = ss.getSheets();
  var projects = [];
  var responses = null;
  for (var i = 0; i < sheets.length; i++) {
    var lastCol = sheets[i].getLastColumn();
    if (lastCol < 1) continue;
    var headers = sheets[i].getRange(1, 1, 1, lastCol).getDisplayValues()[0].map(function (h) {
      // "Who Is In This?" and "Raw/Edited" read the same as "who is in this" and "raw or edited".
      return String(h).trim().toLowerCase().replace(/[?:]+$/, "").replace(/\s*\/\s*/g, " or ").trim();
    });
    if (headers.indexOf("project name") !== -1 && headers.indexOf("upload date") !== -1) projects.push({ sheet: sheets[i], headers: headers });
    else if (!responses && headers[0] === "timestamp") responses = { sheet: sheets[i], headers: headers };
  }
  if (!projects.length) fail_('No tab in the content spreadsheet has "Project Name" and "Upload Date" columns.');
  var name = String(year || "").trim();
  var target = null;
  for (var p = 0; p < projects.length; p++) if (name && projects[p].sheet.getName().trim() === name) target = projects[p];
  var created = false;
  if (!target && name && newYear) {
    target = makeYearTab_(ss, projects, name);
    projects.unshift(target);
    created = true;
  }
  return { projects: projects, target: target || projects[0], responses: responses, created: created };
}

/**
 * This year's tab: a copy of the newest project tab (the highest year in a
 * tab name, else the first) with every typed value cleared, formulas,
 * dropdowns, checkboxes and colours kept, placed first. A copy that can't be
 * finished is deleted, so a failure never leaves a second full tab behind.
 */
function makeYearTab_(ss, projects, name) {
  if (ss.getSheetByName(name)) fail_('There is already a tab called "' + name + '" without "Project Name" and "Upload Date" columns. Rename it, or give it those columns.');
  var from = projects[0];
  var best = -1;
  for (var i = 0; i < projects.length; i++) {
    var tabName = projects[i].sheet.getName().trim();
    if (/^\d{4}$/.test(tabName) && Number(tabName) > best) { best = Number(tabName); from = projects[i]; }
  }
  var copy = from.sheet.copyTo(ss);
  try {
    copy.setName(name);
    var rows = copy.getMaxRows() - 1;
    var cols = copy.getMaxColumns();
    if (rows > 0) {
      var body = copy.getRange(2, 1, rows, cols);
      var formulas = body.getFormulas();
      body.clearContent();
      for (var r = 0; r < formulas.length; r++) {
        for (var c = 0; c < cols; c++) if (formulas[r][c]) copy.getRange(r + 2, c + 1).setFormula(formulas[r][c]);
      }
    }
    ss.setActiveSheet(copy);
    ss.moveActiveSheet(1);
  } catch (err) {
    ss.deleteSheet(copy);
    throw err;
  }
  return { sheet: copy, headers: from.headers };
}

function contentRows_(found) {
  var sheet = found.sheet;
  var lastRow = Math.min(sheet.getLastRow(), MAX_CONTENT_ROWS);
  var rows = [];
  if (lastRow < 2) return rows;
  var values = sheet.getRange(2, 1, lastRow - 1, found.headers.length).getDisplayValues();
  for (var r = 0; r < values.length; r++) {
    var out = { row: r + 2 };
    for (var key in CONTENT_COLUMNS) {
      var c = found.headers.indexOf(CONTENT_COLUMNS[key]);
      out[key] = c === -1 ? "" : String(values[r][c]);
    }
    rows.push(out);
  }
  return rows;
}

/** Every project tab's rows (each with its tab), the tab new rows go in, and the reel form's responses (headers + display values), newest 1000. */
function readContent_(params) {
  var tabs = contentTabs_(params.spreadsheet, params.year, false);
  if (params.newYear && tabs.target.sheet.getName().trim() !== String(params.year || "").trim()) {
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) fail_("Another write to the content spreadsheet is running; try again in a minute.");
    try {
      tabs = contentTabs_(params.spreadsheet, params.year, true);
    } finally {
      lock.releaseLock();
    }
  }
  var rows = [];
  for (var t = 0; t < tabs.projects.length; t++) {
    var tabName = tabs.projects[t].sheet.getName();
    contentRows_(tabs.projects[t]).forEach(function (r) {
      if (r.name.trim()) { r.tab = tabName; rows.push(r); }
    });
  }
  var out = { tab: tabs.target.sheet.getName(), tabs: tabs.projects.map(function (x) { return x.sheet.getName(); }), created: tabs.created, rows: rows, responses: null };
  if (tabs.responses && !params.skipResponses) {
    var sheet = tabs.responses.sheet;
    var last = sheet.getLastRow();
    var from = Math.max(2, last - 999);
    var rows = [];
    if (last >= from) {
      var values = sheet.getRange(from, 1, last - from + 1, tabs.responses.headers.length).getDisplayValues();
      for (var i = 0; i < values.length; i++) rows.push({ row: from + i, values: values[i].map(String) });
    }
    out.responses = { tab: sheet.getName(), headers: sheet.getRange(1, 1, 1, tabs.responses.headers.length).getDisplayValues()[0].map(String), rows: rows };
  }
  return out;
}

/**
 * Adds project rows. Each carries a `key` (a link) that is also in its Notes;
 * a row whose key is already in any Notes cell is skipped, so a retry never
 * doubles a row. Fills the first empty row (every cell blank, no box ticked:
 * the ready-made checkbox rows) before adding at the bottom. Each row is
 * written in one go, so a refused value (a dropdown) leaves nothing half
 * written, and one bad row doesn't stop the others.
 */
function addContent_(params) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) fail_("Another write to the content spreadsheet is running; try again in a minute.");
  try {
    return addContentLocked_(params);
  } finally {
    lock.releaseLock();
  }
}

function addContentLocked_(params) {
  var tabs = contentTabs_(params.spreadsheet, params.year, params.newYear);
  var found = tabs.target;
  var sheet = found.sheet;
  // A link already in any project tab's Notes, this year's or an older one.
  var older = [];
  for (var t = 0; t < tabs.projects.length; t++) {
    if (tabs.projects[t] !== found) contentRows_(tabs.projects[t]).forEach(function (r) { older.push(r.notes); });
  }
  var folder = null;
  if (params.folder) {
    try {
      var fid = String(params.folder).match(/folders\/([\w-]+)/);
      folder = DriveApp.getFolderById(fid ? fid[1] : String(params.folder));
    } catch (err) {
      folder = null;
    }
  }
  var moveFailed = [];
  var width = found.headers.length;
  var boxes = CONTENT_CHECKBOXES.map(function (h) { return found.headers.indexOf(h); });
  var notesCol = found.headers.indexOf(CONTENT_COLUMNS.notes);
  if (notesCol === -1) fail_('The content spreadsheet has no "Notes" column, which the bot needs to tell its rows apart.');
  {
    var lastRow = Math.min(sheet.getLastRow(), MAX_CONTENT_ROWS);
    var grid = lastRow >= 2 ? sheet.getRange(2, 1, lastRow - 1, width).getValues() : [];
    var notes = grid.map(function (r) { return String(r[notesCol]); }).concat(older).join("\n");
    var free = [];
    for (var g = 0; g < grid.length; g++) {
      var empty = true;
      for (var c = 0; c < width && empty; c++) {
        var v = grid[g][c];
        if (boxes.indexOf(c) !== -1) empty = v !== true;
        else empty = v === "" || v === null || v === false;
      }
      if (empty) free.push(g + 2);
    }
    var next = Math.max(sheet.getLastRow(), 1) + 1;
    var added = 0;
    var skipped = 0;
    var failed = [];
    var adds = params.rows || [];
    for (var i = 0; i < adds.length; i++) {
      var a = adds[i];
      var key = String(a.key || "").trim();
      if (!key || notes.indexOf(key) !== -1 || !String(a.name || "").trim()) { skipped++; continue; }
      var appended = !free.length;
      var row = appended ? next : free[0];
      var range = sheet.getRange(row, 1, 1, width);
      var values = range.getValues()[0];
      for (var field in CONTENT_COLUMNS) {
        if (a[field] === undefined || a[field] === null || a[field] === "") continue;
        var col = found.headers.indexOf(CONTENT_COLUMNS[field]);
        if (col !== -1) values[col] = String(a[field]);
        // A tab without an Additional Notes column keeps the words in Notes, after the bot's link.
        else if (field === "extraNotes" && notesCol !== -1) values[notesCol] = [String(values[notesCol] || ""), String(a[field])].filter(String).join(" · ");
      }
      try {
        range.setValues([values]);
      } catch (err) {
        failed.push(String(a.name) + ": " + String(err && err.message ? err.message : err));
        continue;
      }
      if (appended) {
        next++;
        // A new row at the bottom gets the platform checkboxes the ready-made rows have.
        for (var k = 0; k < boxes.length; k++) if (boxes[k] !== -1) sheet.getRange(row, boxes[k] + 1).insertCheckboxes();
      } else {
        free.shift();
      }
      notes += "\n" + String(a.notes || "");
      added++;
      // A reel's upload goes into the M&M Drive folder, once its row is in.
      if (a.moveFiles && a.moveFiles.length) {
        if (!folder) moveFailed.push(String(a.name) + ": the M&M Drive folder couldn't be opened");
        else {
          for (var m = 0; m < a.moveFiles.length; m++) {
            try {
              var fileId = String(a.moveFiles[m]).match(/[?&]id=([\w-]+)|\/d\/([\w-]+)/);
              DriveApp.getFileById(fileId ? fileId[1] || fileId[2] : "").moveTo(folder);
            } catch (err) {
              moveFailed.push(String(a.name) + ": " + String(err && err.message ? err.message : err));
            }
          }
        }
      }
    }
    return { added: added, skipped: skipped, failed: failed, moveFailed: moveFailed, tab: sheet.getName() };
  }
}
