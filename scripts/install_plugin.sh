#!/usr/bin/env bash
# Copies the built plugin into a vault's .obsidian/plugins/seshat folder. Touches nothing else in the vault.
# Usage: scripts/install_plugin.sh [/path/to/vault]   (defaults to the bundled test-vault)
set -euo pipefail
cd "$(dirname "$0")/.."
VAULT="${1:-test-vault}"
for f in main.js manifest.json styles.css; do
  [ -f "obsidian-plugin/$f" ] || { echo "Missing $f. Run 'npm run build' in obsidian-plugin first."; exit 1; }
done
[ -d "$VAULT/.obsidian" ] || { echo "$VAULT is not an Obsidian vault (no .obsidian folder). Open it once in Obsidian first."; exit 1; }
DEST="$VAULT/.obsidian/plugins/seshat"
mkdir -p "$DEST"
cp obsidian-plugin/main.js obsidian-plugin/manifest.json obsidian-plugin/styles.css "$DEST/"
echo "Installed Seshat plugin to: $(cd "$DEST" && pwd)"
