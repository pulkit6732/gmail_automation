/**
 * GITAM 24/7 Rate-Limited, Personalised Mailer (Google Apps Script)
 *
 * Reads recipients from a Google Sheet, sends one personalised plain-text email per
 * unique address, and records the result in a Status / Sent At column of the same row.
 *
 * Phase 1: keep TEST_MODE = true and run sendAutomatedBatch(). Mail goes ONLY to
 *          TEST_EMAILS, personalised with real rows from the sheet; the sheet is not changed.
 * Phase 2: after the test mail lands in Primary, set TEST_MODE = false and run installTrigger().
 */

const CONFIG = {
  // === PHASE CONTROL ===
  TEST_MODE: true,

  // === ACCOUNT & SENDER ===
  ACCOUNT_MODE: 'gitam.edu',             // 'gitam.edu' (Workspace, ~1500/day) or 'gmail.com' (100/day)
  SENDER_EMAIL: 'your-email@gitam.edu',  // account that runs the script (safety check)
  SENDER_NAME: 'GITAM IIC Team',         // display name recipients see
  REPLY_TO: '',                          // optional reply-to address

  // === GOOGLE SHEET (the recipient database) ===
  SHEET_URL_OR_ID: 'PASTE_YOUR_GOOGLE_SHEET_URL_OR_ID_HERE', // '' / placeholder = sheet this script is bound to
  SHEET_TAB_NAME: 'Sheet1',
  HEADER_ROW: 1,
  // Column letters. Defaults match the IIC database:
  // A STATE | B INSTITUTE NAME | C EXPERT AREA | D NAME | E EMAIL | F CONTACT | G Status | H Sent At
  NAME_COLUMN: 'D',
  EMAIL_COLUMN: 'E',
  STATUS_COLUMN: 'G',    // must be an empty column (or headed "Status"); written by the script
  SENT_AT_COLUMN: 'H',   // must be an empty column (or headed "Sent At"); written by the script

  // === PERSONALISATION ===
  NAME_FALLBACK: 'Sir/Madam', // used when a name cell is blank or unusable
  FIX_NAME_CASE: true,        // "DR. RAVI KUMAR" -> "Dr. Ravi Kumar" (mixed-case names are left alone)
  REPAIR_EMAILS: true,        // "x@gmail. com" -> "x@gmail.com"; first valid address of multi-address cells

  // === PHASE 1 TEST RECIPIENTS (only used when TEST_MODE = true) ===
  TEST_EMAILS: [
    'your-test-email-1@gitam.edu',
    'your-personal-email@gmail.com',
  ],

  // === EMAIL CONTENT ===
  // {{Name}} = cleaned name. Any header of the sheet also works: {{Institute Name}}, {{State}}, {{Expert Area}}.
  SUBJECT_TEMPLATE: 'Invitation for {{Name}}',
  BODY_TEMPLATE: [
    'Dear {{Name}},',
    '',
    'Replace this section with your exact message.',
    '',
    'Best regards,',
    'GITAM IIC Team',
    '',
    'If you would prefer not to receive these emails, reply "unsubscribe" and we will remove you.',
  ].join('\n'),

  // === RATE LIMITING ===
  BATCH_SIZE: 10,                // max emails per trigger run
  MIN_QUOTA_BUFFER: 100,         // stop when MailApp.getRemainingDailyQuota() < this
  MAX_DAILY_SENDS: 0,            // hard daily cap (0 = off); use it to warm up gradually
  MIN_DELAY_MS: 3000,            // random delay between emails
  MAX_DELAY_MS: 6000,
  MAX_CONSECUTIVE_ERRORS: 3,     // this many failures in a row pauses the mailer until resumeMailer()
  LOCK_TIMEOUT_MS: 10000,
  MAX_EXECUTION_MS: 270000,      // stop at 4.5 min, under Apps Script's 6-minute limit
  TRIGGER_INTERVAL_MINUTES: 15,  // 1, 5, 10, 15 or 30

  // === OPTIONAL SENDING WINDOW ===
  ACTIVE_WINDOW_ENABLED: false,  // false = 24/7
  ACTIVE_WINDOW_START_HOUR: 9,
  ACTIVE_WINDOW_END_HOUR: 19,
  TIMEZONE: 'Asia/Kolkata',
};

const STATUS = {
  SENT: 'SENT',
  INVALID: 'INVALID_EMAIL',
  DUPLICATE: 'DUPLICATE',
  ERROR_PREFIX: 'ERROR: ',
};

