import { App, Modal, Notice, Setting } from "obsidian";
import type SeshatPlugin from "../main";
import { errorMessage } from "../api/client";
import { badges, LatestGate, linkTarget, modeLabel, noteName, splitList, wikilink } from "../components/search";
import type { RetrievalQuery } from "../types";

/** Local search over the index. No language model and no network beyond the local engine. */
export class SearchModal extends Modal {
  private gate = new LatestGate();
  private timer: number | undefined;
  private query = "";
  private mode: NonNullable<RetrievalQuery["mode"]> = "hybrid";
  private folders = "";
  private tags = "";
  private courses = "";
  private statusEl!: HTMLElement;
  private listEl!: HTMLElement;

  constructor(app: App, private plugin: SeshatPlugin, initialQuery = "") {
    super(app);
    this.query = initialQuery;
  }

  onOpen() {
    this.modalEl.addClass("seshat-search-modal");
    this.titleEl.setText("Search notes");
    const { contentEl } = this;
    const input = contentEl.createEl("input", { cls: "seshat-search-input", type: "text", attr: { placeholder: "Search your notes by meaning or keywords…" } });
    input.value = this.query;
    input.addEventListener("input", () => {
      this.query = input.value;
      this.schedule();
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") void this.run();
    });
    window.setTimeout(() => input.focus(), 0);

    const details = contentEl.createEl("details", { cls: "seshat-search-filters" });
    details.createEl("summary", { text: "Filters" });
    new Setting(details).setName("Mode").addDropdown((d) =>
      d.addOption("hybrid", "Hybrid").addOption("keyword", "Keywords only").addOption("semantic", "Meaning only").setValue(this.mode).onChange((v) => {
        this.mode = v as typeof this.mode;
        this.schedule();
      })
    );
    new Setting(details).setName("Folders or notes").setDesc("Vault-relative, comma separated").addText((t) => t.onChange((v) => ((this.folders = v), this.schedule())));
    new Setting(details).setName("Tags").setDesc("Without #, comma separated").addText((t) => t.onChange((v) => ((this.tags = v), this.schedule())));
    new Setting(details).setName("Courses").setDesc("A folder name in the path, or `course:` in frontmatter").addText((t) => t.onChange((v) => ((this.courses = v), this.schedule())));

    this.statusEl = contentEl.createDiv({ cls: "seshat-hint seshat-search-status" });
    this.listEl = contentEl.createDiv({ cls: "seshat-search-results" });
    if (this.query) void this.run();
  }

  onClose() {
    window.clearTimeout(this.timer);
    this.gate.next(); // invalidate any request still in flight
    this.contentEl.empty();
  }

  private schedule() {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.run(), 400);
  }

  private async run() {
    window.clearTimeout(this.timer);
    const q = this.query.trim();
    const id = this.gate.next();
    if (!q) {
      this.statusEl.setText("");
      this.listEl.empty();
      return;
    }
    const vp = this.plugin.vaultPath();
    if (!vp) {
      this.statusEl.setText("Search needs a vault stored on this computer.");
      return;
    }
    this.statusEl.setText("Searching…");
    try {
      const r = await this.plugin.api.searchVault(vp, {
        query: q, mode: this.mode, folders: splitList(this.folders), tags: splitList(this.tags), courses: splitList(this.courses),
      });
      if (!this.gate.isLatest(id)) return; // a newer search superseded this one
      this.statusEl.setText([modeLabel(r), ...r.notes].join(" · "));
      this.render(r.results);
    } catch (e) {
      if (!this.gate.isLatest(id)) return;
      this.listEl.empty();
      this.statusEl.setText(errorMessage(e));
    }
  }

  private render(results: Awaited<ReturnType<typeof this.plugin.api.searchVault>>["results"]) {
    this.listEl.empty();
    if (!results.length) {
      this.listEl.createDiv({ cls: "seshat-empty", text: "No matching passages. Is the vault indexed? Try “Sync index now”." });
      return;
    }
    for (const h of results) {
      const item = this.listEl.createDiv({ cls: "seshat-hit" });
      const title = item.createDiv({ cls: "seshat-hit-title" });
      title.createSpan({ text: noteName(h.path) });
      if (h.heading) title.createSpan({ cls: "seshat-hit-heading", text: ` › ${h.heading}` });
      item.createDiv({ cls: "seshat-hit-path", text: h.path });
      item.createDiv({ cls: "seshat-hit-preview", text: h.preview });
      const meta = item.createDiv({ cls: "seshat-hit-meta" });
      for (const b of badges(h)) meta.createSpan({ cls: "seshat-badge", text: b });
      const copy = meta.createEl("a", { cls: "seshat-hit-copy", text: "Copy link" });
      copy.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void navigator.clipboard.writeText(wikilink(h.path, h.heading)).then(() => new Notice("Seshat: link copied"));
      });
      item.addEventListener("click", () => {
        void this.app.workspace.openLinkText(linkTarget(h.path, h.heading), "", false);
        this.close();
      });
    }
  }
}
