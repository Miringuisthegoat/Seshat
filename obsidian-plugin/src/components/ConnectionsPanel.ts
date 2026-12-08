import { Notice, TFile } from "obsidian";
import type { StudyView } from "../views/StudyView";
import { confirmLinkEdit } from "../views/LinkEditModal";
import { runLinkJob, LinkJob, LinkOutcome } from "../vault/linkEditFlow";
import { STRENGTH_LABEL, buildStubNote, gapsTotal, relationHint, showingLine, splitSnippet, statsLine } from "./connections";
import type { ConnGaps, ConnMention, ConnOverview, ConnRelated } from "../types/phase5d";

type Section = "note" | "vault";
const SECTIONS: [Section, string][] = [["note", "This note"], ["vault", "Vault"]];

/**
 * The Connect tab. Everything it shows is computed locally by the engine: no AI provider is involved and nothing leaves the computer.
 * Notes change only through the link-edit window (a preview of the exact lines, then Apply), and only by adding links.
 */
export class ConnectionsPanel {
  private section: Section = "note";
  private shownKey = "";
  private root: HTMLElement | null = null;

  constructor(private host: StudyView) {}

  prepare() {
    this.shownKey = "";
  }

  private get vp(): string | null {
    return this.host.plugin.vaultPath();
  }
  private get api() {
    return this.host.plugin.api;
  }

  render(el: HTMLElement) {
    this.root = el;
    const nav = el.createDiv("seshat-subtabs");
    for (const [id, label] of SECTIONS) {
      const b = nav.createEl("button", { cls: "seshat-subtab" + (this.section === id ? " is-active" : ""), text: label });
      b.addEventListener("click", () => {
        this.section = id;
        this.host.rerender();
      });
    }
    nav.createEl("button", { cls: "seshat-link-btn", text: "Refresh" }).addEventListener("click", () => this.host.rerender());
    el.createDiv({ cls: "seshat-hint", text: "Local only: nothing here is sent to an AI provider. Seshat changes a note only after you approve a preview, and only by adding links." });
    if (!this.vp) return void el.createDiv({ cls: "seshat-error", text: "Could not find the vault folder." });
    if (this.section === "note") this.renderNote(el);
    else this.renderVault(el);
  }

  /** Runs a request into a placeholder box; ignores the answer if you have moved on. */
  private fill<T>(parent: HTMLElement, request: () => Promise<T>, paint: (box: HTMLElement, data: T) => void): HTMLElement {
    const box = parent.createDiv("seshat-plan-block");
    box.createDiv({ cls: "seshat-hint", text: "Loading…" });
    request()
      .then((d) => {
        if (!box.isConnected) return;
        box.empty();
        paint(box, d);
      })
      .catch((e) => {
        if (!box.isConnected) return;
        box.empty();
        this.host.errorBox(box, e, () => this.host.rerender());
      });
    return box;
  }

  private open(path: string) {
    void this.host.app.workspace.openLinkText(path, "", false);
  }

  private titleLink(parent: HTMLElement, text: string, path: string) {
    const a = parent.createEl("button", { cls: "seshat-link-btn seshat-conn-title", text });
    a.addEventListener("click", () => this.open(path));
    return a;
  }

  // ------------------------------------------------------------------------------------------ editing
  private async runJob(job: LinkJob) {
    const app = this.host.app;
    const out: LinkOutcome = await runLinkJob(job, {
      vault: app.vault as never,
      approve: (req) => confirmLinkEdit(app, req),
      linktext: (target, from) => {
        const f = app.vault.getAbstractFileByPath(target);
        return f instanceof TFile ? app.metadataCache.fileToLinktext(f, from, true) : target.replace(/\.md$/i, "");
      },
    });
    if (out.status === "cancelled") return;
    if (out.status === "applied") new Notice(`Seshat: ${out.message}`);
    else new Notice(`Seshat: ${out.message}`, 8000);
    if (out.status === "applied") this.host.rerender();
  }

  private async createStub(title: string, mentionedIn: { path: string; title: string }[]) {
    await this.host.plugin.saveDraft(buildStubNote(title, mentionedIn));
    this.host.rerender();
  }

