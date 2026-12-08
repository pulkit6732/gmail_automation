/**
 * GITAM Universal 24/7 Rate-Limited Email Automation (Google Apps Script)
 *
 * Phase 1: Leave TEST_MODE = true, fill in CONFIG (or use config.json + apply-config.js),
 *          and run sendAutomatedBatch().
 * Phase 2: Only after confirming test emails landed in Primary inbox with {{Name}} replaced,
 *          set TEST_MODE = false and run installTrigger() once.
 */

const CONFIG = {
  // === PHASE CONTROL ===
  // Keep true during Phase 1 testing. Set to false ONLY after verifying test emails in Primary inbox.
  TEST_MODE: true,

  // === ACCOUNT & SENDER SETTINGS ===
  // Account mode: 'gitam.edu' (Google Workspace, ~1500/day) or 'gmail.com' (Personal Gmail, 100/day).
  ACCOUNT_MODE: 'gitam.edu',
  // Your @gitam.edu or @gmail.com email running this script (used as a safety check).
  SENDER_EMAIL: 'your-email@gitam.edu',
  // Display name shown to recipients in their inbox.
  SENDER_NAME: 'GITAM Events Team',
  // Optional reply-to email (leave empty '' to use SENDER_EMAIL default).
  REPLY_TO: '',

  // === GOOGLE SHEET SETTINGS ===
  // Paste the full Google Sheet URL or just the Spreadsheet ID.
  // If bound directly to the Sheet (Extensions -> Apps Script), leaving this as placeholder or '' falls back to the active sheet.
  SHEET_URL_OR_ID: 'PASTE_YOUR_GOOGLE_SHEET_URL_OR_ID_HERE',
  // Exact name of the tab containing columns A: Name, B: Email, C: Status, D: Sent At.
  SHEET_TAB_NAME: 'Sheet1',

  // === PHASE 1 TEST EMAILS (USED ONLY WHEN TEST_MODE = true) ===
  TEST_EMAILS: [
    'your-test-email-1@gitam.edu',
    'your-personal-email@gmail.com',
  ],
  // Fallback display name used when a test email is not listed as a pending row in the sheet.
  TEST_FALLBACK_NAME: 'Test Student',

  // === EMAIL CONTENT TEMPLATES ===
  // Use {{Name}} anywhere in Subject or Body; blank names automatically fall back to "Student".
  SUBJECT_TEMPLATE: 'Important Update for {{Name}}',
  BODY_TEMPLATE: [
    'Dear {{Name}},',
    '',
    'Replace this section with your exact message for {{Name}}.',
    'Keep the message clean plain text without URL shorteners for best inbox placement.',
    '',
    'Best regards,',
    'GITAM Events Team',
  ].join('\n'),

  // === RATE LIMITING, TIME LIMITER & ANTI-BLOCK SETTINGS ===
  BATCH_SIZE: 10,                   // Max emails sent per trigger run
  MIN_QUOTA_BUFFER: 100,            // Auto-stop if MailApp.getRemainingDailyQuota() < this value
  MAX_DAILY_SENDS: 0,               // Optional hard daily cap (0 = disabled; e.g. 300 for safe Workspace warmup)
  MIN_DELAY_MS: 3000,               // Minimum random delay between emails (ms)
  MAX_DELAY_MS: 6000,               // Maximum random delay between emails (ms)
  MAX_CONSECUTIVE_ERRORS: 3,        // Circuit breaker: stops run if N sends fail consecutively
  LOCK_TIMEOUT_MS: 10000,           // ScriptLock wait timeout (ms)
  MAX_EXECUTION_MS: 270000,         // 4.5 min soft cap (safely under Apps Script's 6-minute hard limit)
  TRIGGER_INTERVAL_MINUTES: 15,     // Allowed Apps Script values: 1, 5, 10, 15, 30

  // === OPTIONAL ACTIVE TIME WINDOW (ANTI-SPAM SCHEDULE LIMITER) ===
  ACTIVE_WINDOW_ENABLED: false,     // false = true 24/7; true = only send between START and END hours
  ACTIVE_WINDOW_START_HOUR: 8,      // 0-23 inclusive (e.g., 8 = 08:00)
  ACTIVE_WINDOW_END_HOUR: 21,       // 1-24 exclusive (e.g., 21 = stops at 21:00)
  TIMEZONE: 'Asia/Kolkata',         // IANA timezone used for daily cap & active window checks
};

