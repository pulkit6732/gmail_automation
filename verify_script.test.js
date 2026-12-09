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
  // Most tests use a simple 4-column sheet; IIC-layout tests opt out with { iicLayout: true }.
  if (!options.iicLayout) {
    Object.assign(script.CONFIG, {
      NAME_COLUMN: 'A', EMAIL_COLUMN: 'B', STATUS_COLUMN: 'C', SENT_AT_COLUMN: 'D', NAME_FALLBACK: 'Student',
    });
  }
  script.CONFIG.SENDER_EMAIL = 'events@gitam.edu';
  script.CONFIG.TEST_EMAILS = ['tester1@gitam.edu', 'tester2@gmail.com'];
  return { script, state };
}

const HDR = ['Name', 'Email', 'Status', 'Sent At'];
const statusOf = (state, sheetRow) => state.grid[sheetRow - 1][2];

test('TEST_MODE sends only to TEST_EMAILS, personalised from real rows, and never writes to the sheet', () => {
  const { script, state } = createHarness({
    bound: true,
    initialRows: [HDR, ['ANANYA RAO', 'ananya@gitam.edu', '', ''], ['Rohit', 'rohit@gitam.edu', '', '']],
  });
  script.CONFIG.TEST_MODE = true;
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

test('TEST_MODE refuses placeholder test addresses from any template', () => {
  const { script, state } = createHarness({ bound: true, initialRows: [HDR, ['A', 'a@gitam.edu', '', '']] });
  script.CONFIG.TEST_MODE = true;
  for (const placeholder of ['your-email@gmail.com', 'your-secondary-email@gitam.edu', 'your-test-email-1@gitam.edu']) {
    script.CONFIG.TEST_EMAILS = ['me@gitam.edu', placeholder];
    assert.throws(() => script.sendAutomatedBatch(), /placeholder test address/);
  }
  assert.equal(state.sentEmails.length, 0);
});

test('LIVE batch: BATCH_SIZE, delays, flush per send, invalid rows marked, blank name fallback, $ safe', () => {
  const rows = [HDR,
    ['Already Sent', 'done@gitam.edu', 'SENT', new Date()],
    ['Invalid Email', 'not-an-email', '', ''],
    ['Blank Email', '', '', ''],
    ['', 'noname@gitam.edu', '', ''],
    ['Price $100', 'dollar@gitam.edu', '', '']];
  for (let i = 1; i <= 12; i++) rows.push([`Student ${i}`, `s${i}@gitam.edu`, '', '']);
  const { script, state } = createHarness({ bound: true, initialRows: rows });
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
  assert.equal(statusOf(state, 15), '', 'next row waits for the next run');
  assert.ok(state.flushSnapshots.length >= 10);
  // Crash safety: by the 1st flush the 1st sent row is already recorded
  assert.equal(state.flushSnapshots[0][4][2], 'SENT');
});

test('Each address is mailed once: duplicates (any case/spacing) and already-handled addresses are skipped', () => {
  const { script, state } = createHarness({
    bound: true,
    initialRows: [HDR,
      ['Unsub', 'gone@gitam.edu', 'UNSUBSCRIBED', ''],
      ['Unsub again', 'Gone@gitam.edu', '', ''],
      ['A', 'x@gitam.edu', '', ''],
      ['A again', ' X@GITAM.edu ', '', '']],
  });
  script.CONFIG.TEST_MODE = false;
  script.sendAutomatedBatch();
  assert.deepEqual(state.sentEmails.map((m) => m.to), ['x@gitam.edu']);
  assert.equal(statusOf(state, 3), 'DUPLICATE');
  assert.equal(statusOf(state, 5), 'DUPLICATE');
});

test('Repeated failures pause the mailer, keep the rows queued, and resumeMailer() restarts it', () => {
  const rows = [HDR];
  for (let i = 0; i < 6; i++) rows.push([`S${i}`, `s${i}@gitam.edu`, '', '']);
  const { script, state } = createHarness({ bound: true, initialRows: rows, failOnEmails: rows.slice(1).map((r) => r[1]) });
  script.CONFIG.TEST_MODE = false;

  assert.throws(() => script.sendAutomatedBatch(), /Mailer paused/);
  for (let r = 2; r <= 7; r++) assert.equal(statusOf(state, r), '', `row ${r} must stay pending`);

  const second = script.sendAutomatedBatch();
  assert.equal(second.status, 'SKIPPED_PAUSED');

  state.failOnEmails.clear();
  script.resumeMailer();
  const third = script.sendAutomatedBatch();
  assert.equal(third.sentCount, 6);
});

test('A quota/limit error from Google pauses immediately until tomorrow', () => {
  const { script, state } = createHarness({ bound: true, initialRows: [HDR, ['A', 'a@gitam.edu', '', ''], ['B', 'b@gitam.edu', '', '']] });
  script.CONFIG.TEST_MODE = false;
  global.MailApp.sendEmail = () => { throw new Error('Service invoked too many times for one day: email.'); };
  assert.throws(() => script.sendAutomatedBatch(), /Mailer paused/);
  assert.equal(statusOf(state, 2), '');
  const pause = JSON.parse(state.scriptProperties.MAILER_PAUSE);
  assert.match(pause.until, /^\d{4}-\d{2}-\d{2}$/);
});

test('If recording SENT fails after an email went out, the mailer pauses so nobody is mailed twice', () => {
  const { script, state } = createHarness({ bound: true, initialRows: [HDR, ['A', 'a@gitam.edu', '', ''], ['B', 'b@gitam.edu', '', '']] });
  script.CONFIG.TEST_MODE = false;
  const sheet = global.SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Sheet1');
  const realGetRange = sheet.getRange;
  sheet.getRange = (row, col, n, m) => {
    const range = realGetRange(row, col, n, m);
    if (row > 1 && col === 3) range.setValues = () => { throw new Error('Service Spreadsheets timed out'); };
    return range;
  };

  assert.throws(() => script.sendAutomatedBatch(), /Sheet write failed \(row 2 -> SENT - the email to row 2 WAS sent.*Mailer paused/);
  assert.equal(state.sentEmails.length, 1);
  assert.match(JSON.parse(state.scriptProperties.MAILER_PAUSE).reason, /Sheet write failed/);

  sheet.getRange = realGetRange;
  assert.equal(script.sendAutomatedBatch().status, 'SKIPPED_PAUSED');
  assert.equal(state.sentEmails.length, 1, 'row 2 must not be re-sent while paused');
});

test('A single bad address is marked ERROR without stopping the batch', () => {
  const { script, state } = createHarness({
    bound: true,
    failOnEmails: ['bad@gitam.edu'],
    initialRows: [HDR, ['Bad', 'bad@gitam.edu', '', ''], ['Good', 'good@gitam.edu', '', '']],
  });
  script.CONFIG.TEST_MODE = false;
  const res = script.sendAutomatedBatch();
  assert.match(statusOf(state, 2), /^ERROR: /);
  assert.equal(statusOf(state, 3), 'SENT');
  assert.equal(res.sentCount, 1);
});

test('When every row is handled the trigger removes itself', () => {
  const { script, state } = createHarness({
    bound: true,
    initialRows: [HDR, ['A', 'a@gitam.edu', '', '']],
    initialTriggers: [{ id: 't1', handler: 'sendAutomatedBatch', minutes: 15 }],
  });
  script.CONFIG.TEST_MODE = false;
  const res = script.sendAutomatedBatch();
  assert.equal(res.status, 'LIST_COMPLETE');
  assert.equal(state.triggers.length, 0);
});

test('Quota buffer stops sending below MIN_QUOTA_BUFFER', () => {
  const { script, state } = createHarness({
    bound: true,
    initialQuota: 102,
    initialRows: [HDR, ['A', 'a@gitam.edu', '', ''], ['B', 'b@gitam.edu', '', ''], ['C', 'c@gitam.edu', '', ''], ['D', 'd@gitam.edu', '', '']],
    initialTriggers: [{ id: 't1', handler: 'sendAutomatedBatch', minutes: 15 }],
  });
  script.CONFIG.TEST_MODE = false;
  const result = script.sendAutomatedBatch();
  assert.equal(result.sentCount, 3);
  assert.equal(state.quota, 99);
  assert.equal(statusOf(state, 5), '');
  assert.equal(state.triggers.length, 1, 'trigger stays while rows are pending');
});

test('MAX_DAILY_SENDS caps sends across runs', () => {
  const { script, state } = createHarness({
    bound: true,
    initialRows: [HDR, ['A', 'a@gitam.edu', '', ''], ['B', 'b@gitam.edu', '', ''], ['C', 'c@gitam.edu', '', '']],
  });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.MAX_DAILY_SENDS = 2;
  assert.equal(script.sendAutomatedBatch().sentCount, 2);
  assert.equal(script.sendAutomatedBatch().sentCount, 0);
  assert.equal(statusOf(state, 4), '');
});

test('Lock contention skips execution cleanly', () => {
  const { script, state } = createHarness({ bound: true, lockAcquired: false, initialRows: [HDR, ['A', 'a@gitam.edu', '', '']] });
  script.CONFIG.TEST_MODE = false;
  assert.equal(script.sendAutomatedBatch().status, 'SKIPPED_LOCKED');
  assert.equal(state.sentEmails.length, 0);
});

test('installTrigger blocks TEST_MODE and deduplicates triggers', () => {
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
  script.installTrigger();
  assert.equal(state.triggers.filter((t) => t.handler === 'sendAutomatedBatch').length, 1);
  assert.equal(state.triggers.filter((t) => t.handler === 'unrelatedFn').length, 1);
});

test('ACTIVE_WINDOW_ENABLED skips runs outside configured hours', () => {
  const { script } = createHarness({ bound: true, initialRows: [HDR, ['A', 'a@gitam.edu', '', '']] });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.ACTIVE_WINDOW_ENABLED = true;
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }).format(new Date())) % 24;
  script.CONFIG.ACTIVE_WINDOW_START_HOUR = (hour + 2) % 24;
  script.CONFIG.ACTIVE_WINDOW_END_HOUR = (hour + 3) % 24;
  assert.equal(script.sendAutomatedBatch().status, 'SKIPPED_OUTSIDE_WINDOW');
});

