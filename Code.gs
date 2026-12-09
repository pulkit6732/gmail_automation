/**
 * GITAM 24/7 Personalised Mailer (Google Apps Script)
 *
 * Paste this file once into the Google Sheet (Extensions -> Apps Script). Everything you
 * normally change lives in the Sheet itself:
 *   - "Settings" tab: message, test mode, limits, sending hours
 *   - "Senders" tab:  which accounts send, and how many emails per day each
 * Use the "GITAM Mailer" menu in the Sheet. See README.md for the step-by-step guide.
 */

const CONFIG = {
  // ---- Values below are defaults. The "Settings" tab in the Sheet overrides them. ----
  TEST_MODE: true,
  TEST_EMAILS: [],
  SENDER_NAME: 'GITAM IIC Team',
  REPLY_TO: '',
  SUBJECT_TEMPLATE: 'Invitation for {{Name}}',
  BODY_TEMPLATE: [
    'Dear {{Name}},',
    '',
    'Replace this text with your message.',
    '',
    'Best regards,',
    'GITAM IIC Team',
    '',
    'If you would prefer not to receive these emails, reply "unsubscribe" and we will remove you.',
  ].join('\n'),
  NAME_FALLBACK: 'Sir/Madam',

  SHEET_TAB_NAME: 'Sheet1',
  HEADER_ROW: 1,
  NAME_COLUMN: 'D',
  EMAIL_COLUMN: 'E',
  STATUS_COLUMN: 'G',
  SENT_AT_COLUMN: 'H',
  SENT_BY_COLUMN: 'I',

  TOTAL_DAILY_LIMIT: 1000,
  DEFAULT_SENDER_DAILY_LIMIT: 200,
  WARMUP: true,
  EVEN_PACING: true,
  MAX_PER_RUN: 15,
  TRIGGER_INTERVAL_MINUTES: 15,
  MIN_DELAY_SECONDS: 5,
  MAX_DELAY_SECONDS: 15,
  ACTIVE_WINDOW_ENABLED: true,
  ACTIVE_WINDOW_START_HOUR: 9,
  ACTIVE_WINDOW_END_HOUR: 21,
  TIMEZONE: 'Asia/Kolkata',
  MIN_QUOTA_BUFFER: 100,
  MAX_CONSECUTIVE_ERRORS: 3,
  FIX_NAME_CASE: true,
  REPAIR_EMAILS: true,

  // ---- Code-only values (not in the Settings tab) ----
  SHEET_URL_OR_ID: '',        // empty = the Sheet this script is attached to
  SETTINGS_TAB: 'Settings',
  SENDERS_TAB: 'Senders',
  LOCK_TIMEOUT_MS: 30000,
  MAX_EXECUTION_MS: 270000,   // stop at 4.5 min, under Apps Script's 6-minute limit
};

/** Rows of the Settings tab: [setting, explanation]. Order = order in the tab. */
const SETTINGS_HELP = [
  ['TEST_MODE', 'TRUE = practice: emails go ONLY to TEST_EMAILS. FALSE = send to the real list.'],
  ['TEST_EMAILS', 'Your own email address(es) for practice, separated by commas.'],
  ['SENDER_NAME', 'Name people see as the sender, e.g. GITAM IIC Team.'],
  ['REPLY_TO', 'Optional. One inbox that receives all replies. Empty = replies go to the account that sent it.'],
  ['SUBJECT_TEMPLATE', 'Email subject. {{Name}} becomes the person\'s name.'],
  ['BODY_TEMPLATE', 'The email text. Double-click the cell to edit, Ctrl+Enter = new line. You can use {{Name}}, {{Institute Name}}, {{State}}, {{Expert Area}} (any column title).'],
  ['NAME_FALLBACK', 'Used instead of the name when the name cell is empty or unusable.'],
  ['SHEET_TAB_NAME', 'Name of the tab that holds the list of people.'],
  ['HEADER_ROW', 'Row number of the column titles in that tab (usually 1).'],
  ['NAME_COLUMN', 'Column letter with the names.'],
  ['EMAIL_COLUMN', 'Column letter with the email addresses.'],
  ['STATUS_COLUMN', 'EMPTY column letter. The script writes SENT / DUPLICATE / INVALID_EMAIL here.'],
  ['SENT_AT_COLUMN', 'EMPTY column letter. The script writes the time it was sent.'],
  ['SENT_BY_COLUMN', 'EMPTY column letter. The script writes which account sent it.'],
  ['TOTAL_DAILY_LIMIT', 'Most emails per day from ALL sender accounts together.'],
  ['DEFAULT_SENDER_DAILY_LIMIT', 'Daily limit for a sender whose "Daily limit" cell in the Senders tab is empty.'],
  ['WARMUP', 'TRUE = each new sender starts at 20 emails/day and grows slowly (strongly recommended against spam).'],
  ['EVEN_PACING', 'TRUE = spread each day\'s emails evenly over the sending hours instead of sending them all at once.'],
  ['MAX_PER_RUN', 'Most emails one account sends in one run (one run every TRIGGER_INTERVAL_MINUTES).'],
  ['TRIGGER_INTERVAL_MINUTES', 'How often each sender account runs: 1, 5, 10, 15 or 30.'],
  ['MIN_DELAY_SECONDS', 'Shortest random pause between two emails.'],
  ['MAX_DELAY_SECONDS', 'Longest random pause between two emails.'],
  ['ACTIVE_WINDOW_ENABLED', 'TRUE = only send between the start and end hour. FALSE = send day and night.'],
  ['ACTIVE_WINDOW_START_HOUR', 'Hour sending starts (0-23), e.g. 9 = 9:00.'],
  ['ACTIVE_WINDOW_END_HOUR', 'Hour sending stops (0-24), e.g. 21 = 21:00.'],
  ['TIMEZONE', 'Time zone for the hours and the daily limits.'],
  ['MIN_QUOTA_BUFFER', 'Stop when Google says fewer than this many emails are left today, so the account still works for normal mail. Gmail accounts use at most 15.'],
  ['MAX_CONSECUTIVE_ERRORS', 'If this many emails fail in a row, that sender pauses until you choose "Resume paused senders".'],
  ['FIX_NAME_CASE', 'TRUE = "DR. RAVI KUMAR" is written as "Dr. Ravi Kumar".'],
  ['REPAIR_EMAILS', 'TRUE = fix spaces and common typos in addresses (gmail. com, gamil.com).'],
];

