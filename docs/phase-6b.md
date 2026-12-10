# Phase 6b: engine on/off from inside Obsidian

Turn the local engine on when you want to study and off when you do not, without typing commands in a terminal.

## What you get

- **Settings, top of the Seshat tab, "Engine":** a **Run engine** toggle that shows the real state.
- **Status bar (bottom right):** `Seshat ● on` / `Seshat ○ off`. Click it to toggle.
- **Commands (Ctrl+P):** *Start engine*, *Stop engine*, *Toggle engine on/off*.
- **Settings:** Seshat project folder (the folder that contains `engine\.venv`), *Start the engine when Obsidian opens* (off by default), *Stop the engine when Obsidian closes* (on by default).

## How it works

- Start runs one fixed command with no shell: `<project>\engine\.venv\Scripts\python.exe -m app`, in `<project>\engine`, with `SESHAT_PORT` taken from the engine address in settings. The window is hidden. Nothing is built from note text or model output.
- If the engine already answers `/health`, Start does nothing (it never starts a second engine).
- The status is checked against the engine's real `/health` every 15 seconds (a local request), so the button stays correct if you start or stop the engine another way.
- Stop ends the process Obsidian started. For an engine started elsewhere (a terminal, an earlier Obsidian session) it uses the engine's own pid file, and only if the engine answers `/health` and that process is really `python`. Otherwise it refuses and tells you.
- On Windows a venv's `python.exe` is a launcher that starts the real interpreter as a child, so Stop ends the whole process tree (`taskkill /T /F`), then falls back to the pid file if the engine is still answering.
- *Stop the engine when Obsidian closes* only ever stops an engine that this Obsidian session started.
- Stopping while an index run is in progress interrupts it. Interrupted indexing is recoverable; the next sync continues.

## Limits

- Desktop only (the plugin is already desktop only).
- If Obsidian is killed (crash, Task Manager), an engine it started keeps running. Turn it off from the toggle next time, or run `scripts\stop_engine.bat`.
- The engine's startup log is not shown. If the engine fails to start, the error text it printed is shown in the notice and under the toggle.
- Windows paths (`python.exe`, `tasklist`, `taskkill`) are covered by unit tests with fake processes only; the real-process test runs on Linux/macOS and is skipped on Windows.
