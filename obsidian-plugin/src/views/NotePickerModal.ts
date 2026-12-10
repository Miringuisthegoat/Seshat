import { App, Modal, Notice } from "obsidian";
import { MAX_PICKED_NOTES, filterPaths, fileLabel, folderOf, pickedSummary, togglePick } from "../components/notePicker";

/** Pick the notes to study from. Nothing is applied until "Use these notes"; Cancel or Esc leaves the old choice untouched. */
export class NotePickerModal extends Modal {
  private picked: string[];
  private query = "";
  private listEl!: HTMLElement;
  private countEl!: HTMLElement;

  constructor(app: App, private all: string[], initial: string[], private onDone: (paths: string[]) => void) {
    super(app);
    this.picked = [...initial];
  }

  onOpen() {
    this.modalEl.addClass("seshat-search-modal");
    this.titleEl.setText("Choose notes to be tested on");
    const { contentEl } = this;
    const input = contentEl.createEl("input", { cls: "seshat-search-input", type: "text", attr: { placeholder: "Type part of a note name or folder…" } });
    input.addEventListener("input", () => {
      this.query = input.value;
      this.paintList();
    });
    window.setTimeout(() => input.focus(), 0);
    this.countEl = contentEl.createDiv({ cls: "seshat-hint seshat-picker-count" });
    this.listEl = contentEl.createDiv("seshat-picker-list");
    contentEl.createDiv({ cls: "seshat-hint", text: "Only notes Seshat has indexed can be used. If a note you chose is not picked up, run “Sync index now” first." });
    const bar = contentEl.createDiv("seshat-picker-actions");
    bar.createEl("button", { text: "Clear" }).addEventListener("click", () => {
      this.picked = [];
      this.paintList();
    });
    bar.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    bar.createEl("button", { cls: "mod-cta", text: "Use these notes" }).addEventListener("click", () => {
      this.onDone([...this.picked]);
      this.close();
    });
    this.paintList();
  }

  private paintList() {
    this.countEl.setText(pickedSummary(this.picked));
    this.listEl.empty();
    const rows = filterPaths(this.all, this.query);
    if (!rows.length) {
      this.listEl.createDiv({ cls: "seshat-hint", text: this.all.length ? "No note matches that." : "No Markdown or PDF notes found in this vault." });
      return;
    }
    for (const path of rows) {
      const row = this.listEl.createEl("label", { cls: "seshat-picker-row" });
      const box = row.createEl("input", { type: "checkbox" });
      box.checked = this.picked.includes(path);
      const text = row.createDiv("seshat-picker-text");
      text.createDiv({ cls: "seshat-picker-name", text: fileLabel(path) });
      const folder = folderOf(path);
      if (folder) text.createDiv({ cls: "seshat-hint", text: folder });
      box.addEventListener("change", () => {
        const r = togglePick(this.picked, path);
        this.picked = r.picked;
        if (r.full) {
          box.checked = false;
          new Notice(`Seshat: you can choose at most ${MAX_PICKED_NOTES} notes at once. For more, study a folder or a course instead.`);
        }
        this.countEl.setText(pickedSummary(this.picked));
      });
    }
  }
}