/** Default value of every Settings-tab key (used for type checking and empty cells). */
const SETTING_DEFAULTS = (() => {
  const out = {};
  for (const [key] of SETTINGS_HELP) {
    out[key] = Array.isArray(CONFIG[key]) ? CONFIG[key].slice() : CONFIG[key];
  }
  return out;
})();

const STATUS = {
  SENT: 'SENT',
  INVALID: 'INVALID_EMAIL',
  DUPLICATE: 'DUPLICATE',
  ERROR_PREFIX: 'ERROR: ',
};

const ALLOWED_TRIGGER_MINUTES = [1, 5, 10, 15, 30];
const GLOBAL_PAUSE_KEY = 'MAILER_PAUSE';
const GMAIL_DAILY_MAX = 80;      // personal Gmail: Google allows 100/day in total
const GMAIL_QUOTA_BUFFER = 15;
// Warm-up: emails allowed on a sender's 1st, 2nd, 3rd ... day of sending (then the last value).
const WARMUP_STEPS = [20, 30, 40, 50, 70, 90, 120, 150, 200, 250, 300, 400, 500];

// Common misspellings seen in real lists; each one would otherwise bounce and hurt sender reputation.
const DOMAIN_TYPOS = {
  'gamil.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmil.com': 'gmail.com', 'gmial.com': 'gmail.com',
  'gmal.com': 'gmail.com', 'gmaill.com': 'gmail.com', 'gmail.om': 'gmail.com', 'gmail.co': 'gmail.com',
  'gmail.con': 'gmail.com', 'gmail.cm': 'gmail.com', 'gmail.gmail.com': 'gmail.com', 'gmai.l.com': 'gmail.com',
  'yahoo.con': 'yahoo.com', 'yaho.com': 'yahoo.com', 'yahoo.cm': 'yahoo.com', 'rediffmail.con': 'rediffmail.com',
};

// ===========================================================================
// Menu (what people click)
// ===========================================================================

function onOpen() {
  if (typeof SpreadsheetApp === 'undefined' || typeof SpreadsheetApp.getUi !== 'function') return;
  SpreadsheetApp.getUi()
    .createMenu('GITAM Mailer')
    .addItem('1. Set up Settings & Senders tabs', 'setupMailer')
    .addItem('2. Preview next 5 emails (sends nothing)', 'previewNextEmails')
    .addItem('3. Run one batch now', 'runBatchFromMenu')
    .addItem('4. Show status', 'showStatus')
    .addSeparator()
    .addItem('5. START automatic sending from MY account', 'installTrigger')
    .addItem('6. STOP automatic sending from MY account', 'uninstallTriggers')
    .addItem('7. Resume paused senders', 'resumeMailer')
    .addToUi();
}

/** Creates the Settings and Senders tabs (or adds missing rows). Never overwrites values you typed. */
function setupMailer() {
  const ss = getSpreadsheet_();
  const me = currentUserEmail_();
  const notes = [];

  let settings = ss.getSheetByName(CONFIG.SETTINGS_TAB);
  if (!settings) {
    settings = ss.insertSheet(CONFIG.SETTINGS_TAB);
    settings.getRange(1, 1, 1, 3).setValues([['Setting', 'Value', 'What it means']]);
    notes.push(`Created the "${CONFIG.SETTINGS_TAB}" tab.`);
  }
  const existing = new Set();
  if (settings.getLastRow() >= 2) {
    for (const [k] of settings.getRange(2, 1, settings.getLastRow() - 1, 1).getValues()) existing.add(cellStr_(k));
  }
  const missing = SETTINGS_HELP.filter(([key]) => !existing.has(key));
  if (missing.length) {
    const rows = missing.map(([key, help]) => [key, settingToCell_(SETTING_DEFAULTS[key]), help]);
    settings.getRange(settings.getLastRow() + 1, 1, rows.length, 3).setValues(rows);
    notes.push(`Added ${rows.length} setting(s) with safe default values.`);
  }

  let senders = ss.getSheetByName(CONFIG.SENDERS_TAB);
  if (!senders) {
    senders = ss.insertSheet(CONFIG.SENDERS_TAB);
    senders.getRange(1, 1, 1, 5).setValues([[
      'Sender email', 'Daily limit', 'Active (YES/NO)', 'Today (written by the script)', 'Paused? (written by the script)',
    ]]);
    if (me) senders.getRange(2, 1, 1, 3).setValues([[me, CONFIG.DEFAULT_SENDER_DAILY_LIMIT, 'YES']]);
    notes.push(`Created the "${CONFIG.SENDERS_TAB}" tab${me ? ` with ${me}` : ''}.`);
  }

  for (const sh of [settings, senders]) {
    if (typeof sh.setFrozenRows === 'function') sh.setFrozenRows(1);
  }
  if (!ss.getSheetByName(CONFIG.SHEET_TAB_NAME)) {
    notes.push(`WARNING: no tab named "${CONFIG.SHEET_TAB_NAME}" holds your list. Rename your list tab or change SHEET_TAB_NAME in Settings.`);
  }
  notes.push('Next: fill in TEST_EMAILS, SUBJECT_TEMPLATE and BODY_TEMPLATE in the Settings tab, then use "2. Preview next 5 emails".');
  showMessage_(notes.join('\n'));
  return notes;
}

function runBatchFromMenu() {
  const r = sendAutomatedBatch();
  const parts = [`Result: ${r.status}`, `Emails sent: ${r.sentCount}`];
  if (r.reason) parts.push(r.reason);
  if (r.remainingQuota !== undefined) parts.push(`Google quota left today for this account: ${r.remainingQuota}`);
  showMessage_(parts.join('\n'));
  return r;
}

