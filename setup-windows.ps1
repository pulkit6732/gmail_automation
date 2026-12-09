<#
.SYNOPSIS
  Optional Windows helper for the GITAM 24/7 mailer.
.DESCRIPTION
  You do NOT need this to send emails. Sending runs inside Google Sheets.
  This script can:
    -CopyCode      copy Code.gs to the clipboard, ready to paste into Apps Script
    (default)      install the test tools and run the automatic tests
    -InstallClasp  also install Google's clasp command-line tool
#>

param(
  [switch]$CopyCode,
  [switch]$InstallClasp,
  [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if ($CopyCode) {
  Get-Content -Raw -Encoding UTF8 ".\Code.gs" | Set-Clipboard
  Write-Host "Code.gs is now on your clipboard. In Apps Script: select all (Ctrl+A), paste (Ctrl+V), save (Ctrl+S)." -ForegroundColor Green
  exit 0
}

Write-Host "=== GITAM 24/7 Mailer - test setup ===" -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js is not installed. Install Node.js LTS (v20 or newer) from https://nodejs.org/ and run this again."
}
Write-Host "Node.js: $(node --version)"

$hasChrome = (Test-Path "C:\Program Files\Google\Chrome\Application\chrome.exe") -or (Test-Path "${env:LOCALAPPDATA}\Google\Chrome\Application\chrome.exe")
if (-not $hasChrome) {
  Write-Warning "Google Chrome not found. Browser tests will be skipped (install Chrome to run them)."
}

Write-Host "`nInstalling test tools (npm install)..." -ForegroundColor Yellow
npm install
if ($LASTEXITCODE -ne 0) { throw "npm install failed." }

if ($InstallClasp) {
  Write-Host "`nInstalling @google/clasp..." -ForegroundColor Yellow
  npm install -g @google/clasp
  if ($LASTEXITCODE -ne 0) { throw "clasp installation failed." }
  Write-Host "Done. Turn on 'Google Apps Script API' at https://script.google.com/home/usersettings, then run: clasp login"
}

if (-not $SkipTests) {
  Write-Host "`nRunning unit tests..." -ForegroundColor Yellow
  npm run test:unit
  if ($LASTEXITCODE -ne 0) { throw "Unit tests failed." }
  if ($hasChrome) {
    Write-Host "`nRunning browser tests..." -ForegroundColor Yellow
    npm run test:e2e
    if ($LASTEXITCODE -ne 0) { throw "Browser tests failed." }
  }
}

Write-Host "`n=== All good ===" -ForegroundColor Green
Write-Host "To install the mailer, follow README.md, Part A. Tip: '.\setup-windows.ps1 -CopyCode' copies Code.gs for pasting."
