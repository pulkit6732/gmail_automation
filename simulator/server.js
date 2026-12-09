const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 4173);
const CODE_GS_PATH = path.resolve(__dirname, '..', 'Code.gs');
const INDEX_HTML_PATH = path.resolve(__dirname, 'index.html');

function createDefaultState() {
  return {
    tabName: 'Sheet1',
    quota: 1500,
    activeEmail: 'events@gitam.edu',
    lockHeld: false,
    fastSleep: true,
    rows: [
      ['Name', 'Email', 'Status', 'Sent At'],
      ['Aarav Sharma', 'aarav@gitam.edu', '', ''],
      ['Priya Nair', 'priya@gitam.edu', '', ''],
      ['', 'noname@gitam.edu', '', ''],
      ['Invalid Row', 'bad-email', '', ''],
    ],
    sentEmails: [],
    sleeps: [],
    flushCount: 0,
    logs: [],
    triggers: [],
    scriptProperties: {},
    configOverrides: {
      // The simulator uses a simple sheet (A Name, B Email, C Status, D Sent At, E Sent By)
      // and switches off warm-up, pacing and sending hours so results don't depend on the clock.
      NAME_COLUMN: 'A',
      EMAIL_COLUMN: 'B',
      STATUS_COLUMN: 'C',
      SENT_AT_COLUMN: 'D',
      SENT_BY_COLUMN: 'E',
      NAME_FALLBACK: 'Student',
      WARMUP: false,
      EVEN_PACING: false,
      ACTIVE_WINDOW_ENABLED: false,
      MAX_PER_RUN: 10,
      MIN_DELAY_SECONDS: 3,
      MAX_DELAY_SECONDS: 6,
      TEST_MODE: true,
      SENDER_NAME: 'GITAM Events Team',
      SHEET_TAB_NAME: 'Sheet1',
      TEST_EMAILS: ['tester1@gitam.edu', 'tester2@gmail.com'],
      SUBJECT_TEMPLATE: 'Important Update for {{Name}}',
      BODY_TEMPLATE: 'Dear {{Name}},\n\nPlease confirm your attendance for {{Name}}.\n\nRegards,\nGITAM Events Team',
    },
  };
}

let simState = createDefaultState();