const ALLOWED_TRIGGER_MINUTES = [1, 5, 10, 15, 30];
const PAUSE_KEY = 'MAILER_PAUSE';

// Common misspellings seen in real lists; each one would otherwise bounce and hurt sender reputation.
const DOMAIN_TYPOS = {
  'gamil.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmil.com': 'gmail.com', 'gmial.com': 'gmail.com',
  'gmal.com': 'gmail.com', 'gmaill.com': 'gmail.com', 'gmail.om': 'gmail.com', 'gmail.co': 'gmail.com',
  'gmail.con': 'gmail.com', 'gmail.cm': 'gmail.com', 'gmail.gmail.com': 'gmail.com', 'gmai.l.com': 'gmail.com',
  'yahoo.con': 'yahoo.com', 'yaho.com': 'yahoo.com', 'yahoo.cm': 'yahoo.com', 'rediffmail.con': 'rediffmail.com',
};

// ---------------------------------------------------------------------------
// Menu & manual helpers
// ---------------------------------------------------------------------------

function onOpen() {
  if (typeof SpreadsheetApp === 'undefined' || typeof SpreadsheetApp.getUi !== 'function') {
    return;
  }
  SpreadsheetApp.getUi()
    .createMenu('GITAM Mailer')
    .addItem('Preview next 5 emails (no sending)', 'previewNextEmails')
    .addItem('Run batch now', 'sendAutomatedBatch')
    .addItem('Check quota & list status', 'checkQuotaStatus')
    .addSeparator()
    .addItem('Install 24/7 trigger (Phase 2)', 'installTrigger')
    .addItem('Stop all triggers', 'uninstallTriggers')
    .addItem('Resume after pause', 'resumeMailer')
    .addToUi();
}

/** Logs quota, today's count, pause state and how many rows are pending/sent/invalid. */
function checkQuotaStatus() {
  const remaining = MailApp.getRemainingDailyQuota();
  const sentToday = getDailySentCount_();
  const pause = getPause_();
  const data = loadSheetData_(getTargetSheet());
  const counts = { pending: 0, sent: 0, invalid: 0, duplicate: 0, error: 0, other: 0 };
  for (const row of data.rows) {
    const st = cellStr_(row[data.cols.status - 1]);
    if (!st) counts.pending++;
    else if (st === STATUS.SENT) counts.sent++;
    else if (st === STATUS.INVALID) counts.invalid++;
    else if (st === STATUS.DUPLICATE) counts.duplicate++;
    else if (st.indexOf('ERROR') === 0) counts.error++;
    else counts.other++;
  }
  const cap = CONFIG.MAX_DAILY_SENDS > 0 ? String(CONFIG.MAX_DAILY_SENDS) : 'off';
  Logger.log(
    `Mode: ${CONFIG.TEST_MODE ? 'TEST_MODE' : 'LIVE'} | Quota left: ${remaining} (buffer ${CONFIG.MIN_QUOTA_BUFFER}) | ` +
    `Sent today: ${sentToday} (cap ${cap}) | Paused: ${pause ? pause.reason : 'no'}`
  );
  Logger.log(
    `Rows -> pending ${counts.pending}, sent ${counts.sent}, invalid ${counts.invalid}, ` +
    `duplicate ${counts.duplicate}, error ${counts.error}, other status ${counts.other}`
  );
  return { remaining, sentToday, paused: Boolean(pause), counts };
}

/** Logs exactly what the next 5 recipients would receive. Sends nothing, writes nothing. */
function previewNextEmails() {
  const data = loadSheetData_(getTargetSheet());
  validateTemplates_(data.header);
  const pending = findPendingRows_(data, 5);
  if (pending.length === 0) {
    Logger.log('No pending rows.');
  }
  for (const p of pending) {
    const subject = renderTemplate_(CONFIG.SUBJECT_TEMPLATE, p.fields);
    const body = renderTemplate_(CONFIG.BODY_TEMPLATE, p.fields);
    Logger.log(`Row ${p.rowNumber} -> ${p.email}\nSubject: ${subject}\n${body}\n----------`);
  }
  return pending;
}

