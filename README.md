# Seshat

Personal AI study assistant for Obsidian. Local Python engine (FastAPI) + Obsidian plugin (TypeScript).

## Status
- Phase 1a/1b: engine foundation, plugin sidebar and settings. Done.
- Phase 2a: local vault indexing: Markdown parsing, heading-aware chunking, content hashing,
  incremental sync (new / modified / renamed / deleted), pause / resume / cancel, SQLite + FTS5 keyword search.
- Phase 2b (this release): optional semantic search: FastEmbed (ONNX, CPU, no PyTorch) + LanceDB. The model is
  downloaded only when you click "Download model" in Seshat settings (after a confirmation dialog).
- Next: Phase 3 (hybrid retrieval, RAG, Gemini/DeepSeek chat, citations).

## Engine (Windows)
    scripts\setup_windows.bat        (also run after updating: installs new dependencies)
    scripts\start_engine.bat

## Plugin
    cd obsidian-plugin
    npm install
    npm run build
    cd ..
    powershell -ExecutionPolicy Bypass -File scripts\install_plugin.ps1

In Obsidian open `test-vault` as a vault, turn off Restricted mode, enable Seshat. Reload the plugin
(toggle it off and on) after each install.

## Indexing
Index data lives in `%LOCALAPPDATA%\Seshat\vaults\<vault id>\index.db`, one folder per vault. Notes are only read.
Use the Index panel in the sidebar (Sync / Pause / Resume / Cancel / Rebuild) or the commands
"Sync index now" and "Rebuild index". With auto-sync on, edits are indexed about 5 seconds after you stop typing.
The engine only accepts folders that contain `.obsidian`.

## Semantic search (optional)
Settings -> Seshat -> Semantic search -> Download model, then turn on "Use semantic search". Each sync then embeds new
and changed chunks (batches of 16 by default, 2 CPU threads). Models load lazily and are released after each run.
Vectors live in `%LOCALAPPDATA%\Seshat\vaults\<id>\lance`, the model in `%LOCALAPPDATA%\Seshat\models`.

## Tests
    engine\.venv\Scripts\python -m pytest engine\tests -q
    cd obsidian-plugin && npm test
    engine\.venv\Scripts\python engine\bench\bench_index.py 300     (indexing benchmark)

## Privacy
App data lives in `%LOCALAPPDATA%\Seshat\` (never in your vault). The engine binds to 127.0.0.1 only.
API keys go to Windows Credential Manager, never to settings files, Obsidian data or logs.
Nothing is sent to any cloud provider yet.
