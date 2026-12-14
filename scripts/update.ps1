# Updates an existing Seshat install: pulls the latest code, refreshes the engine, rebuilds the plugin and copies it
# into your vault. Your notes, settings, API keys, index and study data are not touched.
#   powershell -ExecutionPolicy Bypass -File scripts\update.ps1 -VaultPath "C:\path\to\YourVault"
# The vault path is remembered, so later runs need no arguments.
param([string]$VaultPath)
$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$saved = Join-Path $root ".vault-path"

function Step($label, [scriptblock]$cmd) {
  Write-Host "`n== $label =="
  & $cmd
  if ($LASTEXITCODE -ne 0) { throw "Update stopped: '$label' failed. Fix the error above and run this script again." }
}

if (-not $VaultPath -and (Test-Path $saved)) { $VaultPath = (Get-Content $saved -Raw -Encoding UTF8).Trim() }
if (-not $VaultPath) { throw 'First run: add -VaultPath "C:\path\to\YourVault"' }
if (-not (Test-Path -LiteralPath (Join-Path $VaultPath ".obsidian"))) { throw "Not an Obsidian vault: $VaultPath" }
$python = Join-Path $root "engine\.venv\Scripts\python.exe"
if (-not (Test-Path $python)) { throw "Run scripts\setup_windows.bat first." }

Set-Location $root
cmd /c scripts\stop_engine.bat
if (Test-Path (Join-Path $root ".git")) {
  # pip rewrites these generated files; if an older clone still tracks them, restore them so the pull is not blocked.
  if (git ls-files engine/seshat_engine.egg-info) { git checkout -q -- engine/seshat_engine.egg-info }
  Step "Download the latest code" { git pull --ff-only }
}
else { Write-Host "Not a git clone: using the files already in this folder." }
Step "Update the engine" { & $python -m pip install --default-timeout=120 --retries 10 -e "engine[dev]" }
Set-Location (Join-Path $root "obsidian-plugin")
Step "Install plugin build tools" { npm ci }
Step "Build the plugin" { npm run build }
Set-Location $root
& (Join-Path $PSScriptRoot "install_plugin.ps1") -VaultPath $VaultPath
Set-Content -Path $saved -Value $VaultPath -Encoding UTF8

Write-Host "`nUpdated. Now: 1) start the engine, 2) reload Obsidian, 3) click Sync index."
