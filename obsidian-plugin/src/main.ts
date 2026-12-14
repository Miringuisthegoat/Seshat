import { Notice, Plugin, TAbstractFile, TFile, WorkspaceLeaf, addIcon } from "obsidian";
import { ICON_SESHAT, ICON_Y1, registerSeshatIcons } from "./components/icons";
import { ApiError, SeshatApi, errorMessage } from "./api/client";
import { SelectionAction, clip, selectionPrompt } from "./components/chat";
import { confirmAction } from "./components/ConfirmModal";
import { Debouncer } from "./vault/debounce";
import { isReadable } from "./vault/readable";
import { getVaultPath } from "./vault/vaultPath";
import { EngineLauncher } from "./vault/engineProcess";
import { setupEngineUi } from "./components/engineUi";
import { ChatView, VIEW_TYPE_SESHAT } from "./views/ChatView";
import { SearchModal } from "./views/SearchModal";
import { StudyView, VIEW_TYPE_STUDY } from "./views/StudyView";
import type { SourceKind } from "./components/study";
import { SeshatSettingTab } from "./views/SettingsView";
import type { NoteDraft } from "./components/noteExport";
import { saveDraft } from "./vault/saveNote";
import { previewNote } from "./views/NotePreviewModal";
import { DEFAULT_PLUGIN_SETTINGS, NotesKind, PluginSettings } from "./types";

export default class SeshatPlugin extends Plugin {
  settings: PluginSettings = { ...DEFAULT_PLUGIN_SETTINGS };
  api!: SeshatApi;
  private tab!: SeshatSettingTab;
  engine!: EngineLauncher;
  private autoSync = new Debouncer(() => void this.runAutoSync(), 5000);