test('Personal gmail.com profile rejects MIN_QUOTA_BUFFER>=100 and works with safe limits', () => {
  const { script, state } = createHarness({
    bound: true, activeEmail: 'myuser@gmail.com', initialQuota: 95,
    initialRows: [HDR, ['S1', 's1@gitam.edu', '', ''], ['S2', 's2@gitam.edu', '', ''], ['S3', 's3@gitam.edu', '', '']],
  });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.ACCOUNT_MODE = 'gmail.com';
  script.CONFIG.SENDER_EMAIL = 'myuser@gmail.com';
  script.CONFIG.MIN_QUOTA_BUFFER = 100;
  assert.throws(() => script.sendAutomatedBatch(), /100\/day MailApp quota/);
  Object.assign(script.CONFIG, { MIN_QUOTA_BUFFER: 15, BATCH_SIZE: 2, MAX_DAILY_SENDS: 75 });
  assert.equal(script.sendAutomatedBatch().sentCount, 2);
  assert.equal(state.quota, 93);
});

// ---------------------------------------------------------------------------
// IIC database layout: A STATE | B INSTITUTE NAME | C EXPERT AREA | D NAME | E EMAIL | F CONTACT | G | H
// ---------------------------------------------------------------------------

const IIC_HDR = ['STATE', 'INSTITUTE NAME', 'EXPERT AREA', 'NAME', 'EMAIL', 'CONTACT', '', ''];

