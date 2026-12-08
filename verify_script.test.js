const test = require('node:test');
const assert = require('node:assert/strict');

function createHarness(options = {}) {
  const state = {
    grid: (options.initialRows || []).map((r) => [...r]),
    sentEmails: [],
    sleeps: [],
    flushSnapshots: [],
    logs: [],
    triggers: [...(options.initialTriggers || [])],
    scriptProperties: { ...(options.scriptProperties || {}) },
    quota: options.initialQuota ?? 1500,
    lockAcquired: options.lockAcquired ?? true,
    lockReleased: false,
    activeEmail: options.activeEmail ?? 'events@gitam.edu',
    failOnEmails: new Set(options.failOnEmails || []),
  };

  const sheetMock = {
    getLastRow() {
      return state.grid.length;
    },
    getRange(row, col, numRows, numCols) {
      return {
        getValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const rowArr = state.grid[row - 1 + r] || [];
            const slice = [];
            for (let c = 0; c < numCols; c++) {
              slice.push(rowArr[col - 1 + c] ?? '');
            }
            out.push(slice);
          }
          return out;
        },
        setValues(values) {
          for (let r = 0; r < numRows; r++) {
            const targetRowIdx = row - 1 + r;
            while (state.grid.length <= targetRowIdx) {
              state.grid.push(['', '', '', '']);
            }
            for (let c = 0; c < numCols; c++) {
              state.grid[targetRowIdx][col - 1 + c] = values[r][c];
            }
          }
        },
      };
    },
  };

  const spreadsheetMock = {
    getSheetByName(name) {
      return name === (options.tabName || 'Sheet1') ? sheetMock : null;
    },
  };

  global.SpreadsheetApp = {
    openById(id) {
      state.openedId = id;
      return spreadsheetMock;
    },
    getActiveSpreadsheet() {
      return options.bound ? spreadsheetMock : null;
    },
    flush() {
      state.flushSnapshots.push(state.grid.map((r) => [...r]));
    },
  };

  global.MailApp = {
    getRemainingDailyQuota() {
      return state.quota;
    },
    sendEmail(msg) {
      if (state.failOnEmails.has(msg.to)) {
        throw new Error(`SMTP rejected ${msg.to}`);
      }
      state.quota -= 1;
      state.sentEmails.push({ ...msg });
    },
  };

  global.LockService = {
    getScriptLock() {
      return {
        tryLock() {
          return state.lockAcquired;
        },
        releaseLock() {
          state.lockReleased = true;
        },
      };
    },
  };

  global.Utilities = {
    sleep(ms) {
      state.sleeps.push(ms);
    },
  };

  global.Logger = {
    log(msg) {
      state.logs.push(String(msg));
    },
  };

  global.Session = {
    getActiveUser() {
      return {
        getEmail() {
          return state.activeEmail;
        },
      };
    },
  };

  global.PropertiesService = {
    getScriptProperties() {
      return {
        getProperty(key) {
          return state.scriptProperties[key] ?? null;
        },
        setProperty(key, val) {
          state.scriptProperties[key] = String(val);
        },
      };
    },
  };

  global.ScriptApp = {
    getProjectTriggers() {
      return state.triggers.map((t) => ({
        getHandlerFunction: () => t.handler,
        _id: t.id,
      }));
    },
    deleteTrigger(trigger) {
      state.triggers = state.triggers.filter((t) => t.id !== trigger._id);
    },
    newTrigger(handler) {
      return {
        timeBased() {
          return {
            everyMinutes(minutes) {
              return {
                create() {
                  state.triggers.push({
                    id: `trig-${state.triggers.length + 1}`,
                    handler,
                    minutes,
                  });
                },
              };
            },
          };
        },
      };
    },
  };

  delete require.cache[require.resolve('./Code.gs')];
  const script = require('./Code.gs');
  return { script, state };
}

