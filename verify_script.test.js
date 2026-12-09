const test = require('node:test');
const assert = require('node:assert/strict');

// ---------------------------------------------------------------------------
// Mock Google services. A spreadsheet holds several tabs; state.grid is the list tab.
// ---------------------------------------------------------------------------

function makeSheet(grid) {
  return {
    grid,
    getLastRow() {
      return grid.length;
    },
    getRange(row, col, numRows, numCols) {
      return {
        getValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const rowArr = grid[row - 1 + r] || [];
            const slice = [];
            for (let c = 0; c < numCols; c++) slice.push(rowArr[col - 1 + c] ?? '');
            out.push(slice);
          }
          return out;
        },
        setValues(values) {
          for (let r = 0; r < numRows; r++) {
            const idx = row - 1 + r;
            while (grid.length <= idx) grid.push([]);
            for (let c = 0; c < numCols; c++) grid[idx][col - 1 + c] = values[r][c];
          }
        },
      };
    },
    setFrozenRows() {},
  };
}

function createHarness(options = {}) {
  const tabName = options.tabName || 'Sheet1';
  const state = {
    grid: (options.initialRows || []).map((r) => [...r]),
    sentEmails: [],
    sleeps: [],
    flushCount: 0,
    logs: [],
    triggers: [...(options.initialTriggers || [])],
    scriptProperties: { ...(options.scriptProperties || {}) },
    quota: options.initialQuota ?? 1500,
    lockAcquired: options.lockAcquired ?? true,
    lockReleased: false,
    activeEmail: options.activeEmail ?? 'events@gitam.edu',
    failOnEmails: new Set(options.failOnEmails || []),
    tabs: {},
  };
  state.tabs[tabName] = makeSheet(state.grid);
  for (const [name, rows] of Object.entries(options.tabs || {})) {
    state.tabs[name] = makeSheet(rows.map((r) => [...r]));
  }

  const spreadsheet = {
    getSheetByName: (name) => state.tabs[name] || null,
    insertSheet: (name) => (state.tabs[name] = makeSheet([])),
  };

  global.SpreadsheetApp = {
    openById: () => spreadsheet,
    getActiveSpreadsheet: () => spreadsheet,
    flush: () => { state.flushCount++; },
  };
  global.MailApp = {
    getRemainingDailyQuota: () => state.quota,
    sendEmail(msg) {
      if (state.failOnEmails.has(msg.to)) throw new Error(`SMTP rejected ${msg.to}`);
      state.quota -= 1;
      state.sentEmails.push({ ...msg, from: state.activeEmail });
    },
  };
  global.LockService = {
    getScriptLock: () => ({
      tryLock: () => state.lockAcquired,
      releaseLock: () => { state.lockReleased = true; },
    }),
  };
  global.Utilities = { sleep: (ms) => { state.sleeps.push(ms); } };
  global.Logger = { log: (msg) => { state.logs.push(String(msg)); } };
  const user = () => ({ getEmail: () => state.activeEmail });
  global.Session = { getActiveUser: user, getEffectiveUser: user };
  global.PropertiesService = {
    getScriptProperties: () => ({
      getProperty: (k) => state.scriptProperties[k] ?? null,
      setProperty: (k, v) => { state.scriptProperties[k] = String(v); },
    }),
  };
  global.ScriptApp = {
    getProjectTriggers: () => state.triggers.map((t) => ({ getHandlerFunction: () => t.handler, _id: t.id })),
    deleteTrigger: (trigger) => { state.triggers = state.triggers.filter((t) => t.id !== trigger._id); },
    newTrigger: (handler) => ({
      timeBased: () => ({
        everyMinutes: (minutes) => ({
          create: () => { state.triggers.push({ id: `trig-${state.triggers.length + 1}`, handler, minutes }); },
        }),
      }),
    }),
  };

  delete require.cache[require.resolve('./Code.gs')];
  const script = require('./Code.gs');
  // Deterministic defaults for tests: no warm-up, no pacing, no sending window, short delays.
  Object.assign(script.CONFIG, {
    WARMUP: false, EVEN_PACING: false, ACTIVE_WINDOW_ENABLED: false,
    MAX_PER_RUN: 10, MIN_DELAY_SECONDS: 3, MAX_DELAY_SECONDS: 6,
    TEST_EMAILS: ['tester1@gitam.edu', 'tester2@gmail.com'],
  });
  if (!options.iicLayout) {
    Object.assign(script.CONFIG, {
      NAME_COLUMN: 'A', EMAIL_COLUMN: 'B', STATUS_COLUMN: 'C', SENT_AT_COLUMN: 'D', SENT_BY_COLUMN: 'E',
      NAME_FALLBACK: 'Student',
    });
  }
  return { script, state, spreadsheet };
}