  // ------------------------------------------------------------------------------------------ this note
  private renderNote(el: HTMLElement) {
    const { source, problem } = this.host.sourceFor("note");
    const note = source.note;
    // The engine reads what the open note says right now; keep the view in step if you switch notes.
    void this.host.refreshActive().then(() => {
      const again = this.host.sourceFor("note").source.note;
      const key = again ? `${again.path}:${again.content.length}` : "";
      if (this.root?.isConnected && this.shownKey !== "" && key !== this.shownKey) this.host.rerender();
    });
    if (!note || problem) return void el.createDiv({ cls: "seshat-hint", text: problem ?? "Open a Markdown note to see how it connects to the rest of your vault." });
    this.shownKey = `${note.path}:${note.content.length}`;
    const vp = this.vp as string;
    const live = { path: note.path, content: note.content };
    el.createEl("h3", { text: this.host.activeNoteName() ?? note.path });

    const mentions = this.api.connectionsMentions(vp, note.path, live);
    this.fill(el, () => this.api.connectionsRelated(vp, note.path, live), (box, r) => {
      box.createEl("h4", { text: "Related notes you could link" });
      r.notes.forEach((n) => box.createDiv({ cls: "seshat-hint", text: n }));
      if (!r.suggestions.length) box.createDiv({ cls: "seshat-hint", text: "No clearly related notes that are not linked already." });
      for (const s of r.suggestions) this.paintRelated(box, s, note.path);
      if (r.suggestions.length > 1) {
        box.createEl("button", { text: `Add all ${r.suggestions.length} to a “Related” section…` }).addEventListener("click", () => {
          void this.runJob({ kind: "related", notePath: note.path, targets: r.suggestions.map((s) => ({ path: s.path, title: s.title })) });
        });
      }
      if (r.linked.length) {
        const d = box.createEl("details", { cls: "seshat-conn-details" });
        d.createEl("summary", { text: `Already linked (${r.linked.length})` });
        r.linked.forEach((l) => this.titleLink(d.createDiv("seshat-conn-row"), l.title, l.path));
      }
    });
    this.fill(el, () => mentions, (box, m) => {
      box.createEl("h4", { text: "Unlinked mentions in this note" });
      const out = m.outgoing ?? [];
      if (!out.length) box.createDiv({ cls: "seshat-hint", text: "This note does not name any other note without linking to it." });
      for (const x of out) this.paintMention(box, x, "Link it", () => this.runJob({ kind: "mention", notePath: note.path, targetPath: x.path, targetTitle: x.title, names: [x.matched, x.name ?? ""] }));
      box.createEl("h4", { text: "Notes that mention this one without linking" });
      const inc = m.incoming ?? [];
      if (!inc.length) box.createDiv({ cls: "seshat-hint", text: "No other note names this one without linking to it." });
      for (const x of inc) this.paintMention(box, x, "Link there…", () => this.runJob({ kind: "mention", notePath: x.path, targetPath: note.path, targetTitle: m.title, names: m.names ?? [x.matched] }));
    });
  }

  private paintRelated(box: HTMLElement, s: ConnRelated, notePath: string) {
    const row = box.createDiv("seshat-list-row seshat-conn-row");
    const info = row.createDiv("seshat-list-info");
    const head = info.createDiv();
    this.titleLink(head, s.title, s.path);
    head.createSpan({ cls: `seshat-badge seshat-badge-${s.strength}`, text: STRENGTH_LABEL[s.strength] });
    s.reasons.forEach((r) => info.createDiv({ cls: "seshat-hint", text: r }));
    const hint = relationHint(s);
    if (hint) info.createDiv({ cls: "seshat-hint", text: hint });
    row.createEl("button", { text: "Add link…" }).addEventListener("click", () => {
      void this.runJob({ kind: "related", notePath, targets: [{ path: s.path, title: s.title }] });
    });
  }

  private paintMention(box: HTMLElement, m: ConnMention, label: string, go: () => Promise<void>) {
    const row = box.createDiv("seshat-list-row seshat-conn-row");
    const info = row.createDiv("seshat-list-info");
    const head = info.createDiv();
    this.titleLink(head, m.title, m.path);
    if (m.count > 1) head.createSpan({ cls: "seshat-hint", text: ` · ${m.count} mentions` });
    const [a, b, c] = splitSnippet(m.snippet, m.matched);
    const line = info.createDiv("seshat-conn-snippet");
    line.createSpan({ text: a });
    if (b) line.createEl("strong", { text: b });
    line.createSpan({ text: c });
    if (m.heading) info.createDiv({ cls: "seshat-hint", text: `Under “${m.heading}”` });
    row.createEl("button", { text: label }).addEventListener("click", () => void go());
  }

  // ------------------------------------------------------------------------------------------ vault
  private renderVault(el: HTMLElement) {
    const vp = this.vp as string;
    this.fill(el, () => this.api.connectionsOverview(vp), (box, o) => this.paintOverview(box, o));
    this.fill(el, () => this.api.connectionsGaps(vp), (box, g) => this.paintGaps(box, g));
  }

