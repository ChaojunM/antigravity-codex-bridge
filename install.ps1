$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$TargetDir = Join-Path $HOME '.gemini\config\plugins\codex-bridge'

Write-Host '=== Antigravity Codex Bridge Installer (v1.2.0) ===' -ForegroundColor Cyan

# 1. Check Node.js >= 22
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Host '[ERROR] Node.js not found. Please install Node.js 22+ first: https://nodejs.org/' -ForegroundColor Red
  exit 1
}

$nodeVer = (& node -v).Trim()
$nodeMajor = [int]($nodeVer.TrimStart('v').Split('.')[0])
if ($nodeMajor -lt 22) {
  Write-Host "[ERROR] Node.js 22+ is required (built-in WebSocket). Detected: $nodeVer" -ForegroundColor Red
  Write-Host 'Please upgrade Node.js: https://nodejs.org/' -ForegroundColor Yellow
  exit 1
}
Write-Host "[OK] Detected Node.js $nodeVer" -ForegroundColor Green

# 2. Check OpenAI Codex presence (Desktop App, VS Code extension, or CLI)
$codexFound = $false
if (Get-Command codex -ErrorAction SilentlyContinue) { $codexFound = $true }
if (-not $codexFound -and (Test-Path (Join-Path $HOME '.vscode\extensions'))) {
  $extMatch = Get-ChildItem (Join-Path $HOME '.vscode\extensions') -Directory -Filter 'openai.chatgpt-*' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($extMatch) { $codexFound = $true }
}
if (-not $codexFound) {
  $winApps = Join-Path $env:ProgramFiles 'WindowsApps'
  $appMatch = Get-ChildItem $winApps -Directory -Filter 'OpenAI.Codex_*' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($appMatch) { $codexFound = $true }
}

if ($codexFound) {
  Write-Host '[OK] Detected local OpenAI Codex installation.' -ForegroundColor Green
} else {
  Write-Host '[WARN] OpenAI Codex not detected yet.' -ForegroundColor Yellow
  Write-Host '       Please install and sign in to Codex Desktop, VS Code Codex extension, or npm i -g @openai/codex.' -ForegroundColor Yellow
}

# 3. Validate prebuilt dist files
$requiredFiles = @(
  'plugin.json',
  'mcp_config.json',
  'dist\server.mjs',
  'dist\app.html',
  'skills\codex-bridge\SKILL.md'
)
foreach ($rel in $requiredFiles) {
  $full = Join-Path $ScriptDir $rel
  if (-not (Test-Path $full)) {
    Write-Host "[ERROR] Missing required file: $full" -ForegroundColor Red
    exit 1
  }
}

# 4. Install only clean runtime plugin files
$pluginsRoot = Split-Path -Parent $TargetDir
if (-not (Test-Path $pluginsRoot)) {
  New-Item -ItemType Directory -Path $pluginsRoot -Force | Out-Null
}
if (Test-Path $TargetDir) {
  Write-Host "[INFO] Updating existing installation at $TargetDir ..." -ForegroundColor Cyan
  Remove-Item -Path $TargetDir -Recurse -Force
}

New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
Copy-Item (Join-Path $ScriptDir 'plugin.json') $TargetDir -Force
Copy-Item (Join-Path $ScriptDir 'mcp_config.json') $TargetDir -Force
if (Test-Path (Join-Path $ScriptDir 'README.md')) {
  Copy-Item (Join-Path $ScriptDir 'README.md') $TargetDir -Force
}
Copy-Item (Join-Path $ScriptDir 'assets') $TargetDir -Recurse -Force
Copy-Item (Join-Path $ScriptDir 'dist') $TargetDir -Recurse -Force
Copy-Item (Join-Path $ScriptDir 'skills') $TargetDir -Recurse -Force

Write-Host ''
Write-Host "[DONE] Codex Bridge installed to: $TargetDir" -ForegroundColor Green
Write-Host ''
Write-Host 'Next steps:' -ForegroundColor Cyan
Write-Host '  1. Open Antigravity (auto-discovered, no config editing needed).'
Write-Host "  2. Expand the right side pane -> click '+' -> select 'Codex Bridge'."
Write-Host '  3. Optional live terminal viewer: codex --remote ws://127.0.0.1:4500'
