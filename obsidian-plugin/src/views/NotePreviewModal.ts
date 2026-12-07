import { App, Component, MarkdownRenderer, Modal, Setting } from "obsidian";
import { NotePlan, VaultLike, planNote } from "../vault/safeWrite";

export interface PreviewRequest {
  heading: string;
  folder: string;
  name: string;
  content: string;
  vault: VaultLike;
}

export interface PreviewChoice {
  folder: string;
  name: string;
}

/** Shows exactly what would be written and where. Resolves with the chosen folder and name, or null if cancelled. */
class NotePreviewModal extends Modal {
  private folder: string;
  private name: string;
  private result: PreviewChoice | null = null;
  private comp = new Component();
  private pathEl!: HTMLElement;
  private createBtn: HTMLButtonElement | null = null;

  constructor(app: App, private req: PreviewRequest, private done: (c: PreviewChoice | null) => void) {
    super(app);
    this.folder = req.folder;
    this.name = req.name;
  }

  onOpen() {
    this.comp.load();
    this.modalEl.addClass("seshat-note-modal");
    this.titleEl.setText(this.req.heading);
    const el = this.contentEl;
    el.createEl("p", { cls: "seshat-hint", text: "Seshat will create one new note. Existing notes are never changed or replaced. Nothing is saved until you press Create." });

    new Setting(el).setName("Folder").setDesc("Inside your vault. It is created if it does not exist.").addText((t) =>
      t.setValue(this.folder).onChange((v) => {
        this.folder = v;
        this.update();
      })
    );
    new Setting(el).setName("Note name").addText((t) =>
      t.setValue(this.name).onChange((v) => {
        this.name = v;
        this.update();
      })
    );
    this.pathEl = el.createDiv("seshat-note-path");

    const tabs = el.createDiv("seshat-tabs");
    const rendered = el.createDiv("seshat-note-preview markdown-rendered");
    const raw = el.createEl("textarea", { cls: "seshat-note-raw" });
    raw.value = this.req.content;
    raw.readOnly = true;
    raw.style.display = "none";
    void MarkdownRenderer.render(this.app, this.stripFrontmatter(this.req.content), rendered, "", this.comp);
    const show = (which: "preview" | "raw") => {
      rendered.style.display = which === "preview" ? "" : "none";
      raw.style.display = which === "raw" ? "" : "none";
      b1.toggleClass("is-active", which === "preview");
      b2.toggleClass("is-active", which === "raw");
    };
    const b1 = tabs.createEl("button", { cls: "seshat-tab", text: "Preview" });
    const b2 = tabs.createEl("button", { cls: "seshat-tab", text: "Exact markdown" });
    b1.addEventListener("click", () => show("preview"));
    b2.addEventListener("click", () => show("raw"));
    show("preview");

    new Setting(el)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) => {
        b.setButtonText("Create note").setCta().onClick(() => {
          const p = this.plan();
          if (!p.ok) return;
          this.result = { folder: p.folder, name: p.name };
          this.close();
        });
        this.createBtn = b.buttonEl;
      });
    this.update();
  }

  private stripFrontmatter(md: string): string {
    return md.replace(/^---\n[\s\S]*?\n---\n/, "");
  }

  private plan(): NotePlan {
    return planNote(this.req.vault, this.folder, this.name);
  }

  private update() {
    const p = this.plan();
    this.pathEl.empty();
    if (!p.ok) {
      this.pathEl.createSpan({ cls: "seshat-note-error", text: p.error });
    } else {
      this.pathEl.createSpan({ text: "Will be saved as: " });
      this.pathEl.createEl("code", { text: p.path });
      if (p.adjusted) this.pathEl.createDiv({ cls: "seshat-hint", text: "The name was adjusted (invalid characters removed, or a note with that name already exists)." });
    }
    if (this.createBtn) this.createBtn.disabled = !p.ok;
  }

  onClose() {
    this.comp.unload();
    this.contentEl.empty();
    this.done(this.result);
  }
}

export function previewNote(app: App, req: PreviewRequest): Promise<PreviewChoice | null> {
  return new Promise((resolve) => new NotePreviewModal(app, req, resolve).open());
}
