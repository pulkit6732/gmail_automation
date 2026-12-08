# Gmail & Google Workspace 24/7 Rate-Limited Automation

A crash-safe, rate-limited email automation system powered by **Google Sheets + Google Apps Script**, supporting both **Google Workspace (`@gitam.edu`)** and **Personal Gmail (`@gmail.com`)** accounts, with a portable Windows setup, configuration generator, and Playwright E2E test suite.

> **Key Architecture Note:** Once deployed to Google Apps Script and Phase 2 (`installTrigger()`) is enabled, the scheduled sending runs **24/7 on Google's cloud servers**—your Windows PC does **not** need to stay powered on.

---

## Table of Contents
1. [Prerequisites & Requirements (How & Where to Use Them)](#1-prerequisites--requirements-how--where-to-use-them)
2. [`@gitam.edu` vs `@gmail.com` — Which Account Should You Use?](#2-gitamedu-vs-gmailcom--which-account-should-you-use)
3. [How the Rate Limiter & Anti-Block Engine Works](#3-how-the-rate-limiter--anti-block-engine-works)
4. [Google Sheet Schema & Email Templates](#4-google-sheet-schema--email-templates)
5. [Step-by-Step Setup & Deployment](#5-step-by-step-setup--deployment)
6. [Windows PC Setup & Local Testing](#6-windows-pc-setup--local-testing)
7. [File Reference](#7-file-reference)

---

## 1. Prerequisites & Requirements (How & Where to Use Them)

### A. Cloud Prerequisites (Required to Send Emails)
| Prerequisite | Where It Is Used | How to Prepare It |
| :--- | :--- | :--- |
| **Google Account** (`@gitam.edu` or `@gmail.com`) | Google Sheets & Apps Script | Sign into Chrome with **only** the sender account in a clean browser profile. Whoever authorizes the script becomes the sender. |
| **Google Sheet** | Recipient database & live send log | Create or open a Google Sheet with Columns `A: Name`, `B: Email`, `C: Status`, `D: Sent At` in Row 1. |
| **Google Apps Script** | Hosts `Code.gs` and runs 24/7 triggers | Opened inside your Sheet via **Extensions → Apps Script** (or pushed via `clasp`). |

### B. Windows PC Prerequisites (Required Only for Local Config, Testing, or CLI Push)
| Prerequisite | Where It Is Used | How to Prepare It |
| :--- | :--- | :--- |
| **Windows 10 / 11 (PowerShell)** | Running `setup-windows.ps1` | Built into Windows. |
| **Node.js LTS (v20+)** | Running `apply-config.js`, unit tests, Playwright | Install from [nodejs.org](https://nodejs.org/). |
| **Google Chrome or Microsoft Edge** | Running Playwright browser E2E tests | Standard browser installation (`channel: 'chrome'`). |
| **`@google/clasp` *(Optional)*** | Pushing `Code.gs` from terminal without copy-paste | Installed via `setup-windows.ps1 -InstallClasp`, then authenticated with `clasp login`. |

---

## 2. `@gitam.edu` vs `@gmail.com` — Which Account Should You Use?

Google enforces different daily quotas and spam rules depending on the account type:

| Setting / Limit | `@gitam.edu` (`config.gitam.template.json`) | `@gmail.com` (`config.gmail.template.json`) |
| :--- | :--- | :--- |
| **`ACCOUNT_MODE`** | `"gitam.edu"` | `"gmail.com"` |
| **Google Daily `MailApp` Quota** | ~**1,500 / day** *(unless domain admin restricts)* | **100 / day** hard limit |
| **Best Use Case** | Official student/event outreach (`> 75` recipients) | Small batches (`≤ 75/day`) or if IT disables Apps Script on `@gitam.edu` |
| **`BATCH_SIZE`** | `10` per trigger run | `5` per trigger run |
| **`TRIGGER_INTERVAL_MINUTES`** | `15` minutes | `30` minutes |
| **`MIN_DELAY_MS` – `MAX_DELAY_MS`** | `3000` – `6000` ms (3–6s) | `4000` – `8000` ms (4–8s) |
| **`MIN_QUOTA_BUFFER`** | `100` | `15` *(critical: `100` blocks Gmail at 0 sends)* |
| **`MAX_DAILY_SENDS`** | `400` (safe warmup cap) | `75` (leaves 25/day personal buffer) |
| **`ACTIVE_WINDOW_ENABLED`** | `false` (24/7) or `true` (`08:00–21:00`) | `true` (`08:00–21:00` IST) |

> **Built-in Safety Check:** `Code.gs` and `apply-config.js` automatically block `@gmail.com` configurations if `MIN_QUOTA_BUFFER >= 100`, preventing silent zero-send failures against Gmail's 100/day limit.

---

## 3. How the Rate Limiter & Anti-Block Engine Works

Every execution of `sendAutomatedBatch()` enforces multiple independent protection layers inside [Code.gs](Code.gs):

1. **Distributed Script Lock (`LockService.getScriptLock()`):**
   - Acquires an exclusive lock (`LOCK_TIMEOUT_MS = 10000`) before reading any rows and releases it in `finally`. Overlapping triggers skip cleanly instead of double-sending.
2. **Active Time-Window Limiter (`ACTIVE_WINDOW_ENABLED`):**
   - When `true`, sends only between `ACTIVE_WINDOW_START_HOUR` and `ACTIVE_WINDOW_END_HOUR` in `TIMEZONE` (e.g., `08:00–21:00 Asia/Kolkata`). When `false`, runs 24/7.
3. **Batch Size Limiter (`BATCH_SIZE`):**
   - Caps each run at `10` emails (`@gitam.edu`) or `5` emails (`@gmail.com`). With a `15`-minute trigger and `BATCH_SIZE = 10`, throughput is paced to max `40 emails/hour`.
4. **Randomized Jitter Delay (`MIN_DELAY_MS` – `MAX_DELAY_MS`):**
   - Sleeps a randomized **3–6 seconds** (or **4–8 seconds** for Gmail) via `Utilities.sleep()` between every send so traffic never looks like an automated burst.
5. **Quota Buffer Guard (`MIN_QUOTA_BUFFER`):**
   - Checks `MailApp.getRemainingDailyQuota()` **before every single email** and stops automatically if remaining quota drops below the buffer (`100` for Workspace, `15` for Gmail).
6. **Hard Daily Warmup Cap (`MAX_DAILY_SENDS`):**
   - Tracks daily sends in `PropertiesService.getScriptProperties()` keyed by date (`DAILY_SENT_YYYY-MM-DD`) in `TIMEZONE`. Stops cleanly until the next day once reached.
7. **Circuit Breaker (`MAX_CONSECUTIVE_ERRORS = 3`):**
   - If 3 sends fail in a row (for example, temporary SMTP/Workspace rejection), the batch aborts immediately instead of hammering Google's mail servers.
8. **Crash-Safe Row Logging (`SpreadsheetApp.flush()`):**
   - Immediately after each email sends, writes `"TEST_SENT"` or `"SENT"` to Column `C` and the timestamp to Column `D`, then calls `SpreadsheetApp.flush()`. Even if Apps Script hits its 6-minute hard limit (guarded at `MAX_EXECUTION_MS = 270000` = 4.5 min), already-sent rows are never re-sent.

---

## 4. Google Sheet Schema & Email Templates

### Sheet Columns (`Sheet1`, Row 1 Headers)
| Column | Header | Behavior |
| :--- | :--- | :--- |
| **A** | `Name` | Used to replace `{{Name}}`. Blank cells fall back to `"Student"`. |
| **B** | `Email` | Validated and trimmed; invalid or blank emails are skipped. |
| **C** | `Status` | **Must be blank** for pending rows. Any non-empty row (`SENT`, `TEST_SENT`, `ERROR: ...`) is skipped. |
| **D** | `Sent At` | Timestamp written immediately after sending. |

*(Extra columns `E`, `F`, etc. after `D` are preserved and ignored by the script.)*

### Mail Template Rules
- Use `{{Name}}` anywhere in `SUBJECT_TEMPLATE` or `BODY_TEMPLATE` (supports multiple occurrences and `$` characters safely).
- Send clean **plain text** without URL shorteners (`bit.ly`, `tinyurl`, etc.) so messages land in **Primary** rather than **Promotions** or **Spam**.

---

## 5. Step-by-Step Setup & Deployment

### Step 1: Configure Your Values (`config.json`)
Copy the template matching your account and fill in your real details:
- For `@gitam.edu`: copy `config.gitam.template.json` → `config.json`
- For `@gmail.com`: copy `config.gmail.template.json` → `config.json`

Update these fields in `config.json`:
- `SENDER_EMAIL` — your `@gitam.edu` or `@gmail.com` email
- `SENDER_NAME` — display name shown in recipient inboxes
- `SHEET_URL_OR_ID` — your Google Sheet URL or ID (optional if bound via **Extensions → Apps Script**)
- `SHEET_TAB_NAME` — exact sheet tab name (e.g. `"Sheet1"`)
- `TEST_EMAILS` — 2 of your own email addresses for Phase 1 testing (using 2 lets you verify the 3–8s delay between timestamps)
- `SUBJECT_TEMPLATE` & `BODY_TEMPLATE` — your subject and message using `{{Name}}`
- Keep `"TEST_MODE": true`!

Then generate your updated `Code.gs` and `appsscript.json`:
```powershell
node apply-config.js
```

### Step 2: Phase 1 — Safe Live Test (`TEST_MODE: true`)
1. Open your Google Sheet while signed in to your sender account.
2. Click **Extensions → Apps Script**, paste `Code.gs`, and save (`Ctrl+S`).
3. Select **`sendAutomatedBatch`** in the toolbar and click **Run** (approve permissions on first run).
4. **Verify before going live:**
   - Student rows in your Sheet were **not** emailed or modified.
   - Test rows logged **`TEST_SENT`** in Column `C` with timestamps `3–8s` apart in Column `D`.
   - Test emails landed in your **Primary** inbox (not Spam) with `{{Name}}` replaced properly.
   - Execution Log confirms healthy `Remaining daily quota`.

### Step 3: Phase 2 — Go Live (24/7 Cloud Trigger)
1. Set `"TEST_MODE": false` in `config.json` and run `node apply-config.js` (or change `TEST_MODE: false` directly at the top of `Code.gs`).
2. Save `Code.gs` in Apps Script.
3. Run **`installTrigger`** once (or click **GITAM Mailer → Install 24/7 Trigger** in the Sheet menu).
   - *Note:* `installTrigger()` automatically blocks execution if `TEST_MODE` is still `true`, and clears duplicate triggers before installing the new timer.
4. To stop 24/7 sending anytime, run **`uninstallTriggers()`** (or **GITAM Mailer → Stop All Triggers**).

*(Alternative CLI deploy with `clasp`: enable the Apps Script API at `https://script.google.com/home/usersettings`, run `clasp login`, `clasp clone <SCRIPT_ID>`, `node apply-config.js`, and `clasp push`.)*

---

## 6. Windows PC Setup & Local Testing

Run inside the cloned/extracted project folder in PowerShell:

```powershell
# Default (@gitam.edu template):
powershell -ExecutionPolicy Bypass -File .\setup-windows.ps1

# Personal Gmail (@gmail.com template):
powershell -ExecutionPolicy Bypass -File .\setup-windows.ps1 -AccountMode gmail

# Optional: also install @google/clasp globally
powershell -ExecutionPolicy Bypass -File .\setup-windows.ps1 -InstallClasp
```

Available npm commands:
```powershell
npm run test:unit   # Runs 11 Node unit tests (mocked Apps Script services)
npm run test:e2e    # Runs 6 Playwright E2E browser tests in Chrome
npm run simulator   # Launches local interactive Sheet + Apps Script UI at http://127.0.0.1:4173
```

---

## 7. File Reference
- `Code.gs` — Core Google Apps Script automation, rate limiter, locking, flush logging, and Sheet menu
- `appsscript.json` — Apps Script manifest (`Asia/Kolkata`, V8 runtime, OAuth scopes)
- `config.gitam.template.json` — Rate-limit preset for `@gitam.edu` Google Workspace
- `config.gmail.template.json` — Rate-limit preset for `@gmail.com` Personal Gmail
- `config.template.json` — Base configuration template
- `apply-config.js` — Injects `config.json` into `Code.gs` and `appsscript.json`
- `setup-windows.ps1` — One-command Windows bootstrap & verification runner
- `verify_script.test.js` — Node unit test suite
- `tests/email-automation.spec.js` & `playwright.config.js` — Playwright E2E browser test suite
- `simulator/` — Local interactive Sheet & Apps Script simulator web app
- `REQUIREMENTS_AND_SETUP.md` — Concise field reference checklist