const HDR = ['Name', 'Email', 'Status', 'Sent At', 'Sent By'];
const statusOf = (state, sheetRow) => state.grid[sheetRow - 1][2];
const daysAgo = (n) => new Date(Date.now() - n * 86400000);
const people = (n, prefix = 's') => {
  const rows = [HDR];
  for (let i = 1; i <= n; i++) rows.push([`Person ${i}`, `${prefix}${i}@gitam.edu`, '', '', '']);
  return rows;
};

// ---------------------------------------------------------------------------
// Practice mode
// ---------------------------------------------------------------------------

test('TEST_MODE sends only to TEST_EMAILS, personalised from real rows, and never writes to the sheet', () => {
  const { script, state } = createHarness({
    initialRows: [HDR, ['ANANYA RAO', 'ananya@gitam.edu', '', '', ''], ['Rohit', 'rohit@gitam.edu', '', '', '']],
  });
  script.CONFIG.SUBJECT_TEMPLATE = 'Hello {{Name}}';
  script.CONFIG.BODY_TEMPLATE = 'Hi {{Name}},\nWelcome {{name}}!';
  const before = JSON.stringify(state.grid);

  const result = script.sendAutomatedBatch();

  assert.equal(result.sentCount, 2);
  assert.deepEqual(state.sentEmails.map((m) => m.to), ['tester1@gitam.edu', 'tester2@gmail.com']);
  assert.equal(state.sentEmails[0].subject, 'Hello Ananya Rao');
  assert.equal(state.sentEmails[0].body, 'Hi Ananya Rao,\nWelcome Ananya Rao!');
  assert.equal(state.sentEmails[1].subject, 'Hello Rohit');
  assert.equal(JSON.stringify(state.grid), before, 'sheet must be untouched in TEST_MODE');
  assert.equal(state.sleeps.length, 1);
  assert.ok(state.sleeps[0] >= 3000 && state.sleeps[0] <= 6000);
  assert.equal(state.lockReleased, true);
});

test('TEST_MODE = TRUE is an emergency stop: automatic (trigger) runs send nothing', () => {
  const { script, state } = createHarness({ initialRows: people(3) });
  script.CONFIG.TEST_MODE = true;
  const res = script.sendAutomatedBatch({ triggerUid: '123', authMode: 'FULL' });
  assert.equal(res.status, 'SKIPPED_TEST_MODE');
  assert.equal(state.sentEmails.length, 0);
});

test('TEST_MODE refuses placeholder or empty test addresses', () => {
  const { script, state } = createHarness({ initialRows: people(1) });
  for (const placeholder of ['your-email@gmail.com', 'your-secondary-email@gitam.edu', 'someone@example.com']) {
    script.CONFIG.TEST_EMAILS = ['me@gitam.edu', placeholder];
    assert.throws(() => script.sendAutomatedBatch(), /placeholder test address/);
  }
  script.CONFIG.TEST_EMAILS = [];
  assert.throws(() => script.sendAutomatedBatch(), /TEST_EMAILS is empty/);
  assert.equal(state.sentEmails.length, 0);
});

// ---------------------------------------------------------------------------
// Live sending basics
// ---------------------------------------------------------------------------