const COLUMNS = {
  NAME: 1,    // Column A
  EMAIL: 2,   // Column B
  STATUS: 3,  // Column C
  SENT_AT: 4, // Column D
};

const ALLOWED_TRIGGER_MINUTES = [1, 5, 10, 15, 30];

/**
 * Adds a custom "GITAM Mailer" menu inside the bound Google Sheet UI.
 */
function onOpen() {
  if (typeof SpreadsheetApp === 'undefined' || typeof SpreadsheetApp.getUi !== 'function') {
    return;
  }
  SpreadsheetApp.getUi()
    .createMenu('GITAM Mailer')
    .addItem('Run Batch Now (sendAutomatedBatch)', 'sendAutomatedBatch')
    .addItem('Check Quota & Daily Counter', 'checkQuotaStatus')
    .addItem('Setup Sheet Headers (A:D)', 'setupTargetSheetHeaders')
    .addSeparator()
    .addItem('Install 24/7 Trigger (Phase 2)', 'installTrigger')
    .addItem('Stop All Triggers', 'uninstallTriggers')
    .addToUi();
}

/**
 * Ensures Column A-D headers exist on the configured target sheet.
 */
function setupTargetSheetHeaders() {
  const sheet = getTargetSheet();
  ensureHeaders(sheet);
  Logger.log(`Verified headers on "${CONFIG.SHEET_TAB_NAME}".`);
}

/**
 * Logs current MailApp daily quota and script-tracked daily send count.
 */
function checkQuotaStatus() {
  const remaining = MailApp.getRemainingDailyQuota();
  const sentToday = getDailySentCount_();
  const capLabel = CONFIG.MAX_DAILY_SENDS > 0 ? String(CONFIG.MAX_DAILY_SENDS) : 'Unlimited (buffer only)';
  const message =
    `Mode: ${CONFIG.TEST_MODE ? 'TEST_MODE' : 'LIVE_MODE'} | ` +
    `Remaining MailApp Quota: ${remaining} (Buffer: ${CONFIG.MIN_QUOTA_BUFFER}) | ` +
    `Sent Today: ${sentToday} / ${capLabel}`;
  Logger.log(message);
  return { remaining, sentToday, testMode: CONFIG.TEST_MODE };
}

/**
 * Main entry point executed manually (Phase 1) or every N minutes by trigger (Phase 2).
 */
function sendAutomatedBatch() {
  const startTime = Date.now();
  const lock = LockService.getScriptLock();
  const acquired = lock.tryLock(CONFIG.LOCK_TIMEOUT_MS);

  if (!acquired) {
    Logger.log('Skipped run: another batch execution is already holding the script lock.');
    return { status: 'SKIPPED_LOCKED', sentCount: 0 };
  }

  try {
    validateConfiguration();

    if (!CONFIG.TEST_MODE && !isWithinActiveWindow_()) {
      const hour = getCurrentHourInTimezone_();
      Logger.log(
        `Outside active send window (${CONFIG.ACTIVE_WINDOW_START_HOUR}:00-${CONFIG.ACTIVE_WINDOW_END_HOUR}:00 ${CONFIG.TIMEZONE}, current hour: ${hour}). Skipping run.`
      );
      return { status: 'SKIPPED_OUTSIDE_WINDOW', sentCount: 0 };
    }

    const sheet = getTargetSheet();
    ensureHeaders(sheet);

    const lastRow = sheet.getLastRow();
    const rows = lastRow > 1
      ? sheet.getRange(2, 1, lastRow - 1, 4).getValues()
      : [];

    if (CONFIG.TEST_MODE) {
      return processTestBatch_(sheet, rows, startTime);
    }
    return processLiveBatch_(sheet, rows, startTime);
  } finally {
    lock.releaseLock();
  }
}

/**
 * Phase 1 handler: sends ONLY to CONFIG.TEST_EMAILS, never to student rows,
 * and logs "TEST_SENT" + timestamp in Columns C and D with immediate flush().
 */
