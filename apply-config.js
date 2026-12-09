#!/usr/bin/env node
/**
 * Builds a ready-to-deploy copy of the script from config.json:
 *
 *   node apply-config.js [config.json] [outDir]
 *
 * Writes build/Code.gs and build/appsscript.json (git-ignored). The tracked Code.gs is never
 * modified, so real addresses, the Sheet ID and the message never end up in git.
 * If BODY_TEMPLATE_FILE is set (e.g. "message.txt"), the email body is read from that file.
 */
const fs = require('node:fs');
const path = require('node:path');

const ALLOWED_TRIGGER_MINUTES = [1, 5, 10, 15, 30];

function applyConfig(configPath, outDir) {
  const resolvedConfig = path.resolve(configPath || path.join(__dirname, 'config.json'));
  if (!fs.existsSync(resolvedConfig)) {
    throw new Error(
      `Config file not found at ${resolvedConfig}. Copy config.gitam.template.json to config.json and fill it in first.`
    );
  }

  const cfg = JSON.parse(fs.readFileSync(resolvedConfig, 'utf8'));
  if (cfg.BODY_TEMPLATE_FILE) {
    const bodyPath = path.resolve(path.dirname(resolvedConfig), cfg.BODY_TEMPLATE_FILE);
    cfg.BODY_TEMPLATE = fs.readFileSync(bodyPath, 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n').replace(/\s+$/, '');
  }
  validateConfigObject(cfg);

  const source = fs.readFileSync(path.join(__dirname, 'Code.gs'), 'utf8');
  const pattern = /const CONFIG = \{[\s\S]*?\n\};/;
  if (!pattern.test(source)) {
    throw new Error('Could not locate the `const CONFIG = { ... };` block in Code.gs.');
  }
  const configBlock = buildConfigLiteral(cfg);
  const built = source.replace(pattern, () => configBlock); // function form: "$1" in a message stays literal

  const targetDir = path.resolve(outDir || path.join(__dirname, 'build'));
  fs.mkdirSync(targetDir, { recursive: true });
  const codeGsPath = path.join(targetDir, 'Code.gs');
  fs.writeFileSync(codeGsPath, built, 'utf8');

  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'appsscript.json'), 'utf8'));
  manifest.timeZone = cfg.TIMEZONE || 'Asia/Kolkata';
  const manifestPath = path.join(targetDir, 'appsscript.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  return { codeGsPath, manifestPath, appliedFrom: resolvedConfig };
}

function isPlaceholderEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  return /^(your[-_.]|example)/.test(e) || /@example\.(com|org|net)$/.test(e);
}

function validateConfigObject(cfg) {
  const required = ['SENDER_EMAIL', 'SENDER_NAME', 'SHEET_TAB_NAME', 'TEST_EMAILS', 'SUBJECT_TEMPLATE', 'BODY_TEMPLATE'];
  for (const key of required) {
    if (cfg[key] === undefined || cfg[key] === null || cfg[key] === '') {
      throw new Error(`Missing required config key: ${key}`);
    }
  }
  if (!Array.isArray(cfg.TEST_EMAILS) || cfg.TEST_EMAILS.length === 0) {
    throw new Error('TEST_EMAILS must be a non-empty array of email addresses.');
  }
  const placeholders = cfg.TEST_EMAILS.filter(isPlaceholderEmail);
  if (cfg.TEST_MODE !== false && placeholders.length) {
    throw new Error(`Replace the placeholder test address(es) ${placeholders.join(', ')} with your own addresses.`);
  }
  for (const key of ['NAME_COLUMN', 'EMAIL_COLUMN', 'STATUS_COLUMN', 'SENT_AT_COLUMN']) {
    if (cfg[key] !== undefined && !/^[A-Za-z]{1,3}$/.test(String(cfg[key]))) {
      throw new Error(`${key} must be a column letter such as "E".`);
    }
  }
  const interval = Number(cfg.TRIGGER_INTERVAL_MINUTES ?? 15);
  if (!ALLOWED_TRIGGER_MINUTES.includes(interval)) {
    throw new Error(`TRIGGER_INTERVAL_MINUTES (${interval}) must be one of ${ALLOWED_TRIGGER_MINUTES.join(', ')}`);
  }
  const minDelay = Number(cfg.MIN_DELAY_MS ?? 3000);
  const maxDelay = Number(cfg.MAX_DELAY_MS ?? 6000);
  if (minDelay < 0 || maxDelay < minDelay) {
    throw new Error('MAX_DELAY_MS must be >= MIN_DELAY_MS >= 0.');
  }
  const isGmail = cfg.ACCOUNT_MODE === 'gmail.com' || /@gmail\.com$/i.test(String(cfg.SENDER_EMAIL || '').trim());
  if (isGmail && Number(cfg.MIN_QUOTA_BUFFER ?? 100) >= 100) {
    throw new Error('Personal @gmail.com accounts only allow 100 emails/day. Lower MIN_QUOTA_BUFFER (recommended: 15).');
  }
}

