#!/usr/bin/env bash
# Starts the Seshat engine on 127.0.0.1 (Ctrl+C to stop). Port: SESHAT_PORT or the port in Seshat settings.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f engine/.venv/bin/activate ] || { echo "Run scripts/setup_linux.sh first."; exit 1; }
# shellcheck disable=SC1091
source engine/.venv/bin/activate
cd engine
echo "Starting Seshat engine on 127.0.0.1 (Ctrl+C to stop)..."
exec python -m app
