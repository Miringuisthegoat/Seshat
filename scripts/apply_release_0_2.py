"""Release 0.2.0: README updates and version bump. Safe to run twice; changes nothing if any anchor is missing."""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]

UPDATING = """## Updating

Seshat does not update itself. To hear about new versions, open the GitHub repository and choose
**Watch, Custom, Releases**. What changed is listed in [CHANGELOG.md](CHANGELOG.md).

Install with `git clone https://github.com/Miringuisthegoat/Seshat.git` so that updating is one command.

```powershell
# Windows, first time (the vault path is then remembered)
powershell -ExecutionPolicy Bypass -File scripts\\update.ps1 -VaultPath "C:\\path\\to\\YourVault"
# Windows, later
powershell -ExecutionPolicy Bypass -File scripts\\update.ps1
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
"""

# file -> list of (marker proving it is applied, old, new)
EDITS = {
    "README.md": [
        ("- **PDFs**:",
         "- **Scopes**: whole vault,",
         "- **PDFs**: text-based PDFs are indexed page by page; ask about the open PDF and citations open the page.\n"
         "  Scanned PDFs are not supported (no OCR).\n"
         "- **Scopes**: whole vault,"),
        ("PyMuPDF (AGPL-3.0",
         "- An API key for Gemini and/or DeepSeek",
         "- PDF reading uses PyMuPDF (AGPL-3.0 or commercial licence), installed by the setup script.\n"
         "- An API key for Gemini and/or DeepSeek"),
        ("## Updating\n", "## Connect Obsidian\n", UPDATING),
        ("PDFs up to 50 MB",
         "Only new, changed, renamed and deleted notes are processed after the first run.\n",
         "Only new, changed, renamed and deleted files are processed after the first run.\n\n"
         "PDFs up to 50 MB and 1500 pages are indexed. Scanned, password-protected and damaged PDFs are skipped.\n"),
        ("**Open PDF**:",
         "Select text in a note, right-click,",
         "- **Open PDF**: with a PDF open, Seshat uses passages from it. Name a page (\"what is on page 4?\") to focus.\n"
         "  A summary of a long PDF uses only some passages.\n\n"
         "Select text in a note, right-click,"),
        ("| `pymupdf` fails to install",
         "| Port 8765 in use |",
         "| `pymupdf` fails to install (timeout) | Check your connection, then run `engine\\.venv\\Scripts\\python -m pip install --default-timeout=120 --retries 10 -e \"engine[dev]\"` (Linux: `engine/.venv/bin/python`). |\n"
         "| A PDF is not found in answers | Click **Sync index**. A scanned or password-protected PDF cannot be read. |\n"
         "| Update stops at `git pull` | You have local changes. Run `git status`, then commit or set them aside. |\n"
         "| Port 8765 in use |"),
    ],
    ".gitignore": [(".vault-path", "token.txt\n", "token.txt\n.vault-path\n*.egg-info/\n")],
    "engine/app/__init__.py": [('"0.2.0"', '"0.1.0"', '"0.2.0"')],
    "engine/pyproject.toml": [('version = "0.2.0"', 'version = "0.1.0"', 'version = "0.2.0"')],
    "obsidian-plugin/manifest.json": [('"0.2.0"', '"version": "0.1.0"', '"version": "0.2.0"')],
    "obsidian-plugin/package.json": [('"0.2.0"', '"version": "0.1.0"', '"version": "0.2.0"')],
    "obsidian-plugin/versions.json": [('"0.2.0"', '"0.1.0": "1.5.0"', '"0.1.0": "1.5.0", "0.2.0": "1.5.0"')],
    "obsidian-plugin/package-lock.json": [
        ('"name": "seshat-obsidian-plugin",\n  "version": "0.2.0"',
         '"name": "seshat-obsidian-plugin",\n  "version": "0.1.0"', '"name": "seshat-obsidian-plugin",\n  "version": "0.2.0"'),
        ('"name": "seshat-obsidian-plugin",\n      "version": "0.2.0"',
         '"name": "seshat-obsidian-plugin",\n      "version": "0.1.0"', '"name": "seshat-obsidian-plugin",\n      "version": "0.2.0"'),
    ],
}


def main() -> int:
    out: dict[Path, str] = {}
    for rel, edits in EDITS.items():
        path = ROOT / rel
        raw = path.read_bytes().decode("utf-8")
        crlf = "\r\n" in raw
        text = raw.replace("\r\n", "\n")
        changed = False
        for marker, old, new in edits:
            if marker in text:
                continue
            if text.count(old) != 1:
                print(f"STOP: expected text not found in {rel}: {old.strip()[:60]!r}\nNothing was changed.")
                return 1
            text = text.replace(old, new)
            changed = True
        if changed:
            out[path] = text.replace("\n", "\r\n") if crlf else text
    for path, text in out.items():
        path.write_bytes(text.encode("utf-8"))
        print("updated", path.relative_to(ROOT))
    print("Release 0.2.0 applied." if out else "Release 0.2.0: already applied.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