/** Shows quota, today's numbers per sender, pauses and how much of the list is done. */
function showStatus() {
  const ss = getSpreadsheet_();
  applySettingsTab_(ss);
  const data = loadSheetData_(getTargetSheet(ss));
  const me = currentUserEmail_();
  const stats = todayStats_(data, me);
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
  const lines = [
    `Mode: ${CONFIG.TEST_MODE ? 'TEST (practice)' : 'LIVE'}`,
    `This account: ${me || 'unknown'} - Google quota left today: ${MailApp.getRemainingDailyQuota()}`,
    `Sent today by all senders: ${stats.total} of ${CONFIG.TOTAL_DAILY_LIMIT}`,
  ];
  for (const [email, n] of Object.keys(stats.bySender).sort().map((e) => [e, stats.bySender[e]])) {
    lines.push(`  - ${email}: ${n} today`);
  }
  const globalPause = getPause_(GLOBAL_PAUSE_KEY);
  if (globalPause) lines.push(`PAUSED (all senders): ${globalPause.reason}`);
  const senders = readSenders_(ss);
  for (const s of senders ? senders.list : []) {
    const p = getPause_(senderPauseKey_(s.email));
    if (p) lines.push(`PAUSED ${s.email}: ${p.reason}`);
  }
  lines.push(
    `List: ${counts.pending} waiting, ${counts.sent} sent, ${counts.duplicate} duplicate, ` +
    `${counts.invalid} invalid, ${counts.error} error, ${counts.other} other`
  );
  showMessage_(lines.join('\n'));
  return { stats, counts, paused: Boolean(globalPause) };
}

// Older name kept so existing menus/triggers keep working.
function checkQuotaStatus() {
  return showStatus();
}

/** Shows exactly what the next 5 people would receive. Sends nothing, writes nothing. */
function previewNextEmails() {
  const ss = getSpreadsheet_();
  applySettingsTab_(ss);
  const data = loadSheetData_(getTargetSheet(ss));
  validateTemplates_(data.header);
  const pending = findPendingRows_(data, 5);
  const blocks = pending.map((p) =>
    `Row ${p.rowNumber} -> ${p.email}\nSubject: ${renderTemplate_(CONFIG.SUBJECT_TEMPLATE, p.fields)}\n` +
    `${renderTemplate_(CONFIG.BODY_TEMPLATE, p.fields)}`
  );
  showMessage_(blocks.length ? blocks.join('\n\n----------\n\n') : 'No rows are waiting to be sent.');
  return pending;
}

/** Clears every pause (all senders and the global one). */
function resumeMailer() {
  const ss = getSpreadsheet_();
  applySettingsTab_(ss);
  const props = PropertiesService.getScriptProperties();
  props.setProperty(GLOBAL_PAUSE_KEY, '');
  const senders = readSenders_(ss);
  const emails = new Set(senders ? senders.list.map((s) => s.email) : []);
  const me = currentUserEmail_();
  if (me) emails.add(me);
  for (const e of emails) props.setProperty(senderPauseKey_(e), '');
  if (senders) {
    for (const s of senders.list) writeSenderCell_(senders.sheet, s.row, 5, '');
  }
  showMessage_('All senders resumed. Sending continues at the next automatic run.');
}

// ===========================================================================
// Main entry point (the automatic trigger calls this)
// ===========================================================================

/** @param {Object=} e  Event object; present (with triggerUid) only when the automatic trigger runs it. */
function sendAutomatedBatch(e) {
  const startTime = Date.now();
  const fromTrigger = Boolean(e && e.triggerUid);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(CONFIG.LOCK_TIMEOUT_MS)) {
    Logger.log('Skipped: another run holds the lock.');
    return { status: 'SKIPPED_LOCKED', sentCount: 0 };
  }

  try {
    const ss = getSpreadsheet_();
    applySettingsTab_(ss);
    validateConfiguration();
    const sender = getSenderContext_(ss);

    if (CONFIG.TEST_MODE && fromTrigger) {
      // TEST_MODE = TRUE doubles as an emergency stop: automatic runs send nothing at all.
      const reason = 'TEST_MODE is TRUE, so automatic runs send nothing. Set it to FALSE to continue.';
      Logger.log(reason);
      return { status: 'SKIPPED_TEST_MODE', sentCount: 0, reason };
    }

    if (!CONFIG.TEST_MODE) {
      const skip = liveSkipReason_(sender);
      if (skip) {
        Logger.log(skip.reason);
        return { status: skip.status, sentCount: 0, reason: skip.reason };
      }
    }

    const sheet = getTargetSheet(ss);
    const data = loadSheetData_(sheet);
    validateTemplates_(data.header);

    if (CONFIG.TEST_MODE) return processTestBatch_(data, sender);
    ensureStatusHeaders_(sheet, data);
    return processLiveBatch_(sheet, data, sender, startTime);
  } finally {
    lock.releaseLock();
  }
}

function liveSkipReason_(sender) {
  if (sender.sendersTab && !sender.listed) {
    return { status: 'SKIPPED_NOT_A_SENDER', reason: `${sender.email || 'This account'} is not in the Senders tab, so it does not send.` };
  }
  if (sender.sendersTab && !sender.active) {
    return { status: 'SKIPPED_SENDER_OFF', reason: `${sender.email} is set to Active = NO in the Senders tab.` };
  }
  const globalPause = getPause_(GLOBAL_PAUSE_KEY);
  if (globalPause) {
    return { status: 'SKIPPED_PAUSED', reason: `All sending is paused: ${globalPause.reason}. Use "Resume paused senders".` };
  }
  const myPause = getPause_(senderPauseKey_(sender.email));
  if (myPause) {
    return { status: 'SKIPPED_PAUSED', reason: `${sender.email} is paused: ${myPause.reason}. Use "Resume paused senders".` };
  }
  if (!isWithinActiveWindow_()) {
    return {
      status: 'SKIPPED_OUTSIDE_WINDOW',
      reason: `Outside sending hours ${CONFIG.ACTIVE_WINDOW_START_HOUR}:00-${CONFIG.ACTIVE_WINDOW_END_HOUR}:00 ${CONFIG.TIMEZONE}.`,
    };
  }
  return null;
}

/**
 * Practice run: sends only to TEST_EMAILS, personalised with real rows from the list,
 * and never writes to the Sheet.
 */