  private paintOverview(box: HTMLElement, o: ConnOverview) {
    box.createEl("h4", { text: "How connected your notes are" });
    box.createDiv({ cls: "seshat-score-line", text: statsLine(o.stats) });
    if (o.hubs.length) {
      const d = box.createEl("details", { cls: "seshat-conn-details" });
      d.createEl("summary", { text: `Most linked notes (${o.hubs.length})` });
      for (const h of o.hubs) {
        const row = d.createDiv("seshat-conn-row");
        this.titleLink(row, h.title, h.path);
        row.createSpan({ cls: "seshat-hint", text: ` · linked from ${h.linked_from}, links to ${h.links_to}` });
      }
    }
    if (o.orphans.length) {
      const d = box.createEl("details", { cls: "seshat-conn-details" });
      d.createEl("summary", { text: `Notes with no links (${o.stats.orphans})` });
      for (const x of o.orphans) this.titleLink(d.createDiv("seshat-conn-row"), x.title, x.path);
      const more = showingLine(o.orphans.length, o.stats.orphans);
      if (more) d.createDiv({ cls: "seshat-hint", text: more });
      d.createDiv({ cls: "seshat-hint", text: "Open one, then use “This note” to see what it could link to." });
    }
  }

  private paintGaps(box: HTMLElement, g: ConnGaps) {
    box.createEl("h4", { text: "Possible gaps" });
    box.createDiv({ cls: "seshat-hint", text: g.method });
    if (!gapsTotal(g)) return void box.createDiv({ cls: "seshat-hint", text: "Nothing stands out." });
    const section = (title: string, total: number, shown: number, fill: (d: HTMLElement) => void) => {
      if (!total) return;
      const d = box.createEl("details", { cls: "seshat-conn-details" });
      d.createEl("summary", { text: `${title} (${total})` });
      fill(d);
      const more = showingLine(shown, total);
      if (more) d.createDiv({ cls: "seshat-hint", text: more });
    };
    section("Links to notes that do not exist", g.unresolved_total, g.unresolved_links.length, (d) => {
      for (const u of g.unresolved_links) {
        const row = d.createDiv("seshat-list-row seshat-conn-row");
        const info = row.createDiv("seshat-list-info");
        info.createDiv({ text: u.target });
        info.createDiv({ cls: "seshat-hint", text: `Linked from ${u.from.map((f) => f.title).join(", ")}${u.count > u.from.length ? ` and ${u.count - u.from.length} more` : ""}` });
        row.createEl("button", { text: "Create note…" }).addEventListener("click", () => void this.createStub(u.target, u.from));
      }
    });
    section("Terms several notes use but no note explains", g.undefined_total, g.undefined_terms.length, (d) => {
      for (const t of g.undefined_terms) {
        const row = d.createDiv("seshat-list-row seshat-conn-row");
        const info = row.createDiv("seshat-list-info");
        info.createDiv({ text: t.term });
        info.createDiv({ cls: "seshat-hint", text: `In ${t.notes} notes (${t.source === "bold" ? "written in bold" : "a heading"} in ${t.defined_in_title})` });
        row.createEl("button", { text: "Create note…" }).addEventListener("click", () => void this.createStub(t.term, t.mentioned_in));
      }
    });
    section("Very short notes", g.stubs_total, g.stubs.length, (d) => {
      for (const s of g.stubs) {
        const row = d.createDiv("seshat-conn-row");
        this.titleLink(row, s.title, s.path);
        row.createSpan({ cls: "seshat-hint", text: ` · ${s.words} words` });
      }
    });
    section("Study-plan topics with no note", g.planner_total, g.planner_topics.length, (d) => {
      for (const p of g.planner_topics) {
        const row = d.createDiv("seshat-list-row seshat-conn-row");
        const info = row.createDiv("seshat-list-info");
        info.createDiv({ text: p.course ? `${p.title} (${p.course})` : p.title });
        info.createDiv({ cls: "seshat-hint", text: p.reason.charAt(0).toUpperCase() + p.reason.slice(1) + "." });
        if (p.possible.length) {
          const poss = info.createDiv({ cls: "seshat-hint" });
          poss.createSpan({ text: "Maybe: " });
          p.possible.forEach((x, i) => {
            if (i) poss.createSpan({ text: ", " });
            this.titleLink(poss, x.title, x.path);
          });
        }
        row.createEl("button", { text: "Create note…" }).addEventListener("click", () => void this.createStub(p.title, []));
      }
    });
  }
}
