import { ItemView, MarkdownRenderer, Notice, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { ICON_SESHAT } from "../components/icons";
import type SeshatPlugin from "../main";
import { ApiError, errorMessage } from "../api/client";
import { answerModeLabel, errorNeedsSettings, formatWait, quotaState } from "../components/chat";
import { confirmAction } from "../components/ConfirmModal";
import { ExamPanel } from "../components/ExamPanel";
import { NotesPanel } from "../components/NotesPanel";
import { AnalyticsPanel } from "../components/AnalyticsPanel";
import { ConnectionsPanel } from "../components/ConnectionsPanel";
import { PlannerPanel } from "../components/PlannerPanel";
import { ReviewPanel } from "../components/ReviewPanel";
import { buildDeckNote, buildQuizReviewNote, today } from "../components/noteExport";
import { LatestGate, linkTarget, noteName } from "../components/search";
import { dropMissing, fileLabel, isPickable, pickedSummary } from "../components/notePicker";
import { NotePickerModal } from "./NotePickerModal";
import { isPdfPath, isReadable } from "../vault/readable";
import {
  AnswerInput, COUNT_CHOICES, CARD_COUNT_CHOICES, DEFAULT_TYPES, DIFFICULTY_LABELS, FlashQueue, QUESTION_TYPE_LABELS, QuizRun, RATING_KEYS, RATING_LABELS,
  SOURCE_LABELS, SourceKind, answerPayload, buildCardsRequest, buildQuizRequest, buildSource, canSubmit, inputFor, percent, privacyLine, progressHeadline,
  sessionLabel, shortDate, verdictLabel,
} from "../components/study";
import type { AnswerMode, NotesKind, DeckSummary, Difficulty, FlashCard, EngineSettings, QuestionType, QuizAnswerResult, QuizQuestion, QuizSessionSummary, Rating, StudyProgress, StudySourceRef } from "../types";

export const VIEW_TYPE_STUDY = "seshat-study-view";

type Tab = "quiz" | "cards" | "review" | "exams" | "notes" | "connect" | "plan" | "progress";
type Screen = "home" | "loading" | "quiz" | "results" | "cards" | "cards-done";

export interface BeginOptions {
  selection?: string; // temporary context from the editor; never indexed
}

/** Quizzes, flashcards and progress. Opens in the main area because a quiz needs room. */
export class StudyView extends ItemView {
  private tab: Tab = "quiz";
  private screen: Screen = "home";
  private bodyEl!: HTMLElement;
  private tabsEl!: HTMLElement;
  private engine: EngineSettings | null = null;
  private gate = new LatestGate();
  private busy = false;
  private opened = false;

  // setup form
  private quizKind: SourceKind = "note";
  private cardsKind: SourceKind = "note";
  private topic = "";
  private pickedNotes: string[] = [];
  private count = 5;
  private cardCount = 10;
  private types = new Set<QuestionType>(DEFAULT_TYPES);
  private difficulty: Difficulty = "mixed";
  private mode: AnswerMode | null = null;
  private selection: string | null = null;
  activePath: string | null = null;
  private activeContent: string | null = null;

  // running state
  private run: QuizRun | null = null;
  private input: AnswerInput | null = null;
  private queue: FlashQueue | null = null;
  private deckTitle = "";
  private flipped = false;
  private lastAnswers = new Map<string, string>(); // what the user chose, for the feedback line
  private lastDeckCards: FlashCard[] = [];
  private deckId: string | null = null; // the stored deck being reviewed (used to save the whole deck to the vault)

  private exams = new ExamPanel(this);
  private notes = new NotesPanel(this);
  private review = new ReviewPanel(this);
  private planner = new PlannerPanel(this);
  private analytics = new AnalyticsPanel(this);
  private connections = new ConnectionsPanel(this);

  constructor(leaf: WorkspaceLeaf, readonly plugin: SeshatPlugin) {
    super(leaf);
  }
  getViewType() {
    return VIEW_TYPE_STUDY;
  }
  getDisplayText() {
    return "Seshat Study";
  }
  getIcon() {
    return ICON_SESHAT;
  }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("seshat-study");
    root.tabIndex = 0;
    const header = root.createDiv("seshat-header");
    const brand = header.createDiv("seshat-brand");
    setIcon(brand.createSpan("seshat-brand-icon"), ICON_SESHAT);
    brand.createDiv({ cls: "seshat-title", text: "Seshat Study" });
    const actions = header.createDiv("seshat-actions");
    this.iconButton(actions, "settings", "Seshat settings", () => this.plugin.openSettings());
    this.tabsEl = root.createDiv("seshat-tabs");
    this.bodyEl = root.createDiv("seshat-study-body");
    this.registerDomEvent(root, "keydown", (e) => this.onKey(e));
    this.opened = true;
    void this.loadEngine();
    await this.refreshActive();
    this.render();
  }

  async onClose() {
    this.exams.dispose();
    this.gate.next(); // ignore anything still in flight
    this.contentEl.empty();
  }

  // ---------------------------------------------------------------- entry points
  /** Called by commands: set the source and start straight away with sensible defaults. */
  async begin(what: "quiz" | "cards", kind: SourceKind, opts: BeginOptions = {}) {
    if (!this.opened) await this.onOpen(); // a command can arrive before Obsidian has opened the view
    this.selection = opts.selection ?? this.selection;
    await this.refreshActive();
    this.tab = what === "quiz" ? "quiz" : "cards";
    if (what === "quiz") this.quizKind = kind;
    else this.cardsKind = kind;
    this.screen = "home";
    this.render();
    if (what === "quiz") await this.startQuiz();
    else await this.startCards();
  }

  /** Opens the Exams tab with the source preselected. Never starts an exam: time, marks and types matter. */
  async showExam(kind: SourceKind, opts: BeginOptions = {}) {
    if (!this.opened) await this.onOpen();
    this.selection = opts.selection ?? this.selection;
    await this.refreshActive();
    this.exams.kind = kind;
    this.exams.prepare();
    this.tab = "exams";
    this.screen = "home";
    this.render();
  }

  /** Opens the Notes tab on the form (never generates by itself: it sends text to a provider). */
  async showNotes(what: NotesKind, kind: SourceKind, opts: BeginOptions = {}) {
    if (!this.opened) await this.onOpen();
    this.selection = opts.selection ?? this.selection;
    await this.refreshActive();
    this.notes.kind = kind;
    this.notes.prepare(what);
    this.tab = "notes";
    this.screen = "home";
    this.render();
  }

  /** Opens the Review or Plan tab (commands use this). Never starts anything by itself. */
  async showTab(tab: "review" | "plan" | "connect") {
    if (!this.opened) await this.onOpen();
    if (tab === "review") this.review.prepare();
    else if (tab === "connect") this.connections.prepare();
    else this.planner.prepare();
    this.tab = tab;
    this.screen = "home";
    this.render();
  }

  activeNoteName(): string | null {
    return this.activePath ? noteName(this.activePath) : null;
  }

  bodyContainer(): HTMLElement {
    return this.bodyEl;
  }

  /** An open PDF sends passages, not its text; say so in the privacy line. */
  private sentKind(kind: SourceKind): SourceKind {
    return kind === "note" && isPdfPath(this.activePath) ? "notes" : kind;
  }

  privacyText(kind: SourceKind): string {
    return this.engine ? privacyLine(this.sentKind(kind), this.engine.active_provider, this.engine.model || "no model chosen") : "The engine is not reachable. Start it, then reopen this tab.";
  }

  /** Lets the Exams panel (which owns its own screens) ask for a redraw. */
  rerender() {
    this.render();
  }

  showHome(tab: Tab = "quiz") {
    this.tab = tab;
    this.screen = "home";
    this.render();
  }

  /** Re-read the connection (provider/model line) after settings changed. */
  async refresh() {
    await this.loadEngine();
    if (this.screen === "home") this.render();
  }

  private async loadEngine() {
    try {
      this.engine = await this.plugin.api.getSettings();
      if (this.mode === null) this.mode = this.engine.answer_mode;
    } catch {
      this.engine = null;
    }
  }

  async refreshActive() {
    const f = this.app.workspace.getActiveFile();
    if (f instanceof TFile && isReadable(f)) {
      this.activePath = f.path;
      try {
        this.activeContent = f.extension === "pdf" ? "" : await this.app.vault.cachedRead(f);
      } catch {
        this.activeContent = null;
      }
    } else if (!this.activePath) {
      this.activeContent = null;
    }
  }

  // ------------------------------------------------------------------ rendering
  private render() {
    this.renderTabs();
    this.bodyEl.empty();
    this.input = this.screen === "quiz" ? this.input : null;
    switch (this.screen) {
      case "home":
        if (this.tab === "quiz") this.renderQuizHome();
        else if (this.tab === "cards") this.renderCardsHome();
        else if (this.tab === "exams") this.exams.render(this.bodyEl);
        else if (this.tab === "notes") this.notes.render(this.bodyEl);
        else if (this.tab === "review") this.review.render(this.bodyEl);
        else if (this.tab === "connect") this.connections.render(this.bodyEl);
        else if (this.tab === "plan") this.planner.render(this.bodyEl);
        else {
          this.renderProgress();
          this.analytics.render(this.bodyEl);
        }
        break;
      case "loading":
        break; // filled by showLoading()
      case "quiz":
        this.renderQuestion();
        break;
      case "results":
        this.renderResults();
        break;
      case "cards":
        this.renderCard();
        break;
      case "cards-done":
        this.renderCardsDone();
        break;
    }
  }

  /** True on the main Seshat Study page: the Quiz tab's start screen. Everything else gets a back arrow. */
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

  private renderTabs() {
    this.updateBack();
    this.tabsEl.empty();
    const tabs: [Tab, string][] = [["quiz", "Quiz"], ["cards", "Flashcards"], ["review", "Review"], ["exams", "Exams"], ["notes", "Notes"], ["connect", "Connect"], ["plan", "Plan"], ["progress", "Progress"]];
    for (const [id, label] of tabs) {
      const b = this.tabsEl.createEl("button", { cls: "seshat-tab" + (this.tab === id ? " is-active" : ""), text: label });
      b.addEventListener("click", () => {
        if (this.busy) return;
        this.showHome(id);
      });
    }
  }

  md(el: HTMLElement, text: string) {
    void MarkdownRenderer.render(this.app, text, el, this.activePath ?? "", this);
  }

  iconButton(parent: HTMLElement, icon: string, label: string, onClick: () => void): HTMLButtonElement {
    const b = parent.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
    setIcon(b, icon);
    b.addEventListener("click", onClick);
    return b;
  }

  private showLoading(text: string, detail: string) {
    this.screen = "loading";
    this.renderTabs();
    this.bodyEl.empty();
    const box = this.bodyEl.createDiv("seshat-loading");
    box.createDiv({ cls: "seshat-spinner" });
    box.createDiv({ cls: "seshat-loading-title", text });
    box.createDiv({ cls: "seshat-hint", text: detail });
  }

  /** Same states as chat: quota/rate limit with a countdown, settings shortcut, plain message otherwise. */
  errorBox(parent: HTMLElement, e: unknown, retry?: () => void) {
    const code = e instanceof ApiError ? e.code : "error";
    const message = errorMessage(e);
    const quota = quotaState(code, e instanceof ApiError ? e.retryAfter : undefined);
    const box = parent.createDiv("seshat-study-error");
    if (quota) {
      box.addClass("is-quota");
      box.createDiv({ cls: "seshat-quota-title", text: quota.title });
      box.createDiv({ cls: "seshat-hint", text: message });
      box.createDiv({ cls: "seshat-hint", text: quota.hint });
    } else {
      box.createDiv({ cls: "seshat-error", text: message });
    }
    const row = box.createDiv("seshat-quota-row");
    if (errorNeedsSettings(code) || quota) {
      row.createEl("button", { cls: "seshat-link-btn", text: "Open Seshat settings" }).addEventListener("click", () => this.plugin.openSettings());
    }
    if (retry) {
      const btn = row.createEl("button", { text: "Try again" });
      btn.addEventListener("click", retry);
      if (quota?.waitSeconds) {
        btn.disabled = true;
        const label = row.createSpan({ cls: "seshat-quota-timer", text: `Wait ${formatWait(quota.waitSeconds)}` });
        const end = Date.now() + quota.waitSeconds * 1000;
        const id = window.setInterval(() => {
          const left = Math.ceil((end - Date.now()) / 1000);
          if (left <= 0 || !row.isConnected) {
            window.clearInterval(id);
            if (row.isConnected) {
              btn.disabled = false;
              label.setText("You can retry now.");
            }
          } else label.setText(`Wait ${formatWait(left)}`);
        }, 1000);
      }
    }
    return box;
  }

  sources(parent: HTMLElement, sources: StudySourceRef[], grounded: boolean) {
    const row = parent.createDiv("seshat-q-sources");
    if (!sources.length) {
      row.createSpan({ cls: "seshat-hint", text: grounded ? "" : "General knowledge, not from your notes." });
      return;
    }
    row.createSpan({ cls: "seshat-hint", text: "From: " });
    sources.forEach((s, i) => {
      const a = row.createEl("a", { cls: "seshat-source", text: noteName(s.path) + (s.heading ? ` › ${s.heading}` : "") });
      a.addEventListener("click", (e) => {
        e.preventDefault();
        void this.app.workspace.openLinkText(linkTarget(s.path, s.heading), "", e.ctrlKey || e.metaKey);
      });
      if (i < sources.length - 1) row.createSpan({ text: ", " });
    });
  }

  // -------------------------------------------------------------- setup forms
  private sourceKinds(): SourceKind[] {
    const kinds: SourceKind[] = ["note", "notes", "topic", "folder", "course", "tag"];
    return this.selection ? ["selection", ...kinds] : kinds;
  }

  sourceControls(parent: HTMLElement, kind: SourceKind, setKind: (k: SourceKind) => void): { read: () => SourceKind } {
    const row = parent.createDiv("seshat-form-row");
    row.createEl("label", { text: "Study from" });
    const sel = row.createEl("select", { cls: "dropdown" });
    for (const k of this.sourceKinds()) sel.createEl("option", { value: k, text: SOURCE_LABELS[k] });
    sel.value = kind;
    const detail = parent.createDiv("seshat-form-row");
    const paint = () => {
      detail.empty();
      const k = sel.value as SourceKind;
      if (k === "topic" || k === "course" || k === "tag") {
        const placeholder = k === "topic" ? "e.g. page replacement" : k === "course" ? "e.g. SIT 101" : "e.g. SIT101";
        const inp = detail.createEl("input", { type: "text", cls: "seshat-form-input", attr: { placeholder } });
        inp.value = this.topic;
        inp.addEventListener("input", () => (this.topic = inp.value));
      } else if (k === "notes") {
        const box = detail.createDiv("seshat-picked");
        const list = box.createDiv("seshat-picked-list");
        const drawList = () => {
          list.empty();
          if (!this.pickedNotes.length) {
            list.createDiv({ cls: "seshat-hint", text: pickedSummary([]) });
            return;
          }
          for (const p of this.pickedNotes) {
            const chip = list.createDiv("seshat-picked-chip");
            chip.createSpan({ text: fileLabel(p), attr: { title: p } });
            const x = chip.createEl("button", { cls: "seshat-picked-remove", text: "\u00d7", attr: { "aria-label": `Remove ${fileLabel(p)}` } });
            x.addEventListener("click", () => {
              this.pickedNotes = this.pickedNotes.filter((q) => q !== p);
              drawList();
            });
          }
        };
        const choose = box.createEl("button", { text: "Choose notes\u2026" });
        box.insertBefore(choose, list);
        choose.addEventListener("click", () => {
          const all = this.app.vault.getFiles().map((f) => f.path).filter(isPickable);
          this.pickedNotes = dropMissing(this.pickedNotes, all);
          new NotePickerModal(this.app, all, this.pickedNotes, (paths) => {
            this.pickedNotes = paths;
            drawList();
          }).open();
        });
        drawList();
      } else if (k === "note") {
        detail.createDiv({ cls: "seshat-hint", text: this.activePath ? `Open note: ${noteName(this.activePath)}` : "No note or PDF is open." });
      } else if (k === "selection") {
        const n = (this.selection ?? "").length;
        detail.createDiv({ cls: "seshat-hint", text: `Selected text (${n.toLocaleString()} characters). It is used once and never indexed.` });
      } else if (k === "folder") {
        const i = this.activePath ? this.activePath.lastIndexOf("/") : -1;
        detail.createDiv({ cls: "seshat-hint", text: i > 0 && this.activePath ? `Folder: ${this.activePath.slice(0, i)}` : "Open a note inside a folder." });
      }
    };
    sel.addEventListener("change", () => {
      setKind(sel.value as SourceKind);
      paint();
    });
    paint();
    return { read: () => sel.value as SourceKind };
  }

  modeControl(parent: HTMLElement) {
    const row = parent.createDiv("seshat-form-row");
    row.createEl("label", { text: "Questions come from" });
    const sel = row.createEl("select", { cls: "dropdown" });
    sel.createEl("option", { value: "vault_only", text: answerModeLabel("vault_only") + " (only your notes)" });
    sel.createEl("option", { value: "extended", text: answerModeLabel("extended") + " (may add general knowledge, labelled)" });
    sel.value = this.mode ?? "vault_only";
    sel.addEventListener("change", () => (this.mode = sel.value as AnswerMode));
  }

  privacy(parent: HTMLElement, kind: () => SourceKind) {
    const el = parent.createDiv({ cls: "seshat-hint seshat-privacy-line" });
    el.setText(this.engine ? privacyLine(this.sentKind(kind()), this.engine.active_provider, this.engine.model || "no model chosen") : "The engine is not reachable. Start it, then reopen this tab.");
    return el;
  }

  private renderQuizHome() {
    const el = this.bodyEl;
    const form = el.createDiv("seshat-form");
    form.createEl("h3", { text: "New quiz" });
    const src = this.sourceControls(form, this.quizKind, (k) => (this.quizKind = k));
    const nRow = form.createDiv("seshat-form-row");
    nRow.createEl("label", { text: "Questions" });
    const nSel = nRow.createEl("select", { cls: "dropdown" });
    for (const n of COUNT_CHOICES) nSel.createEl("option", { value: String(n), text: String(n) });
    nSel.value = String(this.count);
    nSel.addEventListener("change", () => (this.count = Number(nSel.value)));
    const dRow = form.createDiv("seshat-form-row");
    dRow.createEl("label", { text: "Difficulty" });
    const dSel = dRow.createEl("select", { cls: "dropdown" });
    (Object.keys(DIFFICULTY_LABELS) as Difficulty[]).forEach((d) => dSel.createEl("option", { value: d, text: DIFFICULTY_LABELS[d] }));
    dSel.value = this.difficulty;
    dSel.addEventListener("change", () => (this.difficulty = dSel.value as Difficulty));
    const tRow = form.createDiv("seshat-form-row seshat-types");
    tRow.createEl("label", { text: "Question types" });
    const box = tRow.createDiv("seshat-type-list");
    (Object.keys(QUESTION_TYPE_LABELS) as QuestionType[]).forEach((t) => {
      const l = box.createEl("label", { cls: "seshat-check" });
      const c = l.createEl("input", { type: "checkbox" });
      c.checked = this.types.has(t);
      c.addEventListener("change", () => (c.checked ? this.types.add(t) : this.types.delete(t)));
      l.createSpan({ text: QUESTION_TYPE_LABELS[t] });
    });
    this.modeControl(form);
    this.privacy(form, src.read);
    const go = form.createEl("button", { cls: "mod-cta seshat-start", text: "Start quiz" });
    go.addEventListener("click", () => void this.startQuiz());
    this.renderQuizList(el);
  }

  private renderQuizList(parent: HTMLElement) {
    const box = parent.createDiv("seshat-list");
    box.createEl("h3", { text: "Previous quizzes" });
    const vp = this.plugin.vaultPath();
    if (!vp) return;
    const body = box.createDiv();
    body.createDiv({ cls: "seshat-hint", text: "Loading…" });
    const my = this.gate.next();
    this.plugin.api
      .quizSessions(vp)
      .then((rows) => {
        if (!this.gate.isLatest(my) || !body.isConnected) return;
        body.empty();
        if (!rows.length) return void body.createDiv({ cls: "seshat-hint", text: "None yet. Start one above." });
        rows.forEach((r) => this.sessionRow(body, r));
      })
      .catch((e) => {
        if (!body.isConnected) return;
        body.empty();
        body.createDiv({ cls: "seshat-hint", text: `Could not load quizzes: ${errorMessage(e)}` });
      });
  }

  private sessionRow(parent: HTMLElement, s: QuizSessionSummary) {
    const row = parent.createDiv("seshat-list-row");
    const info = row.createDiv("seshat-list-info");
    info.createDiv({ cls: "seshat-list-title", text: sessionLabel(s) });
    info.createDiv({ cls: "seshat-hint", text: `${shortDate(s.created_at)}${s.model ? " · " + s.model : ""}` });
    const done = s.answered >= s.total;
    row.createEl("button", { text: done ? "Review" : "Resume" }).addEventListener("click", () => void this.openSession(s.id));
    this.iconButton(row, "trash-2", "Delete quiz", async () => {
      const vp = this.plugin.vaultPath();
      if (!vp || !(await confirmAction(this.app, "Delete this quiz?", "Its questions and your answers are removed from Seshat's local study data. Your notes are not touched.", "Delete"))) return;
      try {
        await this.plugin.api.quizDelete(vp, s.id);
        this.render();
      } catch (e) {
        new Notice(`Seshat: ${errorMessage(e)}`);
      }
    });
  }

  private renderCardsHome() {
    const el = this.bodyEl;
    const form = el.createDiv("seshat-form");
    form.createEl("h3", { text: "New flashcard deck" });
    const src = this.sourceControls(form, this.cardsKind, (k) => (this.cardsKind = k));
    const nRow = form.createDiv("seshat-form-row");
    nRow.createEl("label", { text: "Cards" });
    const nSel = nRow.createEl("select", { cls: "dropdown" });
    for (const n of CARD_COUNT_CHOICES) nSel.createEl("option", { value: String(n), text: String(n) });
    nSel.value = String(this.cardCount);
    nSel.addEventListener("change", () => (this.cardCount = Number(nSel.value)));
    this.modeControl(form);
    this.privacy(form, src.read);
    form.createEl("button", { cls: "mod-cta seshat-start", text: "Make flashcards" }).addEventListener("click", () => void this.startCards());
    const box = el.createDiv("seshat-list");
    box.createEl("h3", { text: "Your decks" });
    const vp = this.plugin.vaultPath();
    if (!vp) return;
    const body = box.createDiv();
    body.createDiv({ cls: "seshat-hint", text: "Loading…" });
    this.plugin.api
      .decks(vp)
      .then((rows) => {
        if (!body.isConnected) return;
        body.empty();
        if (!rows.length) return void body.createDiv({ cls: "seshat-hint", text: "None yet. Make one above." });
        rows.forEach((d) => this.deckRow(body, d));
      })
      .catch((e) => {
        if (body.isConnected) {
          body.empty();
          body.createDiv({ cls: "seshat-hint", text: `Could not load decks: ${errorMessage(e)}` });
        }
      });
  }

  private deckRow(parent: HTMLElement, d: DeckSummary) {
    const row = parent.createDiv("seshat-list-row");
    const info = row.createDiv("seshat-list-info");
    info.createDiv({ cls: "seshat-list-title", text: `${d.title} · ${d.cards} cards` });
    info.createDiv({ cls: "seshat-hint", text: `${shortDate(d.created_at)} · ${d.reviewed}/${d.cards} reviewed` });
    row.createEl("button", { text: "Review" }).addEventListener("click", () => void this.openDeck(d.id));
    this.iconButton(row, "file-down", "Save deck to vault as a note", () => void this.saveDeck(d.id));
    this.iconButton(row, "trash-2", "Delete deck", async () => {
      const vp = this.plugin.vaultPath();
      if (!vp || !(await confirmAction(this.app, "Delete this deck?", "The cards and your ratings are removed from Seshat's local study data. Your notes are not touched.", "Delete"))) return;
      try {
        await this.plugin.api.deckDelete(vp, d.id);
        this.render();
      } catch (e) {
        new Notice(`Seshat: ${errorMessage(e)}`);
      }
    });
  }

  // ------------------------------------------------------------------ quiz flow
  sourceFor(kind: SourceKind) {
    return buildSource(kind, { topic: this.topic, activePath: this.activePath, activeContent: this.activeContent, selection: this.selection, mode: this.mode ?? "vault_only", paths: this.pickedNotes });
  }

  private async startQuiz() {
    if (this.busy) return;
    await this.refreshActive();
    const vp = this.plugin.vaultPath();
    if (!vp) return void new Notice("Seshat: could not find the vault folder.");
    const { source, problem } = this.sourceFor(this.quizKind);
    if (problem) return void new Notice(`Seshat: ${problem}`);
    const req = buildQuizRequest(source, this.count, [...this.types], this.difficulty);
    if ("problem" in req) return void new Notice(`Seshat: ${req.problem}`);
    const retry = () => void this.startQuiz();
    await this.generate(`Writing ${req.num_questions} questions…`, this.quizKind, async () => {
      const r = await this.plugin.api.quizGenerate(vp, req);
      this.run = new QuizRun(r.session_id, r.title, r.questions);
      this.input = null;
      this.screen = "quiz";
      this.render();
      if (r.warnings.length) new Notice(`Seshat: ${r.warnings[0]}`, 8000);
    }, retry);
  }

  private async generate(title: string, kind: SourceKind, work: () => Promise<void>, retry: () => void) {
    this.busy = true;
    const my = this.gate.next();
    this.showLoading(title, this.engine ? privacyLine(this.sentKind(kind), this.engine.active_provider, this.engine.model || "no model chosen") : "Contacting the model…");
    try {
      await work();
    } catch (e) {
      if (!this.gate.isLatest(my)) return;
      this.screen = "home";
      this.render();
      this.errorBox(this.bodyEl, e, retry);
    } finally {
      this.busy = false;
    }
  }

  private async openSession(id: string) {
    const vp = this.plugin.vaultPath();
    if (!vp || this.busy) return;
    try {
      this.run = QuizRun.fromSession(await this.plugin.api.quizSession(vp, id));
      this.input = null;
      this.screen = this.run.finished ? "results" : "quiz";
      this.render();
    } catch (e) {
      new Notice(`Seshat: ${errorMessage(e)}`);
    }
  }

  private renderQuestion() {
    const run = this.run;
    const q = run?.current();
    if (!run || !q) {
      this.screen = "results";
      return this.renderResults();
    }
    const el = this.bodyEl;
    const top = el.createDiv("seshat-q-top");
    top.createDiv({ cls: "seshat-hint", text: `${run.title} · Question ${run.position + 1} of ${run.total}` });
    const bar = top.createEl("progress", { cls: "seshat-progress" });
    bar.max = run.total;
    bar.value = run.position + (run.currentDone ? 1 : 0);
    const card = el.createDiv("seshat-q-card");
    const meta = card.createDiv("seshat-q-meta");
    meta.createSpan({ cls: "seshat-badge", text: QUESTION_TYPE_LABELS[q.type] });
    meta.createSpan({ cls: "seshat-badge", text: q.difficulty });
    if (q.topic) meta.createSpan({ cls: "seshat-badge", text: q.topic });
    if (!q.grounded) meta.createSpan({ cls: "seshat-badge is-general", text: "General knowledge" });
    this.md(card.createDiv("seshat-q-prompt"), q.prompt);

    const done = run.outcomes.get(q.id);
    if (done) {
      this.renderChoicesLocked(card, q, done);
      this.renderFeedback(el, q, done);
      const nav = el.createDiv("seshat-q-nav");
      const last = run.position >= run.total - 1 || [...run.questions].every((x) => run.outcomes.has(x.id));
      nav.createEl("button", { cls: "mod-cta", text: last ? "See results" : "Next question" }).addEventListener("click", () => {
        run.next();
        this.screen = run.finished ? "results" : "quiz";
        this.input = null;
        this.render();
      });
      return;
    }

    this.input = this.input ?? inputFor(q);
    const err = el.createDiv("seshat-q-err");
    const submit = el.createEl("button", { cls: "mod-cta", text: "Submit answer" });
    const sync = () => (submit.disabled = !this.input || !canSubmit(this.input));
    this.renderInputs(card, q, sync);
    const nav = el.createDiv("seshat-q-nav");
    nav.appendChild(submit);
    const reveal = nav.createEl("button", { text: "Show answer (counts as incorrect)" });
    sync();
    submit.addEventListener("click", () => void this.submitAnswer(q, err, [submit, reveal]));
    reveal.addEventListener("click", () => void this.revealAnswer(q, err, [submit, reveal]));
  }

  private renderInputs(card: HTMLElement, q: QuizQuestion, sync: () => void) {
    const input = this.input as AnswerInput;
    const area = card.createDiv("seshat-q-inputs");
    if (q.type === "mcq" && input.kind === "mcq") {
      q.options.forEach((opt, i) => {
        const l = area.createEl("label", { cls: "seshat-option" });
        const r = l.createEl("input", { type: "radio", attr: { name: "seshat-mcq" } });
        r.checked = input.index === i;
        r.addEventListener("change", () => {
          input.index = i;
          sync();
        });
        l.createSpan({ cls: "seshat-option-letter", text: "ABCDE"[i] + "." });
        l.createSpan({ text: opt });
      });
    } else if (q.type === "true_false" && input.kind === "true_false") {
      const row = area.createDiv("seshat-tf");
      for (const v of [true, false]) {
        const b = row.createEl("button", { cls: "seshat-tf-btn" + (input.value === v ? " is-selected" : ""), text: v ? "True" : "False" });
        b.addEventListener("click", () => {
          input.value = v;
          row.querySelectorAll(".seshat-tf-btn").forEach((x) => x.removeClass("is-selected"));
          b.addClass("is-selected");
          sync();
        });
      }
    } else if (input.kind === "text") {
      const ta = area.createEl("textarea", { cls: "seshat-q-text", attr: { rows: "5", placeholder: "Type your answer…" } });
      ta.value = input.text;
      ta.addEventListener("input", () => {
        input.text = ta.value;
        sync();
      });
      ta.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          (this.bodyEl.querySelector(".mod-cta") as HTMLButtonElement | null)?.click();
        }
      });
    }
  }

  private renderChoicesLocked(card: HTMLElement, q: QuizQuestion, r: QuizAnswerResult) {
    const attempt = q.attempt;
    const shown = this.shownAnswer(q, r, attempt?.answer);
    if (!shown) return;
    card.createDiv({ cls: "seshat-your-answer" }).setText(`Your answer: ${shown}`);
  }

  private shownAnswer(q: QuizQuestion, r: QuizAnswerResult, stored?: string): string {
    if (r.revealed) return "";
    if (stored) return stored;
    return this.lastAnswers.get(q.id) ?? "";
  }

  private async submitAnswer(q: QuizQuestion, err: HTMLElement, buttons: HTMLButtonElement[]) {
    const vp = this.plugin.vaultPath();
    const run = this.run;
    if (!vp || !run || !this.input || !canSubmit(this.input) || this.busy) return;
    this.busy = true;
    err.empty();
    buttons.forEach((b) => (b.disabled = true));
    const payload = answerPayload(this.input);
    const text = q.type === "mcq" ? q.options[payload as number] : String(payload);
    if (q.type === "short_answer" || q.type === "definition" || q.type === "application") buttons[0].setText("Marking…");
    try {
      const r = await this.plugin.api.quizAnswer(vp, run.sessionId, q.id, payload);
      this.lastAnswers.set(q.id, text);
      run.record(r);
      this.input = null;
      this.render();
    } catch (e) {
      await this.recoverFromAnswerError(e, err, buttons, () => void this.submitAnswer(q, err, buttons));
    } finally {
      this.busy = false;
    }
  }

  private async revealAnswer(q: QuizQuestion, err: HTMLElement, buttons: HTMLButtonElement[]) {
    const vp = this.plugin.vaultPath();
    const run = this.run;
    if (!vp || !run || this.busy) return;
    this.busy = true;
    err.empty();
    buttons.forEach((b) => (b.disabled = true));
    try {
      run.record(await this.plugin.api.quizReveal(vp, run.sessionId, q.id));
      this.input = null;
      this.render();
    } catch (e) {
      await this.recoverFromAnswerError(e, err, buttons, () => void this.revealAnswer(q, err, buttons));
    } finally {
      this.busy = false;
    }
  }

  private async recoverFromAnswerError(e: unknown, err: HTMLElement, buttons: HTMLButtonElement[], retry: () => void) {
    const vp = this.plugin.vaultPath();
    if (e instanceof ApiError && e.code === "already_answered" && vp && this.run) {
      // Answered elsewhere (another window): reload the stored quiz and carry on from there.
      try {
        this.run = QuizRun.fromSession(await this.plugin.api.quizSession(vp, this.run.sessionId));
        this.input = null;
        this.screen = this.run.finished ? "results" : "quiz";
        this.render();
        return;
      } catch {
        /* fall through to the normal error */
      }
    }
    buttons.forEach((b) => (b.disabled = false));
    this.errorBox(err, e, retry);
  }

  private renderFeedback(parent: HTMLElement, q: QuizQuestion, r: QuizAnswerResult) {
    const box = parent.createDiv(`seshat-feedback is-${r.verdict}`);
    const head = box.createDiv("seshat-feedback-head");
    head.createSpan({ cls: "seshat-verdict", text: verdictLabel(r.verdict, !!r.revealed) });
    if (!r.revealed && q.type !== "mcq" && q.type !== "true_false") head.createSpan({ cls: "seshat-hint", text: ` ${percent(r.score)}` });
    if (r.feedback && !r.revealed) this.md(box.createDiv("seshat-feedback-text"), r.feedback);
    const ans = box.createDiv("seshat-correct");
    ans.createEl("strong", { text: "Answer: " });
    this.md(ans.createSpan(), r.correct_answer);
    if (r.missing_points?.length) {
      box.createDiv({ cls: "seshat-hint", text: "You missed:" });
      const ul = box.createEl("ul");
      r.missing_points.forEach((m) => ul.createEl("li", { text: m }));
    } else if (r.key_points?.length && r.verdict !== "correct") {
      box.createDiv({ cls: "seshat-hint", text: "Key points:" });
      const ul = box.createEl("ul");
      r.key_points.forEach((m) => ul.createEl("li", { text: m }));
    }
    if (r.explanation) this.md(box.createDiv("seshat-explanation"), r.explanation);
    this.sources(box, r.sources, r.grounded);
  }

  private renderResults() {
    const run = this.run;
    const el = this.bodyEl;
    if (!run) return void this.showHome("quiz");
    const s = run.summary();
    const head = el.createDiv("seshat-results");
    head.createEl("h3", { text: run.title });
    head.createDiv({ cls: "seshat-score", text: percent(s.percent) });
    head.createDiv({ cls: "seshat-hint", text: `${s.correct} correct · ${s.partial} partly · ${s.incorrect} incorrect · ${s.answered}/${s.total} answered` });
    const missed = run.missedTopics();
    if (missed.length) head.createDiv({ cls: "seshat-hint", text: `Worth another look: ${missed.slice(0, 5).join(", ")}` });
    el.createEl("h4", { text: "Review" });
    for (const q of run.questions) {
      const r = run.outcomes.get(q.id);
      const d = el.createEl("details", { cls: "seshat-review" });
      const sum = d.createEl("summary");
      sum.createSpan({ cls: `seshat-dot-verdict is-${r ? r.verdict : "none"}` });
      sum.createSpan({ text: ` ${q.index + 1}. ${q.prompt.replace(/\s+/g, " ").slice(0, 90)}${q.prompt.length > 90 ? "…" : ""}` });
      const body = d.createDiv("seshat-review-body");
      this.md(body.createDiv(), q.prompt);
      if (r) this.renderFeedback(body, q, r);
      else body.createDiv({ cls: "seshat-hint", text: "Not answered." });
    }
    const nav = el.createDiv("seshat-q-nav");
    nav.createEl("button", { cls: "mod-cta", text: "New quiz" }).addEventListener("click", () => this.showHome("quiz"));
    nav.createEl("button", { text: "Save review as note" }).addEventListener("click", () => void this.saveQuizReview());
    nav.createEl("button", { text: "See progress" }).addEventListener("click", () => this.showHome("progress"));
  }

  // ------------------------------------------------------------ saving to the vault
  private modelLabel(): string | null {
    return this.engine ? `${this.engine.active_provider} · ${this.engine.model || "no model"}` : null;
  }

  /** Loads the whole stored deck (not just the cards left in this sitting), then asks before writing anything. */
  private async saveDeck(id: string) {
    const vp = this.plugin.vaultPath();
    if (!vp || this.busy) return;
    try {
      const d = await this.plugin.api.deck(vp, id);
      const st = this.plugin.settings;
      await this.plugin.saveDraft(buildDeckNote({ title: d.deck.title, cards: d.cards, date: today(), model: this.modelLabel(), format: st.cardFormat, tag: st.cardTag }));
    } catch (e) {
      new Notice(`Seshat: ${errorMessage(e)}`);
    }
  }

  private async saveQuizReview() {
    const run = this.run;
    if (!run) return;
    const answers = new Map<string, string>();
    for (const q of run.questions) {
      const mine = this.lastAnswers.get(q.id) ?? (q.type === "mcq" || q.type === "true_false" ? "" : q.attempt?.answer ?? "");
      if (mine) answers.set(q.id, mine);
    }
    await this.plugin.saveDraft(buildQuizReviewNote({ title: run.title, questions: run.questions, outcomes: run.outcomes, answers, date: today(), model: this.modelLabel(), tag: "quiz" }));
  }

  // ----------------------------------------------------------------- flashcards
  private async startCards() {
    if (this.busy) return;
    await this.refreshActive();
    const vp = this.plugin.vaultPath();
    if (!vp) return void new Notice("Seshat: could not find the vault folder.");
    const { source, problem } = this.sourceFor(this.cardsKind);
    if (problem) return void new Notice(`Seshat: ${problem}`);
    const req = buildCardsRequest(source, this.cardCount);
    await this.generate(`Writing ${req.num_cards} flashcards…`, this.cardsKind, async () => {
      const r = await this.plugin.api.cardsGenerate(vp, req);
      this.startQueue(r.title, r.cards, r.deck_id);
      if (r.warnings.length) new Notice(`Seshat: ${r.warnings[0]}`, 8000);
    }, () => void this.startCards());
  }

  private async openDeck(id: string) {
    const vp = this.plugin.vaultPath();
    if (!vp || this.busy) return;
    try {
      const d = await this.plugin.api.deck(vp, id);
      this.startQueue(d.deck.title, d.cards, id);
    } catch (e) {
      new Notice(`Seshat: ${errorMessage(e)}`);
    }
  }

  private startQueue(title: string, cards: FlashCard[], deckId?: string) {
    if (deckId) this.deckId = deckId;
    this.deckTitle = title;
    this.lastDeckCards = cards;
    this.queue = new FlashQueue(cards);
    this.flipped = false;
    this.screen = "cards";
    this.render();
    this.contentEl.focus();
  }

  private renderCard() {
    const q = this.queue;
    const c = q?.current();
    if (!q || !c) {
      this.screen = "cards-done";
      return this.renderCardsDone();
    }
    const el = this.bodyEl;
    const top = el.createDiv("seshat-q-top");
    top.createDiv({ cls: "seshat-hint", text: `${this.deckTitle} · ${q.remaining} left` });
    const bar = top.createEl("progress", { cls: "seshat-progress" });
    bar.max = q.totalCards;
    bar.value = q.totalCards - Math.min(q.remaining, q.totalCards);
    const card = el.createDiv("seshat-flash" + (this.flipped ? " is-flipped" : ""));
    const meta = card.createDiv("seshat-q-meta");
    if (c.topic) meta.createSpan({ cls: "seshat-badge", text: c.topic });
    if (!c.grounded) meta.createSpan({ cls: "seshat-badge is-general", text: "General knowledge" });
    this.md(card.createDiv("seshat-flash-front"), c.front);
    if (!this.flipped) {
      if (c.hint) {
        const h = card.createEl("details", { cls: "seshat-hint-box" });
        h.createEl("summary", { text: "Hint" });
        h.createDiv({ text: c.hint });
      }
      const nav = el.createDiv("seshat-q-nav");
      nav.createEl("button", { cls: "mod-cta", text: "Show answer" }).addEventListener("click", () => {
        this.flipped = true;
        this.render();
      });
      el.createDiv({ cls: "seshat-hint", text: "Think of your answer first. Space shows it." });
      return;
    }
    card.createEl("hr");
    this.md(card.createDiv("seshat-flash-back"), c.back);
    this.sources(card, c.sources, c.grounded);
    el.createDiv({ cls: "seshat-hint", text: "How well did you know it?" });
    const row = el.createDiv("seshat-rate");
    (Object.keys(RATING_LABELS) as Rating[]).forEach((r, i) => {
      const b = row.createEl("button", { cls: `seshat-rate-btn is-${r}`, text: `${RATING_LABELS[r]} (${i + 1})` });
      b.addEventListener("click", () => void this.rate(r));
    });
  }

  private async rate(r: Rating) {
    const q = this.queue;
    const c = q?.current();
    const vp = this.plugin.vaultPath();
    if (!q || !c || !vp || this.busy) return;
    this.busy = true;
    try {
      await this.plugin.api.cardReview(vp, c.id, r);
      q.rate(r);
      this.flipped = false;
      this.render();
    } catch (e) {
      new Notice(`Seshat: could not save the rating (${errorMessage(e)})`);
    } finally {
      this.busy = false;
    }
  }

  private renderCardsDone() {
    const q = this.queue;
    const el = this.bodyEl;
    const box = el.createDiv("seshat-results");
    box.createEl("h3", { text: this.deckTitle || "Deck finished" });
    if (q) {
      const c = q.counts();
      box.createDiv({ cls: "seshat-hint", text: `${q.totalCards} cards · ${q.reviews} reviews · again ${c.again} · hard ${c.hard} · good ${c.good} · easy ${c.easy}` });
    }
    const nav = el.createDiv("seshat-q-nav");
    const weak = q ? this.lastDeckCards.filter((x) => ["again", "hard"].includes(q.ratings.get(x.id) ?? "")) : [];
    if (weak.length) nav.createEl("button", { cls: "mod-cta", text: `Review the ${weak.length} hard card${weak.length === 1 ? "" : "s"}` }).addEventListener("click", () => this.startQueue(this.deckTitle, weak));
    nav.createEl("button", { text: "Go through the deck again" }).addEventListener("click", () => this.startQueue(this.deckTitle, this.lastDeckCards));
    const id = this.deckId;
    if (id) nav.createEl("button", { text: "Save deck to vault" }).addEventListener("click", () => void this.saveDeck(id));
    nav.createEl("button", { text: "Back" }).addEventListener("click", () => this.showHome("cards"));
  }

  private onKey(e: KeyboardEvent) {
    if (this.tab === "review" && this.screen === "home" && this.review.handleKey(e)) return;
    if (this.screen !== "cards" || this.busy) return;
    const t = e.target as HTMLElement | null;
    if (t && ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return;
    if (!this.flipped && (e.key === " " || e.key === "Enter")) {
      e.preventDefault();
      this.flipped = true;
      this.render();
    } else if (this.flipped && RATING_KEYS[e.key]) {
      e.preventDefault();
      void this.rate(RATING_KEYS[e.key]);
    }
  }

  // ------------------------------------------------------------------- progress
  private renderProgress() {
    const el = this.bodyEl;
    const vp = this.plugin.vaultPath();
    if (!vp) return;
    const box = el.createDiv("seshat-progress-view");
    box.createDiv({ cls: "seshat-hint", text: "Loading…" });
    this.plugin.api
      .studyProgress(vp)
      .then((p) => {
        if (!box.isConnected) return;
        box.empty();
        this.paintProgress(box, p, vp);
      })
      .catch((e) => {
        if (!box.isConnected) return;
        box.empty();
        this.errorBox(box, e, () => this.render());
      });
  }

  private paintProgress(box: HTMLElement, p: StudyProgress, vp: string) {
    box.createEl("h3", { text: "Your progress" });
    box.createDiv({ cls: "seshat-score-line", text: progressHeadline(p) });
    const q = p.quiz;
    if (q.questions_answered) box.createDiv({ cls: "seshat-hint", text: `${q.correct} correct · ${q.partial} partly · ${q.incorrect} incorrect (${q.revealed} answers shown without trying)` });
    this.barList(box, "Weak topics", q.weak_topics.map((t) => ({ label: t.topic, value: t.accuracy, note: `${t.attempts} tries` })), "Nothing weak yet (a topic needs 2+ tries under 60%).");
    this.barList(box, "By topic", q.by_topic.map((t) => ({ label: t.topic, value: t.accuracy, note: `${t.attempts}` })), "");
    const notes = box.createDiv("seshat-bars");
    if (q.by_note.length) {
      notes.createEl("h4", { text: "By note" });
      for (const n of q.by_note) {
        const row = notes.createDiv("seshat-bar-row");
        const a = row.createEl("a", { cls: "seshat-source", text: noteName(n.path) });
        a.addEventListener("click", (e) => {
          e.preventDefault();
          void this.app.workspace.openLinkText(n.path, "", e.ctrlKey || e.metaKey);
        });
        this.bar(row, n.accuracy, `${n.attempts}`);
      }
    }
    const f = p.flashcards;
    box.createEl("h4", { text: "Flashcards" });
    box.createDiv({ cls: "seshat-hint", text: f.cards ? `${f.decks} deck${f.decks === 1 ? "" : "s"} · ${f.cards} cards · ${f.reviews} reviews (again ${f.ratings.again} · hard ${f.ratings.hard} · good ${f.ratings.good} · easy ${f.ratings.easy})` : "No decks yet." });
    if (f.difficult.length) {
      box.createDiv({ cls: "seshat-hint", text: "Cards you keep missing:" });
      const ul = box.createEl("ul");
      f.difficult.forEach((d) => ul.createEl("li", { text: `${d.front} (${d.deck})` }));
    }
    const x = p.exams;
    if (x && x.taken) {
      box.createEl("h4", { text: "Mock exams" });
      box.createDiv({ cls: "seshat-hint", text: `${x.taken} taken · average ${percent(x.average ?? 0)} · best ${percent(x.best ?? 0)}` });
      this.barList(box, "Weak across exams", x.weak_topics.map((t) => ({ label: t.topic, value: t.percent, note: `${t.marks} marks` })), "");
    }
    const nav = box.createDiv("seshat-q-nav");
    nav.createEl("button", { cls: "mod-warning", text: "Delete all study data" }).addEventListener("click", async () => {
      if (!(await confirmAction(this.app, "Delete all study data?", "This removes every quiz, answer, flashcard deck and rating for this vault from Seshat's local database. Your notes are not touched.", "Delete everything"))) return;
      try {
        await this.plugin.api.clearStudyData(vp);
        this.render();
      } catch (e) {
        new Notice(`Seshat: ${errorMessage(e)}`);
      }
    });
  }

  private barList(parent: HTMLElement, title: string, items: { label: string; value: number; note: string }[], empty: string) {
    const box = parent.createDiv("seshat-bars");
    if (!items.length) {
      if (empty) {
        box.createEl("h4", { text: title });
        box.createDiv({ cls: "seshat-hint", text: empty });
      }
      return;
    }
    box.createEl("h4", { text: title });
    for (const it of items.slice(0, 10)) {
      const row = box.createDiv("seshat-bar-row");
      row.createSpan({ cls: "seshat-bar-label", text: it.label });
      this.bar(row, it.value, it.note);
    }
  }

  bar(row: HTMLElement, value: number, note: string) {
    const track = row.createDiv("seshat-bar-track");
    const fill = track.createDiv("seshat-bar-fill" + (value < 0.6 ? " is-low" : value >= 0.85 ? " is-high" : ""));
    fill.style.width = `${Math.round(value * 100)}%`;
    row.createSpan({ cls: "seshat-hint", text: `${percent(value)} · ${note}` });
  }
}