test('LIVE: per-run cap, delays, crash-safe writes, invalid rows marked, fallback name, $ safe, Sent By recorded', () => {
  const rows = [HDR,
    ['Already Sent', 'done@gitam.edu', 'SENT', daysAgo(2), 'old@gitam.edu'],
    ['Invalid Email', 'not-an-email', '', '', ''],
    ['Blank Email', '', '', '', ''],
    ['', 'noname@gitam.edu', '', '', ''],
    ['Price $100', 'dollar@gitam.edu', '', '', '']];
  for (let i = 1; i <= 12; i++) rows.push([`Student ${i}`, `s${i}@gitam.edu`, '', '', '']);
  const { script, state } = createHarness({ initialRows: rows });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.SUBJECT_TEMPLATE = 'Update for {{Name}}';
  script.CONFIG.BODY_TEMPLATE = 'Hi {{Name}}, details for {{Name}}.';

  const result = script.sendAutomatedBatch();

  assert.equal(result.sentCount, 10);
  assert.equal(result.skippedCount, 1);
  assert.equal(result.markedCount, 2);
  assert.equal(statusOf(state, 3), 'INVALID_EMAIL');
  assert.equal(statusOf(state, 4), 'INVALID_EMAIL');
  assert.equal(state.sentEmails[0].subject, 'Update for Student');
  assert.equal(state.sentEmails[1].subject, 'Update for Price $100');
  assert.equal(state.sleeps.length, 9);
  for (const ms of state.sleeps) assert.ok(ms >= 3000 && ms <= 6000);
  assert.equal(statusOf(state, 14), 'SENT');
  assert.ok(state.grid[13][3] instanceof Date);
  assert.equal(state.grid[13][4], 'events@gitam.edu');
  assert.equal(statusOf(state, 15), '', 'next row waits for the next run');
  assert.ok(state.flushCount >= 10);
});

test('Each address is mailed once: duplicates (any case/spacing) and already-handled addresses are skipped', () => {
  const { script, state } = createHarness({
    initialRows: [HDR,
      ['Unsub', 'gone@gitam.edu', 'UNSUBSCRIBED', '', ''],
      ['Unsub again', 'Gone@gitam.edu', '', '', ''],
      ['A', 'x@gitam.edu', '', '', ''],
      ['A again', ' X@GITAM.edu ', '', '', '']],
  });
  script.CONFIG.TEST_MODE = false;
  script.sendAutomatedBatch();
  assert.deepEqual(state.sentEmails.map((m) => m.to), ['x@gitam.edu']);
  assert.equal(statusOf(state, 3), 'DUPLICATE');
  assert.equal(statusOf(state, 5), 'DUPLICATE');
});

test('When every row is handled the trigger removes itself', () => {
  const { script, state } = createHarness({
    initialRows: people(1),
    initialTriggers: [{ id: 't1', handler: 'sendAutomatedBatch', minutes: 15 }],
  });
  script.CONFIG.TEST_MODE = false;
  assert.equal(script.sendAutomatedBatch().status, 'LIST_COMPLETE');
  assert.equal(state.triggers.length, 0);
});

test('Lock contention skips execution cleanly', () => {
  const { script, state } = createHarness({ lockAcquired: false, initialRows: people(1) });
  script.CONFIG.TEST_MODE = false;
  assert.equal(script.sendAutomatedBatch().status, 'SKIPPED_LOCKED');
  assert.equal(state.sentEmails.length, 0);
});

// ---------------------------------------------------------------------------
// Rate limits
// ---------------------------------------------------------------------------

test('Quota buffer stops sending below MIN_QUOTA_BUFFER', () => {
  const { script, state } = createHarness({
    initialQuota: 102,
    initialRows: people(4),
    initialTriggers: [{ id: 't1', handler: 'sendAutomatedBatch', minutes: 15 }],
  });
  script.CONFIG.TEST_MODE = false;
  assert.equal(script.sendAutomatedBatch().sentCount, 3);
  assert.equal(state.quota, 99);
  assert.equal(statusOf(state, 5), '');
  assert.equal(state.triggers.length, 1, 'trigger stays while rows are waiting');
});

test('Per-sender daily limit is counted from the Sheet, so it holds across runs', () => {
  const { script, state } = createHarness({ initialRows: people(3) });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.DEFAULT_SENDER_DAILY_LIMIT = 2;
  assert.equal(script.sendAutomatedBatch().sentCount, 2);
  const second = script.sendAutomatedBatch();
  assert.equal(second.status, 'DAILY_LIMIT_REACHED');
  assert.match(second.reason, /Daily limit reached for events@gitam\.edu: 2\/2/);
  assert.equal(statusOf(state, 4), '');
});

test('Sends from yesterday do not count against today', () => {
  const rows = people(3);
  rows.push(['Old', 'old@gitam.edu', 'SENT', daysAgo(1), 'events@gitam.edu']);
  const { script } = createHarness({ initialRows: rows });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.DEFAULT_SENDER_DAILY_LIMIT = 2;
  assert.equal(script.sendAutomatedBatch().sentCount, 2);
});