function loadGasRuntime() {
  const sheetMock = {
    getLastRow() {
      return simState.rows.length;
    },
    getRange(row, col, numRows, numCols) {
      return {
        getValues() {
          const out = [];
          for (let r = 0; r < numRows; r++) {
            const rowArr = simState.rows[row - 1 + r] || [];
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
            const targetIdx = row - 1 + r;
            while (simState.rows.length <= targetIdx) {
              simState.rows.push(['', '', '', '']);
            }
            for (let c = 0; c < numCols; c++) {
              const val = values[r][c];
              simState.rows[targetIdx][col - 1 + c] =
                val instanceof Date ? val.toISOString() : val;
            }
          }
        },
      };
    },
  };

  const spreadsheetMock = {
    getSheetByName(name) {
      return name === simState.tabName ? sheetMock : null;
    },
  };

  global.SpreadsheetApp = {
    openById() {
      return spreadsheetMock;
    },
    getActiveSpreadsheet() {
      return spreadsheetMock;
    },
    flush() {
      simState.flushCount += 1;
    },
  };

  global.MailApp = {
    getRemainingDailyQuota() {
      return simState.quota;
    },
    sendEmail(msg) {
      simState.quota -= 1;
      simState.sentEmails.push({
        ...msg,
        sentAt: new Date().toISOString(),
      });
    },
  };

  global.LockService = {
    getScriptLock() {
      return {
        tryLock() {
          if (simState.lockHeld) return false;
          simState.lockHeld = true;
          return true;
        },
        releaseLock() {
          simState.lockHeld = false;
        },
      };
    },
  };

  global.Utilities = {
    sleep(ms) {
      simState.sleeps.push(ms);
      if (!simState.fastSleep) {
        const end = Date.now() + ms;
        while (Date.now() < end) {
          // intentional busy wait only when real-sleep mode is explicitly tested
        }
      }
    },
  };

  global.Logger = {
    log(msg) {
      simState.logs.push(String(msg));
    },
  };

  global.Session = {
    getEffectiveUser() {
      return { getEmail: () => simState.activeEmail };
    },
    getActiveUser() {
      return {
        getEmail() {
          return simState.activeEmail;
        },
      };
    },
  };

  global.PropertiesService = {
    getScriptProperties() {
      return {
        getProperty(key) {
          return simState.scriptProperties[key] ?? null;
        },
        setProperty(key, val) {
          simState.scriptProperties[key] = String(val);
        },
      };
    },
  };

  global.ScriptApp = {
    getProjectTriggers() {
      return simState.triggers.map((t) => ({
        getHandlerFunction: () => t.handler,
        _id: t.id,
      }));
    },
    deleteTrigger(trigger) {
      simState.triggers = simState.triggers.filter((t) => t.id !== trigger._id);
    },
    newTrigger(handler) {
      return {
        timeBased() {
          return {
            everyMinutes(minutes) {
              return {
                create() {
                  simState.triggers.push({
                    id: `trig-${Date.now()}-${simState.triggers.length + 1}`,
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

  delete require.cache[require.resolve(CODE_GS_PATH)];
  const gas = require(CODE_GS_PATH);
  Object.assign(gas.CONFIG, simState.configOverrides);
  return gas;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/') {
      const html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && req.url === '/api/state') {
      sendJson(res, 200, simState);
      return;
    }

    if (req.method === 'POST' && req.url === '/api/reset') {
      const body = await readJsonBody(req);
      simState = createDefaultState();
      if (body && typeof body === 'object') {
        if (Array.isArray(body.rows)) simState.rows = body.rows;
        if (typeof body.quota === 'number') simState.quota = body.quota;
        if (typeof body.fastSleep === 'boolean') simState.fastSleep = body.fastSleep;
        if (typeof body.activeEmail === 'string') simState.activeEmail = body.activeEmail;
        if (body.configOverrides) {
          Object.assign(simState.configOverrides, body.configOverrides);
        }
      }
      sendJson(res, 200, { ok: true, state: simState });
      return;
    }

    if (req.method === 'POST' && req.url === '/api/config') {
      const body = await readJsonBody(req);
      if (body.configOverrides) {
        Object.assign(simState.configOverrides, body.configOverrides);
      }
      if (typeof body.quota === 'number') simState.quota = body.quota;
      if (typeof body.fastSleep === 'boolean') simState.fastSleep = body.fastSleep;
      if (typeof body.lockHeld === 'boolean') simState.lockHeld = body.lockHeld;
      if (Array.isArray(body.rows)) simState.rows = body.rows;
      sendJson(res, 200, { ok: true, state: simState });
      return;
    }

    if (req.method === 'POST' && req.url === '/api/rows') {
      const body = await readJsonBody(req);
      simState.rows.push([
        String(body.name || ''),
        String(body.email || ''),
        '',
        '',
      ]);
      sendJson(res, 200, { ok: true, state: simState });
      return;
    }

    if (req.method === 'POST' && req.url === '/api/run') {
      const gas = loadGasRuntime();
      const result = gas.sendAutomatedBatch();
      sendJson(res, 200, { ok: true, result, state: simState });
      return;
    }

    if (req.method === 'POST' && req.url === '/api/trigger/install') {
      const gas = loadGasRuntime();
      gas.installTrigger();
      sendJson(res, 200, { ok: true, state: simState });
      return;
    }

    if (req.method === 'POST' && req.url === '/api/trigger/uninstall') {
      const gas = loadGasRuntime();
      const removed = gas.uninstallTriggers();
      sendJson(res, 200, { ok: true, removed, state: simState });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    sendJson(res, 400, { ok: false, error: err.message, state: simState });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`GITAM Email Automation Simulator listening at http://127.0.0.1:${PORT}`);
});
