"""Applies Phase 6a (UI redesign from the Stitch export) with small anchored edits. Idempotent; never rewrites a file wholesale.

Edits: obsidian-plugin/styles.css (adds or refreshes ONE marked block), src/views/ChatView.ts and src/views/StudyView.ts (header icon only).
If an anchor is missing the script stops BEFORE writing anything. Usage: python scripts/apply_phase6a.py   (from the project root)
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
P = ROOT / "obsidian-plugin"
START, END = "/* seshat-redesign:start", "/* seshat-redesign:end */"
css_new = (Path(__file__).parent / "phase6a_styles.css").read_text(encoding="utf-8").strip() + "\n"

TS = [
    (P / "src/views/ChatView.ts", 'class="seshat-brand-icon"' , "seshat-brand-icon", [(
        '    this.titleTextEl = header.createDiv({ cls: "seshat-title", text: "Seshat" });\n',
        '    const brand = header.createDiv("seshat-brand");\n    setIcon(brand.createSpan("seshat-brand-icon"), "book-open");\n    this.titleTextEl = brand.createDiv({ cls: "seshat-title", text: "Seshat" });\n')]),
    (P / "src/views/StudyView.ts", None, "seshat-brand-icon", [(
        '    header.createDiv({ cls: "seshat-title", text: "Seshat Study" });\n',
        '    const brand = header.createDiv("seshat-brand");\n    setIcon(brand.createSpan("seshat-brand-icon"), "graduation-cap");\n    brand.createDiv({ cls: "seshat-title", text: "Seshat Study" });\n')]),
]

writes = {}
css_path = P / "styles.css"
css = css_path.read_text(encoding="utf-8")
if START in css and END in css:
    a, b = css.index(START), css.index(END) + len(END)
    out = css[:a] + css_new.rstrip("\n") + css[b:]
    if not out.endswith("\n"):
        out += "\n"
    writes[css_path] = out
elif START in css or END in css:
    sys.exit("styles.css has only one of the two redesign markers; fix that by hand and re-run. Nothing was written.")
else:
    writes[css_path] = css.rstrip("\n") + "\n\n" + css_new

for path, _, marker, edits in TS:
    text = path.read_text(encoding="utf-8")
    if marker in text:
        continue
    for old, new in edits:
        if text.count(old) != 1:
            sys.exit(f"Anchor not found exactly once in {path.relative_to(ROOT)}:\n{old}\nNothing was written.")
        text = text.replace(old, new)
    writes[path] = text

for path, text in writes.items():
    path.write_text(text, encoding="utf-8", newline="\n")
    print("updated", path.relative_to(ROOT))
print("Phase 6a applied." if writes else "Already applied.")