function processTestBatch_(sheet, rows, startTime) {
  const testEmailSet = new Set(
    CONFIG.TEST_EMAILS
      .map((email) => normalizeEmail_(email))
      .filter((email) => isValidEmail_(email))
  );

  if (testEmailSet.size === 0) {
    throw new Error('TEST_MODE is true, but CONFIG.TEST_EMAILS has no valid email addresses.');
  }

  let sentCount = 0;
  let errorCount = 0;
  let consecutiveErrors = 0;
  let attempts = 0;
  const processedTestEmails = new Set();

  // First, check if any pending rows in the sheet already match CONFIG.TEST_EMAILS.
  for (let i = 0; i < rows.length; i++) {
    if (sentCount >= CONFIG.BATCH_SIZE || isNearExecutionLimit_(startTime)) {
      break;
    }

    const rowNumber = i + 2;
    const rawName = rows[i][COLUMNS.NAME - 1];
    const email = normalizeEmail_(rows[i][COLUMNS.EMAIL - 1]);
    const status = String(rows[i][COLUMNS.STATUS - 1] || '').trim();

    if (status !== '' || !testEmailSet.has(email)) {
      continue;
    }

    if (!canSendAnotherEmail_()) {
      break;
    }

    if (attempts > 0) {
      sleepRandomDelay_();
    }
    attempts++;

    const ok = sendAndLogRow_(sheet, rowNumber, rawName, email, 'TEST_SENT');
    if (ok) {
      sentCount++;
      consecutiveErrors = 0;
      processedTestEmails.add(email);
    } else {
      errorCount++;
      consecutiveErrors++;
      if (isCircuitBreakerTripped_(consecutiveErrors)) {
        break;
      }
    }
  }

  // For any configured test email not already sent via a pending test row, send and append a test log row.
  for (const testEmail of testEmailSet) {
    if (
      sentCount >= CONFIG.BATCH_SIZE ||
      isNearExecutionLimit_(startTime) ||
      isCircuitBreakerTripped_(consecutiveErrors)
    ) {
      break;
    }
    if (processedTestEmails.has(testEmail)) {
      continue;
    }
    if (!canSendAnotherEmail_()) {
      break;
    }

    if (attempts > 0) {
      sleepRandomDelay_();
    }
    attempts++;

    const targetRow = sheet.getLastRow() + 1;
    sheet.getRange(targetRow, COLUMNS.NAME, 1, 2).setValues([[CONFIG.TEST_FALLBACK_NAME, testEmail]]);
    SpreadsheetApp.flush();

    const ok = sendAndLogRow_(sheet, targetRow, CONFIG.TEST_FALLBACK_NAME, testEmail, 'TEST_SENT');
    if (ok) {
      sentCount++;
      consecutiveErrors = 0;
      processedTestEmails.add(testEmail);
    } else {
      errorCount++;
      consecutiveErrors++;
      if (isCircuitBreakerTripped_(consecutiveErrors)) {
        break;
      }
    }
  }

  const remainingQuota = MailApp.getRemainingDailyQuota();
  Logger.log(
    `[TEST_MODE] Run complete. Sent: ${sentCount}, Errors: ${errorCount}, Remaining daily quota: ${remainingQuota}`
  );
  return { status: 'TEST_COMPLETE', sentCount, errorCount, remainingQuota };
}

/**
 * Phase 2 handler: sends up to BATCH_SIZE pending rows from the sheet,
 * logging "SENT" and timestamp immediately after every email.
 */
function processLiveBatch_(sheet, rows, startTime) {
  let sentCount = 0;
  let skippedCount = 0;
  let errorCount = 0;
  let consecutiveErrors = 0;
  let attempts = 0;

  for (let i = 0; i < rows.length; i++) {
    if (sentCount >= CONFIG.BATCH_SIZE) {
      Logger.log(`Batch limit (${CONFIG.BATCH_SIZE}) reached. Stopping until next run.`);
      break;
    }
    if (isNearExecutionLimit_(startTime)) {
      Logger.log('Approaching Apps Script 6-minute limit. Stopping safely until next run.');
      break;
    }

    const rowNumber = i + 2;
    const rawName = rows[i][COLUMNS.NAME - 1];
    const email = normalizeEmail_(rows[i][COLUMNS.EMAIL - 1]);
    const status = String(rows[i][COLUMNS.STATUS - 1] || '').trim();

    if (status !== '' || !isValidEmail_(email)) {
      skippedCount++;
      continue;
    }

    if (!canSendAnotherEmail_()) {
      break;
    }

    if (attempts > 0) {
      sleepRandomDelay_();
    }
    attempts++;

    const ok = sendAndLogRow_(sheet, rowNumber, rawName, email, 'SENT');
    if (ok) {
      sentCount++;
      consecutiveErrors = 0;
    } else {
      errorCount++;
      consecutiveErrors++;
      if (isCircuitBreakerTripped_(consecutiveErrors)) {
        break;
      }
    }
  }

  const remainingQuota = MailApp.getRemainingDailyQuota();
  Logger.log(
    `[LIVE_MODE] Run complete. Sent: ${sentCount}, Skipped: ${skippedCount}, Errors: ${errorCount}, Remaining daily quota: ${remainingQuota}`
  );
  return { status: 'LIVE_COMPLETE', sentCount, skippedCount, errorCount, remainingQuota };
}