/** Clears a pause set by the circuit breaker or a quota error. */
function resumeMailer() {
  PropertiesService.getScriptProperties().setProperty(PAUSE_KEY, '');
  Logger.log('Mailer resumed. The next trigger run will continue sending.');
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

function sendAutomatedBatch() {
  const startTime = Date.now();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) {
    Logger.log('Skipped: another run holds the lock.');
    return { status: 'SKIPPED_LOCKED', sentCount: 0 };
  }

  try {
    validateConfiguration();

    if (!CONFIG.TEST_MODE) {
      const pause = getPause_();
      if (pause) {
        Logger.log(`Paused since ${pause.at}: ${pause.reason}. Run resumeMailer() to continue.`);
        return { status: 'SKIPPED_PAUSED', sentCount: 0 };
      }
      if (!isWithinActiveWindow_()) {
        Logger.log(
          `Outside sending window ${CONFIG.ACTIVE_WINDOW_START_HOUR}:00-${CONFIG.ACTIVE_WINDOW_END_HOUR}:00 ` +
          `${CONFIG.TIMEZONE} (now ${getCurrentHourInTimezone_()}:xx). Skipping.`
        );
        return { status: 'SKIPPED_OUTSIDE_WINDOW', sentCount: 0 };
      }
    }

    const sheet = getTargetSheet();
    const data = loadSheetData_(sheet);
    validateTemplates_(data.header);

    if (CONFIG.TEST_MODE) {
      return processTestBatch_(data);
    }
    ensureStatusHeaders_(sheet, data);
    return processLiveBatch_(sheet, data, startTime);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Phase 1: sends only to TEST_EMAILS. Each test mail is personalised with a real pending
 * row (so you can check names), but the sheet itself is never written to.
 */
function processTestBatch_(data) {
  const testEmails = [];
  for (const raw of CONFIG.TEST_EMAILS || []) {
    const e = cleanEmail_(raw);
    if (isValidEmail_(e) && testEmails.indexOf(e) === -1) testEmails.push(e);
  }
  if (testEmails.length === 0) {
    throw new Error('TEST_MODE is true, but CONFIG.TEST_EMAILS has no valid address.');
  }

  const previews = findPendingRows_(data, testEmails.length);
  let sentCount = 0;
  let errorCount = 0;

  for (let i = 0; i < testEmails.length; i++) {
    if (!canSendAnotherEmail_()) break;
    if (i > 0) sleepRandomDelay_();

    const preview = previews[i] || null;
    const fields = preview ? preview.fields : buildFields_(data.header, [], data.cols);
    const result = sendOne_(testEmails[i], fields);
    const source = preview ? `row ${preview.rowNumber}` : 'fallback name';
    if (result.ok) {
      sentCount++;
      Logger.log(`TEST -> ${testEmails[i]} | personalised from ${source} as "${fields.name}" | Subject: ${result.subject}`);
    } else {
      errorCount++;
      Logger.log(`TEST ERROR -> ${testEmails[i]}: ${result.message}`);
    }
  }

  const remainingQuota = MailApp.getRemainingDailyQuota();
  Logger.log(`[TEST_MODE] Sent: ${sentCount}, Errors: ${errorCount}, Remaining daily quota: ${remainingQuota}. Sheet not modified.`);
  return { status: 'TEST_COMPLETE', sentCount, errorCount, remainingQuota };
}

/** Phase 2: sends up to BATCH_SIZE pending rows, one email per unique address. */
function processLiveBatch_(sheet, data, startTime) {
  const cols = data.cols;
  const rows = data.rows;

  // Every address that already has a status on any row (SENT, UNSUBSCRIBED, BOUNCED...) is never mailed again.
  const handled = new Set();
  for (const row of rows) {
    if (cellStr_(row[cols.status - 1])) {
      const e = cleanEmail_(row[cols.email - 1]);
      if (e) handled.add(e);
    }
  }

  let sentCount = 0;
  let skippedCount = 0;
  let markedCount = 0;
  let errorCount = 0;
  let attempts = 0;
  let failStreak = [];
  let stopReason = '';
  let i = 0;

  for (; i < rows.length; i++) {
    if (sentCount >= CONFIG.BATCH_SIZE) { stopReason = 'batch'; break; }
    if (isNearExecutionLimit_(startTime)) { stopReason = 'time'; break; }

    const rowNumber = data.firstDataRow + i;
    const row = rows[i];
    if (cellStr_(row[cols.status - 1])) { skippedCount++; continue; }

    const email = cleanEmail_(row[cols.email - 1]);
    if (!isValidEmail_(email)) {
      writeStatus_(sheet, rowNumber, cols, STATUS.INVALID, false);
      markedCount++;
      continue;
    }
    if (handled.has(email)) {
      writeStatus_(sheet, rowNumber, cols, STATUS.DUPLICATE, false);
      markedCount++;
      continue;
    }

    if (!canSendAnotherEmail_()) { stopReason = 'quota'; break; }
    if (attempts > 0) sleepRandomDelay_();
    attempts++;

    const fields = buildFields_(data.header, row, cols);
    const result = sendOne_(email, fields);

    if (result.ok) {
      writeStatus_(sheet, rowNumber, cols, STATUS.SENT, true);
      SpreadsheetApp.flush(); // crash-safe: recorded before the next send
      handled.add(email);
      sentCount++;
      failStreak = [];
      Logger.log(`Row ${rowNumber}: SENT -> ${email} (Name: "${fields.name}")`);
      continue;
    }

    errorCount++;
    failStreak.push(rowNumber);
    writeStatus_(sheet, rowNumber, cols, STATUS.ERROR_PREFIX + result.message.slice(0, 120), true);
    SpreadsheetApp.flush();
    Logger.log(`Row ${rowNumber}: ERROR -> ${email}: ${result.message}`);

    const accountLevel = isAccountLevelError_(result.message);
    const limit = Number(CONFIG.MAX_CONSECUTIVE_ERRORS || 0);
    if (accountLevel || (limit > 0 && failStreak.length >= limit)) {
      const reason = accountLevel
        ? `Google refused sending (${result.message.slice(0, 100)})`
        : `${failStreak.length} sends failed in a row (last: ${result.message.slice(0, 100)})`;
      pauseMailer_(reason, accountLevel); // pause first, so later runs stop even if the sheet write below fails
      // Nothing was sent to these rows, so put them back in the queue instead of losing them.
      guardSheetWrite_(`re-queue rows ${failStreak.join(', ')}`, () => {
        for (const r of failStreak) {
          sheet.getRange(r, cols.status, 1, 1).setValues([['']]);
          sheet.getRange(r, cols.sentAt, 1, 1).setValues([['']]);
        }
        SpreadsheetApp.flush();
      });
      stopReason = 'paused';
      break;
    }
  }

  if (markedCount > 0) SpreadsheetApp.flush();

  const remainingQuota = MailApp.getRemainingDailyQuota();
  Logger.log(
    `[LIVE] Sent: ${sentCount}, Already done: ${skippedCount}, Marked invalid/duplicate: ${markedCount}, ` +
    `Errors: ${errorCount}, Remaining daily quota: ${remainingQuota}`
  );

  if (stopReason === 'paused') {
    // Throwing makes Google email the script owner a failure notice.
    throw new Error(`Mailer paused: ${getPause_().reason}. Fix the cause, then run resumeMailer().`);
  }

  let finished = false;
  if (!stopReason && i >= rows.length) {
    finished = true;
    const removed = clearBatchTriggers_();
    Logger.log(`All rows processed. Removed ${removed} trigger(s); the mailer is now idle.`);
  }

  return {
    status: finished ? 'LIST_COMPLETE' : 'LIVE_COMPLETE',
    sentCount, skippedCount, markedCount, errorCount, remainingQuota,
  };
}

function sendOne_(email, fields) {
  const subject = renderTemplate_(CONFIG.SUBJECT_TEMPLATE, fields);
  const body = renderTemplate_(CONFIG.BODY_TEMPLATE, fields);
  const mail = { to: email, subject: subject, body: body, name: CONFIG.SENDER_NAME };
  if (String(CONFIG.REPLY_TO || '').trim()) mail.replyTo = String(CONFIG.REPLY_TO).trim();

  try {
    MailApp.sendEmail(mail);
  } catch (err) {
    return { ok: false, subject, message: err && err.message ? err.message : String(err) };
  }
  try {
    incrementDailySentCount_();
  } catch (err) {
    Logger.log(`Warning: could not update daily counter: ${err}`);
  }
  return { ok: true, subject };
}

function writeStatus_(sheet, rowNumber, cols, status, withTime) {
  const time = withTime ? new Date() : '';
  const hint = status === STATUS.SENT ? ` - the email to row ${rowNumber} WAS sent; type SENT in its Status cell` : '';
  guardSheetWrite_(`row ${rowNumber} -> ${status}${hint}`, () => {
    if (cols.sentAt === cols.status + 1) {
      sheet.getRange(rowNumber, cols.status, 1, 2).setValues([[status, time]]);
    } else {
      sheet.getRange(rowNumber, cols.status, 1, 1).setValues([[status]]);
      sheet.getRange(rowNumber, cols.sentAt, 1, 1).setValues([[time]]);
    }
  });
}

/**
 * Runs a sheet write. If it fails, the mailer is paused before the error is re-thrown, so no later
 * run can send while the sheet no longer reflects what was sent (which could mail someone twice).
 */
function guardSheetWrite_(what, write) {
  try {
    return write();
  } catch (err) {
    const msg = `Sheet write failed (${what}): ${err && err.message ? err.message : err}`;
    try {
      pauseMailer_(msg, false);
    } catch (pauseErr) {
      Logger.log(`Could not save the pause state: ${pauseErr}`);
    }
    throw new Error(`${msg}. Mailer paused; fix the sheet, then run resumeMailer().`);
  }
}

function isAccountLevelError_(message) {
  return /too many times|quota|limit exceeded|rate limit|try again later|suspend|disabled|not allowed|access denied/i
    .test(String(message || ''));
}

// ---------------------------------------------------------------------------
// Triggers
// ---------------------------------------------------------------------------

function installTrigger() {
  if (CONFIG.TEST_MODE) {
    throw new Error(
      'Refusing to install the 24/7 trigger while TEST_MODE is true. ' +
      'Confirm the Phase 1 test emails first, then set CONFIG.TEST_MODE = false.'
    );
  }
  validateConfiguration();
  const removed = clearBatchTriggers_();
  ScriptApp.newTrigger('sendAutomatedBatch')
    .timeBased()
    .everyMinutes(CONFIG.TRIGGER_INTERVAL_MINUTES)
    .create();
  Logger.log(`Removed ${removed} old trigger(s). Installed ${CONFIG.TRIGGER_INTERVAL_MINUTES}-minute trigger.`);
}

function uninstallTriggers() {
  const removed = clearBatchTriggers_();
  Logger.log(`Removed ${removed} trigger(s) for sendAutomatedBatch.`);
  return removed;
}

function clearBatchTriggers_() {
  let removed = 0;
  for (const trigger of ScriptApp.getProjectTriggers()) {
    if (trigger.getHandlerFunction() === 'sendAutomatedBatch') {
      ScriptApp.deleteTrigger(trigger);
      removed++;
    }
  }
  return removed;
}

// ---------------------------------------------------------------------------
// Limits, pause state, time
// ---------------------------------------------------------------------------

function canSendAnotherEmail_() {
  const remaining = MailApp.getRemainingDailyQuota();
  if (remaining < CONFIG.MIN_QUOTA_BUFFER) {
    Logger.log(`Stopped: remaining daily quota (${remaining}) is below MIN_QUOTA_BUFFER (${CONFIG.MIN_QUOTA_BUFFER}).`);
    return false;
  }
  if (CONFIG.MAX_DAILY_SENDS > 0) {
    const sentToday = getDailySentCount_();
    if (sentToday >= CONFIG.MAX_DAILY_SENDS) {
      Logger.log(`Stopped: daily cap reached (${sentToday}/${CONFIG.MAX_DAILY_SENDS}). Resumes tomorrow.`);
      return false;
    }
  }
  return true;
}

function getPause_() {
  if (typeof PropertiesService === 'undefined') return null;
  const props = PropertiesService.getScriptProperties();
  const raw = props.getProperty(PAUSE_KEY);
  if (!raw) return null;
  let pause;
  try { pause = JSON.parse(raw); } catch (e) { return null; }
  if (pause.until && getDateKeyInTimezone_() >= pause.until) {
    props.setProperty(PAUSE_KEY, ''); // quota-type pauses lift by themselves the next day
    Logger.log(`Automatic resume: pause "${pause.reason}" expired.`);
    return null;
  }
  return pause;
}

function pauseMailer_(reason, untilTomorrow) {
  const pause = {
    reason: reason,
    at: new Date().toISOString(),
    until: untilTomorrow ? getDateKeyInTimezone_(new Date(Date.now() + 24 * 3600 * 1000)) : '',
  };
  PropertiesService.getScriptProperties().setProperty(PAUSE_KEY, JSON.stringify(pause));
  Logger.log(`PAUSED: ${reason}${pause.until ? ` (auto-resume on ${pause.until})` : ' (run resumeMailer() to continue)'}`);
}

function getDateKeyInTimezone_(date) {
  const d = date || new Date();
  const tz = CONFIG.TIMEZONE || 'Asia/Kolkata';
  if (typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function') {
    return Utilities.formatDate(d, tz, 'yyyy-MM-dd');
  }
  return d.toLocaleDateString('en-CA', { timeZone: tz });
}

function getCurrentHourInTimezone_() {
  const tz = CONFIG.TIMEZONE || 'Asia/Kolkata';
  if (typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function') {
    return Number(Utilities.formatDate(new Date(), tz, 'H'));
  }
  const hour = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false }).format(new Date());
  return Number(hour) % 24;
}

