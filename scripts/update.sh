#!/usr/bin/env bash
# Updates an existing Seshat install: pulls the latest code, refreshes the engine, rebuilds the plugin and copies it
# into your vault. Your notes, settings, API keys, index and study data are not touched.
# Usage: bash scripts/update.sh [/path/to/vault]   (the vault path is remembered for later runs)
set -euo pipefail

main() {
  cd "$(dirname "$0")/.."
  local vault="${1:-}"
  if [ -z "$vault" ] && [ -f .vault-path ]; then vault="$(cat .vault-path)"; fi
  [ -n "$vault" ] || { echo "First run: bash scripts/update.sh /path/to/YourVault"; exit 1; }
  [ -d "$vault/.obsidian" ] || { echo "Not an Obsidian vault: $vault"; exit 1; }
  [ -x engine/.venv/bin/python ] || { echo "Run scripts/setup_linux.sh first."; exit 1; }

  bash scripts/stop_engine.sh || true
  if [ -d .git ]; then
    # pip rewrites these generated files; if an older clone still tracks them, restore them so the pull is not blocked.
    if [ -n "$(git ls-files engine/seshat_engine.egg-info)" ]; then git checkout -q -- engine/seshat_engine.egg-info; fi
    echo "== Download the latest code =="
    git pull --ff-only
  else
    echo "Not a git clone: using the files already in this folder."
  fi
  echo "== Update the engine =="
  engine/.venv/bin/python -m pip install --default-timeout=120 --retries 10 -e "engine[dev]"
  echo "== Build the plugin =="
  (cd obsidian-plugin && npm ci && npm run build)
  bash scripts/install_plugin.sh "$vault"
  printf '%s\n' "$vault" > .vault-path
  echo
  echo "Updated. Now: 1) start the engine, 2) reload Obsidian, 3) click Sync index."
}

main "$@"