function processTestBatch_(data, sender) {
  const testEmails = [];
  for (const raw of CONFIG.TEST_EMAILS || []) {
    const e = cleanEmail_(raw);
    if (isValidEmail_(e) && testEmails.indexOf(e) === -1) testEmails.push(e);
  }
  if (testEmails.length === 0) {
    throw new Error('TEST_MODE is TRUE but TEST_EMAILS is empty. Put your own email address in the Settings tab.');
  }

  const previews = findPendingRows_(data, testEmails.length);
  let sentCount = 0;
  let errorCount = 0;
  for (let i = 0; i < testEmails.length; i++) {
    if (!hasQuota_(sender)) break;
    if (i > 0) sleepRandomDelay_();
    const preview = previews[i] || null;
    const fields = preview ? preview.fields : buildFields_(data.header, [], data.cols);
    const result = sendOne_(testEmails[i], fields);
    if (result.ok) {
      sentCount++;
      Logger.log(`TEST -> ${testEmails[i]} | as "${fields.name}"${preview ? ` (row ${preview.rowNumber})` : ''} | Subject: ${result.subject}`);
    } else {
      errorCount++;
      Logger.log(`TEST ERROR -> ${testEmails[i]}: ${result.message}`);
    }
  }
  const remainingQuota = MailApp.getRemainingDailyQuota();
  Logger.log(`[TEST_MODE] Sent ${sentCount} practice email(s) from ${sender.email || 'this account'}. Errors: ${errorCount}. Quota left: ${remainingQuota}. Sheet not changed.`);
  return { status: 'TEST_COMPLETE', sentCount, errorCount, remainingQuota };
}

/** Live run: sends this account's share for this run, one email per unique address. */
function processLiveBatch_(sheet, data, sender, startTime) {
  const cols = data.cols;
  const rows = data.rows;

  // ---- How many may this account send in this run? ----
  const stats = todayStats_(data, sender.email);
  // If the account can't be identified, count every send today against it (safe side).
  const mySentToday = sender.email ? (stats.bySender[sender.email] || 0) : stats.total;
  const myLimitToday = senderLimitToday_(sender, stats.firstDayBySender[sender.email]);
  const allowedToday = Math.max(0, Math.min(myLimitToday - mySentToday, CONFIG.TOTAL_DAILY_LIMIT - stats.total));
  const perRun = perRunLimit_(allowedToday, minutesLeftToday_(), CONFIG.TRIGGER_INTERVAL_MINUTES,
    CONFIG.MAX_PER_RUN, CONFIG.EVEN_PACING);
  const todayText = (justSent) => `${mySentToday + justSent} sent today, limit ${myLimitToday}` +
    `${CONFIG.WARMUP ? ` (warm-up day ${warmupDay_(stats.firstDayBySender[sender.email])})` : ''}` +
    ` - all senders ${stats.total + justSent}/${CONFIG.TOTAL_DAILY_LIMIT}`;

  if (allowedToday <= 0) {
    const reason = mySentToday >= myLimitToday
      ? `Daily limit reached for ${sender.email || 'this account'}: ${mySentToday}/${myLimitToday}. Continues tomorrow.`
      : `Total daily limit reached: ${stats.total}/${CONFIG.TOTAL_DAILY_LIMIT}. Continues tomorrow.`;
    Logger.log(reason);
    updateSenderInfo_(sender, todayText(0));
    return { status: 'DAILY_LIMIT_REACHED', sentCount: 0, reason };
  }

  // ---- Every address that already has a status (SENT, UNSUBSCRIBED, BOUNCED...) is never mailed again ----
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
    if (sentCount >= perRun) { stopReason = 'batch'; break; }
    if (isNearExecutionLimit_(startTime)) { stopReason = 'time'; break; }

    const rowNumber = data.firstDataRow + i;
    const row = rows[i];
    if (cellStr_(row[cols.status - 1])) { skippedCount++; continue; }

    const email = cleanEmail_(row[cols.email - 1]);
    if (!isValidEmail_(email)) {
      writeStatus_(sheet, rowNumber, cols, STATUS.INVALID, false, '');
      markedCount++;
      continue;
    }
    if (handled.has(email)) {
      writeStatus_(sheet, rowNumber, cols, STATUS.DUPLICATE, false, '');
      markedCount++;
      continue;
    }

    if (!hasQuota_(sender)) { stopReason = 'quota'; break; }
    if (attempts > 0) sleepRandomDelay_();
    attempts++;

    const fields = buildFields_(data.header, row, cols);
    const result = sendOne_(email, fields);

    if (result.ok) {
      writeStatus_(sheet, rowNumber, cols, STATUS.SENT, true, sender.email, true); // saved before the next email
      handled.add(email);
      sentCount++;
      failStreak = [];
      Logger.log(`Row ${rowNumber}: SENT -> ${email} (Name: "${fields.name}")`);
      continue;
    }

    errorCount++;
    failStreak.push(rowNumber);
    writeStatus_(sheet, rowNumber, cols, STATUS.ERROR_PREFIX + result.message.slice(0, 120), true, sender.email, true);
    Logger.log(`Row ${rowNumber}: ERROR -> ${email}: ${result.message}`);

    const accountLevel = isAccountLevelError_(result.message);
    const limit = Number(CONFIG.MAX_CONSECUTIVE_ERRORS || 0);
    if (accountLevel || (limit > 0 && failStreak.length >= limit)) {
      const reason = accountLevel
        ? `Google refused sending (${result.message.slice(0, 100)})`
        : `${failStreak.length} emails failed in a row (last: ${result.message.slice(0, 100)})`;
      pauseMailer_(senderPauseKey_(sender.email), reason, accountLevel); // pause first, then re-queue
      updateSenderInfo_(sender, todayText(sentCount), `PAUSED: ${reason}`);
      guardSheetWrite_(`re-queue rows ${failStreak.join(', ')}`, () => {
        for (const r of failStreak) clearStatus_(sheet, r, cols);
        SpreadsheetApp.flush();
      });
      stopReason = 'paused';
      break;
    }
  }

  if (markedCount > 0) guardSheetWrite_('save INVALID_EMAIL / DUPLICATE marks', () => SpreadsheetApp.flush());

  const remainingQuota = MailApp.getRemainingDailyQuota();
  Logger.log(
    `[LIVE] ${sender.email || 'this account'}: sent ${sentCount} (this run may send ${perRun}), ` +
    `already done ${skippedCount}, marked invalid/duplicate ${markedCount}, errors ${errorCount}, quota left ${remainingQuota}`
  );
  updateSenderInfo_(sender, todayText(sentCount));

  if (stopReason === 'paused') {
    // Throwing makes Google email the account owner a failure notice.
    throw new Error(`Mailer paused for ${sender.email || 'this account'}: ${getPause_(senderPauseKey_(sender.email)).reason}. Fix the cause, then use "Resume paused senders".`);
  }

  let finished = false;
  if (!stopReason && i >= rows.length) {
    finished = true;
    const removed = clearBatchTriggers_();
    Logger.log(`Every row is done. Removed ${removed} trigger(s) of this account.`);
  }

  return {
    status: finished ? 'LIST_COMPLETE' : 'LIVE_COMPLETE',
    sentCount, skippedCount, markedCount, errorCount, remainingQuota, perRun,
  };
}

