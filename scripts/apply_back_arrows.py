#!/usr/bin/env python3
"""Adds a back arrow to the Seshat Study header on every page except the main (Quiz) page.
Anchored, idempotent, CRLF-safe, all-or-nothing. Run from the repo root."""
import pathlib, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
VIEW = ROOT / "obsidian-plugin" / "src" / "views" / "StudyView.ts"
CSS = ROOT / "obsidian-plugin" / "styles.css"
MARK = "seshat-back"

def rw(p):
    raw = p.read_bytes().decode("utf-8")
    crlf = "\r\n" in raw
    return raw.replace("\r\n", "\n"), crlf

def save(p, text, crlf):
    p.write_bytes((text.replace("\n", "\r\n") if crlf else text).encode("utf-8"))

view, vcrlf = rw(VIEW)
css, ccrlf = rw(CSS)

if MARK in view and MARK in css:
    print("back arrows: already applied"); sys.exit(0)

ANCHOR = "  private renderTabs() {\n    this.tabsEl.empty();\n"
if ANCHOR not in view:
    print("ERROR: renderTabs anchor not found in StudyView.ts; nothing changed"); sys.exit(1)

view = view.replace(ANCHOR, "  private renderTabs() {\n    this.updateBack();\n    this.tabsEl.empty();\n", 1)

METHOD = '''  /** True on the main Seshat Study page: the Quiz tab's start screen. Everything else gets a back arrow. */
  isMainPage(): boolean {
    return this.tab === "quiz" && this.screen === "home";
  }

  /** Back arrow in the header (created on first use, shown on every page except the main one). */
  private updateBack() {
    const header = this.contentEl.querySelector<HTMLElement>(".seshat-header");
    if (!header) return;
    let btn = header.querySelector<HTMLButtonElement>(".seshat-back");
    if (!btn) {
      btn = header.createEl("button", { cls: "clickable-icon seshat-back", attr: { "aria-label": "Back to Seshat Study" } });
      setIcon(btn, "arrow-left");
      btn.addEventListener("click", () => this.goBack());
      header.insertBefore(btn, header.firstChild);
    }
    btn.toggleClass("is-hidden", this.isMainPage());
  }

  /** Same path as clicking the Quiz tab: leaves the current page for the main one. */
  goBack() {
    if (this.busy || this.isMainPage()) return;
    this.showHome("quiz");
  }

'''
view = view.replace(ANCHOR.split("\n")[0] + "\n", METHOD + ANCHOR.split("\n")[0] + "\n", 1) if False else view
idx = view.index("  private renderTabs() {")
view = view[:idx] + METHOD + view[idx:]

BLOCK = '''
/* Back arrow in the Seshat Study header (shown on every page except the main one) */
.seshat-study .seshat-header { justify-content: flex-start; gap: var(--size-2-2); }
.seshat-study .seshat-header .seshat-actions { margin-left: auto; }
.seshat-back { flex: 0 0 auto; }
.seshat-back.is-hidden { display: none; }
'''
css = css.rstrip("\n") + "\n" + BLOCK
save(VIEW, view, vcrlf); save(CSS, css, ccrlf)
print("back arrows: applied")