test('TOTAL_DAILY_LIMIT caps all senders together', () => {
  const rows = people(5);
  rows.push(['X', 'x1@gitam.edu', 'SENT', new Date(), 'other@gitam.edu']);
  rows.push(['Y', 'y1@gitam.edu', 'SENT', new Date(), 'other@gitam.edu']);
  const { script } = createHarness({ initialRows: rows });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.TOTAL_DAILY_LIMIT = 3;
  assert.equal(script.sendAutomatedBatch().sentCount, 1);
  const again = script.sendAutomatedBatch();
  assert.equal(again.status, 'DAILY_LIMIT_REACHED');
  assert.match(again.reason, /Total daily limit reached: 3\/3/);
});

test('Warm-up: 20 on the first day, more as the sender gets older', () => {
  const { script } = createHarness({ initialRows: people(30) });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.WARMUP = true;
  script.CONFIG.MAX_PER_RUN = 50;
  script.CONFIG.MAX_DELAY_SECONDS = 4;
  const first = script.sendAutomatedBatch();
  assert.equal(first.sentCount, 20);
  assert.equal(script.sendAutomatedBatch().status, 'DAILY_LIMIT_REACHED');

  assert.deepEqual([1, 2, 3, 4, 5].map(script.warmupLimit_), [20, 30, 40, 50, 70]);
  assert.equal(script.warmupLimit_(99), script.WARMUP_STEPS[script.WARMUP_STEPS.length - 1]);

  // A sender whose first send was 3 days ago is on day 4 -> 50/day (capped by its own limit).
  const rows = people(60);
  rows.push(['Old', 'old@gitam.edu', 'SENT', daysAgo(3), 'events@gitam.edu']);
  const h = createHarness({ initialRows: rows });
  Object.assign(h.script.CONFIG, { TEST_MODE: false, WARMUP: true, MAX_PER_RUN: 60, MAX_DELAY_SECONDS: 3 });
  assert.equal(h.script.sendAutomatedBatch().sentCount, 50);
});

test('Even pacing spreads the day evenly over the runs left', () => {
  const { script } = createHarness();
  // 250 left, 12 hours left, every 15 min = 48 runs -> 6 per run
  assert.equal(script.perRunLimit_(250, 720, 15, 15, true), 6);
  // late in the day it catches up, but never above MAX_PER_RUN
  assert.equal(script.perRunLimit_(100, 30, 15, 15, true), 15);
  assert.equal(script.perRunLimit_(10, 5, 15, 15, true), 10);
  assert.equal(script.perRunLimit_(0, 600, 15, 15, true), 0);
  assert.equal(script.perRunLimit_(250, 720, 15, 15, false), 15);
});

test('ACTIVE_WINDOW_ENABLED skips runs outside sending hours', () => {
  const { script } = createHarness({ initialRows: people(1) });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.ACTIVE_WINDOW_ENABLED = true;
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }).format(new Date())) % 24;
  script.CONFIG.ACTIVE_WINDOW_START_HOUR = (hour + 2) % 24;
  script.CONFIG.ACTIVE_WINDOW_END_HOUR = (hour + 3) % 24;
  assert.equal(script.sendAutomatedBatch().status, 'SKIPPED_OUTSIDE_WINDOW');
});

test('Personal Gmail sender is capped at 80/day and uses a 15 quota buffer', () => {
  const { script, state } = createHarness({ activeEmail: 'club@gmail.com', initialQuota: 17, initialRows: people(5) });
  script.CONFIG.TEST_MODE = false;
  assert.equal(script.sendAutomatedBatch().sentCount, 3); // 17,16,15 ok; 14 < 15 stops
  assert.equal(state.quota, 14);

  const h = createHarness({ activeEmail: 'club@gmail.com', initialRows: people(120) });
  Object.assign(h.script.CONFIG, { TEST_MODE: false, DEFAULT_SENDER_DAILY_LIMIT: 500, MAX_PER_RUN: 100, MIN_DELAY_SECONDS: 1, MAX_DELAY_SECONDS: 2 });
  assert.equal(h.script.sendAutomatedBatch().sentCount, 80);
});

test('Delay settings that could exceed the run time are refused with a clear message', () => {
  const { script } = createHarness({ initialRows: people(1) });
  Object.assign(script.CONFIG, { TEST_MODE: false, MAX_PER_RUN: 30, MAX_DELAY_SECONDS: 20 });
  assert.throws(() => script.sendAutomatedBatch(), /over 240 seconds/);
});

// ---------------------------------------------------------------------------
// Several sender accounts (Senders tab)
// ---------------------------------------------------------------------------

const SENDERS_HDR = ['Sender email', 'Daily limit', 'Active (YES/NO)', 'Today', 'Paused?'];

