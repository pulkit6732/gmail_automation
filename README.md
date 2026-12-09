# GITAM 24/7 Personalised Mailer

This tool sends one friendly, personal email to every person in a Google Sheet. It works like this:

- **Greets each person by name:** "Dear Dr. Ravi Kumar", even when the sheet says "DR. RAVI KUMAR".
- **Sends from one or more Google accounts**, for example 4 accounts × 250 emails = **1,000 emails a day**. Each account's limit is adjustable.
- **Sends slowly and evenly during the day** and starts each new account small, so the emails look like normal mail and stay out of spam.
- **Runs by itself on Google's computers, 24/7**, until everyone has been emailed. Your PC can be switched off.
- **Never emails the same address twice**, and writes `SENT`, the time and the sending account into the sheet.

You change everything by typing into the Google Sheet: the message, the limits and the sending hours. **No coding, no API key, no server.**

---

## Contents
- [What you need](#what-you-need)
- [Part A – First-time setup (one person, about 20 minutes)](#part-a--first-time-setup)
- [Part B – Add more sending accounts](#part-b--add-more-sending-accounts)
- [Part C – Start sending for real](#part-c--start-sending-for-real)
- [Part D – Everyday use: check, change, stop](#part-d--everyday-use)
- [How the rate limiter works](#how-the-rate-limiter-works)
- [How to stay out of spam](#how-to-stay-out-of-spam)
- [All settings explained](#all-settings-explained)
- [Problems and fixes](#problems-and-fixes)
- [Questions people ask](#questions-people-ask)
- [For developers](#for-developers)

---

## What you need

| # | What | Why | How to get it |
| :--- | :--- | :--- | :--- |
| 1 | **One or more `@gitam.edu` Google accounts** to send from | The emails come from these accounts | Shared role accounts (for example an IIC or department account) are best. Each account can send up to **1,500 emails a day** by Google's rules. Our default is much lower, for safety. |
| 2 | **Permission from GITAM IT** | Bulk mail from a university address | Ask IT that (a) **Apps Script** is allowed for these accounts, (b) bulk mail to outside addresses is OK, and (c) **SPF, DKIM and DMARC** are set up for `gitam.edu`. |
| 3 | **Google Chrome** | To open the Sheet and click the menu | Use a **separate Chrome profile for each sending account**, signed in to only that account. If several accounts are signed in at once, Google can get confused about who is sending. |
| 4 | **The list of people**, for example `IIC database.xlsx` | Who to email | You'll upload it in step A1. **Never put this file on GitHub**; it has personal data. |
| 5 | *(Optional)* A Windows PC with **Node.js** | Only for running the automatic tests, or the `clasp` tool | Not needed for sending. See [For developers](#for-developers). |

> **No API key and no Gmail API setup are needed.** The script runs inside your Google Sheet using Google's built-in Apps Script service. The first time, Google asks you to click **Allow**; that one click is all the "API setup" there is. (Only the optional `clasp` tool needs a switch turned on; see [For developers](#for-developers).)

Personal `@gmail.com` accounts also work, but Google allows them only 100 emails a day. The script automatically caps them at **80 a day**.

---

## Part A – First-time setup

Do Part A **once**, signed in as the **main sending account** (it will own the Sheet).

### A1. Put the list into Google Sheets
1. Go to **drive.google.com** and click **+ New → File upload**. Choose `IIC database.xlsx`.
2. Double-click the uploaded file to open it.
3. Click **File → Save as Google Sheets**. A new tab opens with a real Google Sheet. **Use this one from now on.** You can delete the uploaded `.xlsx` from Drive.
4. Check the tab name at the bottom-left. It should be **`Sheet1`**. If it's different, remember the name; you'll type it in step A4.
5. Check the columns. For the IIC list they are:

| A | B | C | D | E | F | G | H | I |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| STATE | INSTITUTE NAME | EXPERT AREA | **NAME** | **EMAIL** | CONTACT | *(empty)* | *(empty)* | *(empty)* |

Columns **G, H and I must stay empty**. The script writes **Status**, **Sent At** and **Sent By** there by itself.

### A2. Add the script
1. In the Google Sheet, click **Extensions → Apps Script**. A new tab opens with a code editor.
2. Click inside the code, press **Ctrl+A** (select all), then **Delete**.
3. Open [`Code.gs`](Code.gs) from this project, copy **all** of it, and paste it into the editor with **Ctrl+V**.
   - On GitHub: open `Code.gs`, then click the **Copy raw file** button at the top right of the code.
   - On a PC with this folder: run `.\setup-windows.ps1 -CopyCode` and it lands on your clipboard.
4. Press **Ctrl+S** to save. If asked for a project name, type `GITAM Mailer`.
5. Close the Apps Script tab and **reload the Google Sheet** (press F5).

### A3. Allow the script (one-time permission)
1. After reloading, wait a few seconds. A new menu called **GITAM Mailer** appears at the top, next to *Help*.
2. Click **GITAM Mailer → 1. Set up Settings & Senders tabs**.
3. Google shows **"Authorization required"**. Click **Continue** (or **Review permissions**) and choose your sending account.
4. If you see **"Google hasn't verified this app"**, click **Advanced**, then **Go to GITAM Mailer (unsafe)**. It's your own script, so this is safe.
5. Click **Allow**. The script asks for permission to read and edit this spreadsheet, send email as you, run on a timer, show messages, and see your email address.
6. Click **GITAM Mailer → 1. Set up Settings & Senders tabs** **again**. A message confirms that two new tabs were created: **Settings** and **Senders**.

### A4. Fill in the Settings tab
Open the **Settings** tab. Column A is the setting name, **column B is the value you change**, and column C explains it in plain words. To start, change only these:

| Setting | What to type in column B |
| :--- | :--- |
| `TEST_EMAILS` | **Your own** email address(es), separated by commas. Practice emails go only here. |
| `SENDER_NAME` | The name people see, for example `GITAM IIC Team` |
| `REPLY_TO` | *(Recommended)* One inbox where all replies should go, for example `iic@gitam.edu` |
| `SUBJECT_TEMPLATE` | The subject, for example `Invitation to collaborate with GITAM, {{Name}}` |
| `BODY_TEMPLATE` | The full email text (see below) |
| `SHEET_TAB_NAME` | Only if your list's tab isn't called `Sheet1` |

**How to type the email text into one cell:**
1. Write the text in Notepad first.
2. Click the `BODY_TEMPLATE` value cell (B column), then **double-click** it to edit.
3. Select the old text and paste yours. For a new line inside the cell, press **Ctrl+Enter** (on a Mac: **⌘+Enter**).
4. Press **Enter** to save.

**Placeholders.** Anything in `{{ }}` is replaced for each person:
- `{{Name}}` becomes their name, nicely written. If it's missing, the `NAME_FALLBACK` value (`Sir/Madam`) is used.
- `{{Institute Name}}`, `{{State}}` and `{{Expert Area}}` come from those columns. **Any column title works.**
- A typo like `{{Instiute}}` is caught, and nothing is sent until you fix it.

**Example message:**
```
Dear {{Name}},

I am writing from the Institution's Innovation Council (IIC) at GITAM, Visakhapatnam.
We noticed your expertise in {{Expert Area}} at {{Institute Name}} and would like to invite you to ...

(2-5 short lines about why you are writing and what you are asking.)

Warm regards,
Full Name
Designation, IIC GITAM
GITAM (Deemed to be University), Visakhapatnam

If you would prefer not to receive further emails from us, just reply "unsubscribe".
```

### A5. Preview (sends nothing)
Click **GITAM Mailer → 2. Preview next 5 emails**. A box shows exactly what the first 5 people would receive, with their real names. Fix the Settings until it looks perfect.

### A6. Send yourself a practice email
1. Make sure `TEST_MODE` in Settings is **`TRUE`**. It is by default.
2. Click **GITAM Mailer → 3. Run one batch now**.
3. Practice emails go **only** to your `TEST_EMAILS`. They are personalised with real people from the list, so you can check the names. **Nobody on the list is emailed and the sheet doesn't change.**
4. Open your inbox and check:
   - ✅ It's in **Primary**, not Spam or Promotions.
   - ✅ The name and the text look right.
   - ✅ Open the email, click **⋮ (More) → Show original**, and look for **SPF: PASS**, **DKIM: PASS** and **DMARC: PASS**. If any of them says FAIL, ask GITAM IT to fix it **before** going live. This matters more than anything else for staying out of spam.

---

## Part B – Add more sending accounts

Do this for **each extra account**, for example `iic2@gitam.edu`.

1. **Share the Sheet with it.** In the Sheet (as the owner), click **Share** (top right), type the account's email, choose **Editor**, and click **Send**.
2. **Add it to the Senders tab.** In the **Senders** tab, add a row:

| Sender email | Daily limit | Active (YES/NO) |
| :--- | :--- | :--- |
| iic2@gitam.edu | 250 | YES |

   - **Daily limit** is the most this account sends per day. Leave it empty to use `DEFAULT_SENDER_DAILY_LIMIT` (200).
   - **Active** set to `NO` switches this account off without deleting it.
   - Don't type in columns D and E; the script fills them (*Today* and *Paused?*).
3. **Let that account allow the script once.** In a Chrome profile signed in **only** as that account:
   - open the Sheet;
   - click **GITAM Mailer → 3. Run one batch now** and allow permissions like in step A3;
   - while `TEST_MODE` is TRUE, this sends a practice email **from this account** to the test addresses, so check that one lands in Primary too.

**How many accounts do I need?** For 1,000 a day: **4 accounts × 250**, or 5 × 200. Fewer emails per account is safer. Also set `TOTAL_DAILY_LIMIT` (default 1000) so all accounts together never go above it.

---

## Part C – Start sending for real

1. In the **Settings** tab, change `TEST_MODE` to **`FALSE`**.
2. **In each sending account** (its own Chrome profile, with the Sheet open), click **GITAM Mailer → 5. START automatic sending from MY account**. A message confirms it started.
3. That's it. Every 15 minutes, during sending hours (9:00–21:00 India time by default), each account sends its small share. You can close everything and switch off the PC.
4. When everyone has been emailed, the accounts stop by themselves.

**The first days are slow on purpose (warm-up).** Each new account starts at 20 a day and grows to its daily limit over about 10 days. With 4 accounts at 250 each:

| Day | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10+ |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Emails that day (all 4) | 80 | 120 | 160 | 200 | 280 | 360 | 480 | 600 | 800 | **1,000** |

The IIC list has **44,746** different addresses, so it takes about **51 days** at this pace.

---

## Part D – Everyday use

| I want to… | Do this |
| :--- | :--- |
| See progress | **GITAM Mailer → 4. Show status**: today's numbers per account, pauses, and how much of the list is done. The **Senders** tab column D also shows today's count for each account. |
| See what happened to one person | Look at their row: **Status** (G), **Sent At** (H), **Sent By** (I). |
| Send more or fewer per day | Change **Daily limit** in the Senders tab, or `TOTAL_DAILY_LIMIT` in Settings. It takes effect at the next run (within 15 minutes). |
| Change the sending hours | `ACTIVE_WINDOW_START_HOUR` / `ACTIVE_WINDOW_END_HOUR`, or set `ACTIVE_WINDOW_ENABLED` to `FALSE` for day and night. |
| Change the message | Edit `SUBJECT_TEMPLATE` / `BODY_TEMPLATE`, run **2. Preview**, and ideally send a practice run (step A6). |
| Switch one account off | Senders tab: set **Active** to `NO`. Or, signed in as that account: **6. STOP automatic sending from MY account**. |
| **Emergency stop, all accounts** | Settings: set `TEST_MODE` to `TRUE`. From the next run, nothing is sent. Set it back to `FALSE` to continue. |
| Someone replied "unsubscribe" | Type `UNSUBSCRIBED` in their **Status** cell. If their address isn't in the list, add a row with it and that status. They will never be emailed again, even if their address appears in other rows. |
| An email bounced ("Mail Delivery Subsystem") | Type `BOUNCED` in that person's Status cell. |
| An account is shown as PAUSED | Read the reason in **4. Show status**, fix it, then click **7. Resume paused senders**. |
| Re-send to one person | Clear their Status, Sent At and Sent By cells. |
| Add more people | Add rows at the bottom of the list. Leave G, H and I empty. |
| Sort the list | Always sort the **whole sheet** (select all), never a single column, so each status stays on its own row. |

**What the Status column means:**

| Status | Meaning |
| :--- | :--- |
| *(empty)* | waiting to be sent |
| `SENT` | sent; time in Sent At, account in Sent By |
| `DUPLICATE` | this address was already emailed from another row, so it is skipped |
| `INVALID_EMAIL` | no usable email address in that row |
| `ERROR: …` | Google refused this one address. Clear the cell to try again. |
| anything you type (`UNSUBSCRIBED`, `BOUNCED`, `SKIP`…) | skipped, and so is every other row with the same address |

---

## How the rate limiter works

Every 15 minutes each active account wakes up and goes through these checks, in order. Any check can say "stop":

1. **One at a time.** A lock makes sure two accounts never work on the list at the same moment, so nobody gets two emails.
2. **Is this account allowed?** It must be in the Senders tab with Active = YES, and not paused.
3. **Sending hours.** Outside `ACTIVE_WINDOW_START_HOUR`–`ACTIVE_WINDOW_END_HOUR`, nothing is sent.
4. **Today's limits, counted from the sheet itself.** Emails sent today are counted from the `SENT` rows with today's date:
   - **this account** may send at most its *Daily limit*;
   - **during warm-up**, at most that day's warm-up amount (20, 30, 40, 50, 70, 90, 120, 150, 200, 250 …);
   - **all accounts together** may send at most `TOTAL_DAILY_LIMIT`.
5. **Even pacing.** The emails still allowed today are divided over the runs left today. For example, 250 a day over 12 hours means about **6 emails per run**, not 250 in one burst. Never more than `MAX_PER_RUN`.
6. **Random pause** of `MIN_DELAY_SECONDS`–`MAX_DELAY_SECONDS` (5–15 s) between two emails.
7. **Google's own quota.** Before every email it asks Google how many emails are left today for this account, and stops `MIN_QUOTA_BUFFER` (100) before the end, so the account still works for normal mail.
8. **Safe record.** Right after each email, `SENT`, the time and the account are saved in the sheet, before the next email. If anything crashes, nobody is emailed twice.
9. **Automatic pause** if something goes wrong:
   - **3 failures in a row** pause that account until you click **Resume**.
   - **Google refusing to send** (limit reached) pauses that account until the next day.
   - **The sheet can't be saved** pauses all accounts.

   Failed rows go back into the queue, and Google emails the account owner about the problem.

---

## How to stay out of spam

Spam filters mostly look at three things: **who sends**, **what is sent**, and **how people react**. In order of importance:

1. ✅ **SPF, DKIM and DMARC pass** (step A6, *Show original*). Without this, nothing else helps.
2. ✅ **Warm-up stays ON** (`WARMUP` = TRUE). New senders that suddenly send hundreds of emails look like spammers.
3. ✅ **Fewer emails per account.** Use more accounts with smaller limits: 4 × 250 is better than 1 × 1,000.
4. ✅ **Even pacing and sending hours stay ON.** Emails arrive during the day, when people read them.
5. ✅ **A real, personal, plain-text email:**
   - their name;
   - who you are, in the first two lines;
   - 5–10 short lines;
   - a real person's name and role in the signature;
   - the unsubscribe line.
6. ❌ **Avoid:**
   - attachments;
   - more than 1–2 links;
   - shortened links (`bit.ly`, `tinyurl`);
   - ALL-CAPS subjects;
   - "FREE", "URGENT", "!!!";
   - images only.
7. ✅ **Reply-To set to a real, monitored inbox.** Answer replies and handle unsubscribes quickly. Few complaints keep the accounts healthy. Gmail starts filtering senders whose spam-report rate goes above about 0.3%.
8. ✅ **Watch the bounces.** Mark them `BOUNCED`. If many bounce, stop and clean the list.
9. ✅ **Practice run after every message change** (step A6).

Nobody can *guarantee* the Primary tab, but following this list makes it very likely.

---

## All settings explained

Settings tab, column B. Changes apply at the next run.

| Setting | Default | Meaning |
| :--- | :--- | :--- |
| `TEST_MODE` | `TRUE` | `TRUE` = practice: send only to `TEST_EMAILS` when you click *Run one batch now*; automatic runs send nothing. `FALSE` = real sending. |
| `TEST_EMAILS` | *(empty)* | your own address(es), comma-separated |
| `SENDER_NAME` | `GITAM IIC Team` | name shown as the sender |
| `REPLY_TO` | *(empty)* | one inbox for all replies (recommended) |
| `SUBJECT_TEMPLATE` | `Invitation for {{Name}}` | subject line |
| `BODY_TEMPLATE` | example text | email text (Ctrl+Enter for new lines) |
| `NAME_FALLBACK` | `Sir/Madam` | used when a name is missing |
| `SHEET_TAB_NAME` | `Sheet1` | tab with the list |
| `HEADER_ROW` | `1` | row with the column titles |
| `NAME_COLUMN` / `EMAIL_COLUMN` | `D` / `E` | where names and emails are |
| `STATUS_COLUMN` / `SENT_AT_COLUMN` / `SENT_BY_COLUMN` | `G` / `H` / `I` | **empty** columns the script writes to |
| `TOTAL_DAILY_LIMIT` | `1000` | all accounts together, per day |
| `DEFAULT_SENDER_DAILY_LIMIT` | `200` | for senders with an empty *Daily limit* |
| `WARMUP` | `TRUE` | new senders start at 20/day and grow |
| `EVEN_PACING` | `TRUE` | spread each day's emails evenly |
| `MAX_PER_RUN` | `15` | most emails per account per run |
| `TRIGGER_INTERVAL_MINUTES` | `15` | how often each account runs (1, 5, 10, 15, 30) |
| `MIN_DELAY_SECONDS` / `MAX_DELAY_SECONDS` | `5` / `15` | random pause between emails |
| `ACTIVE_WINDOW_ENABLED` | `TRUE` | only send during the hours below |
| `ACTIVE_WINDOW_START_HOUR` / `_END_HOUR` | `9` / `21` | sending hours |
| `TIMEZONE` | `Asia/Kolkata` | for hours and "today" |
| `MIN_QUOTA_BUFFER` | `100` | emails kept free in each account's Google quota (Gmail accounts: 15) |
| `MAX_CONSECUTIVE_ERRORS` | `3` | failures in a row before an account pauses |
| `FIX_NAME_CASE` | `TRUE` | `DR. RAVI KUMAR` becomes `Dr. Ravi Kumar` |
| `REPAIR_EMAILS` | `TRUE` | fixes `name@gmail. com`, `@gamil.com` and similar |

If a setting is typed wrong (for example `TEST_MOD`, `maybe` instead of TRUE/FALSE, or `ten` instead of 10), the script stops with a message naming the exact row. Nothing is sent until you fix it.
If a row is deleted by accident, **1. Set up Settings & Senders tabs** adds it back without touching your other values.

---

## Problems and fixes

| What you see | What to do |
| :--- | :--- |
| No **GITAM Mailer** menu | Reload the Sheet (F5) and wait 10 seconds. Check that the code was saved in Extensions → Apps Script. |
| "Authorization required" | Normal the first time for each account. Follow step A3. |
| "This app is blocked" / "access blocked by admin" | GITAM's Google admin blocks Apps Script for this account. Ask IT to allow it. |
| "Google hasn't verified this app" | Click **Advanced → Go to GITAM Mailer (unsafe)** (step A3). |
| "No tab named Sheet1" | Set `SHEET_TAB_NAME` to the name of your list's tab. |
| "points at column G, which is titled …" | G/H/I aren't empty in your sheet. Pick empty columns in the `*_COLUMN` settings. |
| "Unknown placeholder {{…}}" | A typo in `{{ }}`. The message lists the allowed ones. |
| "Settings tab row N: …" | Fix that cell as the message says. |
| "… is not in the Senders tab" | Add that account to the Senders tab (Part B). |
| "Daily limit reached" | Normal. It continues tomorrow. |
| "PAUSED …" | See **4. Show status** for the reason, fix it, then **7. Resume paused senders**. |
| "Sheet write failed … row N WAS sent" | Type `SENT` in row N's Status cell, then **7. Resume paused senders**. |
| Quota is much lower than 1,500 | The Google admin set a lower limit. Lower the Daily limit for that account. |
| Practice email went to Spam | Don't go live yet. Check SPF/DKIM/DMARC (step A6) and the spam list above, then test again. |
| Nothing is sent | Check, in order: `TEST_MODE` is FALSE; the time is inside sending hours; the account has Active = YES; it isn't paused; today's limit isn't reached; *5. START* was clicked **in that account**. **4. Show status** shows most of this. In Apps Script, **Executions** (left bar) shows every run and its messages. |

---

## Questions people ask

**Do we need a Gmail API key or a Google Cloud project?**
No. Apps Script uses each account's own permission (the *Allow* click). Nothing to create, nothing to leak.

**Does my computer need to stay on?**
No. After *5. START*, Google runs it.

**Can several people use the Sheet at the same time?**
Yes. Just don't edit columns G, H and I by hand while it's running, except to type `UNSUBSCRIBED`/`BOUNCED` or to clear a row for re-sending.

**Can I use a personal Gmail account as a sender?**
Yes. Add it to the Senders tab. It is automatically capped at 80 a day.

**How do I know it is working while I sleep?**
Each account's row in the Senders tab shows "*N sent today … (updated time)*". In Apps Script, **Executions** lists every run.

**Where do replies go?**
To `REPLY_TO` if set; otherwise to the account that sent that email.

---

## For developers

**Files**

| File | What it is |
| :--- | :--- |
| `Code.gs` | the whole mailer (paste into Apps Script) |
| `appsscript.json` | Apps Script manifest (V8, permissions). You don't need to paste it; Apps Script detects permissions by itself. |
| `REQUIREMENTS_AND_SETUP.md` | one-page checklist |
| `setup-windows.ps1` | optional: `-CopyCode` copies Code.gs; without options it installs the test tools and runs the tests |
| `verify_script.test.js` | unit tests (mocked Google services) |
| `tests/`, `simulator/`, `playwright.config.js` | browser tests against a local simulator |

**Run the tests (Windows, Node.js 20+)**
```powershell
powershell -ExecutionPolicy Bypass -File .\setup-windows.ps1   # installs and runs everything
npm run test:unit    # 33 unit tests
npm run test:e2e     # 6 Playwright browser tests
npm run simulator    # local simulator at http://127.0.0.1:4173
```
The tests use mocked Google services. Before release, the code was also run against the real 48,689-row IIC list in a 12-day simulation with 4 accounts: warm-up 80 → 1,000 a day, then exactly 1,000/day (250 each). Sends happened only 9:00–21:00, 0 errors, nobody emailed twice. The real proof is still the practice run in step A6.

**Using `clasp` instead of copy-paste (optional)**
1. Turn on **Google Apps Script API** at https://script.google.com/home/usersettings. This is the only "API" setting, and only clasp needs it.
2. `npm install -g @google/clasp`, then `clasp login`. Sign in as the Sheet owner.
3. Find the Script ID in Apps Script under **Project Settings → IDs**.
4. `clasp clone <Script ID>` in an empty folder, copy `Code.gs` and `appsscript.json` into it (delete the downloaded `Code.js`), then `clasp push`.

**Never commit:** the recipient list (`*.xlsx`, `*.csv`), `.clasp.json`, or any real addresses. `.gitignore` already blocks the common ones.
