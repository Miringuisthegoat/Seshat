#!/usr/bin/env bash
# Seshat engine setup for Linux (and macOS). Creates engine/.venv and installs dependencies.
# Never deletes anything. Safe to re-run (also run it after updating).
set -euo pipefail
cd "$(dirname "$0")/.."

echo "=== Seshat engine setup ==="
PY="${PYTHON:-python3}"
command -v "$PY" >/dev/null 2>&1 || { echo "Python not found. Install Python 3.11+ (and python3-venv) and retry."; exit 1; }
"$PY" - <<'PYEOF' || { echo "Python 3.11 or newer is required."; exit 1; }
import sys
sys.exit(0 if sys.version_info >= (3, 11) else 1)
PYEOF

free_gb=$(df -Pk . | awk 'NR==2 {printf "%.1f", $4/1048576}')
echo "Free disk space here: ${free_gb} GB"
if awk "BEGIN {exit !(${free_gb} < 3)}"; then
  echo "WARNING: less than 3 GB free. Setup may fail. Nothing will be deleted automatically."
fi

if [ ! -d engine/.venv ]; then
  echo "Creating virtual environment..."
  "$PY" -m venv engine/.venv || { echo "venv failed. On Debian/Ubuntu run: sudo apt install python3-venv"; exit 1; }
fi
# shellcheck disable=SC1091
source engine/.venv/bin/activate
python -m pip install --upgrade pip >/dev/null
pip install -e "engine[dev]"

echo
echo "Setup complete. Start the engine with: scripts/start_engine.sh"
