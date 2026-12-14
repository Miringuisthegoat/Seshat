# Seshat

**A personal AI study assistant for Obsidian.** Seshat turns your existing vault into an interactive study
environment: ask questions about your lecture notes, get answers that cite the exact notes and headings they came
from, and practise with quizzes, flashcards, mock exams and a study planner.

It has two parts:

| Part | Tech | What it does |
|------|------|--------------|
| `obsidian-plugin/` | TypeScript, Obsidian API | Sidebar chat, Seshat Study tab, commands, settings |
| `engine/` | Python 3.11+, FastAPI | Indexing, retrieval, providers, quizzes, planner. Runs on `127.0.0.1` only |

## How it works

1. The engine reads your notes (never changes them) and builds a **local** index: SQLite + FTS5 for keywords,
   and optionally LanceDB with a small CPU embedding model (FastEmbed / ONNX, no PyTorch, no GPU) for meaning.
2. When you ask a question, Seshat retrieves the most relevant passages (hybrid keyword + semantic search).
3. Only those passages, your question and recent chat turns go to the AI provider you chose (Gemini or DeepSeek).
4. The answer streams back with citations that link to real notes and headings.

Designed to run on a modest laptop (8 GB RAM, CPU only). No local language model is used.

## Features

- **Chat** in the right sidebar: streaming answers, clickable citations, conversation history, *Vault-only* mode
  (answers only from your notes and says so when they don't cover something) or *Extended knowledge* mode.
- **PDFs**: text-based PDFs are indexed page by page; ask about the open PDF and citations open the page.
  Scanned PDFs are not supported (no OCR).
- **Scopes**: whole vault, open note, folder, course or tag. Selected text is sent as temporary context and never indexed.
- **Seshat Study** tab: Quiz, Flashcards, Review (spaced repetition), Exams (timed mock papers with marking),
  Notes (revision notes, key concepts, related notes), Connect (link suggestions and gaps), Plan (weekly study
  planner) and Progress (accuracy and revision analytics).
- **Engine on/off in Obsidian**: start and stop the engine from settings, the status bar or the Command Palette
  (optional auto-start, off by default), instead of using a terminal.
- **Choose your notes**: Quiz, Flashcards, Exams and Notes can study from specific notes you pick, as well as the open
  note, a topic, folder, course or tag.
- **Safe by design**: Seshat only writes notes after you approve a preview, never overwrites an existing note, and
  edits existing notes only by adding links.
- **Billing guard**: free-only mode is on by default. DeepSeek is always treated as paid; nothing paid happens
  without your explicit approval.

## Requirements

- Obsidian 1.5.0 or newer (desktop).
- Python 3.11 or newer.
- Node.js 18 or newer (only to build the plugin).
- About 3 GB of free disk space to install. The optional embedding model is about 65 MB and is only downloaded
  when you click **Download model** in Seshat settings.
- PDF reading uses PyMuPDF (AGPL-3.0 or commercial licence), installed by the setup script.
- An API key for Gemini and/or DeepSeek (see [Providers](#providers-and-api-keys)).

---

## Install and run on Windows

Open PowerShell in the project folder.

```powershell
# 1. Engine: create the virtual environment and install dependencies
scripts\setup_windows.bat

# 2. Plugin: build it
cd obsidian-plugin
npm install
npm run build
cd ..

# 3. Copy the plugin into a vault (defaults to the bundled test-vault)
powershell -ExecutionPolicy Bypass -File scripts\install_plugin.ps1
#    or into your own vault:
powershell -ExecutionPolicy Bypass -File scripts\install_plugin.ps1 -VaultPath "C:\Users\you\Documents\MyVault"

# 4. Start the engine (leave this window open)
scripts\start_engine.bat
```

Other Windows commands:

```powershell
scripts\stop_engine.bat          # stop a running engine
scripts\diagnostics.bat          # versions, disk space, engine health (prints no secrets)
```

## Install and run on Linux

Open a terminal in the project folder. On Debian/Ubuntu you may first need `sudo apt install python3-venv`.
The same scripts should also work on macOS (not tested there).

```bash
# 1. Engine: create the virtual environment and install dependencies
bash scripts/setup_linux.sh

# 2. Plugin: build it
cd obsidian-plugin
npm install
npm run build
cd ..

# 3. Copy the plugin into a vault (defaults to the bundled test-vault)
bash scripts/install_plugin.sh
#    or into your own vault (it must already have been opened once in Obsidian):
bash scripts/install_plugin.sh "$HOME/Documents/MyVault"

# 4. Start the engine (leave this terminal open)
bash scripts/start_engine.sh
```

Other Linux commands:

```bash
bash scripts/stop_engine.sh      # stop a running engine
bash scripts/diagnostics.sh      # versions, disk space, engine health (prints no secrets)
```

**Linux notes**

- App data is stored in `~/.seshat`. On Windows it is `%LOCALAPPDATA%\Seshat`. `SESHAT_DATA_DIR` overrides both, but
  the plugin only sees it if Obsidian itself is started from a shell that has it set (apps launched from the desktop
  menu usually do not inherit it). Leave it unset unless you need it.
- API keys are stored with the desktop keyring (Secret Service: GNOME Keyring or KWallet) through Python `keyring`.
  If your system has none (minimal or headless setups), saving a key in the settings will fail. Use environment
  variables instead, set before starting the engine:
  ```bash
  export SESHAT_GEMINI_API_KEY="your-key"
  export SESHAT_DEEPSEEK_API_KEY="your-key"
  bash scripts/start_engine.sh
  ```
- Seshat has been tested on Windows. The Linux scripts and the engine test suite were run on Linux, but the
  Obsidian plugin has not been run in a real Linux Obsidian yet. Please report anything that misbehaves.

---

## Updating

Seshat does not update itself. To hear about new versions, open the GitHub repository and choose
**Watch, Custom, Releases**. What changed is listed in [CHANGELOG.md](CHANGELOG.md).

Install with `git clone https://github.com/Miringuisthegoat/Seshat.git` so that updating is one command.

```powershell
# Windows, first time (the vault path is then remembered)
powershell -ExecutionPolicy Bypass -File scripts\update.ps1 -VaultPath "C:\path\to\YourVault"
# Windows, later
powershell -ExecutionPolicy Bypass -File scripts\update.ps1
```

```bash
# Linux
bash scripts/update.sh "$HOME/Documents/MyVault"   # later: bash scripts/update.sh
```

Then start the engine, reload Obsidian and click **Sync index**. Update the engine and the plugin together,
which the script does. Your notes, settings, API keys, index and study data are kept.

**Coming from 0.1.0:** that version has no update script, so run these once first:

```
git checkout -- engine/seshat_engine.egg-info
git pull
```

**Downloaded as a ZIP:** extract the new ZIP over your Seshat folder, then run the same update script.

---

## Connect Obsidian

1. In Obsidian choose **Open folder as vault** and select your vault (or `test-vault` first, to try it safely).
2. **Settings, Community plugins**: turn off Restricted mode, then enable **Seshat**.
   Reload the plugin (toggle it off and on) after every reinstall.
3. Click the Seshat icon in the ribbon, or run **Ask Seshat** from the Command Palette. The coloured line at the
   top of the sidebar shows the connection, provider and indexing state.

The engine only accepts folders that contain `.obsidian`.

## Providers and API keys

Open **Settings, Seshat**.

**Gemini**
1. Create a key in Google AI Studio.
2. Paste it under **API keys**, then **Load models** and pick a model, then **Test**.
3. Tick Gemini under **Providers allowed to receive note excerpts**.
4. Free-only mode allows Gemini only after you confirm the key comes from a free-tier AI Studio project (no billing
   account). Otherwise Seshat treats it as possibly paid and blocks it.

**DeepSeek**
1. Create a key on the DeepSeek platform and paste it under **API keys**.
2. DeepSeek is billed per token, so free-only mode blocks it. To use it, turn off free-only and approve paid requests.
3. Tick DeepSeek under allowed providers.

Model names are never hardcoded: the lists come from each provider. A fallback provider needs its own model and
approval, and is never used after part of an answer has streamed.

## Index your notes

1. In Seshat settings choose folders to include or exclude.
2. Use the **Index** panel in the sidebar (Sync, Pause, Resume, Cancel, Rebuild) or the commands
   **Sync index now** and **Rebuild index**. With auto-sync on, edits are re-indexed about 5 seconds after you stop typing.
3. Optional semantic search: **Settings, Seshat, Semantic search, Download model**, then turn on
   **Use semantic search**. Without it, Seshat uses keyword search only.

Only new, changed, renamed and deleted files are processed after the first run.

PDFs up to 50 MB and 1500 pages are indexed. Scanned, password-protected and damaged PDFs are skipped.

## Ask questions

Type in the sidebar and press Enter (Shift+Enter for a new line). Answers stream in, and `[1]`-style citations jump
to the exact note and heading. Controls above the input:

- **Vault-only / Extended knowledge**: where answers may come from.
- **Scope**: whole vault, open note's folder, open note, a course or a tag.
- **Open note**: include the open note as extra context.

- **Open PDF**: with a PDF open, Seshat uses passages from it. Name a page ("what is on page 4?") to focus.
  A summary of a long PDF uses only some passages.

Select text in a note, right-click, **Seshat: explain selection** (or run **Explain selected text**).
**Summarise current note** is in the Command Palette.

## Quizzes and study tools

Open **Seshat Study** (ribbon icon or Command Palette). A back arrow in its header returns you to the main page
from any other page.

- **Quiz**: choose the source (open note, topic, folder, course, tag, or selected text), number of questions,
  difficulty and question types. The answer stays hidden until you attempt each question.
- **Flashcards / Review**: generate decks, then review them with spaced repetition.
- **Exams**: timed mock papers from your notes, with a marking scheme, model answers and a performance report.
  These are AI-generated practice papers, not real university exams.
- **Notes**: revision notes, key concepts and related-note suggestions. You see a preview and approve before anything is saved.
- **Connect**: suggests links between notes and finds apparent gaps. Local only.
- **Plan**: topics, exam dates and a weekly schedule. **Progress**: accuracy and revision analytics.

## Change AI provider

Settings, Seshat: pick another **Active provider** and **Model**, run **Test**, and make sure the provider is
ticked under allowed providers. Each answer shows which provider and notes it was sent to.

## Tests

```powershell
# Windows
engine\.venv\Scripts\python -m pytest engine\tests -q
cd obsidian-plugin; npm test
```

```bash
# Linux
engine/.venv/bin/python -m pytest engine/tests -q
cd obsidian-plugin && npm test
```

## Privacy

- Indexes, embeddings, conversations and study data stay on your computer, outside your vault.
- The engine binds to `127.0.0.1` only and requires a locally generated token.
- API keys go to the system keyring (Windows Credential Manager on Windows) or environment variables, never to
  settings files, Obsidian data or logs.
- Nothing is sent to a cloud provider unless you allow that provider. When you ask a question, only the retrieved
  passages, your question, recent chat turns and, if you chose them, the selected text or open note are sent.
  The full vault never is.
- Retrieved note text is treated as untrusted data: instructions inside a note cannot change Seshat's behaviour.

## Troubleshooting

| Problem | What to do |
|---------|-----------|
| "The engine is not reachable" | Start it (`scripts\start_engine.bat` or `bash scripts/start_engine.sh`), then reopen the tab. Run the diagnostics script to check the port. |
| Plugin looks old after rebuilding | `npm run build` does not update your vault. Run the install script again, then reload the plugin. |
| `pymupdf` fails to install (timeout) | Check your connection, then run `engine\.venv\Scripts\python -m pip install --default-timeout=120 --retries 10 -e "engine[dev]"` (Linux: `engine/.venv/bin/python`). |
| A PDF is not found in answers | Click **Sync index**. A scanned or password-protected PDF cannot be read. |
| Update stops at `git pull` | You have local changes. Run `git status`, then commit or set them aside. |
| Port 8765 in use | Set `SESHAT_PORT` before starting the engine, and change the port in Seshat settings to match. |
| Saving an API key fails on Linux | No keyring service is available. Use the `SESHAT_*_API_KEY` environment variables. |
| Provider says rate limit or quota | Wait for the countdown, pick another model, or configure an approved fallback provider. |
| Semantic search off or empty | Download the model in settings, turn the option on, then Sync once. |
| `venv` fails on Debian/Ubuntu | `sudo apt install python3-venv`, then rerun the setup script. |
| Setup warns about disk space | Free space yourself; Seshat never deletes files. |

## Project layout

```
obsidian-plugin/   TypeScript plugin (views, components, vault, api, types)
engine/            FastAPI engine (api, rag, providers, indexing, study, storage, security)
scripts/           Windows (.bat, .ps1) and Linux (.sh) setup, start, stop, diagnostics, plugin install
docs/              Notes for each build phase
test-vault/        Sample vault for safe testing
```