/**
 * Sends a single personalized email and immediately writes Status + Sent At + flush().
 */
function sendAndLogRow_(sheet, rowNumber, rawName, email, statusLabel) {
  const recipientName = resolveRecipientName_(rawName);
  const subject = renderTemplate_(CONFIG.SUBJECT_TEMPLATE, recipientName);
  const body = renderTemplate_(CONFIG.BODY_TEMPLATE, recipientName);

  const mailOptions = {
    to: email,
    subject: subject,
    body: body,
    name: CONFIG.SENDER_NAME,
  };

  if (CONFIG.REPLY_TO && String(CONFIG.REPLY_TO).trim() !== '') {
    mailOptions.replyTo = String(CONFIG.REPLY_TO).trim();
  }

  try {
    MailApp.sendEmail(mailOptions);
    incrementDailySentCount_();
    sheet
      .getRange(rowNumber, COLUMNS.STATUS, 1, 2)
      .setValues([[statusLabel, new Date()]]);
    SpreadsheetApp.flush();
    Logger.log(`Row ${rowNumber}: ${statusLabel} -> ${email} (Name: "${recipientName}")`);
    return true;
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    sheet
      .getRange(rowNumber, COLUMNS.STATUS, 1, 2)
      .setValues([[`ERROR: ${message.slice(0, 120)}`, new Date()]]);
    SpreadsheetApp.flush();
    Logger.log(`Row ${rowNumber}: ERROR sending to ${email} -> ${message}`);
    return false;
  }
}

/**
 * Installs a 24/7 time-driven trigger for sendAutomatedBatch,
 * clearing any duplicate triggers first. Blocked while TEST_MODE is true.
 */
function installTrigger() {
  if (CONFIG.TEST_MODE) {
    throw new Error(
      'Refusing to install 24/7 trigger while TEST_MODE is true. ' +
      'Confirm Phase 1 test emails first, then set CONFIG.TEST_MODE = false.'
    );
  }

  validateConfiguration();
  const removed = clearBatchTriggers_();
  ScriptApp.newTrigger('sendAutomatedBatch')
    .timeBased()
    .everyMinutes(CONFIG.TRIGGER_INTERVAL_MINUTES)
    .create();

  Logger.log(
    `Removed ${removed} existing trigger(s). Installed ${CONFIG.TRIGGER_INTERVAL_MINUTES}-minute trigger for sendAutomatedBatch.`
  );
}

/**
 * Utility to stop the 24/7 automation by deleting all sendAutomatedBatch triggers.
 */
function uninstallTriggers() {
  const removed = clearBatchTriggers_();
  Logger.log(`Removed ${removed} trigger(s) for sendAutomatedBatch.`);
  return removed;
}

function clearBatchTriggers_() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;
  for (const trigger of triggers) {
    if (trigger.getHandlerFunction() === 'sendAutomatedBatch') {
      ScriptApp.deleteTrigger(trigger);
      removed++;
    }
  }
  return removed;
}

/**
 * Checks both MailApp remaining daily quota and optional MAX_DAILY_SENDS cap.
 */
function canSendAnotherEmail_() {
  if (!hasSufficientQuota_()) {
    return false;
  }
  if (CONFIG.MAX_DAILY_SENDS > 0) {
    const sentToday = getDailySentCount_();
    if (sentToday >= CONFIG.MAX_DAILY_SENDS) {
      Logger.log(
        `Stopped: Daily send cap reached (${sentToday}/${CONFIG.MAX_DAILY_SENDS}). Will resume tomorrow.`
      );
      return false;
    }
  }
  return true;
}

