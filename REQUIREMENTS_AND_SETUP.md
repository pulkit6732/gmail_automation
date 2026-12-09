# Checklist: tick these off in order

The full explanation of each step is in [README.md](README.md).

## Before you start
- [ ] One or more `@gitam.edu` sending accounts (shared role accounts are best)
- [ ] GITAM IT has confirmed:
  - [ ] Apps Script is allowed
  - [ ] bulk mail to outside addresses is OK
  - [ ] SPF, DKIM and DMARC are set up
- [ ] A separate Chrome profile for each sending account, signed in to only that account
- [ ] The list file (for example `IIC database.xlsx`). **Never upload it to GitHub.**

## Part A – first-time setup (main account)
- [ ] A1 Upload the `.xlsx` to Drive, then **File → Save as Google Sheets**. Columns G, H and I are empty.
- [ ] A2 **Extensions → Apps Script**: paste all of `Code.gs`, save, reload the Sheet
- [ ] A3 **GITAM Mailer → 1. Set up** → Allow → click **1. Set up** again
- [ ] A4 Settings tab: `TEST_EMAILS`, `SENDER_NAME`, `REPLY_TO`, `SUBJECT_TEMPLATE`, `BODY_TEMPLATE` (with the unsubscribe line)
- [ ] A5 **2. Preview next 5 emails** looks right
- [ ] A6 **3. Run one batch now**: the practice email is in **Primary**, and *Show original* says SPF / DKIM / DMARC **PASS**

## Part B – each extra sending account
- [ ] **Share** the Sheet with the account as **Editor**
- [ ] Senders tab: add a row with the email, daily limit (for example 250) and `YES`
- [ ] Signed in as that account: **3. Run one batch now** → Allow → its practice email is in Primary

## Part C – go live
- [ ] Settings: `TEST_MODE` = `FALSE`
- [ ] In **each** sending account: **5. START automatic sending from MY account**
- [ ] Check that `TOTAL_DAILY_LIMIT` (default 1000) is what you want

## Every day (2 minutes)
- [ ] **4. Show status**: no PAUSED accounts
- [ ] Reply-To inbox: mark unsubscribes as `UNSUBSCRIBED` and bounces as `BOUNCED` in the Status column
