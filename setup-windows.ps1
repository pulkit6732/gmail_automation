<#
.SYNOPSIS
  Windows setup for the GITAM 24/7 mailer.
.DESCRIPTION
  Checks Node.js, installs test dependencies, creates config.json and message.txt from the
  templates if they are missing, optionally installs @google/clasp, and runs the tests.
  Sending itself runs in Google's cloud; this PC is only used to build and deploy.
#>

param(
  [ValidateSet('gitam', 'gmail')]
  [string]$AccountMode = 'gitam',
  [switch]$InstallClasp,
  [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

Write-Host "=== GITAM 24/7 Mailer - Windows setup ===" -ForegroundColor Cyan

# 1. Node.js
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js is not installed. Install Node.js LTS (v20 or newer) from https://nodejs.org/ and run this again."
}
Write-Host "Node.js: $(node --version)"
Write-Host "npm:     $(npm --version)"

# 2. Browser for the Playwright tests (optional)
$hasChrome = (Test-Path "C:\Program Files\Google\Chrome\Application\chrome.exe") -or (Test-Path "${env:LOCALAPPDATA}\Google\Chrome\Application\chrome.exe")
if (-not $hasChrome) {
  Write-Warning "Google Chrome not found. Browser tests will fail until Chrome is installed (or run: npx playwright install chromium)."
}

# 3. npm packages
Write-Host "`nInstalling npm packages..." -ForegroundColor Yellow
npm install
if ($LASTEXITCODE -ne 0) { throw "npm install failed." }

# 4. Optional clasp CLI
if ($InstallClasp) {
  Write-Host "`nInstalling @google/clasp globally..." -ForegroundColor Yellow
  npm install -g @google/clasp
  if ($LASTEXITCODE -ne 0) { throw "clasp installation failed." }
  Write-Host "clasp installed. Run 'clasp login' and sign in with the SENDING @gitam.edu account."
}

# 5. Local, git-ignored settings
$templateFile = if ($AccountMode -eq 'gmail') { ".\config.gmail.template.json" } else { ".\config.gitam.template.json" }
if (-not (Test-Path ".\config.json")) {
  Copy-Item $templateFile ".\config.json"
  Write-Host "`nCreated config.json from $templateFile" -ForegroundColor Green
} else {
  Write-Host "`nKeeping existing config.json"
}
if (-not (Test-Path ".\message.txt")) {
  Copy-Item ".\message.example.txt" ".\message.txt"
  Write-Host "Created message.txt from message.example.txt" -ForegroundColor Green
}

# 6. Tests
if (-not $SkipTests) {
  Write-Host "`nRunning unit tests..." -ForegroundColor Yellow
  npm run test:unit
  if ($LASTEXITCODE -ne 0) { throw "Unit tests failed." }
  if ($hasChrome) {
    Write-Host "`nRunning browser tests..." -ForegroundColor Yellow
    npm run test:e2e
    if ($LASTEXITCODE -ne 0) { throw "Playwright tests failed." }
  }
}

Write-Host "`n=== Setup complete ===" -ForegroundColor Green
Write-Host "Next:"
Write-Host "  1. Edit config.json (sender, Sheet URL, test emails, subject) and message.txt (email body)."
Write-Host "  2. Run: npm run build      -> creates build\Code.gs"
Write-Host "  3. Paste build\Code.gs into the Sheet's Extensions > Apps Script (or: clasp push). See README.md."