function buildConfigLiteral(cfg) {
  const j = (v) => JSON.stringify(v);
  const n = (v, d) => Number(v ?? d);
  const bodyLines = String(cfg.BODY_TEMPLATE || '')
    .split('\n')
    .map((line) => `    ${j(line)},`)
    .join('\n');
  const mode = cfg.ACCOUNT_MODE || (/@gmail\.com$/i.test(String(cfg.SENDER_EMAIL || '')) ? 'gmail.com' : 'gitam.edu');

  return [
    'const CONFIG = {',
    `  TEST_MODE: ${cfg.TEST_MODE !== false},`,
    `  ACCOUNT_MODE: ${j(mode)},`,
    `  SENDER_EMAIL: ${j(cfg.SENDER_EMAIL)},`,
    `  SENDER_NAME: ${j(cfg.SENDER_NAME)},`,
    `  REPLY_TO: ${j(cfg.REPLY_TO || '')},`,
    `  SHEET_URL_OR_ID: ${j(cfg.SHEET_URL_OR_ID || '')},`,
    `  SHEET_TAB_NAME: ${j(cfg.SHEET_TAB_NAME || 'Sheet1')},`,
    `  HEADER_ROW: ${n(cfg.HEADER_ROW, 1)},`,
    `  NAME_COLUMN: ${j(String(cfg.NAME_COLUMN || 'D').toUpperCase())},`,
    `  EMAIL_COLUMN: ${j(String(cfg.EMAIL_COLUMN || 'E').toUpperCase())},`,
    `  STATUS_COLUMN: ${j(String(cfg.STATUS_COLUMN || 'G').toUpperCase())},`,
    `  SENT_AT_COLUMN: ${j(String(cfg.SENT_AT_COLUMN || 'H').toUpperCase())},`,
    `  NAME_FALLBACK: ${j(cfg.NAME_FALLBACK || 'Sir/Madam')},`,
    `  FIX_NAME_CASE: ${cfg.FIX_NAME_CASE !== false},`,
    `  REPAIR_EMAILS: ${cfg.REPAIR_EMAILS !== false},`,
    `  TEST_EMAILS: ${j(cfg.TEST_EMAILS)},`,
    `  SUBJECT_TEMPLATE: ${j(cfg.SUBJECT_TEMPLATE)},`,
    '  BODY_TEMPLATE: [',
    bodyLines,
    "  ].join('\\n'),",
    `  BATCH_SIZE: ${n(cfg.BATCH_SIZE, 10)},`,
    `  MIN_QUOTA_BUFFER: ${n(cfg.MIN_QUOTA_BUFFER, 100)},`,
    `  MAX_DAILY_SENDS: ${n(cfg.MAX_DAILY_SENDS, 0)},`,
    `  MIN_DELAY_MS: ${n(cfg.MIN_DELAY_MS, 3000)},`,
    `  MAX_DELAY_MS: ${n(cfg.MAX_DELAY_MS, 6000)},`,
    `  MAX_CONSECUTIVE_ERRORS: ${n(cfg.MAX_CONSECUTIVE_ERRORS, 3)},`,
    `  LOCK_TIMEOUT_MS: ${n(cfg.LOCK_TIMEOUT_MS, 10000)},`,
    `  MAX_EXECUTION_MS: ${n(cfg.MAX_EXECUTION_MS, 270000)},`,
    `  TRIGGER_INTERVAL_MINUTES: ${n(cfg.TRIGGER_INTERVAL_MINUTES, 15)},`,
    `  ACTIVE_WINDOW_ENABLED: ${Boolean(cfg.ACTIVE_WINDOW_ENABLED)},`,
    `  ACTIVE_WINDOW_START_HOUR: ${n(cfg.ACTIVE_WINDOW_START_HOUR, 9)},`,
    `  ACTIVE_WINDOW_END_HOUR: ${n(cfg.ACTIVE_WINDOW_END_HOUR, 19)},`,
    `  TIMEZONE: ${j(cfg.TIMEZONE || 'Asia/Kolkata')},`,
    '};',
  ].join('\n');
}

if (require.main === module) {
  try {
    const res = applyConfig(process.argv[2], process.argv[3]);
    console.log(`Built ${res.codeGsPath} and ${res.manifestPath} from ${res.appliedFrom}`);
    console.log('Paste build/Code.gs into Apps Script (or run: clasp push). Do not commit the build/ folder.');
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { applyConfig, validateConfigObject, buildConfigLiteral };
