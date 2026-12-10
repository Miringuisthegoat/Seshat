"""Wires Phase 6b (engine on/off from inside Obsidian) into the existing project with small anchored edits.

Edits: obsidian-plugin/src/{types/index.ts, main.ts, views/SettingsView.ts} and styles.css.
Idempotent. If an anchor is not found exactly once the script stops BEFORE writing anything and says which one.
Usage: python scripts/apply_phase6b.py   (from the project root)
"""
import sys
from pathlib import Path

HERE = Path(__file__).parent
STYLES = (HERE / "phase6b_styles.css").read_text(encoding="utf-8")
MARK_CSS = "/* Phase 6b: engine on/off */"
P = "obsidian-plugin/"

PLAN = [
    (P + "src/types/index.ts", "engineProjectPath", [
        ("  cardTag: string; // tag put on saved flashcard notes (empty = none)\n}",
         "  cardTag: string; // tag put on saved flashcard notes (empty = none)\n"
         "  engineProjectPath: string; // folder that contains engine\\.venv (empty = ~/Projects/Seshat)\n"
         "  autoStartEngine: boolean; // start the engine when Obsidian opens\n"
         "  stopEngineOnExit: boolean; // stop an engine that Obsidian started when Obsidian closes\n}"),
        ('  cardTag: "flashcards",\n};',
         '  cardTag: "flashcards",\n  engineProjectPath: "",\n  autoStartEngine: false,\n  stopEngineOnExit: true,\n};'),
    ]),
    (P + "src/main.ts", "setupEngineUi", [
        ('import { getVaultPath } from "./vault/vaultPath";\n',
         'import { getVaultPath } from "./vault/vaultPath";\nimport { EngineLauncher } from "./vault/engineProcess";\nimport { setupEngineUi } from "./components/engineUi";\n'),
        ("  private tab!: SeshatSettingTab;\n", "  private tab!: SeshatSettingTab;\n  engine!: EngineLauncher;\n"),
        ("    this.api = new SeshatApi(() => this.settings);\n",
         "    this.api = new SeshatApi(() => this.settings);\n"
         "    this.engine = new EngineLauncher(\n"
         "      () => this.settings,\n"
         "      () => this.api.health().then(() => true, () => false)\n"
         "    );\n"
         "    setupEngineUi(this);\n"),
        ("  onunload() {\n    this.autoSync.cancel();\n", "  onunload() {\n    this.autoSync.cancel();\n    this.engine?.dispose();\n"),
    ]),
    (P + "src/views/SettingsView.ts", "renderEngineSection", [
        ('import { defaultTokenPath } from "../api/token";\n',
         'import { defaultTokenPath } from "../api/token";\nimport { renderEngineSection } from "../components/engineUi";\n'),
        ("    el.empty();\n    this.renderConnection(el);\n",
         "    el.empty();\n    await renderEngineSection(el, this.plugin, () => void this.display());\n    this.renderConnection(el);\n"),
    ]),
    (P + "styles.css", MARK_CSS, [("\0append", STYLES)]),
]

pending = []
for rel, marker, edits in PLAN:
    p = Path(rel)
    if not p.exists():
        sys.exit(f"Missing {p}. Run this from the project root.")
    text = p.read_text(encoding="utf-8")
    if marker in text:
        print("already applied:", rel)
        continue
    for old, new in edits:
        if old == "\0append":
            text = text.rstrip("\n") + "\n" + new
            continue
        if text.count(old) != 1:
            sys.exit(f"Anchor not found exactly once in {rel}:\n{old[:100]!r}\nNothing was written. Your file differs from the one this patch was made for; send me that file.")
        text = text.replace(old, new, 1)
    pending.append((p, text, rel))
for p, text, rel in pending:
    p.write_text(text, encoding="utf-8")
    print("patched:", rel)
