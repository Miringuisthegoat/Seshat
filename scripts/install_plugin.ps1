# Copies the built plugin into a vault's .obsidian\plugins\seshat folder.
# Touches nothing else in the vault. Defaults to the bundled test vault.
param([string]$VaultPath = (Join-Path $PSScriptRoot "..\test-vault"))
$src = Join-Path $PSScriptRoot "..\obsidian-plugin"
foreach ($f in "main.js", "manifest.json", "styles.css") {
  if (-not (Test-Path (Join-Path $src $f))) { throw "Missing $f. Run 'npm run build' in obsidian-plugin first." }
}
$vault = (Resolve-Path $VaultPath).Path
$dest = Join-Path $vault ".obsidian\plugins\seshat"
New-Item -ItemType Directory -Force $dest | Out-Null
foreach ($f in "main.js", "manifest.json", "styles.css") { Copy-Item (Join-Path $src $f) $dest -Force }
"Installed Seshat plugin to: $dest"