test('Phase 1 TEST_MODE only sends to TEST_EMAILS, never students, and logs TEST_SENT with flush', () => {
  const { script, state } = createHarness({
    bound: true,
    initialRows: [
      ['Name', 'Email', 'Status', 'Sent At'],
      ['Ananya', 'ananya@gitam.edu', '', ''],
      ['Rohit', 'rohit@gitam.edu', '', ''],
    ],
  });

  script.CONFIG.TEST_MODE = true;
  script.CONFIG.SENDER_EMAIL = 'events@gitam.edu';
  script.CONFIG.TEST_EMAILS = ['tester1@gitam.edu', 'tester2@gmail.com'];
  script.CONFIG.SUBJECT_TEMPLATE = 'Hello {{Name}} - Event Update';
  script.CONFIG.BODY_TEMPLATE = 'Hi {{Name}},\nWelcome {{Name}}!';

  const result = script.sendAutomatedBatch();

  assert.equal(result.sentCount, 2);
  assert.deepEqual(
    state.sentEmails.map((m) => m.to),
    ['tester1@gitam.edu', 'tester2@gmail.com']
  );
  // Student rows must remain untouched
  assert.equal(state.grid[1][2], '');
  assert.equal(state.grid[2][2], '');
  // Test rows appended and marked TEST_SENT
  assert.equal(state.grid[3][1], 'tester1@gitam.edu');
  assert.equal(state.grid[3][2], 'TEST_SENT');
  assert.ok(state.grid[3][3] instanceof Date);
  assert.equal(state.grid[4][1], 'tester2@gmail.com');
  assert.equal(state.grid[4][2], 'TEST_SENT');
  // Personalization check
  assert.equal(state.sentEmails[0].subject, 'Hello Test Student - Event Update');
  assert.equal(state.sentEmails[0].body, 'Hi Test Student,\nWelcome Test Student!');
  // 1 delay between 2 emails, within 3000..6000 ms
  assert.equal(state.sleeps.length, 1);
  assert.ok(state.sleeps[0] >= 3000 && state.sleeps[0] <= 6000);
  // Crash-safe flush happened after each email
  assert.ok(state.flushSnapshots.length >= 2);
  assert.equal(state.lockReleased, true);
});

test('Phase 2 LIVE_MODE enforces BATCH_SIZE=10, skips invalid/sent rows, and falls back blank names to Student', () => {
  const rows = [['Name', 'Email', 'Status', 'Sent At']];
  rows.push(['Already Sent', 'done@gitam.edu', 'SENT', new Date()]);
  rows.push(['Invalid Email', 'not-an-email', '', '']);
  rows.push(['Blank Email', '', '', '']);
  rows.push(['', 'noname@gitam.edu', '', '']);
  rows.push(['Price $100', 'dollar@gitam.edu', '', '']);
  for (let i = 1; i <= 12; i++) {
    rows.push([`Student ${i}`, `s${i}@gitam.edu`, '', '']);
  }

  const { script, state } = createHarness({
    bound: true,
    initialRows: rows,
  });

  script.CONFIG.TEST_MODE = false;
  script.CONFIG.SENDER_EMAIL = 'events@gitam.edu';
  script.CONFIG.SUBJECT_TEMPLATE = 'Update for {{Name}}';
  script.CONFIG.BODY_TEMPLATE = 'Hi {{Name}}, please check details for {{Name}}.';

  const result = script.sendAutomatedBatch();

  assert.equal(result.sentCount, 10);
  assert.equal(result.skippedCount, 3);
  assert.equal(state.sentEmails.length, 10);
  // Blank name falls back to Student
  assert.equal(state.sentEmails[0].to, 'noname@gitam.edu');
  assert.equal(state.sentEmails[0].subject, 'Update for Student');
  assert.equal(state.sentEmails[0].body, 'Hi Student, please check details for Student.');
  // "$" in name does not trigger special replacement token bugs
  assert.equal(state.sentEmails[1].to, 'dollar@gitam.edu');
  assert.equal(state.sentEmails[1].subject, 'Update for Price $100');
  // Exactly 9 sleeps between 10 emails, all 3000-6000 ms
  assert.equal(state.sleeps.length, 9);
  for (const ms of state.sleeps) {
    assert.ok(ms >= 3000 && ms <= 6000);
  }
  // Row 15+ should still be pending for next 15-min run
  assert.equal(state.grid[14][2], '');
  // Flush called after each sent email
  assert.equal(state.flushSnapshots.length, 10);
});

