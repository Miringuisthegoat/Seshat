"""Phase 7b: anchored edits to existing plugin files. Safe to run twice; changes nothing if any anchor is missing."""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1] / "obsidian-plugin" / "src"
CHAT = "views/ChatView.ts"

# file -> list of (marker proving it is applied, old, new)
EDITS = {
    "components/search.ts": [
        ("export function anchor(",
         "/** Link target understood by workspace.openLinkText",
         "/** The part after \"#\": a heading, or Obsidian's page=N for a PDF passage labelled \"Page N\". */\n"
         "export function anchor(path: string, heading: string): string {\n"
         "  const page = /\\.pdf$/i.test(path) ? /^Page (\\d+)$/.exec(heading) : null;\n"
         "  return page ? `page=${page[1]}` : cleanHeading(heading);\n"
         "}\n\n"
         "/** Link target understood by workspace.openLinkText"),
        ("const h = anchor(path, heading);\n  return h ? `${path}#",
         "  const h = cleanHeading(heading);\n  return h ? `${path}#${h}` : path;",
         "  const h = anchor(path, heading);\n  return h ? `${path}#${h}` : path;"),
        ("const h = anchor(path, heading);\n  return `[[",
         "  const h = cleanHeading(heading);\n  return `[[",
         "  const h = anchor(path, heading);\n  return `[["),
    ],
    "components/chat.ts": [
        ("import { anchor, ",
         'import { cleanHeading, noteName, splitList } from "./search";',
         'import { anchor, noteName, splitList } from "./search";'),
        ("const h = anchor(c.path, c.heading);",
         "  const h = cleanHeading(c.heading);\n",
         "  const h = anchor(c.path, c.heading);\n"),
    ],
    "components/study.ts": [
        ("import { isPdfPath }",
         'import { splitList } from "./search";\n',
         'import { splitList } from "./search";\nimport { isPdfPath } from "../vault/readable";\n'),
        ("if (i.activePath && isPdfPath",
         '    case "note":\n      if (!i.activePath || i.activeContent === null)',
         '    case "note":\n'
         '      // A PDF is studied from the engine\'s index, so only its path is sent.\n'
         '      if (i.activePath && isPdfPath(i.activePath)) return { source: { ...base, folders: [i.activePath] }, problem: null };\n'
         '      if (!i.activePath || i.activeContent === null)'),
    ],
    "components/NotesPanel.ts": [
        ("Related notes works with Markdown",
         "    if (problem) return void new Notice(`Seshat: ${problem}`);\n",
         "    if (problem) return void new Notice(`Seshat: ${problem}`);\n"
         '    if (this.what === "links" && !source.note) return void new Notice("Seshat: Related notes works with Markdown notes only.");\n'),
    ],
    "views/StudyView.ts": [
        ("import { isPdfPath, isReadable }",
         'import { NotePickerModal } from "./NotePickerModal";\n',
         'import { NotePickerModal } from "./NotePickerModal";\nimport { isPdfPath, isReadable } from "../vault/readable";\n'),
        ("f instanceof TFile && isReadable(f)",
         '    if (f instanceof TFile && f.extension === "md") {\n      this.activePath = f.path;\n      try {\n        this.activeContent = await this.app.vault.cachedRead(f);\n',
         '    if (f instanceof TFile && isReadable(f)) {\n      this.activePath = f.path;\n      try {\n        this.activeContent = f.extension === "pdf" ? "" : await this.app.vault.cachedRead(f);\n'),
        ("private sentKind(",
         "  privacyText(kind: SourceKind): string {\n",
         "  /** An open PDF sends passages, not its text; say so in the privacy line. */\n"
         "  private sentKind(kind: SourceKind): SourceKind {\n"
         "    return kind === \"note\" && isPdfPath(this.activePath) ? \"notes\" : kind;\n"
         "  }\n\n"
         "  privacyText(kind: SourceKind): string {\n"),
        ("return this.engine ? privacyLine(this.sentKind(kind),",
         "return this.engine ? privacyLine(kind,", "return this.engine ? privacyLine(this.sentKind(kind),"),
        ("el.setText(this.engine ? privacyLine(this.sentKind(kind()),",
         "el.setText(this.engine ? privacyLine(kind(),", "el.setText(this.engine ? privacyLine(this.sentKind(kind()),"),
        ("this.showLoading(title, this.engine ? privacyLine(this.sentKind(kind),",
         "this.showLoading(title, this.engine ? privacyLine(kind,", "this.showLoading(title, this.engine ? privacyLine(this.sentKind(kind),"),
        ("No note or PDF is open.", '"No Markdown note is open."', '"No note or PDF is open."'),
    ],
    CHAT: [
        ("import { isPdfPath, isReadable }",
         'export const VIEW_TYPE_SESHAT',
         'import { isPdfPath, isReadable } from "../vault/readable";\n\nexport const VIEW_TYPE_SESHAT'),
        ("file && isReadable(file) ?",
         'file && file.extension === "md" ? `Open note: ${file.basename}`',
         'file && isReadable(file) ? `Open ${file.extension === "pdf" ? "PDF" : "note"}: ${file.basename}`'),
        ('"No note or PDF is open"', '"No Markdown note is open"', '"No note or PDF is open"'),
        ("active instanceof TFile && isReadable(active)",
         'active instanceof TFile && active.extension === "md" ? active.path : null;',
         "active instanceof TFile && isReadable(active) ? active.path : null;"),
        ("const pdfOnly =",
         '    const { scope, problem } = opts.vaultWide ? buildScope("vault", "", activePath) : buildScope(this.scopeSel.value as ScopeKind, this.scopeInput.value, activePath);\n',
         '    // "Summarise current note" on a PDF must not pull in other notes.\n'
         '    const pdfOnly = !!opts.forceNote && isPdfPath(activePath);\n'
         '    const { scope, problem } = opts.vaultWide ? buildScope("vault", "", activePath) : buildScope(pdfOnly ? "note" : (this.scopeSel.value as ScopeKind), this.scopeInput.value, activePath);\n'),
        ("let pdfSent = false;",
         "      req.current_note = { path: activePath, content: clip(await this.app.vault.cachedRead(active), MAX_NOTE_CHARS) };\n      noteSent = true;\n",
         "      if (isPdfPath(activePath)) {\n"
         '        req.current_note = { path: activePath, content: "" }; // the engine uses its indexed passages\n'
         "        pdfSent = true;\n"
         "      } else {\n"
         "        req.current_note = { path: activePath, content: clip(await this.app.vault.cachedRead(active), MAX_NOTE_CHARS) };\n"
         "        noteSent = true;\n"
         "      }\n"),
        ("    let pdfSent = false;\n",
         "    let noteSent = false;\n",
         "    let noteSent = false;\n    let pdfSent = false;\n"),
        ('"Seshat: open a note or PDF first."', '"Seshat: open a Markdown note first."', '"Seshat: open a note or PDF first."'),
        ("noteSent, pdfSent);",
         "this.addUserBubble(question, !!req.selected_text, noteSent);",
         "this.addUserBubble(question, !!req.selected_text, noteSent, pdfSent);"),
        ("note: boolean, pdf = false)",
         "private addUserBubble(text: string, selected: boolean, note: boolean) {",
         "private addUserBubble(text: string, selected: boolean, note: boolean, pdf = false) {"),
        ("if (selected || note || pdf)", "if (selected || note) {", "if (selected || note || pdf) {"),
        ('"with open PDF"',
         '      if (note) chips.createSpan({ cls: "seshat-badge", text: "with open note" });\n',
         '      if (note) chips.createSpan({ cls: "seshat-badge", text: "with open note" });\n'
         '      if (pdf) chips.createSpan({ cls: "seshat-badge", text: "with open PDF" });\n'),
    ],
    "main.ts": [
        ("isReadable(f)) this.autoSync",
         'if (f instanceof TFile && f.extension === "md") this.autoSync.trigger();',
         "if (f instanceof TFile && isReadable(f)) this.autoSync.trigger();"),
        ("import { isReadable }",
         'import { Debouncer } from "./vault/debounce";\n',
         'import { Debouncer } from "./vault/debounce";\nimport { isReadable } from "./vault/readable";\n'),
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
        print("patched", path.relative_to(ROOT.parent))
    print("Phase 7b applied." if out else "Phase 7b: already applied.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
