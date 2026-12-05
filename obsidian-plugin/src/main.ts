import { Notice, Plugin, TAbstractFile, TFile, WorkspaceLeaf } from "obsidian";
import { ApiError, SeshatApi, errorMessage } from "./api/client";
import { clip } from "./components/chat";
import { confirmAction } from "./components/ConfirmModal";
import { Debouncer } from "./vault/debounce";
import { getVaultPath } from "./vault/vaultPath";
import { ChatView, VIEW_TYPE_SESHAT } from "./views/ChatView";
import { SearchModal } from "./views/SearchModal";
import { SeshatSettingTab } from "./views/SettingsView";
import { DEFAULT_PLUGIN_SETTINGS, PluginSettings } from "./types";

export default class SeshatPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_PLUGIN_SETTINGS };
  api!: SeshatApi;
  private tab!: SeshatSettingTab;
  private autoSync = new Debouncer(() => void this.runAutoSync(), 5000);

  async onload() {
    await this.loadSettings();
    this.api = new SeshatApi(() => this.settings);

    this.registerView(VIEW_TYPE_SESHAT, (leaf) => new ChatView(leaf, this));
    this.addRibbonIcon("book-open", "Open Seshat", () => void this.activateView());
    this.addCommand({
      id: "ask-seshat",
      name: "Ask Seshat",
      callback: async () => (await this.activateView())?.focusInput(),
    });
    this.addCommand({
      id: "explain-selected",
      name: "Explain selected text",
      editorCallback: (editor) => void this.explainSelection(editor.getSelection()),
    });
    this.addCommand({
      id: "summarise-note",
      name: "Summarise current note",
      callback: async () =>
        (await this.activateView())?.ask("Summarise this note: the key ideas, important definitions, and anything I should remember for revision.", { forceNote: true }),
    });
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor) => {
        const sel = editor.getSelection();
        if (!sel.trim()) return;
        menu.addItem((item) => item.setTitle("Seshat: explain selection").setIcon("book-open").onClick(() => void this.explainSelection(sel)));
      })
    );
    this.addCommand({ id: "search-notes", name: "Search notes (local)", callback: () => new SearchModal(this.app, this).open() });
    this.addCommand({ id: "sync-index", name: "Sync index now", callback: () => void this.syncNow() });
    this.addCommand({ id: "rebuild-index", name: "Rebuild index", callback: () => void this.rebuildNow() });
    this.tab = new SeshatSettingTab(this.app, this);
    this.addSettingTab(this.tab);

    // Vault events fire for every file while Obsidian loads, so wait for the layout first.
    this.app.workspace.onLayoutReady(() => {
      const changed = (f: TAbstractFile) => {
        if (f instanceof TFile && f.extension === "md") this.autoSync.trigger();
      };
      this.registerEvent(this.app.vault.on("create", changed));
      this.registerEvent(this.app.vault.on("modify", changed));
      this.registerEvent(this.app.vault.on("delete", changed));
      this.registerEvent(this.app.vault.on("rename", (f) => changed(f)));
      this.autoSync.trigger(); // catch up on edits made while Obsidian was closed
    });
  }

  onunload() {
    this.autoSync.cancel();
  }

  vaultPath(): string | null {
    return getVaultPath(this.app);
  }

  /** The selection is sent as temporary context for this one question; it is never indexed or stored. */
  private async explainSelection(selection: string) {
    if (!selection.trim()) return void new Notice("Seshat: select some text first.");
    const view = await this.activateView();
    if (!view) return;
    const flat = selection.replace(/\s+/g, " ").trim();
    const quoted = flat.length > 160 ? flat.slice(0, 160).trimEnd() + "…" : flat;
    // The quoted start also helps retrieval find related notes.
    await view.ask(`Explain this in simple terms: "${quoted}"`, { selected: clip(selection, 50_000) });
  }

  private async runAutoSync() {
    if (!this.settings.autoSync) return;
    const vp = this.vaultPath();
    if (!vp) return;
    try {
      await this.api.indexSync(vp);
    } catch (e) {
      if (e instanceof ApiError && e.code === "index_busy") this.autoSync.trigger(); // try again after the current run
      // offline or indexing disabled: stay quiet
    }
    this.refreshViews();
  }

  async syncNow() {
    const vp = this.vaultPath();
    if (!vp) return void new Notice("Seshat: indexing needs a local vault folder.");
    try {
      await this.api.indexSync(vp);
      new Notice("Seshat: indexing started.");
    } catch (e) {
      new Notice(`Seshat: ${errorMessage(e)}`);
    }
    this.refreshViews();
  }

  private async rebuildNow() {
    const vp = this.vaultPath();
    if (!vp) return void new Notice("Seshat: indexing needs a local vault folder.");
    const ok = await confirmAction(this.app, "Rebuild the index?", "This deletes only Seshat's local search index and re-reads every note. Your notes are not changed.", "Rebuild");
    if (!ok) return;
    try {
      await this.api.indexRebuild(vp);
      new Notice("Seshat: rebuilding index.");
    } catch (e) {
      new Notice(`Seshat: ${errorMessage(e)}`);
    }
    this.refreshViews();
  }

  async activateView(): Promise<ChatView | null> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_SESHAT)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getRightLeaf(false);
      if (!leaf) return null;
      await leaf.setViewState({ type: VIEW_TYPE_SESHAT, active: true });
    }
    await workspace.revealLeaf(leaf);
    return leaf.view instanceof ChatView ? leaf.view : null;
  }

  refreshViews() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_SESHAT)) {
      if (leaf.view instanceof ChatView) void leaf.view.refresh();
    }
  }

  openSettings() {
    // The settings modal API is not in the public typings.
    const setting = (this.app as unknown as { setting: { open(): void; openTabById(id: string): void } }).setting;
    setting.open();
    setting.openTabById(this.manifest.id);
  }

  async loadSettings() {
    this.settings = { ...DEFAULT_PLUGIN_SETTINGS, ...(await this.loadData()) };
  }
  async saveSettings() {
    await this.saveData(this.settings);
  }
}
