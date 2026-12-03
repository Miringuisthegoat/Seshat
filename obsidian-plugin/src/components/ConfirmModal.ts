import { App, Modal, Setting } from "obsidian";

class ConfirmModal extends Modal {
  private ok = false;
  constructor(app: App, private heading: string, private body: string, private confirmText: string, private done: (ok: boolean) => void) {
    super(app);
  }
  onOpen() {
    this.titleEl.setText(this.heading);
    this.contentEl.createEl("p", { text: this.body });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) =>
        b.setButtonText(this.confirmText).setWarning().onClick(() => {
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

export function confirmAction(app: App, heading: string, body: string, confirmText: string): Promise<boolean> {
  return new Promise((resolve) => new ConfirmModal(app, heading, body, confirmText, resolve).open());
}