test('Senders tab: unlisted or switched-off accounts do not send; listed account uses its own limit', () => {
  const tabs = { Senders: [SENDERS_HDR, ['a@gitam.edu', 3, 'YES'], ['b@gitam.edu', 5, 'NO']] };

  const outsider = createHarness({ activeEmail: 'stranger@gitam.edu', initialRows: people(5), tabs });
  outsider.script.CONFIG.TEST_MODE = false;
  assert.equal(outsider.script.sendAutomatedBatch().status, 'SKIPPED_NOT_A_SENDER');

  const off = createHarness({ activeEmail: 'b@gitam.edu', initialRows: people(5), tabs });
  off.script.CONFIG.TEST_MODE = false;
  assert.equal(off.script.sendAutomatedBatch().status, 'SKIPPED_SENDER_OFF');

  const a = createHarness({ activeEmail: 'A@gitam.edu', initialRows: people(5), tabs });
  a.script.CONFIG.TEST_MODE = false;
  assert.equal(a.script.sendAutomatedBatch().sentCount, 3);
  assert.match(String(a.state.tabs.Senders.grid[1][3]), /^3 sent today, limit 3/);
});

test('Two accounts share one list without overlap, each within its own limit', () => {
  const tabs = { Senders: [SENDERS_HDR, ['a@gitam.edu', 4, 'YES'], ['b@gitam.edu', 3, 'YES']] };
  const { script, state } = createHarness({ activeEmail: 'a@gitam.edu', initialRows: people(10), tabs });
  script.CONFIG.TEST_MODE = false;

  assert.equal(script.sendAutomatedBatch().sentCount, 4);
  state.activeEmail = 'b@gitam.edu'; // the other account's trigger runs
  assert.equal(script.sendAutomatedBatch().sentCount, 3);
  state.activeEmail = 'a@gitam.edu';
  assert.equal(script.sendAutomatedBatch().status, 'DAILY_LIMIT_REACHED');

  const to = state.sentEmails.map((m) => m.to);
  assert.equal(new Set(to).size, 7, 'nobody mailed twice');
  assert.deepEqual(state.grid.slice(1, 8).map((r) => r[4]), ['a@gitam.edu', 'a@gitam.edu', 'a@gitam.edu', 'a@gitam.edu', 'b@gitam.edu', 'b@gitam.edu', 'b@gitam.edu']);
  assert.equal(statusOf(state, 9), '');
});

test('installTrigger: blocked in TEST_MODE, requires an active Senders row, replaces old triggers', () => {
  const tabs = { Senders: [SENDERS_HDR, ['events@gitam.edu', 100, 'YES']] };
  const { script, state } = createHarness({
    tabs,
    initialTriggers: [
      { id: 'old-1', handler: 'sendAutomatedBatch', minutes: 15 },
      { id: 'old-2', handler: 'sendAutomatedBatch', minutes: 15 },
      { id: 'other', handler: 'unrelatedFn', minutes: 60 },
    ],
  });
  script.CONFIG.TEST_MODE = true;
  assert.throws(() => script.installTrigger(), /TEST_MODE is true/);
  script.CONFIG.TEST_MODE = false;
  script.installTrigger();
  assert.equal(state.triggers.filter((t) => t.handler === 'sendAutomatedBatch').length, 1);
  assert.equal(state.triggers.filter((t) => t.handler === 'unrelatedFn').length, 1);

  state.activeEmail = 'stranger@gitam.edu';
  assert.throws(() => script.installTrigger(), /must be in the Senders tab/);
});

// ---------------------------------------------------------------------------
// Failures and pauses
// ---------------------------------------------------------------------------

test('Repeated failures pause that sender, keep the rows queued, and Resume restarts it', () => {
  const rows = people(6);
  const { script, state } = createHarness({ initialRows: rows, failOnEmails: rows.slice(1).map((r) => r[1]) });
  script.CONFIG.TEST_MODE = false;

  assert.throws(() => script.sendAutomatedBatch(), /Mailer paused for events@gitam\.edu/);
  for (let r = 2; r <= 7; r++) assert.equal(statusOf(state, r), '', `row ${r} must stay waiting`);
  assert.equal(script.sendAutomatedBatch().status, 'SKIPPED_PAUSED');

  state.failOnEmails.clear();
  script.resumeMailer();
  assert.equal(script.sendAutomatedBatch().sentCount, 6);
});

