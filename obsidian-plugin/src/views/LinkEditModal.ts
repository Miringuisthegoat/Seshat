import { App, Modal, Setting } from "obsidian";
import type { LinkEditRequest } from "../vault/linkEditFlow";

/** Shows exactly which lines change in which note. Resolves true only if the user presses Apply. */
class LinkEditModal extends Modal {
  private ok = false;
  constructor(app: App, private req: LinkEditRequest, private done: (ok: boolean) => void) {
    super(app);
  }
  onOpen() {
    this.modalEl.addClass("seshat-note-modal");
    this.titleEl.setText(this.req.heading);
    const el = this.contentEl;
    const where = el.createDiv("seshat-note-path");
    where.createSpan({ text: "Note: " });
    where.createEl("code", { text: this.req.path });
    el.createEl("p", { text: this.req.summary });
    el.createEl("p", { cls: "seshat-hint", text: "Only links are added. No existing text is removed or changed. Nothing is written until you press Apply." });
    const box = el.createDiv("seshat-diff");
    for (const l of this.req.diff) {
      const row = box.createDiv({ cls: `seshat-diff-line is-${l.type}` });
      row.createSpan({ cls: "seshat-diff-mark", text: l.type === "add" ? "+" : l.type === "del" ? "−" : " " });
      row.createSpan({ cls: "seshat-diff-text", text: l.text === "" ? " " : l.text });
    }
    new Setting(el)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) =>
        b.setButtonText("Apply").setCta().onClick(() => {
          this.ok = true;
          this.close();
        })
      );
  }
  onClose() {
    this.contentEl.empty();
    this.done(this.ok);
  }
}

export function confirmLinkEdit(app: App, req: LinkEditRequest): Promise<boolean> {
  return new Promise((resolve) => new LinkEditModal(app, req, resolve).open());
}