test('Stops immediately when remaining quota drops below MIN_QUOTA_BUFFER=100', () => {
  const { script, state } = createHarness({
    bound: true,
    initialQuota: 102,
    initialRows: [
      ['Name', 'Email', 'Status', 'Sent At'],
      ['A', 'a@gitam.edu', '', ''],
      ['B', 'b@gitam.edu', '', ''],
      ['C', 'c@gitam.edu', '', ''],
      ['D', 'd@gitam.edu', '', ''],
    ],
  });

  script.CONFIG.TEST_MODE = false;
  script.CONFIG.SENDER_EMAIL = 'events@gitam.edu';

  const result = script.sendAutomatedBatch();
  // Quota starts at 102 -> sends A (101), sends B (100), checks before C (100 >= 100 -> sends C, drops to 99), stops before D (99 < 100)
  assert.equal(result.sentCount, 3);
  assert.equal(state.quota, 99);
  assert.equal(state.grid[4][2], '');
});

test('Lock contention skips execution cleanly', () => {
  const { script, state } = createHarness({
    bound: true,
    lockAcquired: false,
    initialRows: [
      ['Name', 'Email', 'Status', 'Sent At'],
      ['A', 'a@gitam.edu', '', ''],
    ],
  });

  script.CONFIG.TEST_MODE = false;
  const result = script.sendAutomatedBatch();
  assert.equal(result.status, 'SKIPPED_LOCKED');
  assert.equal(state.sentEmails.length, 0);
});

test('installTrigger blocks TEST_MODE=true and deduplicates triggers when TEST_MODE=false', () => {
  const { script, state } = createHarness({
    bound: true,
    initialTriggers: [
      { id: 'old-1', handler: 'sendAutomatedBatch', minutes: 15 },
      { id: 'old-2', handler: 'sendAutomatedBatch', minutes: 15 },
      { id: 'other', handler: 'unrelatedFn', minutes: 60 },
    ],
  });

  script.CONFIG.TEST_MODE = true;
  assert.throws(() => script.installTrigger(), /TEST_MODE is true/);

  script.CONFIG.TEST_MODE = false;
  script.CONFIG.SENDER_EMAIL = 'events@gitam.edu';
  script.installTrigger();

  const batchTriggers = state.triggers.filter((t) => t.handler === 'sendAutomatedBatch');
  assert.equal(batchTriggers.length, 1);
  assert.equal(batchTriggers[0].minutes, 15);
  assert.equal(state.triggers.filter((t) => t.handler === 'unrelatedFn').length, 1);
});

test('extractSpreadsheetId_ handles full Google Sheet URLs and raw IDs', () => {
  const { script } = createHarness({ bound: true });
  assert.equal(
    script.extractSpreadsheetId_('https://docs.google.com/spreadsheets/d/1AbC-dEf_12345/edit#gid=0'),
    '1AbC-dEf_12345'
  );
  assert.equal(script.extractSpreadsheetId_('1AbC-dEf_12345'), '1AbC-dEf_12345');
  assert.equal(script.extractSpreadsheetId_('PASTE_YOUR_GOOGLE_SHEET_URL_OR_ID_HERE'), '');
});

test('MAX_DAILY_SENDS enforces hard daily cap across runs via PropertiesService', () => {
  const { script, state } = createHarness({
    bound: true,
    initialRows: [
      ['Name', 'Email', 'Status', 'Sent At'],
      ['A', 'a@gitam.edu', '', ''],
      ['B', 'b@gitam.edu', '', ''],
      ['C', 'c@gitam.edu', '', ''],
    ],
  });

  script.CONFIG.TEST_MODE = false;
  script.CONFIG.SENDER_EMAIL = 'events@gitam.edu';
  script.CONFIG.MAX_DAILY_SENDS = 2;

  const firstRun = script.sendAutomatedBatch();
  assert.equal(firstRun.sentCount, 2);
  assert.equal(state.grid[3][2], '');

  const secondRun = script.sendAutomatedBatch();
  assert.equal(secondRun.sentCount, 0);
  assert.equal(state.grid[3][2], '');
});