  async onload() {
    await this.loadSettings();
    this.api = new SeshatApi(() => this.settings);
    this.engine = new EngineLauncher(
      () => this.settings,
      () => this.api.health().then(() => true, () => false)
    );
    setupEngineUi(this);

    registerSeshatIcons(addIcon);

    this.registerView(VIEW_TYPE_SESHAT, (leaf) => new ChatView(leaf, this));
    this.registerView(VIEW_TYPE_STUDY, (leaf) => new StudyView(leaf, this));
    this.addRibbonIcon(ICON_Y1, "Open Seshat", () => void this.activateView());
    this.addRibbonIcon(ICON_SESHAT, "Seshat study: quizzes and flashcards", () => void this.openStudy());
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
    this.addCommand({ id: "quiz-note", name: "Quiz me on this note", callback: () => void this.studyBegin("quiz", "note") });
    this.addCommand({ id: "flashcards-note", name: "Make flashcards from this note", callback: () => void this.studyBegin("cards", "note") });
    this.addCommand({
      id: "quiz-selection",
      name: "Quiz me on selected text",
      editorCallback: (editor) => void this.studyBegin("quiz", "selection", editor.getSelection()),
    });
    this.addCommand({ id: "exam-note", name: "Mock exam on this note", callback: () => void this.examBegin("note") });
    this.addCommand({
      id: "exam-selection",
      name: "Mock exam on selected text",
      editorCallback: (editor) => void this.examBegin("selection", editor.getSelection()),
    });
    for (const [id, name, action] of [
      ["selection-example", "Give an example for selected text", "example"],
      ["selection-simplify", "Simplify selected text", "simplify"],
      ["selection-compare", "Compare selected text with another concept in my vault", "compare"],
    ] as [string, string, SelectionAction][]) {
      this.addCommand({ id, name, editorCallback: (editor) => void this.selectionAction(action, editor.getSelection()) });
    }
    this.addCommand({ id: "notes-revision", name: "Revision notes from this note", callback: () => void this.notesBegin("revision", "note") });
    this.addCommand({ id: "notes-concepts", name: "Key concepts from this note", callback: () => void this.notesBegin("concepts", "note") });
    this.addCommand({ id: "notes-related", name: "Find related notes for this note", callback: () => void this.notesBegin("links", "note") });
    this.addCommand({ id: "review-cards", name: "Review due flashcards (spaced repetition)", callback: async () => (await this.openStudy())?.showTab("review") });
    this.addCommand({ id: "study-plan", name: "Study planner", callback: async () => (await this.openStudy())?.showTab("plan") });
    this.addCommand({ id: "note-connections", name: "Connections for this note (related notes, unlinked mentions, local)", callback: async () => (await this.openStudy())?.showTab("connect") });
    this.addCommand({ id: "open-study", name: "Open Seshat study (quizzes, flashcards, exams, progress)", callback: () => void this.openStudy() });
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor) => {
        const sel = editor.getSelection();
        if (!sel.trim()) return;
        menu.addItem((item) => item.setTitle("Seshat: explain selection").setIcon("book-open").onClick(() => void this.explainSelection(sel)));
        menu.addItem((item) => item.setTitle("Seshat: give an example").setIcon("lightbulb").onClick(() => void this.selectionAction("example", sel)));
        menu.addItem((item) => item.setTitle("Seshat: simplify selection").setIcon("minimize-2").onClick(() => void this.selectionAction("simplify", sel)));
        menu.addItem((item) => item.setTitle("Seshat: compare with another concept").setIcon("git-compare").onClick(() => void this.selectionAction("compare", sel)));
        menu.addItem((item) => item.setTitle("Seshat: quiz me on selection").setIcon("graduation-cap").onClick(() => void this.studyBegin("quiz", "selection", sel)));
        menu.addItem((item) => item.setTitle("Seshat: flashcards from selection").setIcon("layers").onClick(() => void this.studyBegin("cards", "selection", sel)));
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
        if (f instanceof TFile && isReadable(f)) this.autoSync.trigger();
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
    this.engine?.dispose();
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

  /** Selected-text helpers. The selection travels as temporary context for one question; it is never indexed or stored. */
  private async selectionAction(action: SelectionAction, selection: string) {
    if (!selection.trim()) return void new Notice("Seshat: select some text first.");
    const view = await this.activateView();
    if (!view) return;
    await view.ask(selectionPrompt(action, selection), { selected: clip(selection, 50_000), vaultWide: action === "compare" });
  }

  private async notesBegin(what: NotesKind, kind: SourceKind, selection?: string) {
    if (kind === "selection" && !(selection ?? "").trim()) return void new Notice("Seshat: select some text first.");
    const view = await this.openStudy();
    if (!view) return void new Notice("Seshat: could not open the study view.");
    await view.showNotes(what, kind, { selection: selection && selection.trim() ? clip(selection, 50_000) : undefined });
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

  /** Quizzes need room, so the study view opens as a tab in the main area (reusing one if it exists). */
  async openStudy(): Promise<StudyView | null> {
    const { workspace } = this.app;
    let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE_STUDY)[0] ?? null;
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE_STUDY, active: true });
    }
    await workspace.revealLeaf(leaf);
    return leaf.view instanceof StudyView ? leaf.view : null;
  }

  private async studyBegin(what: "quiz" | "cards", kind: SourceKind, selection?: string) {
    if (kind === "selection" && !(selection ?? "").trim()) return void new Notice("Seshat: select some text first.");
    // Read what the user is looking at before the study tab takes focus.
    const view = await this.openStudy();
    if (!view) return void new Notice("Seshat: could not open the study view.");
    await view.begin(what, kind, { selection: selection && selection.trim() ? clip(selection, 50_000) : undefined });
  }

  private async examBegin(kind: SourceKind, selection?: string) {
    if (kind === "selection" && !(selection ?? "").trim()) return void new Notice("Seshat: select some text first.");
    const view = await this.openStudy();
    if (!view) return void new Notice("Seshat: could not open the study view.");
    await view.showExam(kind, { selection: selection && selection.trim() ? clip(selection, 50_000) : undefined });
  }

  /**
   * The one way Seshat writes a note: show the preview, wait for approval, then create a NEW file.
   * It never overwrites or edits an existing note.
   */
  async saveDraft(draft: NoteDraft): Promise<void> {
    const res = await saveDraft(draft, {
      vault: this.app.vault,
      folder: this.settings.noteFolder,
      approve: (req) => previewNote(this.app, req),
    });
    if (res.status === "cancelled") return;
    if (res.status === "error") return void new Notice(`Seshat: ${res.message}`, 10000);
    const frag = document.createDocumentFragment();
    frag.appendChild(document.createTextNode(`Seshat: saved ${res.path}  `));
    const open = document.createElement("a");
    open.textContent = "Open";
    open.addEventListener("click", (e) => {
      e.preventDefault();
      void this.app.workspace.openLinkText(res.path, "", true);
    });
    frag.appendChild(open);
    new Notice(frag, 10000);
  }

  refreshViews() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_SESHAT)) {
      if (leaf.view instanceof ChatView) void leaf.view.refresh();
    }
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_STUDY)) {
      if (leaf.view instanceof StudyView) void leaf.view.refresh();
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