test('A pause on one sender does not stop another sender', () => {
  const tabs = { Senders: [SENDERS_HDR, ['a@gitam.edu', 10, 'YES'], ['b@gitam.edu', 10, 'YES']] };
  const { script, state } = createHarness({ activeEmail: 'a@gitam.edu', initialRows: people(4), tabs });
  script.CONFIG.TEST_MODE = false;
  global.MailApp.sendEmail = () => { throw new Error('Service invoked too many times for one day: email.'); };
  assert.throws(() => script.sendAutomatedBatch(), /Mailer paused/);
  assert.match(String(state.tabs.Senders.grid[1][4]), /PAUSED/);

  global.MailApp.sendEmail = (msg) => { state.sentEmails.push(msg); };
  state.activeEmail = 'b@gitam.edu';
  assert.equal(script.sendAutomatedBatch().sentCount, 4);
});

test('A quota/limit error from Google pauses that sender until tomorrow', () => {
  const { script, state } = createHarness({ initialRows: people(2) });
  script.CONFIG.TEST_MODE = false;
  global.MailApp.sendEmail = () => { throw new Error('Service invoked too many times for one day: email.'); };
  assert.throws(() => script.sendAutomatedBatch(), /Mailer paused/);
  assert.equal(statusOf(state, 2), '');
  const pause = JSON.parse(state.scriptProperties['MAILER_PAUSE:events@gitam.edu']);
  assert.match(pause.until, /^\d{4}-\d{2}-\d{2}$/);
});

test('A single bad address is marked ERROR without stopping the batch', () => {
  const { script, state } = createHarness({
    failOnEmails: ['bad@gitam.edu'],
    initialRows: [HDR, ['Bad', 'bad@gitam.edu', '', '', ''], ['Good', 'good@gitam.edu', '', '', '']],
  });
  script.CONFIG.TEST_MODE = false;
  assert.equal(script.sendAutomatedBatch().sentCount, 1);
  assert.match(statusOf(state, 2), /^ERROR: /);
  assert.equal(statusOf(state, 3), 'SENT');
});