test('Circuit breaker stops batch after MAX_CONSECUTIVE_ERRORS failures', () => {
  const { script, state } = createHarness({
    bound: true,
    failOnEmails: ['bad1@gitam.edu', 'bad2@gitam.edu', 'bad3@gitam.edu'],
    initialRows: [
      ['Name', 'Email', 'Status', 'Sent At'],
      ['B1', 'bad1@gitam.edu', '', ''],
      ['B2', 'bad2@gitam.edu', '', ''],
      ['B3', 'bad3@gitam.edu', '', ''],
      ['Good', 'good@gitam.edu', '', ''],
    ],
  });

  script.CONFIG.TEST_MODE = false;
  script.CONFIG.SENDER_EMAIL = 'events@gitam.edu';
  script.CONFIG.MAX_CONSECUTIVE_ERRORS = 3;

  const res = script.sendAutomatedBatch();
  assert.equal(res.errorCount, 3);
  assert.equal(res.sentCount, 0);
  // Row 5 (good@gitam.edu) was never attempted after 3 consecutive errors
  assert.equal(state.grid[4][2], '');
});

test('ACTIVE_WINDOW_ENABLED skips runs outside configured hours', () => {
  const { script } = createHarness({
    bound: true,
    initialRows: [
      ['Name', 'Email', 'Status', 'Sent At'],
      ['A', 'a@gitam.edu', '', ''],
    ],
  });

  script.CONFIG.TEST_MODE = false;
  script.CONFIG.SENDER_EMAIL = 'events@gitam.edu';
  script.CONFIG.ACTIVE_WINDOW_ENABLED = true;

  // Compute current hour in Asia/Kolkata and choose a 1-hour window that does NOT include it
  const currentHour = Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      hour12: false,
    }).format(new Date())
  ) % 24;
  const blockedStart = (currentHour + 2) % 24;
  const blockedEnd = (blockedStart + 1) % 24;
  script.CONFIG.ACTIVE_WINDOW_START_HOUR = blockedStart;
  script.CONFIG.ACTIVE_WINDOW_END_HOUR = blockedEnd;

  const res = script.sendAutomatedBatch();
  assert.equal(res.status, 'SKIPPED_OUTSIDE_WINDOW');
  assert.equal(res.sentCount, 0);
});

test('apply-config.js validates and builds a valid CONFIG block without mutating repo files', () => {
  const { validateConfigObject, buildConfigLiteral } = require('./apply-config.js');
  const fs = require('node:fs');
  const template = JSON.parse(fs.readFileSync(require.resolve('./config.template.json'), 'utf8'));
  validateConfigObject(template);
  const literal = buildConfigLiteral({
    ...template,
    TEST_MODE: false,
    SENDER_EMAIL: 'club@gitam.edu',
    MAX_DAILY_SENDS: 350,
    ACTIVE_WINDOW_ENABLED: true,
  });
  assert.match(literal, /TEST_MODE: false/);
  assert.match(literal, /SENDER_EMAIL: "club@gitam\.edu"/);
  assert.match(literal, /MAX_DAILY_SENDS: 350/);
  assert.match(literal, /ACTIVE_WINDOW_ENABLED: true/);
});

test('Personal gmail.com profile rejects unsafe MIN_QUOTA_BUFFER>=100 and works with safe Gmail limits', () => {
  const { script, state } = createHarness({
    bound: true,
    activeEmail: 'myuser@gmail.com',
    initialQuota: 95,
    initialRows: [
      ['Name', 'Email', 'Status', 'Sent At'],
      ['S1', 's1@gitam.edu', '', ''],
      ['S2', 's2@gitam.edu', '', ''],
      ['S3', 's3@gitam.edu', '', ''],
    ],
  });

  script.CONFIG.TEST_MODE = false;
  script.CONFIG.ACCOUNT_MODE = 'gmail.com';
  script.CONFIG.SENDER_EMAIL = 'myuser@gmail.com';
  script.CONFIG.MIN_QUOTA_BUFFER = 100;
  assert.throws(() => script.sendAutomatedBatch(), /100\/day MailApp quota/);

  // Apply safe personal Gmail rate limits
  script.CONFIG.MIN_QUOTA_BUFFER = 15;
  script.CONFIG.BATCH_SIZE = 2;
  script.CONFIG.MAX_DAILY_SENDS = 75;
  const res = script.sendAutomatedBatch();
  assert.equal(res.sentCount, 2);
  assert.equal(state.quota, 93);
});