function sendOne_(email, fields) {
  const subject = renderTemplate_(CONFIG.SUBJECT_TEMPLATE, fields);
  const body = renderTemplate_(CONFIG.BODY_TEMPLATE, fields);
  const mail = { to: email, subject: subject, body: body, name: CONFIG.SENDER_NAME };
  if (cellStr_(CONFIG.REPLY_TO)) mail.replyTo = cellStr_(CONFIG.REPLY_TO);
  try {
    MailApp.sendEmail(mail);
    return { ok: true, subject };
  } catch (err) {
    return { ok: false, subject, message: err && err.message ? err.message : String(err) };
  }
}

function isAccountLevelError_(message) {
  return /too many times|quota|limit exceeded|rate limit|try again later|suspend|disabled|not allowed|access denied/i
    .test(String(message || ''));
}

// ===========================================================================
// Senders, limits, pacing
// ===========================================================================

function currentUserEmail_() {
  let email = '';
  try {
    if (Session.getEffectiveUser) email = Session.getEffectiveUser().getEmail();
  } catch (e) { /* fall through */ }
  if (!email) {
    try { email = Session.getActiveUser().getEmail(); } catch (e) { /* unknown */ }
  }
  return normalizeEmail_(email);
}

function readSenders_(ss) {
  const sheet = ss.getSheetByName(CONFIG.SENDERS_TAB);
  if (!sheet) return null;
  const last = sheet.getLastRow();
  const list = [];
  if (last >= 2) {
    const values = sheet.getRange(2, 1, last - 1, 3).getValues();
    values.forEach((r, idx) => {
      const email = normalizeEmail_(r[0]);
      if (!email) return;
      if (!isValidEmail_(email)) {
        throw new Error(`Senders tab row ${idx + 2}: "${r[0]}" is not an email address.`);
      }
      const limit = cellStr_(r[1]) === '' ? 0 : Number(r[1]);
      if (!isFinite(limit) || limit < 0) {
        throw new Error(`Senders tab row ${idx + 2}: Daily limit "${r[1]}" must be a number.`);
      }
      list.push({ row: idx + 2, email, limit, active: parseBool_(r[2], true) });
    });
  }
  return { sheet, list };
}

function getSenderContext_(ss) {
  const email = currentUserEmail_();
  const senders = readSenders_(ss);
  const entry = senders ? senders.list.find((s) => s.email === email) || null : null;
  const isGmail = /@(gmail|googlemail)\.com$/.test(email);
  let limit = entry && entry.limit > 0 ? entry.limit : Number(CONFIG.DEFAULT_SENDER_DAILY_LIMIT);
  if (isGmail) limit = Math.min(limit, GMAIL_DAILY_MAX);
  return {
    email,
    isGmail,
    limit,
    sendersTab: Boolean(senders),
    listed: Boolean(entry),
    active: senders ? Boolean(entry && entry.active) : true,
    sheet: senders ? senders.sheet : null,
    row: entry ? entry.row : 0,
  };
}

function hasQuota_(sender) {
  const buffer = sender.isGmail ? Math.min(CONFIG.MIN_QUOTA_BUFFER, GMAIL_QUOTA_BUFFER) : CONFIG.MIN_QUOTA_BUFFER;
  const remaining = MailApp.getRemainingDailyQuota();
  if (remaining < buffer) {
    Logger.log(`Stopped: remaining daily quota (${remaining}) is below MIN_QUOTA_BUFFER (${buffer}).`);
    return false;
  }
  return true;
}

/** Counts today's SENT rows (from the Sheet itself), per sender, and each sender's first sending day. */
function todayStats_(data, me) {
  const today = getDateKeyInTimezone_();
  const out = { total: 0, bySender: {}, firstDayBySender: {} };
  if (me) out.bySender[me] = 0;
  for (const row of data.rows) {
    if (cellStr_(row[data.cols.status - 1]) !== STATUS.SENT) continue;
    const key = dateKeyFromValue_(row[data.cols.sentAt - 1]);
    if (!key) continue;
    const by = normalizeEmail_(row[data.cols.sentBy - 1]);
    if (by && (!out.firstDayBySender[by] || key < out.firstDayBySender[by])) out.firstDayBySender[by] = key;
    if (key === today) {
      out.total++;
      if (by) out.bySender[by] = (out.bySender[by] || 0) + 1;
    }
  }
  return out;
}

function warmupDay_(firstDayKey) {
  if (!firstDayKey) return 1;
  return daysBetweenKeys_(firstDayKey, getDateKeyInTimezone_()) + 1;
}

function warmupLimit_(day) {
  return WARMUP_STEPS[Math.min(Math.max(day, 1), WARMUP_STEPS.length) - 1];
}

function senderLimitToday_(sender, firstDayKey) {
  return CONFIG.WARMUP ? Math.min(sender.limit, warmupLimit_(warmupDay_(firstDayKey))) : sender.limit;
}

/** Emails for this run: the rest of today's allowance spread over the runs left today. */
function perRunLimit_(allowedToday, minutesLeft, intervalMinutes, maxPerRun, evenPacing) {
  if (allowedToday <= 0) return 0;
  let n = allowedToday;
  if (evenPacing) {
    const runsLeft = Math.max(1, Math.floor(minutesLeft / intervalMinutes));
    n = Math.ceil(allowedToday / runsLeft);
  }
  return Math.min(n, maxPerRun);
}

