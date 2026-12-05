# Seshat

Personal AI study assistant for Obsidian. Local Python engine (FastAPI) + Obsidian plugin (TypeScript).

## Status
- Phase 1a/1b: engine foundation, plugin sidebar and settings. Done.
- Phase 2a: local vault indexing: Markdown parsing, heading-aware chunking, content hashing,
  incremental sync (new / modified / renamed / deleted), pause / resume / cancel, SQLite + FTS5 keyword search.
- Phase 2b: optional semantic search: FastEmbed (ONNX, CPU, no PyTorch) + LanceDB. The model is
  downloaded only when you click "Download model" in Seshat settings (after a confirmation dialog).
- Phase 3a: Gemini and DeepSeek adapters (generate, stream, list models), retries, billing guard,
  Test connection and model picker in settings. Chat does not use them yet.
- Phase 3b-1: hybrid retrieval engine (semantic + keyword, rank fusion), folder/tag/course filters,
  `POST /retrieval/search`. Local only, no model call.
- Phase 3b-2 (this release): "Search notes (local)" command with filters and clickable results; retrieval evaluation script.
- Next: 3c context and citations, 3d chat API and history, 3e chat UI.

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

## Providers and billing guard (Phase 3a)
Set a key in Settings -> Seshat -> API keys (stored in Windows Credential Manager), then "Load models" and "Test".
- Note content goes only to providers you switch on under "Providers allowed to receive note excerpts".
- DeepSeek is billed per token, so free-only mode blocks it. To use it: turn off free-only, then approve paid requests.
- Gemini does not report per-model pricing. Free-only allows Gemini only after you confirm the key comes from a free-tier
  AI Studio project (no billing account). Otherwise it is treated as possibly paid and blocked.
- A fallback provider needs its own approval and model, and is never used after part of an answer has streamed.
- Model ids are never hardcoded. The lists come from each provider (DeepSeek has renamed models before).
- Not yet run against the live APIs: all provider tests use mocked HTTP. Use Test connection with your own key.

## Retrieval (Phase 3b-1)
`POST /retrieval/search` runs entirely on your computer. It combines FTS5 keyword search with local embedding search and merges
the two rankings with Reciprocal Rank Fusion (k=60), because BM25 and cosine scores are not comparable.
- Without the embedding model (not installed, turned off, or still indexing) it falls back to keywords and says why in `notes`.
- Filters: `folders` (folder or single note path), `tags` (nested tags included), `courses` (a folder name in the path, or
  frontmatter `course:`). Different kinds are ANDed; several values of one kind are ORed.
- Settings: passages per question (default 6), minimum semantic similarity (default 0 = off), candidate pool (30).
  The similarity threshold has NOT been calibrated against the real bge-small model; tune it on your own notes.
- Common words ("what", "is", "explain") are dropped from the keyword query only.

### Search notes and measuring retrieval (Phase 3b-2)
Command palette -> "Search notes (local)". Type to search; click a result to open the note at that heading; "Copy link" copies
`[[Note#Heading]]`. Filters are under "Filters". Nothing leaves your computer.

To choose the similarity threshold from evidence instead of guessing, write 15-30 real questions with the note that should answer
each (see `docs/eval_questions.example.json`), then run, with the engine started, the model installed and the vault synced:

    engine\.venv\Scripts\python scripts\eval_retrieval.py my_questions.json --json report.json

It prints MRR and hit@k for keyword, semantic and hybrid, then hybrid at several thresholds. Use the highest threshold that does
not lower MRR or hit@k.

## Privacy
App data lives in `%LOCALAPPDATA%\Seshat\` (never in your vault). The engine binds to 127.0.0.1 only.
API keys go to Windows Credential Manager, never to settings files, Obsidian data or logs.
Nothing is sent to any cloud provider unless you approve it, and chat is not wired up until Phase 3d.
