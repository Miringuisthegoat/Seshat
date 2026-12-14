import { ItemView, MarkdownRenderer, Notice, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { ICON_Y2 } from "../components/icons";
import type SeshatPlugin from "../main";
import { ApiError, errorMessage } from "../api/client";
import { MAX_NOTE_CHARS, MAX_SELECTION_CHARS, ScopeKind, answerModeLabel, buildScope, clip, errorNeedsSettings, formatWait, linkMarkers, quotaState, sendSummary } from "../components/chat";
import { confirmAction } from "../components/ConfirmModal";
import { indexSummary, isActive } from "../components/format";
import { promptText } from "../components/PromptModal";
import { LatestGate, linkTarget, noteName } from "../components/search";
import type { AnswerMode, ChatCitation, ChatMeta, ChatRequest, ChatResult, ConversationSummary, EngineSettings, EngineStatus, IndexStatus, RelatedNote, StoredMessage } from "../types";

import { isPdfPath, isReadable } from "../vault/readable";

export const VIEW_TYPE_SESHAT = "seshat-chat-view";

export interface AskOptions {
  selected?: string; // temporary context, never indexed or stored
  forceNote?: boolean; // include the open note regardless of the toggle
  mode?: AnswerMode;
  vaultWide?: boolean; // ignore the scope selector and search the whole vault (for "compare with another concept")
}

/** One assistant bubble. Created before the first byte arrives and filled in as events come in. */
interface Bubble {
  el: HTMLElement;
  statusEl: HTMLElement;
  bodyEl: HTMLElement;
  sentEl: HTMLElement;
  footEl: HTMLElement;
  text: string;
  timer: number | null;
}

export class ChatView extends ItemView {
  private titleTextEl!: HTMLElement;
  private panelSummaryEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private inputEl!: HTMLTextAreaElement;
  private messagesEl!: HTMLElement;
  private historyEl!: HTMLElement;
  private historyListEl!: HTMLElement;
  private historySearchEl!: HTMLInputElement;
  private modeSel!: HTMLSelectElement;
  private scopeSel!: HTMLSelectElement;
  private scopeInput!: HTMLInputElement;
  private noteChk!: HTMLInputElement;
  private noteLabelEl!: HTMLElement;
  private sendBtn!: HTMLButtonElement;
  private privacyEl!: HTMLElement;
  private status: EngineStatus | null = null;
  private engine: EngineSettings | null = null;
  private offlineReason: string | null = null;
  private index: IndexStatus | null = null;
  private indexErr: string | null = null;
  private indexEl!: HTMLElement;
  private indexLabel!: HTMLElement;
  private indexBar!: HTMLProgressElement;
  private indexCurrent!: HTMLElement;
  private indexErrEl!: HTMLElement;
  private btnSync!: HTMLButtonElement;
  private btnPause!: HTMLButtonElement;
  private btnCancel!: HTMLButtonElement;
  private btnRebuild!: HTMLButtonElement;

  // chat state
  private conversationId: string | null = null;
  private busy = false;
  private abort: AbortController | null = null;
  private historyGate = new LatestGate();
  private historyTimer: number | null = null;
  private lastSend: { question: string; opts: AskOptions } | null = null;
  private modeTouched = false;
  private noteTouched = false;

  constructor(leaf: WorkspaceLeaf, private plugin: SeshatPlugin) {
    super(leaf);
  }

  getViewType() {
    return VIEW_TYPE_SESHAT;
  }
  getDisplayText() {
    return this.engine?.app_name ?? "Seshat";
  }
  getIcon() {
    return ICON_Y2;
  }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("seshat-view");

    const header = root.createDiv("seshat-header");
    const brand = header.createDiv("seshat-brand");
    setIcon(brand.createSpan("seshat-brand-icon"), ICON_Y2);
    this.titleTextEl = brand.createDiv({ cls: "seshat-title", text: "Seshat" });
    const actions = header.createDiv("seshat-actions");
    this.iconButton(actions, "square-pen", "New conversation", () => this.newConversation());
    this.iconButton(actions, "history", "Conversation history", () => void this.toggleHistory());
    this.iconButton(actions, "refresh-cw", "Refresh connection", () => void this.refresh());
    this.iconButton(actions, "settings", "Seshat settings", () => this.plugin.openSettings());

    // Status and index live in a collapsible panel so the conversation gets the space.
    const panel = root.createEl("details", { cls: "seshat-panel" });
    this.panelSummaryEl = panel.createEl("summary", { cls: "seshat-panel-summary" });
    const panelBody = panel.createDiv("seshat-panel-body");
    this.statusEl = panelBody.createDiv("seshat-status");
    this.buildIndexPanel(panelBody);

    this.buildHistoryDrawer(root);

    this.messagesEl = root.createDiv("seshat-messages");
    this.showEmptyState();
    this.buildComposer(root);

    this.registerEvent(this.app.workspace.on("file-open", () => { this.renderStatus(); this.syncComposer(); }));
    this.registerInterval(window.setInterval(() => void this.refresh(), 15000));
    this.registerInterval(window.setInterval(() => { if (isActive(this.index)) void this.pollIndex(); }, 1000));
    await this.refresh();
  }

  async onClose() {
    this.abort?.abort();
    if (this.historyTimer !== null) window.clearTimeout(this.historyTimer);
  }

  focusInput() {
    this.inputEl?.focus();
  }

  // ------------------------------------------------------------------ composer
  private buildComposer(root: HTMLElement) {
    const composer = root.createDiv("seshat-composer");
    const bar = composer.createDiv("seshat-toolbar");

    this.modeSel = bar.createEl("select", { cls: "dropdown seshat-select", attr: { "aria-label": "Answer mode" } });
    this.modeSel.createEl("option", { value: "vault_only", text: "Vault-only" });
    this.modeSel.createEl("option", { value: "extended", text: "Extended knowledge" });
    this.modeSel.addEventListener("change", () => {
      this.modeTouched = true;
      this.renderStatus();
    });

    this.scopeSel = bar.createEl("select", { cls: "dropdown seshat-select", attr: { "aria-label": "Context scope" } });
    for (const [v, t] of [["vault", "Whole vault"], ["folder", "Open note's folder"], ["note", "Open note only"], ["course", "Course…"], ["tag", "Tag…"]]) {
      this.scopeSel.createEl("option", { value: v, text: t });
    }
    this.scopeInput = bar.createEl("input", { type: "text", cls: "seshat-scope-input seshat-hidden", attr: { placeholder: "name" } });
    this.scopeSel.addEventListener("change", () => {
      const needsValue = this.scopeSel.value === "course" || this.scopeSel.value === "tag";
      this.scopeInput.toggleClass("seshat-hidden", !needsValue);
      this.scopeInput.placeholder = this.scopeSel.value === "tag" ? "tag, e.g. SIT101" : "course name";
    });

    const noteLabel = bar.createEl("label", { cls: "seshat-note-toggle" });
    this.noteChk = noteLabel.createEl("input", { type: "checkbox" });
    this.noteLabelEl = noteLabel.createSpan({ cls: "seshat-note-label", text: "Open note" });
    this.noteChk.addEventListener("change", () => (this.noteTouched = true));

    const row = composer.createDiv("seshat-composer-row");
    this.inputEl = row.createEl("textarea", { cls: "seshat-input", attr: { rows: "2", placeholder: "Ask about your notes…" } });
    this.sendBtn = row.createEl("button", { cls: "seshat-send mod-cta", text: "Send" });
    this.sendBtn.addEventListener("click", () => (this.busy ? this.stop() : void this.submit()));
    this.inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (!this.busy) void this.submit();
      }
    });
    this.privacyEl = composer.createDiv("seshat-privacy");
    this.syncComposer();
  }

  /** Brings the composer controls in line with engine settings, without overriding choices the user made. */
  private syncComposer() {
    const e = this.engine;
    if (e && !this.modeTouched) this.modeSel.value = e.answer_mode;
    if (e && !this.noteTouched) this.noteChk.checked = e.include_current_note;
    this.noteChk.disabled = !e;
    const file = this.app.workspace.getActiveFile();
    this.noteLabelEl.setText(file && isReadable(file) ? `Open ${file.extension === "pdf" ? "PDF" : "note"}: ${file.basename}` : "Open note (none)");
    this.noteLabelEl.setAttr("title", file ? file.path : "No note or PDF is open");
    this.sendBtn.disabled = !this.busy && !this.status;
    this.sendBtn.setText(this.busy ? "Stop" : "Send");
    this.sendBtn.toggleClass("mod-warning", this.busy);
    this.sendBtn.toggleClass("mod-cta", !this.busy);
    this.inputEl.placeholder = !this.status ? "Engine offline" : "Ask about your notes…";
    this.privacyEl.setText(
      e ? `Only retrieved passages${this.modeSel.value === "extended" ? " and your question" : ""} are sent to ${e.active_provider}${e.model ? " · " + e.model : ""}. The full vault never leaves this computer.` : ""
    );
  }

  private currentMode(): AnswerMode {
    return this.modeSel.value === "extended" ? "extended" : "vault_only";
  }

  // ------------------------------------------------------------------ sending
  private async submit() {
    const q = this.inputEl.value.trim();
    if (!q) return;
    await this.send(q, {});
  }

  /** Called by commands (explain selection, summarise note). */
  async ask(question: string, opts: AskOptions = {}) {
    if (this.busy) return void new Notice("Seshat is still answering. Press Stop first.");
    await this.send(question, opts);
  }

  private stop() {
    this.abort?.abort();
  }

  private async send(question: string, opts: AskOptions) {
    const vp = this.plugin.vaultPath();
    if (!vp) return void new Notice("Seshat: chat needs a local vault folder.");
    if (!this.status || !this.engine) return void new Notice("Seshat: the engine is offline.");
    this.lastSend = { question, opts };

    const active = this.app.workspace.getActiveFile();
    const activePath = active instanceof TFile && isReadable(active) ? active.path : null;
    // "Summarise current note" on a PDF must not pull in other notes.
    const pdfOnly = !!opts.forceNote && isPdfPath(activePath);
    const { scope, problem } = opts.vaultWide ? buildScope("vault", "", activePath) : buildScope(pdfOnly ? "note" : (this.scopeSel.value as ScopeKind), this.scopeInput.value, activePath);
    if (problem) return void new Notice(`Seshat: ${problem}`);

    const req: ChatRequest = { message: question, ...scope };
    if (this.conversationId) req.conversation_id = this.conversationId;
    req.answer_mode = opts.mode ?? this.currentMode();
    const wantNote = opts.forceNote ?? this.noteChk.checked;
    let noteSent = false;
    let pdfSent = false;
    if (wantNote && activePath && active instanceof TFile) {
      if (isPdfPath(activePath)) {
        req.current_note = { path: activePath, content: "" }; // the engine uses its indexed passages
        pdfSent = true;
      } else {
        req.current_note = { path: activePath, content: clip(await this.app.vault.cachedRead(active), MAX_NOTE_CHARS) };
        noteSent = true;
      }
    } else if (opts.forceNote) {
      return void new Notice("Seshat: open a note or PDF first.");
    }
    if (opts.selected?.trim()) req.selected_text = clip(opts.selected, MAX_SELECTION_CHARS);

    if (this.inputEl.value.trim() === question) this.inputEl.value = "";
    this.clearEmptyState();
    this.addUserBubble(question, !!req.selected_text, noteSent, pdfSent);
    const bubble = this.addAssistantBubble();
    const ctrl = new AbortController();
    this.abort = ctrl;
    this.busy = true;
    this.syncComposer();
    let finished = false; // true only when a complete answer was received and saved
    try {
      if (this.engine.streaming) {
        try {
          const outcome = await this.consumeStream(vp, req, bubble, ctrl.signal, !!req.selected_text, noteSent);
          finished = outcome === "done";
          if (outcome === "open") this.fail(bubble, "stream_closed", "The connection closed before the answer finished. Nothing was saved.");
        } catch (e) {
          if (e instanceof ApiError && e.code === "stream_unavailable") {
            bubble.statusEl.setText("Streaming unavailable, using standard mode…");
            finished = this.finish(bubble, await this.api().chat(vp, req), !!req.selected_text, noteSent);
          } else throw e;
        }
      } else {
        bubble.statusEl.setText("Searching your notes and asking the model…");
        finished = this.finish(bubble, await this.api().chat(vp, req), !!req.selected_text, noteSent);
      }
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") this.stopped(bubble);
      else if (e instanceof ApiError) this.fail(bubble, e.code, e.message, e.retryAfter);
      else this.fail(bubble, "error", errorMessage(e));
    } finally {
      if (bubble.timer !== null) window.clearTimeout(bubble.timer);
      this.busy = false;
      this.abort = null;
      this.syncComposer();
      if (!finished && !this.inputEl.value) this.inputEl.value = question; // let the user retry without retyping
      if (finished && !this.historyEl.hasClass("seshat-hidden")) void this.loadHistory();
    }
  }

  private api() {
    return this.plugin.api;
  }

  private async consumeStream(vp: string, req: ChatRequest, b: Bubble, signal: AbortSignal, selected: boolean, note: boolean): Promise<"done" | "error" | "open"> {
    b.statusEl.setText("Searching your notes…");
    for await (const ev of this.api().chatStream(vp, req, signal)) {
      switch (ev.event) {
        case "meta":
          this.showSent(b, ev.data, selected, note);
          b.statusEl.setText(ev.data.provider ? `Waiting for ${ev.data.provider}${ev.data.model ? " · " + ev.data.model : ""}…` : "");
          break;
        case "delta":
          b.statusEl.setText("");
          b.text += ev.data.text;
          this.scheduleStreamPaint(b);
          break;
        case "fallback":
          b.statusEl.setText(`Primary provider failed (${ev.data.reason}). Switched to ${ev.data.to} · ${ev.data.model}, which you approved as fallback.`);
          break;
        case "error":
          this.fail(b, ev.data.code, ev.data.message, ev.data.retry_after);
          return "error";
        case "done":
          this.finish(b, ev.data, selected, note);
          return "done";
      }
    }
    return "open";
  }

  /** Plain text while streaming (cheap); the final answer is rendered as Markdown with verified links. */
  private scheduleStreamPaint(b: Bubble) {
    if (b.timer !== null) return;
    b.timer = window.setTimeout(() => {
      b.timer = null;
      const pinned = this.isPinned();
      b.bodyEl.setText(b.text);
      if (pinned) this.scrollToEnd();
    }, 60);
  }

  private finish(b: Bubble, r: ChatResult, selected: boolean, note: boolean): boolean {
    if (b.timer !== null) {
      window.clearTimeout(b.timer);
      b.timer = null;
    }
    this.conversationId = r.conversation_id;
    b.statusEl.setText("");
    this.showSent(b, { provider: r.provider, model: r.model, sent: r.sent.passages }, selected, note);
    this.renderFinal(b, { answer: r.answer, citations: r.citations, related: r.related, warnings: r.warnings, provider: r.provider, model: r.model, mode: r.mode });
    return true;
  }

  private fail(b: Bubble, code: string, message: string, retryAfter?: number) {
    b.statusEl.setText("");
    if (b.text) b.bodyEl.setText(b.text);
    b.el.addClass("is-error");
    const box = b.footEl;
    box.empty();
    const quota = quotaState(code, retryAfter);
    if (quota) {
      b.el.addClass("is-quota");
      const q = box.createDiv("seshat-quota");
      q.createDiv({ cls: "seshat-quota-title", text: quota.title });
      q.createDiv({ cls: "seshat-hint", text: message });
      q.createDiv({ cls: "seshat-hint", text: quota.hint });
      if (quota.waitSeconds !== null) this.quotaCountdown(b, q, quota.waitSeconds);
      else if (quota.kind === "rate_limit") this.retryButton(b, q, "Try again");
    } else {
      box.createDiv({ cls: "seshat-error", text: message });
    }
    if (errorNeedsSettings(code) || quota) {
      const btn = box.createEl("button", { cls: "seshat-link-btn", text: "Open Seshat settings" });
      btn.addEventListener("click", () => this.plugin.openSettings());
    }
    if (b.text) b.footEl.createDiv({ cls: "seshat-hint", text: "The partial answer above was not saved." });
  }

  /** Live countdown; the Retry button unlocks when the provider's wait time has passed. */
  private quotaCountdown(b: Bubble, parent: HTMLElement, seconds: number) {
    const row = parent.createDiv("seshat-quota-row");
    const label = row.createSpan({ cls: "seshat-quota-timer" });
    const btn = this.retryButton(b, row, "Retry now");
    btn.disabled = true;
    const end = Date.now() + seconds * 1000;
    const tick = () => {
      const left = Math.ceil((end - Date.now()) / 1000);
      if (left <= 0 || !row.isConnected) {
        window.clearInterval(id);
        if (row.isConnected) {
          label.setText("You can retry now.");
          btn.disabled = false;
        }
        return;
      }
      label.setText(`Retry available in ${formatWait(left)}`);
    };
    const id = window.setInterval(tick, 1000);
    this.registerInterval(id);
    tick();
  }

  private retryButton(b: Bubble, parent: HTMLElement, text: string): HTMLButtonElement {
    const btn = parent.createEl("button", { cls: "seshat-retry", text });
    btn.addEventListener("click", () => {
      const last = this.lastSend;
      if (!last || this.busy) return;
      b.el.previousElementSibling?.remove(); // the question bubble; send() adds it again
      b.el.remove();
      this.inputEl.value = "";
      void this.send(last.question, last.opts);
    });
    return btn;
  }

  private stopped(b: Bubble) {
    b.statusEl.setText("");
    if (b.text) b.bodyEl.setText(b.text);
    b.el.addClass("is-stopped");
    b.footEl.empty();
    b.footEl.createDiv({ cls: "seshat-hint", text: "Stopped. This answer was not saved." });
  }

  // ------------------------------------------------------------------ rendering
  private showEmptyState() {
    this.messagesEl.empty();
    this.messagesEl.createDiv({
      cls: "seshat-empty",
      text: "Ask a question about your notes. Answers cite the notes they come from, and in Vault-only mode Seshat says so when your notes don't cover something.",
    });
  }

  private clearEmptyState() {
    this.messagesEl.querySelector(".seshat-empty")?.remove();
  }

  private addUserBubble(text: string, selected: boolean, note: boolean, pdf = false) {
    const el = this.messagesEl.createDiv("seshat-msg is-user");
    el.createDiv({ cls: "seshat-msg-text", text });
    if (selected || note || pdf) {
      const chips = el.createDiv("seshat-chips");
      if (selected) chips.createSpan({ cls: "seshat-badge", text: "with selected text" });
      if (note) chips.createSpan({ cls: "seshat-badge", text: "with open note" });
      if (pdf) chips.createSpan({ cls: "seshat-badge", text: "with open PDF" });
    }
    this.scrollToEnd();
  }

  private addAssistantBubble(): Bubble {
    const el = this.messagesEl.createDiv("seshat-msg is-assistant");
    const b: Bubble = {
      el,
      statusEl: el.createDiv("seshat-msg-status"),
      bodyEl: el.createDiv("seshat-msg-body seshat-streaming"),
      sentEl: el.createDiv("seshat-sent"),
      footEl: el.createDiv("seshat-msg-foot"),
      text: "",
      timer: null,
    };
    this.scrollToEnd();
    return b;
  }

  /** "Sent to gemini · model: 3 passages from 2 notes" with the list of notes on expand. */
  private showSent(b: Bubble, meta: Pick<ChatMeta, "provider" | "model" | "sent">, selected: boolean, note: boolean) {
    b.sentEl.empty();
    if (!meta.provider) return; // no model call was made
    const d = b.sentEl.createEl("details");
    d.createEl("summary", { text: sendSummary(meta, selected, note) });
    const ul = d.createEl("ul", { cls: "seshat-sent-list" });
    for (const p of meta.sent) {
      const li = ul.createEl("li");
      li.createSpan({ text: p.heading ? `${noteName(p.path)} › ${p.heading}` : noteName(p.path) });
      if (p.flagged) li.createSpan({ cls: "seshat-badge is-warn", text: "contains instruction-like text" });
    }
    if (!meta.sent.length) ul.createEl("li", { text: "No note passages were retrieved." });
  }

  private renderFinal(
    b: Bubble,
    d: { answer: string; citations: ChatCitation[]; related: RelatedNote[]; warnings: string[]; provider: string | null; model: string | null; mode: string | null }
  ) {
    b.bodyEl.removeClass("seshat-streaming");
    b.bodyEl.empty();
    const active = this.app.workspace.getActiveFile();
    const sourcePath = active?.path ?? "";
    void MarkdownRenderer.render(this.app, linkMarkers(d.answer, d.citations), b.bodyEl, sourcePath, this);
    // Links rendered inside a custom view are not wired up by Obsidian, so open them ourselves.
    b.bodyEl.addEventListener("click", (e) => {
      const a = (e.target as HTMLElement).closest("a.internal-link");
      if (!a) return;
      e.preventDefault();
      const href = a.getAttribute("data-href") ?? a.getAttribute("href");
      if (href) void this.app.workspace.openLinkText(href, sourcePath, e.ctrlKey || e.metaKey);
    });
    b.footEl.empty();

    if (d.citations.length) {
      const src = b.footEl.createDiv("seshat-sources");
      src.createDiv({ cls: "seshat-sources-title", text: "Sources" });
      for (const c of d.citations) this.sourceLink(src, `${c.n}. ${noteName(c.path)}${c.heading ? " › " + c.heading : ""}`, c.path, c.heading);
    }
    if (d.related.length) {
      const rel = b.footEl.createEl("details", { cls: "seshat-related" });
      rel.createEl("summary", { text: `Also retrieved, not cited (${d.related.length})` });
      for (const r of d.related) this.sourceLink(rel, `${noteName(r.path)}${r.heading ? " › " + r.heading : ""}`, r.path, r.heading);
    }
    for (const w of d.warnings) b.footEl.createDiv({ cls: "seshat-warning", text: w });

    const meta = b.footEl.createDiv("seshat-meta");
    meta.createSpan({ cls: "seshat-badge", text: answerModeLabel(d.mode) });
    if (d.provider) meta.createSpan({ cls: "seshat-hint", text: `${d.provider}${d.model ? " · " + d.model : ""}` });
    const copy = meta.createEl("button", { cls: "clickable-icon seshat-icon-btn seshat-copy", attr: { "aria-label": "Copy answer" } });
    setIcon(copy, "copy");
    copy.addEventListener("click", () => {
      void navigator.clipboard.writeText(d.answer.replace(/\s*\[S\d+(?:\s*,\s*S\d+)*\]/g, ""));
      new Notice("Answer copied");
    });
    if (this.isPinned()) this.scrollToEnd();
  }

  private sourceLink(parent: HTMLElement, label: string, path: string, heading: string) {
    const a = parent.createEl("a", { cls: "seshat-source", text: label, attr: { href: "#" } });
    a.addEventListener("click", (e) => {
      e.preventDefault();
      void this.app.workspace.openLinkText(linkTarget(path, heading), "", false);
    });
  }

  private renderStored(m: StoredMessage) {
    if (m.role === "user") return this.addUserBubble(m.content, false, false);
    const b = this.addAssistantBubble();
    b.statusEl.setText("");
    this.renderFinal(b, { answer: m.content, citations: m.sources, related: [], warnings: m.warnings, provider: m.provider, model: m.model, mode: m.mode });
  }

  private isPinned(): boolean {
    const el = this.messagesEl;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }
  private scrollToEnd() {
    this.messagesEl.scrollTop = this.messagesEl.scrollHeight;
  }

  // ------------------------------------------------------------------ conversations
  newConversation() {
    this.abort?.abort();
    this.conversationId = null;
    this.showEmptyState();
    this.inputEl.value = "";
    this.inputEl.focus();
  }

  private buildHistoryDrawer(root: HTMLElement) {
    this.historyEl = root.createDiv("seshat-history seshat-hidden");
    this.historySearchEl = this.historyEl.createEl("input", { type: "search", cls: "seshat-history-search", attr: { placeholder: "Search conversations" } });
    this.historySearchEl.addEventListener("input", () => {
      if (this.historyTimer !== null) window.clearTimeout(this.historyTimer);
      this.historyTimer = window.setTimeout(() => void this.loadHistory(), 250);
    });
    this.historyListEl = this.historyEl.createDiv("seshat-history-list");
    const clear = this.historyEl.createEl("button", { cls: "seshat-link-btn", text: "Delete all conversations" });
    clear.addEventListener("click", () => void this.clearAll());
  }

  private async toggleHistory() {
    const hidden = this.historyEl.hasClass("seshat-hidden");
    this.historyEl.toggleClass("seshat-hidden", !hidden);
    if (hidden) {
      await this.loadHistory();
      this.historySearchEl.focus();
    }
  }

  private async loadHistory() {
    const vp = this.plugin.vaultPath();
    if (!vp || !this.status) {
      this.historyListEl.setText("Engine offline.");
      return;
    }
    const gate = this.historyGate.next();
    try {
      const list = await this.api().chatHistory(vp, this.historySearchEl.value.trim());
      if (!this.historyGate.isLatest(gate)) return;
      this.renderHistory(list);
    } catch (e) {
      if (this.historyGate.isLatest(gate)) this.historyListEl.setText(errorMessage(e));
    }
  }

  private renderHistory(list: ConversationSummary[]) {
    const el = this.historyListEl;
    el.empty();
    if (!list.length) return void el.createDiv({ cls: "seshat-hint", text: this.historySearchEl.value ? "No matches." : "No conversations yet." });
    for (const c of list) {
      const row = el.createDiv({ cls: `seshat-history-item${c.id === this.conversationId ? " is-active" : ""}` });
      const main = row.createDiv("seshat-history-main");
      main.createDiv({ cls: "seshat-history-title", text: c.title });
      main.createDiv({ cls: "seshat-hint", text: `${new Date(c.updated_at).toLocaleString()} · ${Math.ceil(c.message_count / 2)} exchange${c.message_count > 2 ? "s" : ""}` });
      main.addEventListener("click", () => void this.openConversation(c.id));
      this.iconButton(row, "pencil", "Rename", () => void this.renameConversation(c));
      this.iconButton(row, "trash-2", "Delete", () => void this.deleteConversation(c));
    }
  }

  private async openConversation(id: string) {
    const vp = this.plugin.vaultPath();
    if (!vp) return;
    this.abort?.abort();
    try {
      const { messages } = await this.api().chatConversation(vp, id);
      this.conversationId = id;
      this.messagesEl.empty();
      for (const m of messages) this.renderStored(m);
      this.historyEl.addClass("seshat-hidden");
      this.scrollToEnd();
    } catch (e) {
      new Notice(`Seshat: ${errorMessage(e)}`);
    }
  }

  private async renameConversation(c: ConversationSummary) {
    const vp = this.plugin.vaultPath();
    const title = await promptText(this.app, "Rename conversation", c.title);
    if (!vp || !title) return;
    try {
      await this.api().renameConversation(vp, c.id, title);
      await this.loadHistory();
    } catch (e) {
      new Notice(`Seshat: ${errorMessage(e)}`);
    }
  }

  private async deleteConversation(c: ConversationSummary) {
    const vp = this.plugin.vaultPath();
    if (!vp) return;
    if (!(await confirmAction(this.app, "Delete this conversation?", `"${c.title}" will be removed from Seshat's local history. Your notes are not affected.`, "Delete"))) return;
    try {
      await this.api().deleteConversation(vp, c.id);
      if (c.id === this.conversationId) this.newConversation();
      await this.loadHistory();
    } catch (e) {
      new Notice(`Seshat: ${errorMessage(e)}`);
    }
  }

  private async clearAll() {
    const vp = this.plugin.vaultPath();
    if (!vp) return;
    if (!(await confirmAction(this.app, "Delete all conversations?", "Every saved conversation for this vault is removed from Seshat's local history. Your notes are not affected.", "Delete all"))) return;
    try {
      const { deleted } = await this.api().clearHistory(vp);
      new Notice(`Seshat: deleted ${deleted} conversation${deleted === 1 ? "" : "s"}.`);
      this.newConversation();
      await this.loadHistory();
    } catch (e) {
      new Notice(`Seshat: ${errorMessage(e)}`);
    }
  }

  // ------------------------------------------------------------------ status
  async refresh() {
    try {
      this.status = await this.plugin.api.status();
      this.engine = await this.plugin.api.getSettings();
      this.offlineReason = null;
    } catch (e) {
      this.status = null;
      this.offlineReason = e instanceof ApiError ? e.message : errorMessage(e);
    }
    this.syncComposer();
    this.renderStatus();
    if (this.status) await this.pollIndex();
  }

  async pollIndex() {
    const vp = this.plugin.vaultPath();
    if (!vp || !this.status) return;
    try {
      this.index = await this.plugin.api.indexStatus(vp);
      this.indexErr = null;
    } catch (e) {
      this.indexErr = errorMessage(e);
    }
    this.updateIndexPanel();
  }

  // The index panel is built once and updated in place so buttons are never replaced mid-click.
  private buildIndexPanel(root: HTMLElement) {
    this.indexEl = root.createDiv("seshat-index seshat-hidden");
    this.row(this.indexEl, "Index", "");
    this.indexLabel = this.indexEl.querySelector(".seshat-value") as HTMLElement;
    this.indexBar = this.indexEl.createEl("progress", { cls: "seshat-progress seshat-hidden" });
    this.indexBar.max = 1;
    this.indexCurrent = this.indexEl.createDiv("seshat-hint seshat-current");
    this.indexErrEl = this.indexEl.createDiv("seshat-error");
    const bar = this.indexEl.createDiv("seshat-index-actions");
    this.btnSync = bar.createEl("button", { text: "Sync" });
    this.btnPause = bar.createEl("button", { text: "Pause" });
    this.btnCancel = bar.createEl("button", { text: "Cancel" });
    this.btnRebuild = bar.createEl("button", { text: "Rebuild" });
    this.btnSync.addEventListener("click", () => void this.indexAction((v) => this.plugin.api.indexSync(v)));
    this.btnPause.addEventListener("click", () =>
      void this.indexAction((v) => (this.index?.state === "paused" ? this.plugin.api.indexResume(v) : this.plugin.api.indexPause(v)))
    );
    this.btnCancel.addEventListener("click", () => void this.indexAction((v) => this.plugin.api.indexCancel(v)));
    this.btnRebuild.addEventListener("click", async () => {
      const ok = await confirmAction(
        this.app,
        "Rebuild the index?",
        "This deletes only Seshat's local search index and re-reads every note. Your notes are not changed.",
        "Rebuild"
      );
      if (ok) void this.indexAction((v) => this.plugin.api.indexRebuild(v));
    });
  }

  private async indexAction(fn: (vaultPath: string) => Promise<IndexStatus>) {
    const vp = this.plugin.vaultPath();
    if (!vp) return;
    try {
      this.index = await fn(vp);
      this.indexErr = null;
    } catch (e) {
      new Notice(`Seshat: ${errorMessage(e)}`);
    }
    this.updateIndexPanel();
    await this.pollIndex();
  }

  private updateIndexPanel() {
    const show = !!this.status && !!this.engine;
    this.indexEl.toggleClass("seshat-hidden", !show);
    if (!show) return;
    const vp = this.plugin.vaultPath();
    const off = !this.engine!.indexing_enabled;
    const disabled = !vp || off;
    const s = this.index;
    const sum = s && !disabled ? indexSummary(s) : null;
    this.indexLabel.setText(!vp ? "Needs a local vault folder" : off ? "Turned off in settings" : sum ? sum.label : "Checking…");
    this.indexBar.toggleClass("seshat-hidden", !sum || sum.fraction === null);
    if (sum && sum.fraction !== null) this.indexBar.value = sum.fraction;
    this.indexCurrent.setText(!disabled && s?.current ? s.current : "");
    this.indexErrEl.setText(!disabled && this.indexErr ? this.indexErr : "");
    const state = s?.state ?? "idle";
    const active = isActive(s);
    this.btnSync.disabled = disabled || active;
    this.btnPause.disabled = disabled || !["scanning", "indexing", "embedding", "paused"].includes(state);
    this.btnPause.setText(state === "paused" ? "Resume" : "Pause");
    this.btnCancel.disabled = disabled || !active || state === "cancelling";
    this.btnRebuild.disabled = disabled || active;
  }

  private iconButton(parent: HTMLElement, icon: string, label: string, onClick: () => void) {
    const b = parent.createEl("button", { cls: "clickable-icon seshat-icon-btn", attr: { "aria-label": label } });
    setIcon(b, icon);
    b.addEventListener("click", onClick);
  }

  private row(parent: HTMLElement, label: string, value: string, cls?: string) {
    const r = parent.createDiv("seshat-row");
    r.createSpan({ cls: "seshat-label", text: label });
    r.createSpan({ cls: `seshat-value ${cls ?? ""}`.trim(), text: value });
  }

  private renderStatus() {
    this.titleTextEl.setText(this.engine?.app_name ?? "Seshat");
    this.updateIndexPanel();
    this.panelSummaryEl.empty();
    this.panelSummaryEl.createSpan({ cls: `seshat-dot ${this.status ? "is-online" : "is-offline"}` });
    this.panelSummaryEl.createSpan({
      text: this.status && this.engine
        ? `${this.app.vault.getName()} · ${this.engine.active_provider}${this.engine.model ? " · " + this.engine.model : " · no model chosen"} · ${answerModeLabel(this.modeSel?.value ?? this.engine.answer_mode)}`
        : "Engine offline",
    });
    const el = this.statusEl;
    el.empty();

    const conn = el.createDiv("seshat-conn");
    conn.createSpan({ cls: `seshat-dot ${this.status ? "is-online" : "is-offline"}` });
    conn.createSpan({ text: this.status ? `Engine connected · v${this.status.version}` : "Engine offline" });

    if (!this.status || !this.engine) {
      if (this.offlineReason) el.createDiv({ cls: "seshat-error", text: this.offlineReason });
      el.createDiv({ cls: "seshat-hint", text: "Start the engine from your Seshat project folder:" });
      el.createEl("code", { text: "scripts\\start_engine.bat" });
      return;
    }

    const e = this.engine;
    const file = this.app.workspace.getActiveFile();
    this.row(el, "Vault", this.app.vault.getName());
    this.row(el, "Note", file ? file.path : "No note open");
    this.row(el, "Provider", `${e.active_provider}${e.model ? " · " + e.model : " · no model chosen"}`);
    this.row(el, "Billing", e.free_only ? "Free-only" : e.paid_requests_approved ? "Paid requests approved" : "Paid not approved", e.free_only ? "is-ok" : "is-warn");
    this.row(el, "Streaming", e.streaming ? "On" : "Off");
  }
}