function isWithinActiveWindow_() {
  if (!CONFIG.ACTIVE_WINDOW_ENABLED) return true;
  const hour = getCurrentHourInTimezone_();
  const start = Number(CONFIG.ACTIVE_WINDOW_START_HOUR);
  const end = Number(CONFIG.ACTIVE_WINDOW_END_HOUR);
  if (start === end) return true;
  if (start < end) return hour >= start && hour < end;
  return hour >= start || hour < end; // overnight window, e.g. 20 -> 6
}

function getDailySentCount_() {
  if (typeof PropertiesService === 'undefined') return 0;
  return Number(PropertiesService.getScriptProperties().getProperty(`DAILY_SENT_${getDateKeyInTimezone_()}`) || 0);
}

function incrementDailySentCount_() {
  if (typeof PropertiesService === 'undefined') return;
  const props = PropertiesService.getScriptProperties();
  const key = `DAILY_SENT_${getDateKeyInTimezone_()}`;
  props.setProperty(key, String(Number(props.getProperty(key) || 0) + 1));
}

function sleepRandomDelay_() {
  const span = CONFIG.MAX_DELAY_MS - CONFIG.MIN_DELAY_MS + 1;
  const delayMs = CONFIG.MIN_DELAY_MS + Math.floor(Math.random() * span);
  Utilities.sleep(delayMs);
  return delayMs;
}

