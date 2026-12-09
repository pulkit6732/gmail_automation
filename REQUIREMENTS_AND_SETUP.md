# Checklist: what you need before going live

The full explanation is in [README.md](README.md). Tick these off in order.

## Accounts and permissions
- [ ] A `@gitam.edu` Google Workspace account to send from (a role or department account is best)
- [ ] GITAM IT has confirmed that bulk mail to external addresses from this account is allowed
- [ ] Apps Script works for this account (**Extensions → Apps Script** opens in a Google Sheet)
- [ ] A Chrome profile signed in **only** to the sending account

## Database
- [ ] The `.xlsx` is uploaded to the sending account's Drive and saved as a **Google Sheet** (File → Save as Google Sheets)
- [ ] Columns as expected: D = NAME, E = EMAIL; G and H are empty (or adjust the `*_COLUMN` settings)
- [ ] The database is **not** in the git folder (`*.xlsx`/`*.csv` are git-ignored anyway)

## Windows PC
- [ ] Node.js 20+ installed
- [ ] `setup-windows.ps1` has run without errors
- [ ] *(optional)* clasp installed and `clasp login` done with the sending account

## Values to fill in
In `config.json`:

| Key | Example |
| :--- | :--- |
| `SENDER_EMAIL` | `iic@gitam.edu` |
| `SENDER_NAME` | `GITAM IIC Team` |
| `SHEET_URL_OR_ID` | `https://docs.google.com/spreadsheets/d/…/edit` |
| `TEST_EMAILS` | `["you@gitam.edu", "you@gmail.com"]` |
| `SUBJECT_TEMPLATE` | `Invitation for {{Name}}` |
| `BATCH_SIZE`, `TRIGGER_INTERVAL_MINUTES`, `MAX_DAILY_SENDS`, delays | team's rate-limit decision (README section 5) |

In `message.txt`: the email body, using `{{Name}}` and optionally `{{Institute Name}}`, `{{State}}`, `{{Expert Area}}`. Keep the opt-out line.

## Phase 1 test
- [ ] `npm run build`, then paste `build/Code.gs` into the Sheet's Apps Script
- [ ] **Preview next 5 emails** looks right (names, institute)
- [ ] **Run batch now** delivered the test mail to **Primary**
- [ ] Show original: SPF, DKIM and DMARC all **PASS**

## Go live
- [ ] `TEST_MODE: false` → `npm run build` → paste again
- [ ] **Install 24/7 trigger**
- [ ] Someone checks **Check quota & list status** and the sending inbox (bounces, unsubscribe replies) every day
