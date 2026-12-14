import { Notice } from "obsidian";
import type { StudyView } from "../views/StudyView";
import { errorMessage } from "../api/client";
import { NoteDraft, buildNotesNote, today } from "./noteExport";
import { SourceKind } from "./study";
import type { NotesKind, NotesResult } from "../types";

type Screen = "home" | "loading" | "result";

export const NOTES_KIND_LABELS: Record<NotesKind, string> = {
  revision: "Revision notes (overview, sections, key terms)",
  concepts: "Key concepts and definitions",
  links: "Related notes (suggested links)",
};
const KIND_HINT: Record<NotesKind, string> = {
  revision: "A structured set of revision notes from the material.",
  concepts: "A glossary of the terms you need to know.",
  links: "Finds other notes in your vault that relate to the open note. Uses the open note only.",
};

/** The Notes tab: turn notes into revision material. It only creates a preview; saving goes through the approval window. */
export class NotesPanel {
  kind: SourceKind = "note";
  what: NotesKind = "revision";
  private screen: Screen = "home";
  private result: NotesResult | null = null;
  private draft: NoteDraft | null = null;
  private forNote = "";

  constructor(private host: StudyView) {}

  /** Opened from a command: back to the form unless a result is being read. */
  prepare(what?: NotesKind) {
    if (what) this.what = what;
    if (this.screen !== "loading") this.screen = "home";
  }

  render(el: HTMLElement) {
    if (this.screen === "loading") {
      const box = el.createDiv("seshat-loading");
      box.createDiv({ cls: "seshat-spinner" });
      box.createDiv({ cls: "seshat-loading-title", text: this.what === "links" ? "Looking for related notes…" : "Writing your notes…" });
      box.createDiv({ cls: "seshat-hint", text: "This can take a little while." });
      return;
    }
    if (this.screen === "result" && this.result && this.draft) return this.renderResult(el, this.result, this.draft);
    this.renderHome(el);
  }

  private renderHome(el: HTMLElement) {
    const form = el.createDiv("seshat-form");
    form.createEl("h3", { text: "Notes from your notes" });
    form.createDiv({ cls: "seshat-hint", text: "Seshat writes a preview. Nothing is saved to your vault until you approve it." });
    const row = form.createDiv("seshat-form-row");
    row.createEl("label", { text: "Make" });
    const sel = row.createEl("select", { cls: "dropdown" });
    (Object.keys(NOTES_KIND_LABELS) as NotesKind[]).forEach((k) => sel.createEl("option", { value: k, text: NOTES_KIND_LABELS[k] }));
    sel.value = this.what;
    const hint = form.createDiv({ cls: "seshat-hint" });
    const detail = form.createDiv("seshat-notes-source");
    let read: () => SourceKind = () => "note";
    const paint = () => {
      hint.setText(KIND_HINT[this.what]);
      detail.empty();
      if (this.what === "links") {
        detail.createDiv({ cls: "seshat-hint", text: "Open note: " + (this.host.activeNoteName() ?? "none (open a Markdown note first)") });
        read = () => "note";
      } else {
        read = this.host.sourceControls(detail, this.kind, (k) => (this.kind = k)).read;
        this.host.modeControl(detail);
      }
      priv.setText(this.host.privacyText(read()));
    };
    const priv = form.createDiv({ cls: "seshat-hint seshat-privacy-line" });
    sel.addEventListener("change", () => {
      this.what = sel.value as NotesKind;
      paint();
    });
    paint();
    form.createEl("button", { cls: "mod-cta seshat-start", text: this.what === "links" ? "Find related notes" : "Create preview" }).addEventListener("click", () => void this.create());
  }

  async create() {
    await this.host.refreshActive();
    const vp = this.host.plugin.vaultPath();
    if (!vp) return void new Notice("Seshat: could not find the vault folder.");
    const { source, problem } = this.host.sourceFor(this.what === "links" ? "note" : this.kind);
    if (problem) return void new Notice(`Seshat: ${problem}`);
    if (this.what === "links" && !source.note) return void new Notice("Seshat: Related notes works with Markdown notes only.");
    this.forNote = this.host.activeNoteName() ?? "";
    this.screen = "loading";
    this.host.rerender();
    try {
      const r = await this.host.plugin.api.notesGenerate(vp, { ...source, kind: this.what });
      this.result = r;
      this.draft = buildNotesNote({ result: r, date: today(), noteName: this.forNote || undefined });
      this.screen = "result";
      this.host.rerender();
    } catch (e) {
      this.screen = "home";
      this.host.rerender();
      this.host.errorBox(this.host.bodyContainer(), e, () => void this.create());
    }
  }

  private renderResult(el: HTMLElement, r: NotesResult, draft: NoteDraft) {
    const head = el.createDiv("seshat-results");
    head.createEl("h3", { text: r.kind === "links" ? "Related notes" : r.title });
    head.createDiv({ cls: "seshat-hint", text: r.sent.provider ? `Sent ${r.sent.passages.length} passage(s) to ${r.sent.provider} · ${r.sent.model}. Review it, then save it if it is useful.` : "Nothing was sent to a provider." });
    r.warnings.forEach((w) => head.createDiv({ cls: "seshat-hint", text: w }));
    const body = el.createDiv("seshat-notes-preview markdown-rendered");
    if (r.kind === "links" && !r.links.length) body.createDiv({ cls: "seshat-hint", text: "No clearly related notes were found." });
    else this.host.md(body, draft.content.replace(/^---\n[\s\S]*?\n---\n/, ""));
    const nav = el.createDiv("seshat-q-nav");
    if (draft.content.trim() && !(r.kind === "links" && !r.links.length)) {
      nav.createEl("button", { cls: "mod-cta", text: "Save to vault…" }).addEventListener("click", () => void this.host.plugin.saveDraft(draft));
      nav.createEl("button", { text: "Copy markdown" }).addEventListener("click", () => {
        void navigator.clipboard.writeText(draft.content).then(
          () => new Notice("Seshat: copied."),
          (e) => new Notice(`Seshat: could not copy (${errorMessage(e)}).`)
        );
      });
    }
    nav.createEl("button", { text: "Back" }).addEventListener("click", () => {
      this.screen = "home";
      this.host.rerender();
    });
  }
}

