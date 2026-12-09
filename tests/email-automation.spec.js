const { test, expect } = require('@playwright/test');

test.describe('GITAM Email Automation — Playwright E2E Verification', () => {
  test.beforeEach(async ({ page, request }) => {
    await request.post('/api/reset', { data: {} });
    await page.goto('/');
    await expect(page.locator('h1')).toContainText('GITAM 24/7 Email Automation Simulator');
  });

  test('Phase 1: TEST_MODE sends only to test emails, personalised from real rows, never writes to the sheet, and blocks installTrigger', async ({ page }) => {
    await expect(page.locator('#stat-mode')).toHaveText('TEST_MODE (Phase 1)');

    // Try installing 24/7 trigger while TEST_MODE is true -> must be blocked
    await page.click('#btn-install-trigger');
    await expect(page.locator('#banner')).toHaveClass(/error/);
    await expect(page.locator('#banner')).toContainText('Refusing to install the 24/7 trigger while TEST_MODE is true');
    await expect(page.locator('#stat-triggers')).toHaveText('0');

    // Run Phase 1 batch
    await page.click('#btn-run-batch');
    await expect(page.locator('#banner')).toHaveClass(/info/);
    await expect(page.locator('#banner')).toContainText('"sentCount":2');

    // Quota decreased by 2 (1500 -> 1498)
    await expect(page.locator('#stat-quota')).toHaveText('1498');

    // Outbound emails sent ONLY to TEST_EMAILS, personalised with the first real pending rows
    await expect(page.locator('#inbox-count')).toHaveText('2');
    const inboxRows = page.locator('#inbox-body tr');
    await expect(inboxRows.nth(0)).toContainText('tester1@gitam.edu');
    await expect(inboxRows.nth(0)).toContainText('Important Update for Aarav Sharma');
    await expect(inboxRows.nth(0)).toContainText('Dear Aarav Sharma,');
    await expect(inboxRows.nth(1)).toContainText('tester2@gmail.com');
    await expect(inboxRows.nth(1)).toContainText('Important Update for Priya Nair');

    // Student rows in Sheet (rows 2..5) remain completely untouched (Status empty)
    await expect(page.locator('#sheet-body tr[data-row-index="2"] td').nth(3)).toHaveText('');
    await expect(page.locator('#sheet-body tr[data-row-index="3"] td').nth(3)).toHaveText('');
    await expect(page.locator('#sheet-body tr[data-row-index="4"] td').nth(3)).toHaveText('');

    // No rows were appended to the recipient sheet
    await expect(page.locator('#sheet-body tr[data-row-index="6"]')).toHaveCount(0);

    // Verify delay telemetry shows 1 sleep in [3000, 6000] ms
    const logsText = await page.locator('#logs-pre').textContent();
    const match = logsText.match(/Sleep delays recorded \(ms\): \[(\d+)\]/);
    expect(match).not.toBeNull();
    const delayMs = Number(match[1]);
    expect(delayMs).toBeGreaterThanOrEqual(3000);
    expect(delayMs).toBeLessThanOrEqual(6000);
  });

  test('Phase 2: LIVE_MODE enforces MAX_PER_RUN=10, skips sent/invalid rows, falls back blank name to Student, and installs deduplicated 15m trigger', async ({ page, request }) => {
    const rows = [
      ['Name', 'Email', 'Status', 'Sent At'],
      ['Already Sent', 'done@gitam.edu', 'SENT', '2026-12-07T09:00:00.000Z'],
      ['Bad Email', 'not-valid-email', '', ''],
      ['', 'blankname@gitam.edu', '', ''],
    ];
    for (let i = 1; i <= 11; i++) {
      rows.push([`Student ${i}`, `student${i}@gitam.edu`, '', '']);
    }

    await request.post('/api/reset', {
      data: {
        rows,
        configOverrides: {
          TEST_MODE: false,
          SUBJECT_TEMPLATE: 'Notice for {{Name}}',
          BODY_TEMPLATE: 'Hello {{Name}}, your seat for {{Name}} is confirmed.',
        },
      },
    });
    await page.reload();

    await expect(page.locator('#stat-mode')).toHaveText('LIVE_MODE (Phase 2)');

    // Run batch -> should process blankname + Student 1..9 (10 total) and leave Student 10 & 11 pending
    await page.click('#btn-run-batch');
    await expect(page.locator('#banner')).toContainText('"sentCount":10');
    await expect(page.locator('#banner')).toContainText('"skippedCount":1');
    await expect(page.locator('#banner')).toContainText('"markedCount":1');
    await expect(page.locator('#stat-quota')).toHaveText('1490');
    await expect(page.locator('#inbox-count')).toHaveText('10');

    // Blank name fell back to "Student" in both Subject and Body
    const firstMail = page.locator('#inbox-body tr').nth(0);
    await expect(firstMail).toContainText('blankname@gitam.edu');
    await expect(firstMail).toContainText('Notice for Student');
    await expect(firstMail).toContainText('Hello Student, your seat for Student is confirmed.');

    // Student 9 (row 13) sent, Student 10 (row 14) still pending
    await expect(page.locator('#sheet-body tr[data-row-index="13"] td').nth(3)).toHaveText('SENT');
    await expect(page.locator('#sheet-body tr[data-row-index="14"] td').nth(3)).toHaveText('');

    // Invalid email row is marked so it is visible in the sheet
    await expect(page.locator('#sheet-body tr[data-row-index="3"] td').nth(3)).toHaveText('INVALID_EMAIL');

    // One flush per sent email, +1 for the new Sent By column title, +1 for the invalid mark; 9 random delays (3000..6000 ms)
    await expect(page.locator('#stat-flushes')).toHaveText('12 / 9');
    const logsText = await page.locator('#logs-pre').textContent();
    const match = logsText.match(/Sleep delays recorded \(ms\): \[([^\]]+)\]/);
    expect(match).not.toBeNull();
    const delays = match[1].split(',').map((s) => Number(s.trim()));
    expect(delays).toHaveLength(9);
    for (const d of delays) {
      expect(d).toBeGreaterThanOrEqual(3000);
      expect(d).toBeLessThanOrEqual(6000);
    }

    // Install trigger twice -> deduplicates so count remains 1
    await page.click('#btn-install-trigger');
    await expect(page.locator('#stat-triggers')).toHaveText('1');
    await page.click('#btn-install-trigger');
    await expect(page.locator('#stat-triggers')).toHaveText('1');

    // Uninstall trigger -> count becomes 0
    await page.click('#btn-uninstall-trigger');
    await expect(page.locator('#stat-triggers')).toHaveText('0');
  });

  test('Quota guard stops automatically when remaining quota drops below MIN_QUOTA_BUFFER=100', async ({ page, request }) => {
    await request.post('/api/reset', {
      data: {
        quota: 101,
        rows: [
          ['Name', 'Email', 'Status', 'Sent At'],
          ['First', 'first@gitam.edu', '', ''],
          ['Second', 'second@gitam.edu', '', ''],
          ['Third', 'third@gitam.edu', '', ''],
        ],
        configOverrides: { TEST_MODE: false },
      },
    });
    await page.reload();

    await page.click('#btn-run-batch');
    await expect(page.locator('#banner')).toContainText('"sentCount":2');
    await expect(page.locator('#stat-quota')).toHaveText('99');
    await expect(page.locator('#sheet-body tr[data-row-index="2"] td').nth(3)).toHaveText('SENT');
    await expect(page.locator('#sheet-body tr[data-row-index="3"] td').nth(3)).toHaveText('SENT');
    await expect(page.locator('#sheet-body tr[data-row-index="4"] td').nth(3)).toHaveText('');
    await expect(page.locator('#logs-pre')).toContainText('below MIN_QUOTA_BUFFER (100)');
  });

  test('Real wall-clock rate-limit timing: 2-email batch takes between 3 and 6+ seconds', async ({ page, request }) => {
    await request.post('/api/reset', {
      data: {
        fastSleep: false,
        rows: [
          ['Name', 'Email', 'Status', 'Sent At'],
          ['User One', 'u1@gitam.edu', '', ''],
          ['User Two', 'u2@gitam.edu', '', ''],
        ],
        configOverrides: { TEST_MODE: false },
      },
    });
    await page.reload();

    const start = Date.now();
    await page.click('#btn-run-batch');
    await expect(page.locator('#inbox-count')).toHaveText('2', { timeout: 15000 });
    const elapsed = Date.now() - start;

    expect(elapsed).toBeGreaterThanOrEqual(2950);
    expect(elapsed).toBeLessThan(8500);
  });

  test('Per-sender daily limit and sending hours protect the account', async ({ page, request }) => {
    await request.post('/api/reset', {
      data: {
        rows: [
          ['Name', 'Email', 'Status', 'Sent At'],
          ['S1', 's1@gitam.edu', '', ''],
          ['S2', 's2@gitam.edu', '', ''],
          ['S3', 's3@gitam.edu', '', ''],
        ],
        configOverrides: {
          TEST_MODE: false,
          DEFAULT_SENDER_DAILY_LIMIT: 2,
          ACTIVE_WINDOW_ENABLED: false,
        },
      },
    });
    await page.reload();

    // First run sends 2 and stops at daily cap
    await page.click('#btn-run-batch');
    await expect(page.locator('#banner')).toContainText('"sentCount":2');
    await expect(page.locator('#sheet-body tr[data-row-index="4"] td').nth(3)).toHaveText('');

    // Second run on same day sends 0 because DEFAULT_SENDER_DAILY_LIMIT=2 is reached (counted from the sheet)
    await page.click('#btn-run-batch');
    await expect(page.locator('#banner')).toContainText('"sentCount":0');
    await expect(page.locator('#banner')).toContainText('DAILY_LIMIT_REACHED');
    await expect(page.locator('#logs-pre')).toContainText('Daily limit reached for events@gitam.edu: 2/2');

    // Enable active time window excluding current IST hour -> SKIPPED_OUTSIDE_WINDOW
    const currentHour = Number(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Kolkata',
        hour: 'numeric',
        hour12: false,
      }).format(new Date())
    ) % 24;
    const blockedStart = (currentHour + 2) % 24;
    const blockedEnd = (blockedStart + 1) % 24;

    await request.post('/api/config', {
      data: {
        configOverrides: {
          ACTIVE_WINDOW_ENABLED: true,
          ACTIVE_WINDOW_START_HOUR: blockedStart,
          ACTIVE_WINDOW_END_HOUR: blockedEnd,
        },
      },
    });
    await page.reload();
    await page.click('#btn-run-batch');
    await expect(page.locator('#banner')).toContainText('SKIPPED_OUTSIDE_WINDOW');
  });

  test('A personal @gmail.com sender automatically uses the smaller quota buffer (15)', async ({ page, request }) => {
    await request.post('/api/reset', {
      data: {
        quota: 16,
        activeEmail: 'events.club@gmail.com',
        rows: [
          ['Name', 'Email', 'Status', 'Sent At'],
          ['G1', 'g1@gitam.edu', '', ''],
          ['G2', 'g2@gitam.edu', '', ''],
          ['G3', 'g3@gitam.edu', '', ''],
        ],
        configOverrides: {
          TEST_MODE: false,
          MAX_PER_RUN: 5,
        },
      },
    });
    await page.reload();

    await page.click('#btn-run-batch');
    // Quota 16 -> sends G1 (15), sends G2 (14), stops before G3 (14 < 15)
    await expect(page.locator('#banner')).toContainText('"sentCount":2');
    await expect(page.locator('#stat-quota')).toHaveText('14');
    await expect(page.locator('#sheet-body tr[data-row-index="4"] td').nth(3)).toHaveText('');
  });
});