function minutesLeftToday_() {
  const now = nowMinutesInTimezone_();
  if (!CONFIG.ACTIVE_WINDOW_ENABLED) return 1440 - now;
  const start = Number(CONFIG.ACTIVE_WINDOW_START_HOUR) * 60;
  const end = Number(CONFIG.ACTIVE_WINDOW_END_HOUR) * 60;
  if (start === end) return 1440 - now;
  if (start < end) return Math.max(0, end - now);
  return now >= start ? (1440 - now) + end : Math.max(0, end - now);
}

function updateSenderInfo_(sender, todayText, pauseText) {
  if (!sender.sheet || !sender.row) return;
  const stamp = formatTime_(new Date());
  writeSenderCell_(sender.sheet, sender.row, 4, `${todayText} (updated ${stamp})`);
  if (pauseText !== undefined) writeSenderCell_(sender.sheet, sender.row, 5, pauseText);
}

/** Information-only cells in the Senders tab: a failure here must never stop sending. */
function writeSenderCell_(sheet, row, col, value) {
  try {
    sheet.getRange(row, col, 1, 1).setValues([[value]]);
  } catch (err) {
    Logger.log(`Note: could not update Senders tab row ${row}: ${err}`);
  }
}

// ===========================================================================
// Pauses
// ===========================================================================

function senderPauseKey_(email) {
  return `${GLOBAL_PAUSE_KEY}:${email || 'unknown'}`;
}

function getPause_(key) {
  if (typeof PropertiesService === 'undefined') return null;
  const props = PropertiesService.getScriptProperties();
  const raw = props.getProperty(key);
  if (!raw) return null;
  let pause;
  try { pause = JSON.parse(raw); } catch (e) { return null; }
  if (pause.until && getDateKeyInTimezone_() >= pause.until) {
    props.setProperty(key, ''); // quota-type pauses lift by themselves the next day
    Logger.log(`Automatic resume: pause "${pause.reason}" expired.`);
    return null;
  }
  return pause;
}

function pauseMailer_(key, reason, untilTomorrow) {
  const pause = {
    reason: reason,
    at: new Date().toISOString(),
    until: untilTomorrow ? getDateKeyInTimezone_(new Date(Date.now() + 24 * 3600 * 1000)) : '',
  };
  PropertiesService.getScriptProperties().setProperty(key, JSON.stringify(pause));
  Logger.log(`PAUSED (${key}): ${reason}${pause.until ? ` - resumes by itself on ${pause.until}` : ''}`);
}

// ===========================================================================
// Triggers (each sender account installs its own)
// ===========================================================================

function installTrigger() {
  const ss = getSpreadsheet_();
  applySettingsTab_(ss);
  if (CONFIG.TEST_MODE) {
    throw new Error(
      'Refusing to install the 24/7 trigger while TEST_MODE is true. ' +
      'Check the practice emails first, then set TEST_MODE to FALSE in the Settings tab.'
    );
  }
  validateConfiguration();
  const sender = getSenderContext_(ss);
  const skip = sender.sendersTab && (!sender.listed || !sender.active);
  if (skip) {
    throw new Error(`${sender.email || 'This account'} must be in the Senders tab with Active = YES before it can start.`);
  }
  const removed = clearBatchTriggers_();
  ScriptApp.newTrigger('sendAutomatedBatch')
    .timeBased()
    .everyMinutes(CONFIG.TRIGGER_INTERVAL_MINUTES)
    .create();
  const msg = `Automatic sending STARTED for ${sender.email || 'this account'}: one run every ` +
    `${CONFIG.TRIGGER_INTERVAL_MINUTES} minutes${removed ? ` (replaced ${removed} old trigger)` : ''}. ` +
    'You can close the Sheet and switch off your computer.';
  showMessage_(msg);
  return msg;
}

function uninstallTriggers() {
  const removed = clearBatchTriggers_();
  showMessage_(`Automatic sending STOPPED for this account (${removed} trigger(s) removed).`);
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

// ===========================================================================
// Settings tab
// ===========================================================================

function getSpreadsheet_() {
  const id = extractSpreadsheetId_(CONFIG.SHEET_URL_OR_ID);
  const ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('Could not open the Google Sheet. Open the script from the Sheet (Extensions -> Apps Script).');
  }
  return ss;
}

/** Copies the Settings tab values into CONFIG. Missing tab = code defaults. */
function applySettingsTab_(ss) {
  const sheet = ss.getSheetByName(CONFIG.SETTINGS_TAB);
  if (!sheet) return false;
  const last = sheet.getLastRow();
  if (last < 2) return true;
  const values = sheet.getRange(2, 1, last - 1, 2).getValues();
  values.forEach(([rawKey, rawValue], idx) => {
    const key = cellStr_(rawKey);
    if (!key) return;
    if (!Object.prototype.hasOwnProperty.call(SETTING_DEFAULTS, key)) {
      throw new Error(`Settings tab row ${idx + 2}: unknown setting "${key}". Check the spelling (column A).`);
    }
    CONFIG[key] = parseSetting_(key, rawValue, idx + 2);
  });
  return true;
}

function parseSetting_(key, raw, rowNumber) {
  const def = SETTING_DEFAULTS[key];
  const where = `Settings tab row ${rowNumber} (${key})`;
  if (Array.isArray(def)) {
    return cellStr_(raw).split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  }
  if (typeof def === 'boolean') {
    const b = parseBool_(raw, null);
    if (b === null) throw new Error(`${where}: must be TRUE or FALSE, found "${raw}".`);
    return b;
  }
  if (typeof def === 'number') {
    if (cellStr_(raw) === '') return def;
    const n = Number(raw);
    if (!isFinite(n)) throw new Error(`${where}: must be a number, found "${raw}".`);
    return n;
  }
  if (key === 'BODY_TEMPLATE' || key === 'SUBJECT_TEMPLATE') {
    return String(raw == null ? '' : raw).replace(/\r\n/g, '\n').replace(/\s+$/, '');
  }
  return cellStr_(raw);
}

function parseBool_(raw, fallback) {
  if (raw === true || raw === false) return raw;
  const s = cellStr_(raw).toUpperCase();
  if (s === '') return fallback;
  if (['TRUE', 'YES', 'Y', '1', 'ON'].indexOf(s) !== -1) return true;
  if (['FALSE', 'NO', 'N', '0', 'OFF'].indexOf(s) !== -1) return false;
  return fallback;
}

function settingToCell_(value) {
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return value;
}

// ===========================================================================
// List sheet access
// ===========================================================================

