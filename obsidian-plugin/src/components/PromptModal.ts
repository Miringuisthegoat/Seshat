import { App, Modal, Setting } from "obsidian";

class PromptModal extends Modal {
  private value: string;
  private result: string | null = null;
  constructor(app: App, private heading: string, initial: string, private done: (v: string | null) => void) {
    super(app);
    this.value = initial;
  }
  onOpen() {
    this.titleEl.setText(this.heading);
    const input = this.contentEl.createEl("input", { type: "text", cls: "seshat-prompt-input" });
    input.value = this.value;
    input.addEventListener("input", () => (this.value = input.value));
    const submit = () => {
      const v = this.value.trim();
      if (!v) return;
      this.result = v;
      this.close();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit();
    });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) => b.setButtonText("Save").setCta().onClick(submit));
    window.setTimeout(() => input.select(), 0);
  }
  onClose() {
    this.contentEl.empty();
    this.done(this.result);
  }
}

/** Resolves with the trimmed text, or null if cancelled. */
export function promptText(app: App, heading: string, initial = ""): Promise<string | null> {
  return new Promise((resolve) => new PromptModal(app, heading, initial, resolve).open());
}