function isNearExecutionLimit_(startTime) {
  return Date.now() - startTime >= CONFIG.MAX_EXECUTION_MS;
}

// ---------------------------------------------------------------------------
// Sheet access
// ---------------------------------------------------------------------------

function extractSpreadsheetId_(urlOrId) {
  const value = String(urlOrId || '').trim();
  if (!value || value === 'PASTE_YOUR_GOOGLE_SHEET_URL_OR_ID_HERE') return '';
  const match = value.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match ? match[1] : value;
}

function getTargetSheet() {
  const id = extractSpreadsheetId_(CONFIG.SHEET_URL_OR_ID);
  const spreadsheet = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) {
    throw new Error('Could not open the Google Sheet. Bind this script to the Sheet or set CONFIG.SHEET_URL_OR_ID.');
  }
  const sheet = spreadsheet.getSheetByName(CONFIG.SHEET_TAB_NAME);
  if (!sheet) {
    throw new Error(`Sheet tab "${CONFIG.SHEET_TAB_NAME}" not found. Update CONFIG.SHEET_TAB_NAME.`);
  }
  return sheet;
}

function getColumns_() {
  return {
    name: columnIndex_(CONFIG.NAME_COLUMN),
    email: columnIndex_(CONFIG.EMAIL_COLUMN),
    status: columnIndex_(CONFIG.STATUS_COLUMN),
    sentAt: columnIndex_(CONFIG.SENT_AT_COLUMN),
  };
}

