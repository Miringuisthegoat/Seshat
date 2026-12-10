#!/usr/bin/env bash
# Prints versions, disk space, data folder contents and engine health. Prints no secrets.
echo "=== Seshat diagnostics (no secrets printed) ==="
python3 --version 2>&1 || echo "python3: NOT INSTALLED"
node --version 2>/dev/null || echo "node: NOT INSTALLED"
git --version 2>&1 || echo "git: NOT INSTALLED"
echo "Free disk (GB): $(df -Pk . | awk 'NR==2 {printf "%.1f", $4/1048576}')"
DATA="${SESHAT_DATA_DIR:-$HOME/.seshat}"
echo "Data dir: $DATA"
if [ -d "$DATA" ]; then ls "$DATA"; else echo "not created yet"; fi
echo
echo "Engine health:"
if command -v curl >/dev/null 2>&1; then
  curl -fsS --max-time 3 http://127.0.0.1:${SESHAT_PORT:-8765}/health || echo "engine not reachable on ${SESHAT_PORT:-8765}"
  echo
else
  echo "curl not installed; cannot check."
fi
