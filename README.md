# GITAM 24/7 Personalised Mailer (Google Sheets + Apps Script)

This tool sends one personalised, plain-text email to every person in a Google Sheet. It sends from a `@gitam.edu` Google Workspace account at a controlled pace, and it keeps running 24/7 on Google's servers until the list is finished. It writes `SENT` and the time into each row as it goes, mails each address only once, and pauses itself if Google starts refusing mail.

> Sending runs in **Google's cloud**. The Windows PC is only used to prepare the settings and deploy the script, so it can be switched off afterwards.

**Never commit the recipient database, `config.json`, `message.txt` or the `build/` folder.** They hold personal data and real settings, and `.gitignore` already excludes them.

---

## Contents
1. [Prerequisites](#1-prerequisites)
2. [The recipient database](#2-the-recipient-database)
3. [Setup, step by step](#3-setup-step-by-step)
4. [Personalisation](#4-personalisation)
5. [How the rate limiter works](#5-how-the-rate-limiter-works)
6. [Staying out of spam](#6-staying-out-of-spam)
7. [Running 24/7: statuses, unsubscribes, pauses](#7-running-247-statuses-unsubscribes-pauses)
8. [Settings reference](#8-settings-reference)
9. [Windows PC setup and tests](#9-windows-pc-setup-and-tests)
10. [Files](#10-files)

---

## 1. Prerequisites

| What | Where it is used | How to get it ready |
| :--- | :--- | :--- |
| **A `@gitam.edu` Google Workspace account** that will send the mail | Owns the Google Sheet and the Apps Script, and is the "From" address | Prefer a shared role account (for example an IIC or department account) over a personal one. Apps Script and Gmail must be enabled for it. Ask GITAM IT if **Extensions → Apps Script** is missing. |
| **Permission to send** | Bulk mail from a university domain | Confirm with GITAM IT that sending to tens of thousands of external addresses from this account is allowed. Also ask that SPF, DKIM and DMARC are set up for `gitam.edu`. Step 5 shows how to check. |
| **The recipient database as a Google Sheet** | The list the script reads and updates | See [section 2](#2-the-recipient-database). It must be a real Google Sheet, not an `.xlsx` file sitting in Drive. |
| **Google Chrome**, signed in **only** to the sending account | Authorising and running the script | Use a separate Chrome profile. If several Google accounts are signed in, Apps Script may authorise the wrong one. |
| **Windows 10/11 PC with Node.js 20+** | Building `build/Code.gs` from your settings and running tests | Install Node.js LTS from https://nodejs.org, then run `setup-windows.ps1` ([section 9](#9-windows-pc-setup-and-tests)). |
| *(Optional)* **`@google/clasp`** | Pushing the script from the PC instead of copy-pasting | `setup-windows.ps1 -InstallClasp`, then `clasp login` with the sending account. |

Daily limits that Google enforces through `MailApp`:

| Account | Recipients per day |
| :--- | :--- |
| Google Workspace (`@gitam.edu`) | **1,500** (an admin can lower it) |
| Personal `@gmail.com` | **100** (use `config.gmail.template.json`) |

The script prints the real remaining quota on every run, so the test run shows what your account actually has.

---

## 2. The recipient database

The default settings match the **IIC database** layout:

| Column | Header | Used for |
| :--- | :--- | :--- |
| A | `STATE` | available as `{{State}}` |
| B | `INSTITUTE NAME` | available as `{{Institute Name}}` |
| C | `EXPERT AREA` | available as `{{Expert Area}}` |
| **D** | `NAME` | **`{{Name}}`**, cleaned up (see section 4) |
| **E** | `EMAIL` | the recipient address |
| F | `CONTACT` | not used, never changed |
| **G** | *(empty)* | **Status**, written by the script |
| **H** | *(empty)* | **Sent At**, written by the script |

The script adds the `Status` and `Sent At` headers itself. If a different file uses other columns, change `NAME_COLUMN`, `EMAIL_COLUMN`, `STATUS_COLUMN` and `SENT_AT_COLUMN`. The script will not run if the Status or Sent At column already holds other data.

What the IIC file contained when checked (48,689 rows):
- **44,746 unique addresses can be emailed.**
- 2,110 addresses had stray spaces or typos (`name@gmail. com`, `@gamil.com`). They are repaired automatically when sending; the sheet cell itself is not changed.
- 3,864 rows repeat an address already in the list. They are marked `DUPLICATE` and not mailed again.
- 79 rows have no usable address and are marked `INVALID_EMAIL`.
- 4,836 names are in ALL CAPS and are written in normal case in the email.

At the pace in section 5, the whole list takes weeks, so plan for that.

**Putting it in Google Sheets:**
1. Sign in to Google Drive as the **sending** account and upload the `.xlsx`.
2. Open it, then choose **File → Save as Google Sheets**. Use the new Google Sheet; delete the uploaded `.xlsx` copy afterwards.
3. Copy the Sheet's URL. That is the only thing the settings need (`SHEET_URL_OR_ID`).
4. Leave columns G and H empty.

While the mailer runs, you can add rows at the bottom or type into the Status column. If you sort, sort **the whole sheet**, never single columns, so each status stays on its own row.

---

## 3. Setup, step by step

### Step 1: Fill in the settings (`config.json`)
`setup-windows.ps1` creates `config.json` from `config.gitam.template.json`. Fill in:
- `SENDER_EMAIL`: the sending `@gitam.edu` address
- `SENDER_NAME`: the name recipients see, for example `GITAM IIC Team`
- `SHEET_URL_OR_ID`: the Google Sheet URL from section 2
- `TEST_EMAILS`: one or two of **your own** addresses. Placeholder addresses are refused.
- `SUBJECT_TEMPLATE`: for example `Invitation for {{Name}}`
- Rate-limit values ([section 5](#5-how-the-rate-limiter-works)). Leave `TEST_MODE` as `true` for now.

### Step 2: Write the email (`message.txt`)
The body lives in `message.txt`, which is plain text, so whoever writes the email doesn't have to edit code. Start from `message.example.txt`, and see [section 6](#6-staying-out-of-spam) for what helps it land in the inbox.

### Step 3: Build
```powershell
npm run build
```
This checks your settings and writes **`build/Code.gs`**, the file you deploy. A typo such as `{{Instiute}}` is caught when the script runs, before anything is sent.

### Step 4: Install the script in the Sheet
1. Open the Google Sheet as the sending account and choose **Extensions → Apps Script**.
2. Replace everything in `Code.gs` with the contents of `build/Code.gs`, then save.
3. *(Optional)* Under **Project Settings**, tick *Show "appsscript.json"* and paste `build/appsscript.json` into it.
4. Reload the Sheet. A **GITAM Mailer** menu appears.

*clasp alternative:*
1. `clasp login` with the sending account.
2. `clasp clone <Script ID> --rootDir build`. The Script ID is in the Apps Script **Project Settings**.
3. Delete the `build/Code.js` that clone downloaded.
4. `npm run build`, then `clasp push`.

`.clasp.json` is git-ignored.

### Step 5: Phase 1 test (nothing is sent to the list)
1. **GITAM Mailer → Preview next 5 emails** (or run `previewNextEmails`). The log shows exactly what the first 5 people would receive, with their real names. Nothing is sent.
2. **GITAM Mailer → Run batch now** and approve the permission prompt the first time. With `TEST_MODE: true`, mail goes **only** to `TEST_EMAILS`, personalised with the first real rows so you can check the names. The sheet is not changed.
3. In your test inbox, check:
   - it is in **Primary**, not Spam or Promotions;
   - the name is correct;
   - **⋮ → Show original** shows `SPF: PASS`, `DKIM: PASS` and `DMARC: PASS`. If any of them fails, ask GITAM IT to fix it before going live.

### Step 6: Go live
1. In `config.json`, set `"TEST_MODE": false`. Run `npm run build` and paste the new `build/Code.gs` again.
2. Run **GITAM Mailer → Install 24/7 trigger** once. The script then runs every `TRIGGER_INTERVAL_MINUTES` until the list is done, then removes its own trigger.
3. Check progress any time with **GITAM Mailer → Check quota & list status** and in Apps Script **Executions**.
4. To stop: **GITAM Mailer → Stop all triggers**. Starting again continues where it stopped.

---

## 4. Personalisation

- `{{Name}}` is the NAME cell, cleaned up:
  - ALL-CAPS or all-lowercase names are written in normal case (`DR. RAVI KUMAR` becomes `Dr. Ravi Kumar`);
  - names that are already mixed case are left alone;
  - extra spaces are removed.
- If a name is blank or unusable (an email address, no letters), `NAME_FALLBACK` is used. The default is `Sir/Madam`.
- **Any column header** also works as a placeholder. Case and spacing don't matter: `{{Institute Name}}`, `{{STATE}}`, `{{Expert Area}}`.
- Unknown placeholders stop the run before anything is sent, so a misspelt placeholder never reaches a recipient.
- `$`, quotes and other special characters in names or messages are kept as they are.

---

## 5. How the rate limiter works

Each trigger run goes through these steps in order:

1. **Lock:** only one run at a time (`LockService`). An overlapping run exits.
2. **Pause check:** if the mailer is paused (section 7), the run exits.
3. **Sending window** *(optional)*: with `ACTIVE_WINDOW_ENABLED: true`, it only sends between `ACTIVE_WINDOW_START_HOUR` and `ACTIVE_WINDOW_END_HOUR` in `TIMEZONE`. Set it to `false` to send 24/7.
4. **Batch size:** at most `BATCH_SIZE` emails per run.
5. **Random delay:** a random `MIN_DELAY_MS`–`MAX_DELAY_MS` wait between emails.
6. **Quota buffer:** before every email, it checks `MailApp.getRemainingDailyQuota()` and stops below `MIN_QUOTA_BUFFER`. That leaves room for normal mail from the account.
7. **Daily cap:** stops after `MAX_DAILY_SENDS` emails per calendar day (`0` turns the cap off).
8. **Crash-safe log:** each email's `SENT` and time are written and saved before the next email is sent. If a run is cut off, nobody gets mailed twice.
9. **Timeout guard:** it stops at `MAX_EXECUTION_MS` (4.5 min), under Apps Script's 6-minute limit.

Maximum speed is `BATCH_SIZE × (60 / TRIGGER_INTERVAL_MINUTES) × hours per day`, limited by `MAX_DAILY_SENDS` and the quota. For the 44,746 IIC addresses:

| Settings | Per day | Whole list |
| :--- | :--- | :--- |
| 10 per 15 min, cap 400 (template default) | 400 | ~112 days |
| 10 per 15 min, cap 800 | 800 | ~56 days |
| 10 per 15 min, 24/7, no cap | ~960 | ~47 days |
| Workspace ceiling (1,500 minus the 100 buffer) | 1,400 | ~32 days |

---

## 6. Staying out of spam

Spam filters mostly judge **who sends, what is sent, and how recipients react**. Sending slowly helps, but on its own it is not enough. In order of impact:

1. **Authenticated domain:** SPF, DKIM and DMARC must pass (Step 5). This matters more than anything else on this list.
2. **Warm up the account.** A new bulk sender should start small and grow, for example with `MAX_DAILY_SENDS`:
   - days 1–3: 50
   - days 4–7: 100
   - week 2: 200
   - week 3: 400
   - after that: up to ~800

   Raise it only while the test inbox still gets Primary.
3. **Low complaints.** Gmail starts filtering a sender whose spam-report rate goes above about 0.3%. Mail people who will recognise the reason you are writing, say who you are in the first lines, and keep the **opt-out line** from `message.example.txt`.
4. **Personal, plain text:** a real greeting (`{{Name}}`), a short message, and a signature with a real person's name, role and GITAM.
   - No attachments.
   - At most 1–2 links, written out in full and on a `gitam.edu` domain. No `bit.ly` or other shorteners.
   - No ALL-CAPS subjects, no `FREE`/`!!!`/`URGENT`, and no subject that differs only by the name.
5. **Few bounces.** The list cleaning in section 2 removes the obvious bad addresses. Bounce notices (*Mail Delivery Subsystem*) land in the sending inbox; set those rows to `BOUNCED`. If many arrive, stop and clean the list.
6. **Sending hours** *(optional)*: mail that arrives at 3 a.m. gets buried and opened less, which counts against you. `ACTIVE_WINDOW_ENABLED: true` with 9–19 IST trades speed for better engagement.
7. **Test before every new message:** whenever the text changes, repeat Step 5.

Nothing can guarantee the Primary tab, but these practices make it far more likely.

---

## 7. Running 24/7: statuses, unsubscribes, pauses

**Status column values**

| Status | Meaning |
| :--- | :--- |
| *(blank)* | waiting to be sent |
| `SENT` | sent (time in Sent At) |
| `DUPLICATE` | address already handled on another row; not mailed again |
| `INVALID_EMAIL` | no usable address |
| `ERROR: …` | Google refused this one address. Clear the cell to retry it. |
| anything you type | `UNSUBSCRIBED`, `BOUNCED`, `SKIP`… The row is skipped, **and so is every other row with that address.** |

**Unsubscribes:** when someone replies "unsubscribe", type `UNSUBSCRIBED` in their Status cell, or in a new row with their address.

**Automatic pause.** The mailer pauses itself and Google emails the account owner a failure notice when:
- Google refuses sending (quota or limit errors). It resumes automatically the next day.
- `MAX_CONSECUTIVE_ERRORS` sends fail in a row. It stays paused until you run **GITAM Mailer → Resume after pause**.
- The sheet can't be written to. If this happens right after an email was sent, the error message names the row. Type `SENT` in its Status cell before resuming, so that person isn't mailed again.

The rows that failed are put back in the queue, not lost. Check **Check quota & list status** to see the pause reason.

**Finish:** when every row has a status, the trigger removes itself.

---

## 8. Settings reference

| Setting | IIC / gitam default | Meaning |
| :--- | :--- | :--- |
| `TEST_MODE` | `true` | `true` sends only to `TEST_EMAILS` and never changes the sheet |
| `ACCOUNT_MODE` | `gitam.edu` | `gmail.com` turns on the 100/day safety checks |
| `SENDER_EMAIL` / `SENDER_NAME` / `REPLY_TO` | — | sender identity (`REPLY_TO` is optional) |
| `SHEET_URL_OR_ID` / `SHEET_TAB_NAME` / `HEADER_ROW` | — / `Sheet1` / `1` | where the list is |
| `NAME_COLUMN` / `EMAIL_COLUMN` | `D` / `E` | where names and addresses are |
| `STATUS_COLUMN` / `SENT_AT_COLUMN` | `G` / `H` | empty columns the script writes to |
| `NAME_FALLBACK` | `Sir/Madam` | greeting when a name is unusable |
| `FIX_NAME_CASE` / `REPAIR_EMAILS` | `true` / `true` | name case fix and address repair |
| `TEST_EMAILS` | — | your own addresses for Phase 1 |
| `SUBJECT_TEMPLATE` | — | subject with placeholders |
| `BODY_TEMPLATE_FILE` | `message.txt` | file with the email body |
| `BATCH_SIZE` | `10` | emails per run |
| `TRIGGER_INTERVAL_MINUTES` | `15` | 1, 5, 10, 15 or 30 |
| `MIN_DELAY_MS` / `MAX_DELAY_MS` | `3000` / `6000` | random gap between emails |
| `MIN_QUOTA_BUFFER` | `100` | stop below this much remaining quota |
| `MAX_DAILY_SENDS` | `400` | daily cap; `0` = off |
| `MAX_CONSECUTIVE_ERRORS` | `3` | failures in a row before pausing |
| `ACTIVE_WINDOW_ENABLED` / `_START_HOUR` / `_END_HOUR` | `false` / `9` / `19` | optional sending hours |
| `TIMEZONE` | `Asia/Kolkata` | for the daily cap and sending window |

`config.gmail.template.json` has safe values for a personal Gmail sender: 5 per 30 min, buffer 15, cap 75, window 9–19.

---

## 9. Windows PC setup and tests

In PowerShell, inside the project folder:
```powershell
powershell -ExecutionPolicy Bypass -File .\setup-windows.ps1                 # @gitam.edu
powershell -ExecutionPolicy Bypass -File .\setup-windows.ps1 -AccountMode gmail
powershell -ExecutionPolicy Bypass -File .\setup-windows.ps1 -InstallClasp   # also install clasp
```
It checks Node.js, installs the test packages, creates `config.json` and `message.txt` if they are missing, and runs the tests.

```powershell
npm run build       # config.json + message.txt -> build/Code.gs
npm run test:unit   # 20 Node tests (mocked Google services)
npm run test:e2e    # 6 Playwright browser tests against the local simulator
npm run simulator   # local simulator at http://127.0.0.1:4173
```
The tests use mocked Google services; the real check is the Phase 1 test in Step 5.

---

## 10. Files

| File | Purpose |
| :--- | :--- |
| `Code.gs` | the Apps Script mailer (template with placeholder settings) |
| `appsscript.json` | Apps Script manifest (V8, Asia/Kolkata, minimal permissions) |
| `config.gitam.template.json` | settings template for `@gitam.edu` + IIC layout |
| `config.gmail.template.json` | settings template for a personal Gmail sender |
| `message.example.txt` | example email body; copy to `message.txt` |
| `apply-config.js` | builds `build/Code.gs` from `config.json` + `message.txt` |
| `setup-windows.ps1` | Windows setup |
| `REQUIREMENTS_AND_SETUP.md` | one-page checklist |
| `verify_script.test.js`, `tests/`, `simulator/`, `playwright.config.js` | tests |

Git-ignored, never pushed: `config.json`, `message.txt`, `build/`, `*.xlsx`/`*.csv`, `.clasp.json`.
