#!/usr/bin/env python3
"""Seshat icon update: anchored, idempotent, all-or-nothing patch.

Run from anywhere:  python scripts\\apply_icons.py
Edits (only these lines):
  main.ts      ribbon: book-open -> Y1 scroll, graduation-cap -> Seshat; registers the icons
  ChatView.ts  tab icon + any "book-open" header icon -> Y2 scroll
  StudyView.ts tab icon + any "graduation-cap" -> Seshat
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "obsidian-plugin"
SRC = ROOT / "src"
ICON_IMPORT = 'import { ICON_SESHAT, ICON_Y1, ICON_Y2, registerSeshatIcons } from "./components/icons";'
CSS_MARK = "/* seshat-icons:brand */"


def read(p: Path):
    raw = p.read_bytes().decode("utf-8")
    nl = "\r\n" if "\r\n" in raw else "\n"
    return raw.replace("\r\n", "\n"), nl


def write(p: Path, text: str, nl: str):
    p.write_bytes(text.replace("\n", nl).encode("utf-8"))


def add_import(text: str, names: str, rel: str, errors: list, label: str) -> str:
    if "components/icons" in text:
        return text
    line = f'import {{ {names} }} from "{rel}components/icons";'
    m = re.search(r'^import .*from "obsidian";\n', text, re.M)
    if not m:
        errors.append(f'{label}: obsidian import not found')
        return text
    return text[: m.end()] + line + "\n" + text[m.end():]


def patch_main(text: str, errors: list) -> str:
    label = "main.ts"
    if "registerSeshatIcons" not in text:
        # addIcon on the obsidian import
        m = re.search(r'^import \{([^}]*)\} from "obsidian";', text, re.M)
        if not m:
            errors.append(f"{label}: obsidian import not found")
            return text
        if "addIcon" not in m.group(1):
            names = [n.strip() for n in m.group(1).split(",") if n.strip()] + ["addIcon"]
            text = text[: m.start()] + 'import { ' + ", ".join(names) + ' } from "obsidian";' + text[m.end():]
        text = add_import(text, "ICON_SESHAT, ICON_Y1, registerSeshatIcons", "./", errors, label)
        anchor = re.search(r"^(\s*)this\.registerView\(VIEW_TYPE_SESHAT", text, re.M)
        if not anchor:
            errors.append(f"{label}: registerView anchor not found")
            return text
        text = text[: anchor.start()] + f"{anchor.group(1)}registerSeshatIcons(addIcon);\n" + text[anchor.start():]
    for old, new, what in (
        ('addRibbonIcon("book-open", "Open Seshat"', 'addRibbonIcon(ICON_Y1, "Open Seshat"', "chat ribbon"),
        ('addRibbonIcon("graduation-cap", ', "addRibbonIcon(ICON_SESHAT, ", "study ribbon"),
    ):
        if old in text:
            text = text.replace(old, new, 1)
        elif new not in text:
            errors.append(f"{label}: {what} anchor not found")
    return text


def patch_chat(text: str, errors: list):
    label = "ChatView.ts"
    notes = []
    text = add_import(text, "ICON_Y2", "../", errors, label)
    n_get = len(re.findall(r'(getIcon\(\)\s*\{\s*return )"book-open"', text))
    text = re.sub(r'(getIcon\(\)\s*\{\s*return )"book-open"', r"\1ICON_Y2", text)
    if not n_get and not re.search(r"getIcon\(\)\s*\{\s*return ICON_Y2", text):
        errors.append(f"{label}: getIcon anchor not found")
    text, n_hdr = re.subn(r'(setIcon\([^,()]+(?:\([^()]*\))?,\s*)"book-open"(\s*\))', r"\1ICON_Y2\2", text)
    has_header = bool(re.search(r"setIcon\([^\n]*ICON_Y2", text))
    css_needed = False
    if not has_header:
        title = 'this.titleTextEl = header.createDiv({ cls: "seshat-title", text: "Seshat" });'
        if title in text:
            new = (
                'const brand = header.createDiv("seshat-brand");\n'
                '    setIcon(brand.createSpan("seshat-brand-icon"), ICON_Y2);\n'
                '    this.titleTextEl = brand.createDiv({ cls: "seshat-title", text: "Seshat" });'
            )
            text = text.replace(title, new, 1)
            css_needed = True
            notes.append("ChatView: no book-open header icon found, added the Y2 icon left of the title")
        else:
            notes.append("WARNING ChatView: header title line differs from the repo and no book-open header icon was found; "
                         "add setIcon(el, ICON_Y2) next to the title by hand")
    return text, css_needed, notes


def patch_study(text: str, errors: list) -> str:
    label = "StudyView.ts"
    text = add_import(text, "ICON_SESHAT", "../", errors, label)
    if '"graduation-cap"' in text:
        text = text.replace('"graduation-cap"', "ICON_SESHAT")
    elif "ICON_SESHAT" not in text.split("registerSeshatIcons", 1)[-1] and "return ICON_SESHAT" not in text:
        errors.append(f"{label}: getIcon anchor not found")
    return text


def main() -> int:
    files = {"main": SRC / "main.ts", "chat": SRC / "views" / "ChatView.ts",
             "study": SRC / "views" / "StudyView.ts", "css": ROOT / "styles.css"}
    for p in files.values():
        if not p.exists():
            print(f"ERROR: {p} not found. Run from the Seshat project folder.")
            return 1
    if not (SRC / "components" / "icons.ts").exists():
        print("ERROR: src/components/icons.ts missing. Extract the zip first.")
        return 1
    errors, notes = [], []
    out = {}
    t, nl = read(files["main"]); out["main"] = (patch_main(t, errors), nl)
    t, nl = read(files["chat"]); ct, css_needed, n = patch_chat(t, errors); out["chat"] = (ct, nl); notes += n
    t, nl = read(files["study"]); out["study"] = (patch_study(t, errors), nl)
    if css_needed:
        t, nl = read(files["css"])
        if CSS_MARK not in t:
            t = t.rstrip("\n") + (
                f"\n{CSS_MARK}\n.seshat-brand {{ display: flex; align-items: center; gap: var(--size-2-3); }}\n"
                ".seshat-brand-icon { display: inline-flex; color: var(--text-muted); }\n"
                ".seshat-brand-icon svg { width: var(--icon-m); height: var(--icon-m); }\n"
            )
        out["css"] = (t, nl)
    if errors:
        print("ABORTED, nothing was changed:")
        for e in errors:
            print("  -", e)
        return 1
    for k, (text, nl) in out.items():
        write(files[k], text, nl)
    print("Icons applied." if True else "")
    for n in notes:
        print("  -", n)
    return 0


if __name__ == "__main__":
    sys.exit(main())