function extractSpreadsheetId_(urlOrId) {
  const value = String(urlOrId || '').trim();
  if (!value || value === 'PASTE_YOUR_GOOGLE_SHEET_URL_OR_ID_HERE') return '';
  const match = value.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match ? match[1] : value;
}

function getTargetSheet(ss) {
  const spreadsheet = ss || getSpreadsheet_();
  const sheet = spreadsheet.getSheetByName(CONFIG.SHEET_TAB_NAME);
  if (!sheet) {
    throw new Error(`No tab named "${CONFIG.SHEET_TAB_NAME}". Change SHEET_TAB_NAME in the Settings tab to your list's tab name.`);
  }
  return sheet;
}

function getColumns_() {
  return {
    name: columnIndex_(CONFIG.NAME_COLUMN),
    email: columnIndex_(CONFIG.EMAIL_COLUMN),
    status: columnIndex_(CONFIG.STATUS_COLUMN),
    sentAt: columnIndex_(CONFIG.SENT_AT_COLUMN),
    sentBy: columnIndex_(CONFIG.SENT_BY_COLUMN),
  };
}

function columnIndex_(letter) {
  const s = String(letter || '').trim().toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(s)) throw new Error(`"${letter}" is not a column letter (use letters like D or E).`);
  let n = 0;
  for (let i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
  return n;
}

/** Reads the header row and all data rows (columns A .. the right-most configured column). */
function loadSheetData_(sheet) {
  const cols = getColumns_();
  const width = Math.max(cols.name, cols.email, cols.status, cols.sentAt, cols.sentBy);
  const headerRow = Number(CONFIG.HEADER_ROW) || 1;
  const lastRow = sheet.getLastRow();
  if (lastRow < headerRow) throw new Error(`The tab "${CONFIG.SHEET_TAB_NAME}" is empty.`);
  const header = sheet.getRange(headerRow, 1, 1, width).getValues()[0].map(cellStr_);
  const rows = lastRow > headerRow ? sheet.getRange(headerRow + 1, 1, lastRow - headerRow, width).getValues() : [];
  return { cols, header, rows, firstDataRow: headerRow + 1 };
}

/** Writes the Status / Sent At / Sent By titles into empty columns; refuses to overwrite a data column. */
function ensureStatusHeaders_(sheet, data) {
  const headerRow = Number(CONFIG.HEADER_ROW) || 1;
  const wanted = [
    [data.cols.status, 'Status', 'status', 'STATUS_COLUMN'],
    [data.cols.sentAt, 'Sent At', 'sentat', 'SENT_AT_COLUMN'],
    [data.cols.sentBy, 'Sent By', 'sentby', 'SENT_BY_COLUMN'],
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
        `${setting} points at column ${columnLetter_(col)}, which is titled "${current}". ` +
        `Pick an EMPTY column for ${title} in the Settings tab so no data is overwritten.`
      );
    }
  }
  if (wrote) guardSheetWrite_('save column titles', () => SpreadsheetApp.flush());
}

function columnLetter_(n) {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Writes Status / Sent At / Sent By. With flush = true the write is also committed (flush) inside the guard. */
function writeStatus_(sheet, rowNumber, cols, status, withTime, sentBy, flush) {
  const values = [[cols.status, status], [cols.sentAt, withTime ? new Date() : ''], [cols.sentBy, sentBy || '']];
  const hint = status === STATUS.SENT ? ` - the email to row ${rowNumber} WAS sent; type SENT in its Status cell` : '';
  guardSheetWrite_(`row ${rowNumber} -> ${status}${hint}`, () => {
    writeCells_(sheet, rowNumber, values);
    if (flush) SpreadsheetApp.flush(); // Sheets may only fail here, so it must be inside the guard
  });
}

function clearStatus_(sheet, rowNumber, cols) {
  writeCells_(sheet, rowNumber, [[cols.status, ''], [cols.sentAt, ''], [cols.sentBy, '']]);
}

/** Writes [column, value] pairs in one call when the columns are next to each other. */
function writeCells_(sheet, rowNumber, pairs) {
  const sorted = pairs.slice().sort((a, b) => a[0] - b[0]);
  const contiguous = sorted.every((p, i) => i === 0 || p[0] === sorted[i - 1][0] + 1);
  if (contiguous) {
    sheet.getRange(rowNumber, sorted[0][0], 1, sorted.length).setValues([sorted.map((p) => p[1])]);
  } else {
    for (const [col, value] of sorted) sheet.getRange(rowNumber, col, 1, 1).setValues([[value]]);
  }
}

/**
 * Runs a sheet write. If it fails, ALL sending is paused before the error is re-thrown, so no later
 * run can send while the Sheet no longer shows what was sent (which could mail someone twice).
 */
function guardSheetWrite_(what, write) {
  try {
    return write();
  } catch (err) {
    const msg = `Sheet write failed (${what}): ${err && err.message ? err.message : err}`;
    try {
      pauseMailer_(GLOBAL_PAUSE_KEY, msg, false);
    } catch (pauseErr) {
      Logger.log(`Could not save the pause state: ${pauseErr}`);
    }
    throw new Error(`${msg}. Mailer paused; fix the Sheet, then use "Resume paused senders".`);
  }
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

// ===========================================================================
// Personalisation & cleaning
// ===========================================================================

function cellStr_(v) {
  return String(v == null ? '' : v).trim();
}

function normalizeKey_(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** Placeholder values for one row: every column title -> cell text, plus the cleaned name as {{Name}}. */
function buildFields_(header, row, cols) {
  const own = [cols.status - 1, cols.sentAt - 1, cols.sentBy - 1];
  const fields = {};
  for (let c = 0; c < header.length; c++) {
    const key = normalizeKey_(header[c]);
    if (key && own.indexOf(c) === -1) fields[key] = cellStr_(row[c]).replace(/\s+/g, ' ');
  }
  fields.name = cleanName_(row[cols.name - 1]);
  return fields;
}

/** Replaces {{Name}}, {{Institute Name}} etc. Accepts a fields object or just a name string. */
function renderTemplate_(template, fields) {
  const map = typeof fields === 'string' ? { name: fields } : fields;
  return String(template || '').replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (match, key) => {
    const k = normalizeKey_(key);
    return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : match;
  });
}

/** Every {{placeholder}} must match a column title (or Name), so a typo never reaches anyone. */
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
      `Unknown placeholder(s) ${unknown.join(', ')}. You can use {{Name}} and the column titles ` +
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
  const s = cellStr_(raw).toLowerCase().replace(/^mailto:/, '');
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

/** Plain trim + lowercase, no repair. Used for comparing account addresses. */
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

// ===========================================================================
// Time helpers
// ===========================================================================

function getDateKeyInTimezone_(date) {
  const d = date || new Date();
  const tz = CONFIG.TIMEZONE || 'Asia/Kolkata';
  if (typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function') {
    return Utilities.formatDate(d, tz, 'yyyy-MM-dd');
  }
  return d.toLocaleDateString('en-CA', { timeZone: tz });
}

function dateKeyFromValue_(v) {
  if (v === null || v === undefined || v === '') return '';
  const d = v instanceof Date ? v : new Date(v);
  return isNaN(d.getTime()) ? '' : getDateKeyInTimezone_(d);
}

function daysBetweenKeys_(a, b) {
  const toUtc = (k) => { const p = k.split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]); };
  return Math.round((toUtc(b) - toUtc(a)) / 86400000);
}