function hasSufficientQuota_() {
  const remaining = MailApp.getRemainingDailyQuota();
  if (remaining < CONFIG.MIN_QUOTA_BUFFER) {
    Logger.log(
      `Stopped: Remaining daily quota (${remaining}) is below MIN_QUOTA_BUFFER (${CONFIG.MIN_QUOTA_BUFFER}).`
    );
    return false;
  }
  return true;
}

function isCircuitBreakerTripped_(consecutiveErrors) {
  const limit = Number(CONFIG.MAX_CONSECUTIVE_ERRORS || 0);
  if (limit > 0 && consecutiveErrors >= limit) {
    Logger.log(
      `Circuit breaker triggered after ${consecutiveErrors} consecutive send failures. Stopping batch to protect sender reputation.`
    );
    return true;
  }
  return false;
}

function getDateKeyInTimezone_() {
  const tz = CONFIG.TIMEZONE || 'Asia/Kolkata';
  if (typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function') {
    return Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  }
  return new Date().toLocaleDateString('en-CA', { timeZone: tz });
}

function getCurrentHourInTimezone_() {
  const tz = CONFIG.TIMEZONE || 'Asia/Kolkata';
  if (typeof Utilities !== 'undefined' && typeof Utilities.formatDate === 'function') {
    return Number(Utilities.formatDate(new Date(), tz, 'H'));
  }
  const hourStr = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: 'numeric',
    hour12: false,
  }).format(new Date());
  return Number(hourStr) % 24;
}

function isWithinActiveWindow_() {
  if (!CONFIG.ACTIVE_WINDOW_ENABLED) {
    return true;
  }
  const hour = getCurrentHourInTimezone_();
  const start = Number(CONFIG.ACTIVE_WINDOW_START_HOUR);
  const end = Number(CONFIG.ACTIVE_WINDOW_END_HOUR);
  if (start === end) {
    return true;
  }
  if (start < end) {
    return hour >= start && hour < end;
  }
  // Overnight window (e.g. 20 -> 6)
  return hour >= start || hour < end;
}

function getDailyPropertyKey_() {
  return `DAILY_SENT_${getDateKeyInTimezone_()}`;
}

function getDailySentCount_() {
  if (typeof PropertiesService === 'undefined') {
    return 0;
  }
  const props = PropertiesService.getScriptProperties();
  return Number(props.getProperty(getDailyPropertyKey_()) || 0);
}

function incrementDailySentCount_() {
  if (typeof PropertiesService === 'undefined') {
    return;
  }
  const props = PropertiesService.getScriptProperties();
  const key = getDailyPropertyKey_();
  const next = Number(props.getProperty(key) || 0) + 1;
  props.setProperty(key, String(next));
}

/**
 * Sleeps for a randomized duration between MIN_DELAY_MS and MAX_DELAY_MS (3-6 seconds).
 */
function sleepRandomDelay_() {
  const span = CONFIG.MAX_DELAY_MS - CONFIG.MIN_DELAY_MS + 1;
  const delayMs = CONFIG.MIN_DELAY_MS + Math.floor(Math.random() * span);
  Utilities.sleep(delayMs);
  return delayMs;
}

function isNearExecutionLimit_(startTime) {
  return Date.now() - startTime >= CONFIG.MAX_EXECUTION_MS;
}

/**
 * Replaces all {{Name}} placeholders safely (handles "$" in names without special-pattern issues).
 */
function renderTemplate_(template, recipientName) {
  return String(template || '').replace(/\{\{Name\}\}/g, () => recipientName);
}

function resolveRecipientName_(rawName) {
  const trimmed = String(rawName == null ? '' : rawName).trim();
  return trimmed === '' ? 'Student' : trimmed;
}

function normalizeEmail_(rawEmail) {
  return String(rawEmail == null ? '' : rawEmail).trim().toLowerCase();
}

function isValidEmail_(email) {
  if (!email || typeof email !== 'string') {
    return false;
  }
  // Reject whitespace/commas/multiple addresses and require basic user@domain.tld structure.
  return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/.test(email);
}

function extractSpreadsheetId_(urlOrId) {
  const value = String(urlOrId || '').trim();
  if (!value || value === 'PASTE_YOUR_GOOGLE_SHEET_URL_OR_ID_HERE') {
    return '';
  }
  const match = value.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match ? match[1] : value;
}

