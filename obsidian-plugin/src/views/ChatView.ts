import { ItemView, Notice, WorkspaceLeaf, setIcon } from "obsidian";
import type SeshatPlugin from "../main";
import { ApiError, errorMessage } from "../api/client";
import { confirmAction } from "../components/ConfirmModal";
import { indexSummary, isActive } from "../components/format";
import type { EngineSettings, EngineStatus, IndexStatus } from "../types";

export const VIEW_TYPE_SESHAT = "seshat-chat-view";

export class ChatView extends ItemView {
  private titleTextEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private inputEl!: HTMLTextAreaElement;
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
    return "book-open";
  }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("seshat-view");

    const header = root.createDiv("seshat-header");
    this.titleTextEl = header.createDiv({ cls: "seshat-title", text: "Seshat" });
    const actions = header.createDiv("seshat-actions");
    this.iconButton(actions, "refresh-cw", "Refresh connection", () => void this.refresh());
    this.iconButton(actions, "settings", "Seshat settings", () => this.plugin.openSettings());

    this.statusEl = root.createDiv("seshat-status");
    this.buildIndexPanel(root);
    root.createDiv({ cls: "seshat-messages" }).createDiv({
      cls: "seshat-empty",
      text: "Conversation will appear here. Chat with your notes is added in Phase 3 (retrieval and AI providers).",
    });

    const composer = root.createDiv("seshat-composer");
    this.inputEl = composer.createEl("textarea", { cls: "seshat-input", attr: { rows: "2", disabled: "true", placeholder: "Chat unlocks in Phase 3" } });
    const send = composer.createEl("button", { cls: "seshat-send", text: "Send", attr: { disabled: "true" } });
    send.setAttr("aria-label", "Send (available in Phase 3)");

    this.registerEvent(this.app.workspace.on("file-open", () => this.renderStatus()));
    this.registerInterval(window.setInterval(() => void this.refresh(), 15000));
    this.registerInterval(window.setInterval(() => { if (isActive(this.index)) void this.pollIndex(); }, 1000));
    await this.refresh();
  }

  focusInput() {
    this.inputEl?.focus();
  }

  async refresh() {
    try {
      this.status = await this.plugin.api.status();
      this.engine = await this.plugin.api.getSettings();
      this.offlineReason = null;
    } catch (e) {
      this.status = null;
      this.offlineReason = e instanceof ApiError ? e.message : errorMessage(e);
    }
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
    this.row(el, "Note context", e.include_current_note ? "Included automatically" : "Off");
    this.row(el, "Provider", `${e.active_provider}${e.model ? " · " + e.model : " · no model chosen"}`);
    this.row(el, "Billing", e.free_only ? "Free-only" : e.paid_requests_approved ? "Paid requests approved" : "Paid not approved", e.free_only ? "is-ok" : "is-warn");
    this.row(el, "Answer mode", e.answer_mode === "vault_only" ? "Vault-only" : "Extended knowledge");
  }
}