function nowMinutesInTimezone_() {
  const tz = CONFIG.TIMEZONE || 'Asia/Kolkata';
  let hm;
  if (typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function') {
    hm = Utilities.formatDate(new Date(), tz, 'H:mm');
  } else {
    hm = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  }
  const [h, m] = hm.split(':').map(Number);
  return (h % 24) * 60 + m;
}

function getCurrentHourInTimezone_() {
  return Math.floor(nowMinutesInTimezone_() / 60);
}

function formatTime_(d) {
  const tz = CONFIG.TIMEZONE || 'Asia/Kolkata';
  if (typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function') {
    return Utilities.formatDate(d, tz, 'dd MMM HH:mm');
  }
  return d.toLocaleString('en-GB', { timeZone: tz });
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

function sleepRandomDelay_() {
  const min = Math.round(CONFIG.MIN_DELAY_SECONDS * 1000);
  const max = Math.round(CONFIG.MAX_DELAY_SECONDS * 1000);
  const delayMs = min + Math.floor(Math.random() * (max - min + 1));
  Utilities.sleep(delayMs);
  return delayMs;
}

function isNearExecutionLimit_(startTime) {
  return Date.now() - startTime >= CONFIG.MAX_EXECUTION_MS;
}

function showMessage_(text) {
  Logger.log(text);
  try {
    SpreadsheetApp.getUi().alert(text);
  } catch (e) {
    // Not opened from the Sheet (editor run or trigger): the log above is enough.
  }
}

// ===========================================================================
// Configuration checks (clear messages instead of silent failures)
// ===========================================================================

function validateConfiguration() {
  if (CONFIG.TEST_MODE) {
    const bad = (CONFIG.TEST_EMAILS || []).filter((e) => isPlaceholderEmail_(normalizeEmail_(e)));
    if (bad.length) {
      throw new Error(`Replace the placeholder test address(es) ${bad.join(', ')} with your own address in TEST_EMAILS.`);
    }
  }
  const cols = getColumns_();
  const used = [cols.name, cols.email, cols.status, cols.sentAt, cols.sentBy];
  if (new Set(used).size !== used.length) {
    throw new Error('NAME_COLUMN, EMAIL_COLUMN, STATUS_COLUMN, SENT_AT_COLUMN and SENT_BY_COLUMN must all be different letters.');
  }
  if (!ALLOWED_TRIGGER_MINUTES.includes(Number(CONFIG.TRIGGER_INTERVAL_MINUTES))) {
    throw new Error(`TRIGGER_INTERVAL_MINUTES must be one of: ${ALLOWED_TRIGGER_MINUTES.join(', ')}.`);
  }
  if (!(CONFIG.MIN_DELAY_SECONDS >= 0) || !(CONFIG.MAX_DELAY_SECONDS >= CONFIG.MIN_DELAY_SECONDS)) {
    throw new Error('MAX_DELAY_SECONDS must be at least MIN_DELAY_SECONDS, and both 0 or more.');
  }
  if (!(CONFIG.MAX_PER_RUN >= 1)) throw new Error('MAX_PER_RUN must be at least 1.');
  if (CONFIG.MAX_PER_RUN * CONFIG.MAX_DELAY_SECONDS > 240) {
    throw new Error(
      `MAX_PER_RUN (${CONFIG.MAX_PER_RUN}) x MAX_DELAY_SECONDS (${CONFIG.MAX_DELAY_SECONDS}) is over 240 seconds, ` +
      'but one run may only last about 4 minutes. Lower one of them.'
    );
  }
  if (!(CONFIG.TOTAL_DAILY_LIMIT >= 1)) throw new Error('TOTAL_DAILY_LIMIT must be at least 1.');
  if (!(CONFIG.DEFAULT_SENDER_DAILY_LIMIT >= 1)) throw new Error('DEFAULT_SENDER_DAILY_LIMIT must be at least 1.');
  for (const key of ['ACTIVE_WINDOW_START_HOUR', 'ACTIVE_WINDOW_END_HOUR']) {
    const h = Number(CONFIG[key]);
    if (!(h >= 0 && h <= 24)) throw new Error(`${key} must be an hour between 0 and 24.`);
  }
  for (const key of ['SENDER_NAME', 'SUBJECT_TEMPLATE', 'BODY_TEMPLATE', 'NAME_FALLBACK']) {
    if (!cellStr_(CONFIG[key])) throw new Error(`${key} must not be empty (Settings tab).`);
  }
}

// Export for local Node.js tests only (ignored by Google Apps Script).
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    CONFIG,
    STATUS,
    WARMUP_STEPS,
    sendAutomatedBatch,
    runBatchFromMenu,
    setupMailer,
    installTrigger,
    uninstallTriggers,
    showStatus,
    checkQuotaStatus,
    previewNextEmails,
    resumeMailer,
    renderTemplate_,
    cleanName_,
    cleanEmail_,
    normalizeEmail_,
    isValidEmail_,
    columnIndex_,
    columnLetter_,
    extractSpreadsheetId_,
    isWithinActiveWindow_,
    perRunLimit_,
    warmupLimit_,
  };
}