function getTargetSheet() {
  const id = extractSpreadsheetId_(CONFIG.SHEET_URL_OR_ID);
  const spreadsheet = id
    ? SpreadsheetApp.openById(id)
    : SpreadsheetApp.getActiveSpreadsheet();

  if (!spreadsheet) {
    throw new Error(
      'Could not open Google Sheet. Either bind this script to the Sheet or set CONFIG.SHEET_URL_OR_ID.'
    );
  }

  const sheet = spreadsheet.getSheetByName(CONFIG.SHEET_TAB_NAME);
  if (!sheet) {
    throw new Error(
      `Sheet tab "${CONFIG.SHEET_TAB_NAME}" not found. Update CONFIG.SHEET_TAB_NAME to match your tab.`
    );
  }
  return sheet;
}

function ensureHeaders(sheet) {
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, 4).setValues([['Name', 'Email', 'Status', 'Sent At']]);
    SpreadsheetApp.flush();
  }
}

function validateConfiguration() {
  const activeEmail = normalizeEmail_(Session.getActiveUser().getEmail());
  const expectedEmail = normalizeEmail_(CONFIG.SENDER_EMAIL);
  const placeholderSenders = new Set(['your-email@gitam.edu', 'your-email@gmail.com']);

  if (
    expectedEmail &&
    !placeholderSenders.has(expectedEmail) &&
    activeEmail &&
    activeEmail !== expectedEmail
  ) {
    throw new Error(
      `Active account (${activeEmail}) does not match CONFIG.SENDER_EMAIL (${expectedEmail}). ` +
      'Run and authorize this script from the configured Google account.'
    );
  }

  const isGmailSender =
    CONFIG.ACCOUNT_MODE === 'gmail.com' || expectedEmail.endsWith('@gmail.com');
  if (isGmailSender && Number(CONFIG.MIN_QUOTA_BUFFER) >= 100) {
    throw new Error(
      'Personal @gmail.com accounts have a 100/day MailApp quota, so MIN_QUOTA_BUFFER >= 100 will block all sends. ' +
      'Use config.gmail.template.json (MIN_QUOTA_BUFFER: 15, MAX_DAILY_SENDS: 75, BATCH_SIZE: 5).'
    );
  }

  if (CONFIG.TEST_MODE) {
    const placeholderTestEmails = new Set([
      'your-test-email-1@gitam.edu',
      'your-personal-email@gmail.com',
    ]);
    const hasPlaceholder = (CONFIG.TEST_EMAILS || []).some((e) =>
      placeholderTestEmails.has(normalizeEmail_(e))
    );
    if (hasPlaceholder) {
      throw new Error(
        'Replace placeholder emails in CONFIG.TEST_EMAILS with your real test email addresses before running Phase 1.'
      );
    }
  }

  if (!ALLOWED_TRIGGER_MINUTES.includes(Number(CONFIG.TRIGGER_INTERVAL_MINUTES))) {
    throw new Error(
      `CONFIG.TRIGGER_INTERVAL_MINUTES (${CONFIG.TRIGGER_INTERVAL_MINUTES}) must be one of: ${ALLOWED_TRIGGER_MINUTES.join(', ')}.`
    );
  }
  if (CONFIG.MIN_DELAY_MS < 0 || CONFIG.MAX_DELAY_MS < CONFIG.MIN_DELAY_MS) {
    throw new Error('Invalid delay bounds: MAX_DELAY_MS must be >= MIN_DELAY_MS >= 0.');
  }
  if (CONFIG.BATCH_SIZE < 1) {
    throw new Error('CONFIG.BATCH_SIZE must be at least 1.');
  }
  if (!String(CONFIG.SENDER_NAME || '').trim()) {
    throw new Error('CONFIG.SENDER_NAME must not be empty.');
  }
  if (!String(CONFIG.SUBJECT_TEMPLATE || '').trim()) {
    throw new Error('CONFIG.SUBJECT_TEMPLATE must not be empty.');
  }
  if (!String(CONFIG.BODY_TEMPLATE || '').trim()) {
    throw new Error('CONFIG.BODY_TEMPLATE must not be empty.');
  }
}

// Export for local Node.js verification only (ignored in Google Apps Script runtime).
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    CONFIG,
    COLUMNS,
    sendAutomatedBatch,
    installTrigger,
    uninstallTriggers,
    checkQuotaStatus,
    setupTargetSheetHeaders,
    renderTemplate_,
    resolveRecipientName_,
    normalizeEmail_,
    isValidEmail_,
    extractSpreadsheetId_,
    isWithinActiveWindow_,
  };
}
