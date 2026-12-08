#!/usr/bin/env node
/**
 * Reads config.json (or a custom path passed as argv[2]) and injects its values
 * into Code.gs (CONFIG block) and appsscript.json (timeZone), making deployment
 * from any Windows PC 100% universal and repeatable.
 */
const fs = require('node:fs');
const path = require('node:path');

const ALLOWED_TRIGGER_MINUTES = [1, 5, 10, 15, 30];

function applyConfig(configPath) {
  const resolvedConfig = path.resolve(
    configPath || path.join(__dirname, 'config.json')
  );
  if (!fs.existsSync(resolvedConfig)) {
    throw new Error(
      `Config file not found at ${resolvedConfig}. Copy config.template.json to config.json and fill in your values first.`
    );
  }

  const rawConfig = JSON.parse(fs.readFileSync(resolvedConfig, 'utf8'));
  validateConfigObject(rawConfig);

  const codeGsPath = path.join(__dirname, 'Code.gs');
  let codeGs = fs.readFileSync(codeGsPath, 'utf8');

  const configBlock = buildConfigLiteral(rawConfig);
  const pattern = /const CONFIG = \{[\s\S]*?\n\};/;
  if (!pattern.test(codeGs)) {
    throw new Error('Could not locate `const CONFIG = { ... };` block in Code.gs.');
  }
  codeGs = codeGs.replace(pattern, configBlock);
  fs.writeFileSync(codeGsPath, codeGs, 'utf8');

  const manifestPath = path.join(__dirname, 'appsscript.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.timeZone = rawConfig.TIMEZONE || 'Asia/Kolkata';
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  return { codeGsPath, manifestPath, appliedFrom: resolvedConfig };
}

function validateConfigObject(cfg) {
  const required = [
    'SENDER_EMAIL',
    'SENDER_NAME',
    'SHEET_TAB_NAME',
    'TEST_EMAILS',
    'SUBJECT_TEMPLATE',
    'BODY_TEMPLATE',
  ];
  for (const key of required) {
    if (cfg[key] === undefined || cfg[key] === null) {
      throw new Error(`Missing required config key: ${key}`);
    }
  }
  if (!Array.isArray(cfg.TEST_EMAILS) || cfg.TEST_EMAILS.length === 0) {
    throw new Error('TEST_EMAILS must be a non-empty array of email addresses.');
  }
  const interval = Number(cfg.TRIGGER_INTERVAL_MINUTES ?? 15);
  if (!ALLOWED_TRIGGER_MINUTES.includes(interval)) {
    throw new Error(
      `TRIGGER_INTERVAL_MINUTES (${interval}) must be one of ${ALLOWED_TRIGGER_MINUTES.join(', ')}`
    );
  }
  const minDelay = Number(cfg.MIN_DELAY_MS ?? 3000);
  const maxDelay = Number(cfg.MAX_DELAY_MS ?? 6000);
  if (minDelay < 0 || maxDelay < minDelay) {
    throw new Error('MAX_DELAY_MS must be >= MIN_DELAY_MS >= 0.');
  }
  const isGmail =
    cfg.ACCOUNT_MODE === 'gmail.com' ||
    String(cfg.SENDER_EMAIL || '').trim().toLowerCase().endsWith('@gmail.com');
  if (isGmail && Number(cfg.MIN_QUOTA_BUFFER ?? 100) >= 100) {
    throw new Error(
      'Personal @gmail.com accounts only allow 100 emails/day. Lower MIN_QUOTA_BUFFER (recommended: 15) and MAX_DAILY_SENDS (recommended: 75).'
    );
  }
}

function buildConfigLiteral(cfg) {
  const jsonVal = (v) => JSON.stringify(v);
  const bodyLines = String(cfg.BODY_TEMPLATE || '')
    .split(/\r?\n/)
    .map((line) => `    ${JSON.stringify(line)},`)
    .join('\n');

  const inferredMode =
    cfg.ACCOUNT_MODE ||
    (String(cfg.SENDER_EMAIL || '').toLowerCase().endsWith('@gmail.com')
      ? 'gmail.com'
      : 'gitam.edu');

  return [
    'const CONFIG = {',
    `  TEST_MODE: ${Boolean(cfg.TEST_MODE)},`,
    `  ACCOUNT_MODE: ${jsonVal(inferredMode)},`,
    `  SENDER_EMAIL: ${jsonVal(cfg.SENDER_EMAIL)},`,
    `  SENDER_NAME: ${jsonVal(cfg.SENDER_NAME)},`,
    `  REPLY_TO: ${jsonVal(cfg.REPLY_TO || '')},`,
    `  SHEET_URL_OR_ID: ${jsonVal(cfg.SHEET_URL_OR_ID || '')},`,
    `  SHEET_TAB_NAME: ${jsonVal(cfg.SHEET_TAB_NAME || 'Sheet1')},`,
    `  TEST_EMAILS: ${JSON.stringify(cfg.TEST_EMAILS, null, 4).replace(/\n/g, '\n  ')},`,
    `  TEST_FALLBACK_NAME: ${jsonVal(cfg.TEST_FALLBACK_NAME || 'Test Student')},`,
    `  SUBJECT_TEMPLATE: ${jsonVal(cfg.SUBJECT_TEMPLATE)},`,
    '  BODY_TEMPLATE: [',
    bodyLines,
    '  ].join(\'\\n\'),',
    `  BATCH_SIZE: ${Number(cfg.BATCH_SIZE ?? 10)},`,
    `  MIN_QUOTA_BUFFER: ${Number(cfg.MIN_QUOTA_BUFFER ?? 100)},`,
    `  MAX_DAILY_SENDS: ${Number(cfg.MAX_DAILY_SENDS ?? 0)},`,
    `  MIN_DELAY_MS: ${Number(cfg.MIN_DELAY_MS ?? 3000)},`,
    `  MAX_DELAY_MS: ${Number(cfg.MAX_DELAY_MS ?? 6000)},`,
    `  MAX_CONSECUTIVE_ERRORS: ${Number(cfg.MAX_CONSECUTIVE_ERRORS ?? 3)},`,
    `  LOCK_TIMEOUT_MS: ${Number(cfg.LOCK_TIMEOUT_MS ?? 10000)},`,
    `  MAX_EXECUTION_MS: ${Number(cfg.MAX_EXECUTION_MS ?? 270000)},`,
    `  TRIGGER_INTERVAL_MINUTES: ${Number(cfg.TRIGGER_INTERVAL_MINUTES ?? 15)},`,
    `  ACTIVE_WINDOW_ENABLED: ${Boolean(cfg.ACTIVE_WINDOW_ENABLED)},`,
    `  ACTIVE_WINDOW_START_HOUR: ${Number(cfg.ACTIVE_WINDOW_START_HOUR ?? 8)},`,
    `  ACTIVE_WINDOW_END_HOUR: ${Number(cfg.ACTIVE_WINDOW_END_HOUR ?? 21)},`,
    `  TIMEZONE: ${jsonVal(cfg.TIMEZONE || 'Asia/Kolkata')},`,
    '};',
  ].join('\n');
}

if (require.main === module) {
  try {
    const res = applyConfig(process.argv[2]);
    console.log(`Applied configuration from ${res.appliedFrom} -> ${res.codeGsPath}`);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { applyConfig, validateConfigObject, buildConfigLiteral };