test('IIC layout: adds Status/Sent At headers in G/H, personalises name + institute, never touches data columns', () => {
  const { script, state } = createHarness({
    bound: true,
    iicLayout: true,
    initialRows: [IIC_HDR,
      ['Andhra Pradesh', 'GITAM University', 'General', 'DR. RAVI KUMAR', 'ravi@gmail. com', '9999999999', '', ''],
      ['Kerala', 'Some College', 'IPR & Technology Transfer', 'Meera Nair', 'meera@gamil.com', '8888888888', '', ''],
      ['Kerala', 'Some College', 'General', '', 'RAVI@gmail.com', '7777777777', '', '']],
  });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.SUBJECT_TEMPLATE = 'Invitation for {{Name}}';
  script.CONFIG.BODY_TEMPLATE = 'Dear {{Name}},\nWe value {{Institute Name}} ({{STATE}}) for {{expert area}}.';

  const res = script.sendAutomatedBatch();

  assert.deepEqual(state.grid[0].slice(6), ['Status', 'Sent At']);
  assert.deepEqual(state.sentEmails.map((m) => m.to), ['ravi@gmail.com', 'meera@gmail.com']);
  assert.equal(state.sentEmails[0].subject, 'Invitation for Dr. Ravi Kumar');
  assert.equal(state.sentEmails[0].body, 'Dear Dr. Ravi Kumar,\nWe value GITAM University (Andhra Pradesh) for General.');
  assert.equal(state.grid[1][6], 'SENT');
  assert.ok(state.grid[1][7] instanceof Date);
  assert.equal(state.grid[3][6], 'DUPLICATE');
  assert.equal(state.grid[1][4], 'ravi@gmail. com', 'original email cell is never rewritten');
  assert.equal(state.grid[1][5], '9999999999');
  assert.equal(res.status, 'LIST_COMPLETE');
});