function columnIndex_(letter) {
  const s = String(letter || '').trim().toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(s)) throw new Error(`Invalid column letter: "${letter}"`);
  let n = 0;
  for (let i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
  return n;
}

/** Reads the header row and all data rows (columns A .. the right-most configured column). */
function loadSheetData_(sheet) {
  const cols = getColumns_();
  const width = Math.max(cols.name, cols.email, cols.status, cols.sentAt);
  const headerRow = Number(CONFIG.HEADER_ROW) || 1;
  const lastRow = sheet.getLastRow();
  if (lastRow < headerRow) {
    throw new Error(`Sheet "${CONFIG.SHEET_TAB_NAME}" is empty.`);
  }
  const header = sheet.getRange(headerRow, 1, 1, width).getValues()[0].map(cellStr_);
  const rows = lastRow > headerRow ? sheet.getRange(headerRow + 1, 1, lastRow - headerRow, width).getValues() : [];
  return { cols, header, rows, firstDataRow: headerRow + 1 };
}

/** Writes "Status" / "Sent At" headers into empty columns; refuses to overwrite a real data column. */
function ensureStatusHeaders_(sheet, data) {
  const headerRow = Number(CONFIG.HEADER_ROW) || 1;
  const wanted = [
    [data.cols.status, 'Status', 'status', 'STATUS_COLUMN'],
    [data.cols.sentAt, 'Sent At', 'sentat', 'SENT_AT_COLUMN'],
  ];
  let wrote = false;
  for (const [col, title, key, setting] of wanted) {
    const current = data.header[col - 1];
    if (!current) {
      guardSheetWrite_(`header "${title}"`, () => sheet.getRange(headerRow, col, 1, 1).setValues([[title]]));
      data.header[col - 1] = title;
      wrote = true;
    } else if (normalizeKey_(current) !== key) {
      throw new Error(
        `${setting} points at a column headed "${current}". Use an empty column for ${title} so no data is overwritten.`
      );
    }
  }
  if (wrote) SpreadsheetApp.flush();
}

