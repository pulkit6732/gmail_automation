# GITAM 24/7 Email Automation — Requirements, Config List & Windows Setup

> **Important architecture note:** Once deployed to Google Apps Script, the **24/7 sending engine runs in Google's cloud**, not on your local PC. You can turn off the Windows PC after Phase 2 (`installTrigger()`) is activated. The Windows PC setup below is for configuring, testing, and deploying updates from any Windows machine.

---

## 1. Values & Assets You Need to Provide Later (Fill-In Checklist)

Fill these into `config.json` (copied from `config.template.json`) and run `node apply-config.js`:

| Key | Required | Example / Format | Purpose |
| :--- | :--- | :--- | :--- |
| `SENDER_EMAIL` | Yes | `events@gitam.edu` | Must be a **Google Workspace** `@gitam.edu` account (~1,500/day `MailApp` quota). Do **not** use consumer `@gmail.com` (100/day limit trips `MIN_QUOTA_BUFFER = 100`). |
| `SENDER_NAME` | Yes | `GITAM Events Team` | Display name shown to recipients in Gmail/Outlook. |
| `REPLY_TO` | Optional | `helpdesk@gitam.edu` | Leave `""` to reply directly to `SENDER_EMAIL`. |
| `SHEET_URL_OR_ID` | Yes* | `https://docs.google.com/spreadsheets/d/.../edit` | Full Google Sheet URL or ID (*can stay empty only if bound inside the Sheet via **Extensions → Apps Script**). |
| `SHEET_TAB_NAME` | Yes | `Sheet1` | Exact tab name containing Columns `A: Name`, `B: Email`, `C: Status`, `D: Sent At`. |
| `TEST_EMAILS` | Yes | `["you@gitam.edu", "personal@gmail.com"]` | Phase 1 test recipients **only**. |
| `TEST_FALLBACK_NAME` | Optional | `Test Student` | Used for `{{Name}}` when a test email isn't already in a pending Sheet row. |
| `SUBJECT_TEMPLATE` | Yes | `Important Update for {{Name}}` | Supports `{{Name}}` anywhere; blank Sheet names fall back to `"Student"`. |
| `BODY_TEMPLATE` | Yes | `Dear {{Name}},\n\n...` | Clean plain text (avoid URL shorteners like `bit.ly` to stay out of Spam). |
| `TEST_MODE` | Yes | `true` (Phase 1) → `false` (Phase 2) | **Must stay `true`** until Phase 1 Primary-inbox delivery is verified. |

---

## 2. Anti-Block & Time-Limiter Settings (Universal Controls)

All controls live in `CONFIG` inside `Code.gs` (and `config.json`):

| Setting | Default | Safe Anti-Block Guidance |
| :--- | :--- | :--- |
| `BATCH_SIZE` | `10` | Emails per run. With `15` min trigger = max `40/hour` (`~960/day` if 24/7). |
| `MIN_DELAY_MS` / `MAX_DELAY_MS` | `3000` / `6000` | Randomized 3–6 second `Utilities.sleep` between every email to prevent burst spam flags. |
| `TRIGGER_INTERVAL_MINUTES` | `15` | Allowed Apps Script intervals: `1`, `5`, `10`, `15`, `30`. Never go below `10–15` min for bulk outreach. |
| `MIN_QUOTA_BUFFER` | `100` | Stops automatically if `MailApp.getRemainingDailyQuota() < 100` so normal `@gitam.edu` email still works. |
| `MAX_DAILY_SENDS` | `0` (unlimited) | Set e.g. `250`–`500` on new/cold accounts to warm up gradually and avoid Google Workspace suspension. Persisted daily via `PropertiesService`. |
| `ACTIVE_WINDOW_ENABLED` | `false` (24/7) | Set `true` with `ACTIVE_WINDOW_START_HOUR: 8`, `ACTIVE_WINDOW_END_HOUR: 21`, `TIMEZONE: "Asia/Kolkata"` to send only during daytime hours. |
| `MAX_CONSECUTIVE_ERRORS` | `3` | Circuit breaker: aborts the batch after 3 consecutive send failures instead of hammering mail servers. |
| `MAX_EXECUTION_MS` | `270000` | Stops gracefully at 4.5 minutes (safely below Apps Script's 6-minute hard limit). |

---

## 3. Software Requirements for Another Windows PC (Windows 10 / 11)

1. **Google Workspace Account (`@gitam.edu`)** with Apps Script enabled by domain admin.
2. **Google Sheet** with Row 1 headers: `A1=Name`, `B1=Email`, `C1=Status`, `D1=Sent At` (or run **GITAM Mailer → Setup Sheet Headers** from the Sheet menu).
3. **Node.js LTS v20+** (`https://nodejs.org/`) — needed only on the Windows PC for running `apply-config.js`, local tests, and optional `clasp` CLI deployment.
4. **Google Chrome or Microsoft Edge** — used by Playwright E2E verification (`channel: 'chrome'`).
5. **Optional (`@google/clasp`)** — for automated CLI push to Apps Script without copy-pasting (`npm install -g @google/clasp`).

---

## 4. Setting Up on the Other Windows PC

Copy the entire `gitam-email-automation` folder to the new Windows PC, open **PowerShell** inside the folder, and run:

```powershell
# Basic setup (installs @playwright/test, creates config.json, runs unit + Playwright tests)
powershell -ExecutionPolicy Bypass -File .\setup-windows.ps1

# Or include @google/clasp for automated Apps Script CLI deployment:
powershell -ExecutionPolicy Bypass -File .\setup-windows.ps1 -InstallClasp
```

### Applying Your Values Later (Zero Manual Code Editing)
1. Edit `config.json` with your real `@gitam.edu` email, Sheet URL/ID, `TEST_EMAILS`, Subject, Body, and time-limiter settings.
2. Apply them to `Code.gs` and `appsscript.json`:
   ```powershell
   node apply-config.js
   ```
3. Re-verify locally before deploying:
   ```powershell
   npm run test:unit
   npm run test:e2e
   ```

---

## 5. Deploying & Running Phase 1 → Phase 2

### Option A: Bound Inside Google Sheets (Simplest)
1. Open your Google Sheet as `your-email@gitam.edu`.
2. Go to **Extensions → Apps Script**.
3. Paste the generated `Code.gs` and save (`Ctrl+S`).
4. **Phase 1 (`TEST_MODE: true`):** Select `sendAutomatedBatch` → click **Run** → approve permissions → confirm test emails landed in **Primary** with `{{Name}}` replaced and `"TEST_SENT"` logged in Column C.
5. **Phase 2 (after confirming Phase 1):** Set `"TEST_MODE": false` in `config.json` → run `node apply-config.js` → paste updated `Code.gs` (or run `clasp push`) → run **`installTrigger`** once (or use **GITAM Mailer → Install 24/7 Trigger** in the Sheet menu).

### Option B: Automated CLI Deployment via `clasp`
1. Enable **Google Apps Script API** at `https://script.google.com/home/usersettings`.
2. In PowerShell inside this folder:
   ```powershell
   clasp login
   # Bind to an existing Sheet's Apps Script project (copy Script ID from Project Settings):
   clasp clone <YOUR_SCRIPT_ID>
   # Or create a new Sheet-bound project:
   # clasp create --type sheets --title "GITAM Email Automation"
   node apply-config.js
   clasp push
   ```