test('Unknown placeholder (typo) is rejected before anything is sent', () => {
  const { script, state } = createHarness({
    bound: true, iicLayout: true,
    initialRows: [IIC_HDR, ['AP', 'X', 'General', 'A B', 'a@gmail.com', '1', '', '']],
  });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.BODY_TEMPLATE = 'Dear {{Name}} of {{Instiute}}';
  assert.throws(() => script.sendAutomatedBatch(), /Unknown placeholder\(s\) \{\{Instiute\}\}/);
  assert.equal(state.sentEmails.length, 0);
});

test('Refuses to use a data column as the Status column', () => {
  const { script, state } = createHarness({
    bound: true, iicLayout: true,
    initialRows: [IIC_HDR, ['AP', 'X', 'General', 'A B', 'a@gmail.com', '1', '', '']],
  });
  script.CONFIG.TEST_MODE = false;
  script.CONFIG.STATUS_COLUMN = 'F';
  assert.throws(() => script.sendAutomatedBatch(), /column headed "CONTACT"/);
  assert.equal(state.sentEmails.length, 0);
});

test('cleanName_ and cleanEmail_ handle the messy cases found in the real list', () => {
  const { script } = createHarness({ bound: true, iicLayout: true });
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
});

test('extractSpreadsheetId_ handles URLs and raw IDs', () => {
  const { script } = createHarness({ bound: true });
  assert.equal(script.extractSpreadsheetId_('https://docs.google.com/spreadsheets/d/1AbC-dEf_12345/edit#gid=0'), '1AbC-dEf_12345');
  assert.equal(script.extractSpreadsheetId_('1AbC-dEf_12345'), '1AbC-dEf_12345');
  assert.equal(script.extractSpreadsheetId_('PASTE_YOUR_GOOGLE_SHEET_URL_OR_ID_HERE'), '');
});

test('apply-config.js writes a filled copy to build/ and never modifies the tracked Code.gs', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { applyConfig, validateConfigObject } = require('./apply-config.js');
  const before = fs.readFileSync(require.resolve('./Code.gs'), 'utf8');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailer-'));
  const cfg = JSON.parse(fs.readFileSync(require.resolve('./config.gitam.template.json'), 'utf8'));
  Object.assign(cfg, { SENDER_EMAIL: 'club@gitam.edu', TEST_EMAILS: ['me@gitam.edu'], MAX_DAILY_SENDS: 350 });
  fs.writeFileSync(path.join(dir, 'message.txt'), 'Dear {{Name}},\r\nLine "two" with $1.\r\n');
  cfg.BODY_TEMPLATE_FILE = 'message.txt';
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));

  const out = applyConfig(path.join(dir, 'config.json'), path.join(dir, 'build'));
  const built = fs.readFileSync(out.codeGsPath, 'utf8');
  assert.match(built, /SENDER_EMAIL: "club@gitam\.edu"/);
  assert.match(built, /MAX_DAILY_SENDS: 350/);
  assert.match(built, /EMAIL_COLUMN: "E"/);
  assert.equal(fs.readFileSync(require.resolve('./Code.gs'), 'utf8'), before);

  // The generated file is valid JavaScript and carries the body from message.txt verbatim.
  const mod = { exports: {} };
  new Function('module', built)(mod);
  assert.equal(mod.exports.CONFIG.BODY_TEMPLATE, 'Dear {{Name}},\nLine "two" with $1.');

  assert.throws(() => validateConfigObject({ ...cfg, TEST_EMAILS: ['your-email@gmail.com'] }), /placeholder/);
});