test('If recording SENT fails after an email went out, everything pauses so nobody is mailed twice', () => {
  const { script, state, spreadsheet } = createHarness({ initialRows: people(2) });
  script.CONFIG.TEST_MODE = false;
  const sheet = spreadsheet.getSheetByName('Sheet1');
  const realGetRange = sheet.getRange;
  sheet.getRange = (row, col, n, m) => {
    const range = realGetRange(row, col, n, m);
    if (row > 1 && col === 3) range.setValues = () => { throw new Error('Service Spreadsheets timed out'); };
    return range;
  };

  assert.throws(() => script.sendAutomatedBatch(), /Sheet write failed \(row 2 -> SENT - the email to row 2 WAS sent.*Mailer paused/);
  assert.equal(state.sentEmails.length, 1);
  sheet.getRange = realGetRange;
  assert.equal(script.sendAutomatedBatch().status, 'SKIPPED_PAUSED');
  assert.equal(state.sentEmails.length, 1, 'row 2 must not be re-sent while paused');
});

test('If saving (flush) fails right after an email went out, everything pauses so nobody is mailed twice', () => {
  const { script, state } = createHarness({ initialRows: people(3) });
  script.CONFIG.TEST_MODE = false;
  global.SpreadsheetApp.flush = () => { throw new Error('Service Spreadsheets failed while accessing document'); };

  assert.throws(() => script.sendAutomatedBatch(), /Sheet write failed \(row 2 -> SENT - the email to row 2 WAS sent.*Mailer paused/);
  assert.equal(state.sentEmails.length, 1);
  assert.match(JSON.parse(state.scriptProperties.MAILER_PAUSE).reason, /Sheet write failed/);

  global.SpreadsheetApp.flush = () => {};
  assert.equal(script.sendAutomatedBatch().status, 'SKIPPED_PAUSED');
  assert.equal(state.sentEmails.length, 1, 'no re-send while paused');
});

// ---------------------------------------------------------------------------
// Settings tab and setup
// ---------------------------------------------------------------------------

test('Settings tab overrides the code defaults (booleans, numbers, lists, multi-line body)', () => {
  const tabs = {
    Settings: [['Setting', 'Value', 'Help'],
      ['TEST_MODE', 'FALSE'],
      ['MAX_PER_RUN', 2],
      ['SUBJECT_TEMPLATE', 'Hi {{Name}}'],
      ['BODY_TEMPLATE', 'Line one {{Name}}\r\nLine two\n\n'],
      ['TEST_EMAILS', 'a@gitam.edu, b@gmail.com'],
      ['WARMUP', false],
      ['NAME_COLUMN', 'A'], ['EMAIL_COLUMN', 'B'], ['STATUS_COLUMN', 'C'], ['SENT_AT_COLUMN', 'D'], ['SENT_BY_COLUMN', 'E'],
    ],
  };
  const { script, state } = createHarness({ initialRows: people(5), tabs });
  assert.equal(script.sendAutomatedBatch().sentCount, 2);
  assert.equal(script.CONFIG.TEST_MODE, false);
  assert.deepEqual(script.CONFIG.TEST_EMAILS, ['a@gitam.edu', 'b@gmail.com']);
  assert.equal(state.sentEmails[0].body, 'Line one Person 1\nLine two');
  assert.equal(state.sentEmails[0].subject, 'Hi Person 1');
});

test('Settings tab mistakes give clear errors and send nothing', () => {
  const cases = [
    [['TEST_MOD', 'TRUE'], /unknown setting "TEST_MOD"/],
    [['WARMUP', 'maybe'], /must be TRUE or FALSE/],
    [['MAX_PER_RUN', 'ten'], /must be a number/],
    [['TRIGGER_INTERVAL_MINUTES', 7], /must be one of/],
  ];
  for (const [row, error] of cases) {
    const { script, state } = createHarness({ initialRows: people(2), tabs: { Settings: [['Setting', 'Value'], row] } });
    script.CONFIG.TEST_MODE = false;
    assert.throws(() => script.sendAutomatedBatch(), error);
    assert.equal(state.sentEmails.length, 0);
  }
});

test('setupMailer creates both tabs, then only adds missing rows and never overwrites values', () => {
  const { script, state } = createHarness({ initialRows: people(1) });
  script.setupMailer();
  const settings = state.tabs.Settings.grid;
  assert.deepEqual(settings[0], ['Setting', 'Value', 'What it means']);
  const keys = settings.slice(1).map((r) => r[0]);
  assert.ok(keys.includes('TOTAL_DAILY_LIMIT') && keys.includes('BODY_TEMPLATE') && keys.includes('WARMUP'));
  assert.equal(settings.find((r) => r[0] === 'TEST_MODE')[1], 'TRUE');
  assert.equal(settings.find((r) => r[0] === 'TOTAL_DAILY_LIMIT')[1], 1000);
  assert.deepEqual(state.tabs.Senders.grid[1].slice(0, 3), ['events@gitam.edu', 200, 'YES']);

  // A user edit survives, and a deleted row comes back
  settings.find((r) => r[0] === 'SENDER_NAME')[1] = 'My Team';
  const idx = settings.findIndex((r) => r[0] === 'WARMUP');
  settings.splice(idx, 1);
  script.setupMailer();
  assert.equal(settings.find((r) => r[0] === 'SENDER_NAME')[1], 'My Team');
  assert.equal(settings.filter((r) => r[0] === 'WARMUP').length, 1);
  assert.equal(state.tabs.Senders.grid.length, 2);
});

test('previewNextEmails shows real personalised emails without sending or writing', () => {
  const { script, state } = createHarness({ initialRows: people(7) });
  const before = JSON.stringify(state.grid);
  const pending = script.previewNextEmails();
  assert.equal(pending.length, 5);
  assert.equal(state.sentEmails.length, 0);
  assert.equal(JSON.stringify(state.grid), before);
  assert.match(state.logs.join('\n'), /Row 2 -> s1@gitam\.edu\nSubject: Invitation for Person 1/);
});

// ---------------------------------------------------------------------------
// IIC database layout: A STATE | B INSTITUTE NAME | C EXPERT AREA | D NAME | E EMAIL | F CONTACT | G | H | I
// ---------------------------------------------------------------------------

const IIC_HDR = ['STATE', 'INSTITUTE NAME', 'EXPERT AREA', 'NAME', 'EMAIL', 'CONTACT', '', '', ''];

test('IIC layout: adds Status/Sent At/Sent By titles, personalises, never touches data columns', () => {
  const { script, state } = createHarness({
    iicLayout: true,
    initialRows: [IIC_HDR,
      ['Andhra Pradesh', 'GITAM University', 'General', 'DR. RAVI KUMAR', 'ravi@gmail. com', '9999999999', '', '', ''],
      ['Kerala', 'Some College', 'IPR & Technology Transfer', 'Meera Nair', 'meera@gamil.com', '8888888888', '', '', ''],
      ['Kerala', 'Some College', 'General', '', 'RAVI@gmail.com', '7777777777', '', '', '']],
  });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.SUBJECT_TEMPLATE = 'Invitation for {{Name}}';
  script.CONFIG.BODY_TEMPLATE = 'Dear {{Name}},\nWe value {{Institute Name}} ({{STATE}}) for {{expert area}}.';

  const res = script.sendAutomatedBatch();

  assert.deepEqual(state.grid[0].slice(6), ['Status', 'Sent At', 'Sent By']);
  assert.deepEqual(state.sentEmails.map((m) => m.to), ['ravi@gmail.com', 'meera@gmail.com']);
  assert.equal(state.sentEmails[0].subject, 'Invitation for Dr. Ravi Kumar');
  assert.equal(state.sentEmails[0].body, 'Dear Dr. Ravi Kumar,\nWe value GITAM University (Andhra Pradesh) for General.');
  assert.equal(state.grid[1][6], 'SENT');
  assert.ok(state.grid[1][7] instanceof Date);
  assert.equal(state.grid[1][8], 'events@gitam.edu');
  assert.equal(state.grid[3][6], 'DUPLICATE');
  assert.equal(state.grid[1][4], 'ravi@gmail. com', 'original email cell is never rewritten');
  assert.equal(state.grid[1][5], '9999999999');
  assert.equal(res.status, 'LIST_COMPLETE');
});

test('Unknown placeholder (typo) is rejected before anything is sent', () => {
  const { script, state } = createHarness({
    iicLayout: true,
    initialRows: [IIC_HDR, ['AP', 'X', 'General', 'A B', 'a@gmail.com', '1', '', '', '']],
  });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.BODY_TEMPLATE = 'Dear {{Name}} of {{Instiute}}';
  assert.throws(() => script.sendAutomatedBatch(), /Unknown placeholder\(s\) \{\{Instiute\}\}/);
  assert.equal(state.sentEmails.length, 0);
});

test('Refuses to use a data column as the Status column', () => {
  const { script, state } = createHarness({
    iicLayout: true,
    initialRows: [IIC_HDR, ['AP', 'X', 'General', 'A B', 'a@gmail.com', '1', '', '', '']],
  });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.STATUS_COLUMN = 'F';
  assert.throws(() => script.sendAutomatedBatch(), /column F, which is titled "CONTACT"/);
  assert.equal(state.sentEmails.length, 0);
});

test('cleanName_ and cleanEmail_ handle the messy cases found in the real list', () => {
  const { script } = createHarness({ iicLayout: true });
  assert.equal(script.cleanName_('SURENDRAN RAJI'), 'Surendran Raji');
  assert.equal(script.cleanName_('DR.K.KUMAR'), 'Dr.K.Kumar');
  assert.equal(script.cleanName_('Dr. McDonald'), 'Dr. McDonald');
  assert.equal(script.cleanName_('  '), 'Sir/Madam');
  assert.equal(script.cleanName_('x@y.com'), 'Sir/Madam');
  assert.equal(script.cleanEmail_('a. b@gmail. com'), 'a.b@gmail.com');
  assert.equal(script.cleanEmail_('x@iitb ac.in'), 'x@iitb.ac.in');
  assert.equal(script.cleanEmail_('x@gmail. y@yahoo.com'), 'y@yahoo.com');
  assert.equal(script.cleanEmail_('x@gmai.com'), 'x@gmail.com');
  assert.equal(script.isValidEmail_('EMAIL'), false);
  assert.equal(script.isValidEmail_('a@b..com'), false);
  assert.equal(script.columnIndex_('H'), 8);
  assert.equal(script.columnIndex_('AA'), 27);
  assert.equal(script.columnLetter_(27), 'AA');
});

test('extractSpreadsheetId_ handles URLs and raw IDs', () => {
  const { script } = createHarness();
  assert.equal(script.extractSpreadsheetId_('https://docs.google.com/spreadsheets/d/1AbC-dEf_12345/edit#gid=0'), '1AbC-dEf_12345');
  assert.equal(script.extractSpreadsheetId_('1AbC-dEf_12345'), '1AbC-dEf_12345');
  assert.equal(script.extractSpreadsheetId_(''), '');
});
