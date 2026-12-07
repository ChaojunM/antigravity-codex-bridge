$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$TargetDir = Join-Path $HOME '.gemini\config\plugins\codex-bridge'
$DataDir = Join-Path $HOME '.gemini\antigravity\plugin_data\codex-bridge'

Write-Host '=== Antigravity Codex Bridge Uninstaller ===' -ForegroundColor Cyan

if (Test-Path $TargetDir) {
  Remove-Item -Path $TargetDir -Recurse -Force
  Write-Host "[OK] Removed plugin directory: $TargetDir" -ForegroundColor Green
} else {
  Write-Host "[INFO] Plugin directory not found: $TargetDir" -ForegroundColor Yellow
}

if (Test-Path $DataDir) {
  $ans = Read-Host "Also remove saved per-conversation preferences in $DataDir ? [y/N]"
  if ($ans -match '^[Yy]') {
    Remove-Item -Path $DataDir -Recurse -Force
    Write-Host "[OK] Removed plugin data: $DataDir" -ForegroundColor Green
  }
}

Write-Host '[DONE] Codex Bridge uninstalled.' -ForegroundColor Green
