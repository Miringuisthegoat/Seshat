#!/usr/bin/env bash
# Stops a running Seshat engine using the pid file the engine writes. Only stops a python process.
DATA="${SESHAT_DATA_DIR:-$HOME/.seshat}"
PIDFILE="$DATA/engine.pid"
if [ ! -f "$PIDFILE" ]; then echo "Engine does not appear to be running."; exit 0; fi
PID=$(cat "$PIDFILE")
if [ -n "$PID" ] && [ "$(ps -p "$PID" -o comm= 2>/dev/null | head -c 6)" = "python" ]; then
  kill "$PID" && echo "Engine stopped."
else
  echo "No matching engine process."
fi
rm -f "$PIDFILE"
