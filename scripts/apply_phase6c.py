"""Phase 6c: adds "Specific notes I choose" to the Study from dropdown (Quiz, Flashcards, Exams and Notes tabs share it).

Small anchored edits only (idempotent; never rewrites a file wholesale). If an anchor is not found the script stops BEFORE
writing anything and names the anchor, so your files are never half-patched.
Edits: obsidian-plugin/src/components/study.ts, obsidian-plugin/src/views/StudyView.ts, obsidian-plugin/styles.css.
Usage: python scripts/apply_phase6c.py   (from the project root)
"""
import sys
from pathlib import Path

HERE = Path(__file__).parent
STYLES = (HERE / "phase6c_styles.css").read_text(encoding="utf-8")
MARK_CSS = "/* Phase 6c: choose specific notes */"
P = "obsidian-plugin/"

PAINT_BRANCH = '''      } else if (k === "notes") {
        const box = detail.createDiv("seshat-picked");
        const list = box.createDiv("seshat-picked-list");
        const drawList = () => {
          list.empty();
          if (!this.pickedNotes.length) {
            list.createDiv({ cls: "seshat-hint", text: pickedSummary([]) });
            return;
          }
          for (const p of this.pickedNotes) {
            const chip = list.createDiv("seshat-picked-chip");
            chip.createSpan({ text: fileLabel(p), attr: { title: p } });
            const x = chip.createEl("button", { cls: "seshat-picked-remove", text: "\\u00d7", attr: { "aria-label": `Remove ${fileLabel(p)}` } });
            x.addEventListener("click", () => {
              this.pickedNotes = this.pickedNotes.filter((q) => q !== p);
              drawList();
            });
          }
        };
        const choose = box.createEl("button", { text: "Choose notes\\u2026" });
        box.insertBefore(choose, list);
        choose.addEventListener("click", () => {
          const all = this.app.vault.getFiles().map((f) => f.path).filter(isPickable);
          this.pickedNotes = dropMissing(this.pickedNotes, all);
          new NotePickerModal(this.app, all, this.pickedNotes, (paths) => {
            this.pickedNotes = paths;
            drawList();
          }).open();
        });
        drawList();
'''

# (file, already-applied marker, [(old, new)])
PLAN = [
    (P + "src/components/study.ts", 'Specific notes I choose', [
        ('import { splitList } from "./search";\n', 'import { splitList } from "./search";\nimport { MAX_PICKED_NOTES } from "./notePicker";\n'),
        ('export type SourceKind = "note" | "selection" | "topic" | "folder" | "course" | "tag";',
         'export type SourceKind = "note" | "notes" | "selection" | "topic" | "folder" | "course" | "tag";'),
        ('  note: "The open note",\n  selection: "Selected text",\n',
         '  note: "The open note",\n  notes: "Specific notes I choose",\n  selection: "Selected text",\n'),
        ('  selection: string | null;\n  mode: AnswerMode;\n}', '  selection: string | null;\n  mode: AnswerMode;\n  paths?: string[]; // notes picked for the "notes" source\n}'),
        ('    case "topic":\n      return i.topic.trim()',
         '    case "notes": {\n'
         '      const paths = [...new Set((i.paths ?? []).map((p) => p.replace(/\\\\/g, "/")))];\n'
         '      if (!paths.length) return { source: base, problem: "Choose at least one note to be tested on." };\n'
         '      if (paths.length > MAX_PICKED_NOTES) return { source: base, problem: `Choose at most ${MAX_PICKED_NOTES} notes at once. For more, study a folder or a course.` };\n'
         '      return { source: { ...base, folders: paths }, problem: null };\n'
         '    }\n'
         '    case "topic":\n      return i.topic.trim()'),
        ('    note: "the text of the open note",\n', '    note: "the text of the open note",\n    notes: "a spread of passages from the notes you chose",\n'),
    ]),
    (P + "src/views/StudyView.ts", "NotePickerModal", [
        ('import { LatestGate, linkTarget, noteName } from "../components/search";\n',
         'import { LatestGate, linkTarget, noteName } from "../components/search";\n'
         'import { dropMissing, fileLabel, isPickable, pickedSummary } from "../components/notePicker";\n'
         'import { NotePickerModal } from "./NotePickerModal";\n'),
        ('  private topic = "";\n', '  private topic = "";\n  private pickedNotes: string[] = [];\n'),
        ('    const kinds: SourceKind[] = ["note", "topic", "folder", "course", "tag"];',
         '    const kinds: SourceKind[] = ["note", "notes", "topic", "folder", "course", "tag"];'),
        ('      } else if (k === "note") {\n        detail.createDiv({ cls: "seshat-hint", text: this.activePath',
         PAINT_BRANCH + '      } else if (k === "note") {\n        detail.createDiv({ cls: "seshat-hint", text: this.activePath'),
        ('activeContent: this.activeContent, selection: this.selection, mode: this.mode ?? "vault_only" });',
         'activeContent: this.activeContent, selection: this.selection, mode: this.mode ?? "vault_only", paths: this.pickedNotes });'),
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
        n = text.count(old)
        if n != 1:
            sys.exit(f"Anchor not found exactly once ({n}x) in {rel}:\n{old[:120]!r}\nNothing was changed.")
        text = text.replace(old, new)
    pending.append((p, text))

for p, text in pending:
    p.write_text(text, encoding="utf-8")
    print("patched:", p)
print("Phase 6c applied.")