function findPendingRows_(data, limit) {
  const out = [];
  for (let i = 0; i < data.rows.length && out.length < limit; i++) {
    const row = data.rows[i];
    if (cellStr_(row[data.cols.status - 1])) continue;
    const email = cleanEmail_(row[data.cols.email - 1]);
    if (!isValidEmail_(email)) continue;
    out.push({ rowNumber: data.firstDataRow + i, email, fields: buildFields_(data.header, row, data.cols) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Personalisation & cleaning
// ---------------------------------------------------------------------------

function cellStr_(v) {
  return String(v == null ? '' : v).trim();
}

function normalizeKey_(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Placeholder values for one row: every header -> cell text, plus the cleaned name as {{Name}}. */
function buildFields_(header, row, cols) {
  const fields = {};
  for (let c = 0; c < header.length; c++) {
    const key = normalizeKey_(header[c]);
    if (key && c !== cols.status - 1 && c !== cols.sentAt - 1) {
      fields[key] = cellStr_(row[c]).replace(/\s+/g, ' ');
    }
  }
  fields.name = cleanName_(row[cols.name - 1]);
  return fields;
}

/** Replaces {{Name}}, {{Institute Name}} etc. Accepts a fields object or (legacy) just a name string. */
function renderTemplate_(template, fields) {
  const map = typeof fields === 'string' ? { name: fields } : fields;
  return String(template || '').replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, key) => {
    const k = normalizeKey_(key);
    return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : match;
  });
}

/** Every {{placeholder}} must match a sheet header (or Name), so a typo can never reach recipients. */
function validateTemplates_(header) {
  const known = new Set(['name']);
  for (const h of header) if (normalizeKey_(h)) known.add(normalizeKey_(h));
  const unknown = [];
  const text = `${CONFIG.SUBJECT_TEMPLATE}\n${CONFIG.BODY_TEMPLATE}`;
  text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (m, key) => {
    if (!known.has(normalizeKey_(key)) && unknown.indexOf(m) === -1) unknown.push(m);
    return m;
  });
  if (unknown.length) {
    throw new Error(
      `Unknown placeholder(s) ${unknown.join(', ')}. Available: {{Name}} and the sheet headers ` +
      `(${header.filter(Boolean).map((h) => `{{${h}}}`).join(', ')}).`
    );
  }
}

function cleanName_(raw) {
  let s = cellStr_(raw).replace(/\s+/g, ' ');
  if (!/[A-Za-z]{2,}/.test(s) || s.indexOf('@') !== -1) return CONFIG.NAME_FALLBACK;
  if (CONFIG.FIX_NAME_CASE && (s === s.toUpperCase() || s === s.toLowerCase())) {
    s = s.toLowerCase().replace(/(^|[\s.\-'(])([a-z])/g, (m, p, c) => p + c.toUpperCase());
  }
  return s;
}

function cleanEmail_(raw) {
  let s = cellStr_(raw).toLowerCase().replace(/^mailto:/, '');
  if (!s || !CONFIG.REPAIR_EMAILS) return s;
  if ((s.match(/@/g) || []).length > 1) {
    const tokens = s.split(/[\s,;/|]+/).map((t) => t.replace(/[.,;:]+$/, ''));
    for (const t of tokens) if (isValidEmail_(t)) return t;
    return s;
  }
  const at = s.indexOf('@');
  if (at === -1) return s;
  const local = s.slice(0, at).replace(/\s+/g, '');
  const domain = s.slice(at + 1).trim()
    .replace(/\s*\.\s*/g, '.')
    .replace(/\s+/g, '.')
    .replace(/[.,;:]+$/, '');
  return `${local}@${DOMAIN_TYPOS[domain] || domain}`;
}

/** Plain trim + lowercase, no repair. Used for comparing configured addresses (sender, test emails). */
function normalizeEmail_(raw) {
  return cellStr_(raw).toLowerCase();
}

function isValidEmail_(email) {
  if (!email || typeof email !== 'string') return false;
  if (email.indexOf('..') !== -1) return false;
  return /^[^\s@,;<>()]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(email);
}

function isPlaceholderEmail_(email) {
  return /^(your[-_.]|example)/.test(email) || /@example\.(com|org|net)$/.test(email);
}

// ---------------------------------------------------------------------------
// Configuration checks
// ---------------------------------------------------------------------------

function validateConfiguration() {
  const activeEmail = normalizeEmail_(Session.getActiveUser().getEmail());
  const expectedEmail = normalizeEmail_(CONFIG.SENDER_EMAIL);

  if (expectedEmail && !isPlaceholderEmail_(expectedEmail) && activeEmail && activeEmail !== expectedEmail) {
    throw new Error(
      `Active account (${activeEmail}) does not match CONFIG.SENDER_EMAIL (${expectedEmail}). ` +
      'Run and authorise this script from the configured Google account.'
    );
  }

  const isGmailSender = CONFIG.ACCOUNT_MODE === 'gmail.com' || /@gmail\.com$/.test(expectedEmail);
  if (isGmailSender && Number(CONFIG.MIN_QUOTA_BUFFER) >= 100) {
    throw new Error(
      'Personal @gmail.com accounts have a 100/day MailApp quota, so MIN_QUOTA_BUFFER >= 100 blocks all sends. ' +
      'Use config.gmail.template.json (MIN_QUOTA_BUFFER: 15, MAX_DAILY_SENDS: 75, BATCH_SIZE: 5).'
    );
  }

  if (CONFIG.TEST_MODE) {
    const bad = (CONFIG.TEST_EMAILS || []).filter((e) => isPlaceholderEmail_(normalizeEmail_(e)));
    if (bad.length) {
      throw new Error(`Replace the placeholder test address(es) ${bad.join(', ')} with your own addresses.`);
    }
  }

  const cols = getColumns_();
  const used = [cols.name, cols.email, cols.status, cols.sentAt];
  if (new Set(used).size !== used.length) {
    throw new Error('NAME_COLUMN, EMAIL_COLUMN, STATUS_COLUMN and SENT_AT_COLUMN must be four different columns.');
  }
  if (!ALLOWED_TRIGGER_MINUTES.includes(Number(CONFIG.TRIGGER_INTERVAL_MINUTES))) {
    throw new Error(`TRIGGER_INTERVAL_MINUTES must be one of: ${ALLOWED_TRIGGER_MINUTES.join(', ')}.`);
  }
  if (CONFIG.MIN_DELAY_MS < 0 || CONFIG.MAX_DELAY_MS < CONFIG.MIN_DELAY_MS) {
    throw new Error('Invalid delay bounds: MAX_DELAY_MS must be >= MIN_DELAY_MS >= 0.');
  }
  if (CONFIG.BATCH_SIZE < 1) throw new Error('CONFIG.BATCH_SIZE must be at least 1.');
  for (const key of ['SENDER_NAME', 'SUBJECT_TEMPLATE', 'BODY_TEMPLATE', 'NAME_FALLBACK']) {
    if (!String(CONFIG[key] || '').trim()) throw new Error(`CONFIG.${key} must not be empty.`);
  }
}

// Export for local Node.js tests only (ignored by Google Apps Script).
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    CONFIG,
    STATUS,
    sendAutomatedBatch,
    installTrigger,
    uninstallTriggers,
    checkQuotaStatus,
    previewNextEmails,
    resumeMailer,
    renderTemplate_,
    cleanName_,
    cleanEmail_,
    normalizeEmail_,
    isValidEmail_,
    columnIndex_,
    extractSpreadsheetId_,
    isWithinActiveWindow_,
  };
}
