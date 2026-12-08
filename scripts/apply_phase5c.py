"""Wires the Phase 5c UI into the existing plugin with small anchored edits (idempotent; never rewrites a file wholesale).

Edits: obsidian-plugin/src/api/client.ts, src/views/StudyView.ts, src/main.ts, styles.css.
If an anchor is not found the script stops BEFORE writing anything and tells you which one, so your files are never half-patched.
Usage: python scripts/apply_phase5c.py   (from the project root)
"""
import sys
from pathlib import Path

ROOT = Path("obsidian-plugin")
CLIENT_METHODS = (Path(__file__).parent / "phase5c_client_methods.txt").read_text(encoding="utf-8")
STYLES = (Path(__file__).parent / "phase5c_styles.css").read_text(encoding="utf-8")
MARK_CLIENT, MARK_CSS = "// ---- phase 5: spaced repetition, analytics, planner ----", "/* Phase 5c: review, planner, analytics */"

# (file, already-applied marker, [(old, new)])  new must contain marker text somewhere so reruns are detected
PLAN = [
    ("src/api/client.ts", MARK_CLIENT, [
        ('import { SseParser } from "../components/sse";\n',
         'import type { AnalyticsOverview, GenerateRequest, GenerateResult, PlanExam, PlanPriority, PlanReport, PlanSchedule, PlanSession, PlanTopic, PlanTopicInput, SessionStatus, SrsCard, SrsQueue, SrsReviewResult, SrsSummary, TopicStatus } from "../types/phase5";\nimport { SseParser } from "../components/sse";\n'),
        ("  /**\n   * Streams a chat answer", "  " + CLIENT_METHODS.lstrip() + "  /**\n   * Streams a chat answer"),
    ]),
    ("src/views/StudyView.ts", "PlannerPanel", [
        ('import { NotesPanel } from "../components/NotesPanel";\n',
         'import { NotesPanel } from "../components/NotesPanel";\nimport { AnalyticsPanel } from "../components/AnalyticsPanel";\nimport { PlannerPanel } from "../components/PlannerPanel";\nimport { ReviewPanel } from "../components/ReviewPanel";\n'),
        ('type Tab = "quiz" | "cards" | "exams" | "notes" | "progress";', 'type Tab = "quiz" | "cards" | "review" | "exams" | "notes" | "plan" | "progress";'),
        ("  private notes = new NotesPanel(this);\n", "  private notes = new NotesPanel(this);\n  private review = new ReviewPanel(this);\n  private planner = new PlannerPanel(this);\n  private analytics = new AnalyticsPanel(this);\n"),
        ("  private activePath: string | null = null;", "  activePath: string | null = null;"),
        ('        else if (this.tab === "notes") this.notes.render(this.bodyEl);\n        else this.renderProgress();\n',
         '        else if (this.tab === "notes") this.notes.render(this.bodyEl);\n        else if (this.tab === "review") this.review.render(this.bodyEl);\n        else if (this.tab === "plan") this.planner.render(this.bodyEl);\n        else {\n          this.renderProgress();\n          this.analytics.render(this.bodyEl);\n        }\n'),
        ('[["quiz", "Quiz"], ["cards", "Flashcards"], ["exams", "Exams"], ["notes", "Notes"], ["progress", "Progress"]]',
         '[["quiz", "Quiz"], ["cards", "Flashcards"], ["review", "Review"], ["exams", "Exams"], ["notes", "Notes"], ["plan", "Plan"], ["progress", "Progress"]]'),
        ("  private onKey(e: KeyboardEvent) {\n", '  private onKey(e: KeyboardEvent) {\n    if (this.tab === "review" && this.screen === "home" && this.review.handleKey(e)) return;\n'),
        ("  activeNoteName(): string | null {\n",
         '  /** Opens the Review or Plan tab (commands use this). Never starts anything by itself. */\n  async showTab(tab: "review" | "plan") {\n    if (!this.opened) await this.onOpen();\n    if (tab === "review") this.review.prepare();\n    else this.planner.prepare();\n    this.tab = tab;\n    this.screen = "home";\n    this.render();\n  }\n\n  activeNoteName(): string | null {\n'),
    ]),
    ("src/main.ts", "review-cards", [
        ('    this.addCommand({ id: "open-study",',
         '    this.addCommand({ id: "review-cards", name: "Review due flashcards (spaced repetition)", callback: async () => (await this.openStudy())?.showTab("review") });\n'
         '    this.addCommand({ id: "study-plan", name: "Study planner", callback: async () => (await this.openStudy())?.showTab("plan") });\n    this.addCommand({ id: "open-study",'),
    ]),
    ("styles.css", MARK_CSS, [("\0append", STYLES)]),
    # The Progress tab now also loads analytics, and there are 7 tabs instead of 5: the existing tests need to know.
    ("tests/study-view.test.ts", "analyticsOverview", [
        ("    studyProgress: vi.fn(), clearStudyData: vi.fn(), ...over,", "    studyProgress: vi.fn(), clearStudyData: vi.fn(), analyticsOverview: vi.fn(async () => ({ lifetime: { reviews: 0, quiz_answers: 0, exams: 0, active_days: 0 } })), ...over,"),
        ('expect(el.querySelectorAll(".seshat-tab").length).toBe(5);', 'expect(el.querySelectorAll(".seshat-tab").length).toBe(7);'),
    ]),
    ("tests/exam-view.test.ts", "analyticsOverview", [
        ("    studyProgress: vi.fn(), ...over,", "    studyProgress: vi.fn(), analyticsOverview: vi.fn(async () => ({ lifetime: { reviews: 0, quiz_answers: 0, exams: 0, active_days: 0 } })), ...over,"),
    ]),
]

pending = []
for rel, marker, edits in PLAN:
    p = ROOT / rel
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
