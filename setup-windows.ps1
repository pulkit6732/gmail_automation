<#
.SYNOPSIS
  Universal Windows PC bootstrap script for the GITAM 24/7 Email Automation project.
.DESCRIPTION
  Verifies prerequisites (Node.js, npm, Chrome/Edge), installs dev/test dependencies,
  creates config.json from config.template.json if missing, optionally installs @google/clasp
  for automated Apps Script deployment, and runs unit + Playwright verification tests.
#>

param(
  [ValidateSet('gitam', 'gmail')]
  [string]$AccountMode = 'gitam',
  [switch]$InstallClasp,
  [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

Write-Host "=== GITAM 24/7 Email Automation — Windows Setup ===" -ForegroundColor Cyan

# 1. Verify Node.js & npm
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js is not installed. Install Node.js LTS (v20+) from https://nodejs.org/ and re-run."
}
Write-Host "Node.js: $(node --version)"
Write-Host "npm:     $(npm --version)"

# 2. Verify Chrome or Edge for Playwright
$hasChrome = Test-Path "C:\Program Files\Google\Chrome\Application\chrome.exe"
$hasEdge = Test-Path "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if (-not ($hasChrome -or $hasEdge)) {
  Write-Warning "Neither Chrome nor Edge found at default paths. Run 'npx playwright install chromium' if Playwright tests fail."
} else {
  Write-Host "Browser detected (Chrome=$hasChrome, Edge=$hasEdge)"
}

# 3. Install npm dependencies (@playwright/test)
Write-Host "`nInstalling npm packages..." -ForegroundColor Yellow
npm install
if ($LASTEXITCODE -ne 0) { throw "npm install failed." }

# 4. Optional clasp CLI install for automated Google Apps Script push/deploy
if ($InstallClasp) {
  Write-Host "`nInstalling @google/clasp globally..." -ForegroundColor Yellow
  npm install -g @google/clasp
  if ($LASTEXITCODE -ne 0) { throw "clasp installation failed." }
  Write-Host "clasp installed. Run 'clasp login' with your @gitam.edu account to link Apps Script."
}

# 5. Create config.json from chosen account template if not present
$templateFile = if ($AccountMode -eq 'gmail') { ".\config.gmail.template.json" } else { ".\config.gitam.template.json" }
if (-not (Test-Path ".\config.json")) {
  Copy-Item $templateFile ".\config.json"
  Write-Host "`nCreated config.json from $templateFile. Update config.json then run: node apply-config.js" -ForegroundColor Green
} else {
  Write-Host "`nFound existing config.json."
}

# 6. Run automated verification tests
if (-not $SkipTests) {
  Write-Host "`nRunning Node unit tests..." -ForegroundColor Yellow
  npm run test:unit
  if ($LASTEXITCODE -ne 0) { throw "Unit tests failed." }

  Write-Host "`nRunning Playwright E2E browser tests..." -ForegroundColor Yellow
  npm run test:e2e
  if ($LASTEXITCODE -ne 0) { throw "Playwright E2E tests failed." }
}

Write-Host "`n=== Setup Complete ===" -ForegroundColor Green
Write-Host "Next:"
Write-Host "  1. Fill in config.json with your @gitam.edu details and Sheet URL."
Write-Host "  2. Run: node apply-config.js"
Write-Host "  3. Deploy Code.gs to Google Sheets (manual paste or 'clasp push')."
