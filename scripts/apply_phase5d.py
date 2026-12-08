"""Wires Phase 5d (cross-note connections) into the existing project with small anchored edits (idempotent; never rewrites a file wholesale).

Edits: engine/app/main.py, obsidian-plugin/src/{api/client.ts, views/StudyView.ts, main.ts, components/noteExport.ts, vault/saveNote.ts},
styles.css and one existing test (the tab count). If an anchor is not found the script stops BEFORE writing anything and tells you which one,
so your files are never half-patched.
Usage: python scripts/apply_phase5d.py   (from the project root)
"""
import sys
from pathlib import Path

HERE = Path(__file__).parent
CLIENT_METHODS = (HERE / "phase5d_client_methods.txt").read_text(encoding="utf-8")
STYLES = (HERE / "phase5d_styles.css").read_text(encoding="utf-8")
MARK_CLIENT, MARK_CSS = "// ---- phase 5d: cross-note connections (local) ----", "/* Phase 5d: connections */"
P = "obsidian-plugin/"

# (file, already-applied marker, [(old, new)])
PLAN = [
    ("engine/app/main.py", "connections_api", [
        ("from app.api import chat as chat_api\n", "from app.api import chat as chat_api\nfrom app.api import connections as connections_api\n"),
        ("    app.include_router(notes_api.router)\n", "    app.include_router(notes_api.router)\n    app.include_router(connections_api.router)\n"),
    ]),
    (P + "src/api/client.ts", MARK_CLIENT, [
        ('import { SseParser } from "../components/sse";\n',
         'import type { ConnGaps, ConnMentionsResult, ConnOverview, ConnRelatedResult, ConnScope } from "../types/phase5d";\nimport { SseParser } from "../components/sse";\n'),
        ("  /**\n   * Streams a chat answer", "  " + CLIENT_METHODS.lstrip() + "  /**\n   * Streams a chat answer"),
    ]),
    (P + "src/views/StudyView.ts", "ConnectionsPanel", [
        ('import { AnalyticsPanel } from "../components/AnalyticsPanel";\n',
         'import { AnalyticsPanel } from "../components/AnalyticsPanel";\nimport { ConnectionsPanel } from "../components/ConnectionsPanel";\n'),
        ('type Tab = "quiz" | "cards" | "review" | "exams" | "notes" | "plan" | "progress";',
         'type Tab = "quiz" | "cards" | "review" | "exams" | "notes" | "connect" | "plan" | "progress";'),
        ("  private analytics = new AnalyticsPanel(this);\n", "  private analytics = new AnalyticsPanel(this);\n  private connections = new ConnectionsPanel(this);\n"),
        ('        else if (this.tab === "plan") this.planner.render(this.bodyEl);\n',
         '        else if (this.tab === "connect") this.connections.render(this.bodyEl);\n        else if (this.tab === "plan") this.planner.render(this.bodyEl);\n'),
        ('["notes", "Notes"], ["plan", "Plan"]', '["notes", "Notes"], ["connect", "Connect"], ["plan", "Plan"]'),
        ('  async showTab(tab: "review" | "plan") {', '  async showTab(tab: "review" | "plan" | "connect") {'),
        ('    if (tab === "review") this.review.prepare();\n    else this.planner.prepare();\n',
         '    if (tab === "review") this.review.prepare();\n    else if (tab === "connect") this.connections.prepare();\n    else this.planner.prepare();\n'),
    ]),
    (P + "src/main.ts", "note-connections", [
        ('    this.addCommand({ id: "open-study",',
         '    this.addCommand({ id: "note-connections", name: "Connections for this note (related notes, unlinked mentions, local)", callback: async () => (await this.openStudy())?.showTab("connect") });\n'
         '    this.addCommand({ id: "open-study",'),
    ]),
    (P + "src/components/noteExport.ts", '| "stub"', [
        ('kind: "flashcards" | "quiz-review" | "revision" | "concepts" | "related";', 'kind: "flashcards" | "quiz-review" | "revision" | "concepts" | "related" | "stub";'),
    ]),
    (P + "src/vault/saveNote.ts", "stub:", [
        ('  related: "Save related-note suggestions to your vault?",\n', '  related: "Save related-note suggestions to your vault?",\n  stub: "Create a new note for this term?",\n'),
    ]),
    (P + "styles.css", MARK_CSS, [("\0append", STYLES)]),
    # The tab bar now has 8 tabs instead of 7.
    (P + "tests/study-view.test.ts", "toBe(8)", [
        ('expect(el.querySelectorAll(".seshat-tab").length).toBe(7);', 'expect(el.querySelectorAll(".seshat-tab").length).toBe(8);'),
    ]),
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
