import { Notice } from "obsidian";
import type { StudyView } from "../views/StudyView";
import type { Rating } from "../types";
import type { SrsCard, SrsSummary } from "../types/phase5";
import { KEY_TO_RATING, KIND_LABELS, ReviewSession, barHeights, dueLine, ratingButtons, retentionLine, tzOffsetMinutes, weekdayShort } from "./review";

type Screen = "home" | "loading" | "card" | "done";
const SITTING_LIMIT = 50;

/**
 * The Review tab: spaced repetition over your flashcards. The engine decides which cards are due and when each comes back;
 * this panel only shows them and sends your rating. Nothing is sent to a language model here: it is all local.
 */
export class ReviewPanel {
  private screen: Screen = "home";
  private session: ReviewSession | null = null;
  private flipped = false;
  private hintShown = false;
  private busy = false;
  private lastLine = "";
  private error: unknown = null;
  private newLimit = 10;

  constructor(private host: StudyView) {}

  /** A sitting in progress survives tab switches; anything else starts from the summary. */
  prepare() {
    if (this.screen === "loading") this.screen = "home";
  }

  render(el: HTMLElement) {
    if (this.screen === "loading") {
      const box = el.createDiv("seshat-loading");
      box.createDiv({ cls: "seshat-spinner" });
      box.createDiv({ cls: "seshat-loading-title", text: "Getting your cards…" });
      return;
    }
    if (this.screen === "card" && this.session && !this.session.done) return this.renderCard(el, this.session);
    if (this.screen === "done" && this.session) return this.renderDone(el, this.session);
    this.renderHome(el);
  }

  // ------------------------------------------------------------------------ home
  private renderHome(el: HTMLElement) {
    const vp = this.host.plugin.vaultPath();
    const box = el.createDiv("seshat-form");
    box.createEl("h3", { text: "Spaced repetition" });
    box.createDiv({ cls: "seshat-hint", text: "Cards come back just before you would forget them. Everything here runs on your computer; nothing is sent to an AI provider." });
    if (!vp) return void box.createDiv({ cls: "seshat-error", text: "Could not find the vault folder." });
    const body = box.createDiv("seshat-review-summary");
    body.createDiv({ cls: "seshat-hint", text: "Loading…" });
    const mine = el;
    this.host.plugin.api
      .srsSummary(vp, tzOffsetMinutes())
      .then((s) => {
        if (!mine.isConnected) return;
        body.empty();
        this.paintSummary(body, s, vp);
      })
      .catch((e) => {
        if (!mine.isConnected) return;
        body.empty();
        this.host.errorBox(body, e, () => this.host.rerender());
      });
  }

  private paintSummary(box: HTMLElement, s: SrsSummary, vp: string) {
    box.createDiv({ cls: "seshat-score-line", text: dueLine(s) });
    if (s.cards) {
      const k = s.kinds;
      box.createDiv({ cls: "seshat-hint", text: `${s.cards} cards: ${k.new} new · ${k.learning} learning · ${k.young} young · ${k.mature} mature. Reviewed today: ${s.reviewed_today}.` });
      box.createDiv({ cls: "seshat-hint", text: retentionLine(s.retention) });
      this.paintForecast(box, s);
    }
    const row = box.createDiv("seshat-form-row");
    row.createEl("label", { text: "New cards per day" });
    const inp = row.createEl("input", { type: "number", cls: "seshat-form-input seshat-review-new", attr: { min: "0", max: "100" } });
    inp.value = String(this.newLimit);
    inp.addEventListener("change", () => {
      const n = Math.floor(Number(inp.value));
      this.newLimit = Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 10;
      inp.value = String(this.newLimit);
    });
    const available = s.due_now + s.new_available_today;
    const btn = box.createEl("button", { cls: "mod-cta seshat-start", text: available ? "Start review" : "Nothing to review right now" });
    btn.disabled = !available;
    btn.addEventListener("click", () => void this.start());
    if (s.leeches) {
      box.createDiv({ cls: "seshat-hint", text: `${s.leeches} card${s.leeches === 1 ? "" : "s"} you keep forgetting. Rewrite or split them instead of drilling.` });
      box.createEl("button", { cls: "seshat-link-btn", text: "Show them" }).addEventListener("click", (e) => void this.showLeeches(vp, box, e.target as HTMLElement));
    }
  }

  private paintForecast(box: HTMLElement, s: SrsSummary) {
    const wrap = box.createDiv("seshat-forecast");
    wrap.createDiv({ cls: "seshat-hint", text: "Cards due, next 14 days" });
    const bars = wrap.createDiv("seshat-forecast-bars");
    const hs = barHeights(s.forecast.map((f) => f.due));
    s.forecast.forEach((f, i) => {
      const col = bars.createDiv({ cls: "seshat-forecast-col", attr: { title: `${f.date}: ${f.due} due` } });
      const bar = col.createDiv("seshat-forecast-bar");
      bar.style.height = `${hs[i]}%`;
      col.createDiv({ cls: "seshat-forecast-n", text: f.due ? String(f.due) : "" });
      col.createDiv({ cls: "seshat-forecast-d", text: i === 0 ? "Today" : weekdayShort(f.date).slice(0, 2) });
    });
  }

  private async showLeeches(vp: string, box: HTMLElement, trigger: HTMLElement) {
    trigger.remove();
    const list = box.createDiv("seshat-list");
    try {
      const { cards } = await this.host.plugin.api.srsLeeches(vp);
      if (!list.isConnected) return;
      for (const c of cards) {
        const row = list.createDiv("seshat-list-row");
        const info = row.createDiv("seshat-list-info");
        info.createDiv({ text: c.front });
        info.createDiv({ cls: "seshat-hint", text: `${c.lapses} lapses · ${c.topic || c.deck}` });
      }
    } catch (e) {
      if (list.isConnected) this.host.errorBox(list, e);
    }
  }

  // ---------------------------------------------------------------------- session
  async start() {
    const vp = this.host.plugin.vaultPath();
    if (!vp) return void new Notice("Seshat: could not find the vault folder.");
    this.screen = "loading";
    this.error = null;
    this.host.rerender();
    try {
      const q = await this.host.plugin.api.srsQueue(vp, { tz: tzOffsetMinutes(), limit: SITTING_LIMIT, newLimit: this.newLimit });
      if (!q.cards.length) {
        this.screen = "home";
        this.host.rerender();
        return void new Notice("Seshat: nothing is due right now.");
      }
      this.session = new ReviewSession(q.cards);
      this.flipped = false;
      this.hintShown = false;
      this.lastLine = "";
      this.screen = "card";
    } catch (e) {
      this.screen = "home";
      this.error = e;
      this.host.rerender();
      return void new Notice(`Seshat: ${(e as Error).message}`);
    }
    this.host.rerender();
  }

  private renderCard(el: HTMLElement, s: ReviewSession) {
    const card = s.current as SrsCard;
    const top = el.createDiv("seshat-exam-top");
    top.createDiv({ cls: "seshat-hint seshat-review-pos", text: `Card ${s.reviewed + 1} of ${s.reviewed + s.remaining}` });
    top.createSpan({ cls: "seshat-hint", text: `${KIND_LABELS[card.state]}${card.topic ? " · " + card.topic : ""}` });
    top.createEl("button", { cls: "seshat-link-btn", text: "End session" }).addEventListener("click", () => this.finish());
    if (this.lastLine) el.createDiv({ cls: "seshat-hint seshat-review-last", text: this.lastLine });
    const face = el.createDiv("seshat-flash");
    this.host.md(face.createDiv("seshat-flash-front"), card.front);
    if (!this.flipped) {
      if (card.hint) {
        if (this.hintShown) face.createDiv({ cls: "seshat-hint", text: `Hint: ${card.hint}` });
        else face.createEl("button", { cls: "seshat-link-btn seshat-review-hint", text: "Show hint" }).addEventListener("click", () => { this.hintShown = true; this.host.rerender(); });
      }
      const show = el.createEl("button", { cls: "mod-cta seshat-start seshat-review-show", text: "Show answer (Space)" });
      show.addEventListener("click", () => this.flip());
      return;
    }
    face.createEl("hr");
    this.host.md(face.createDiv("seshat-flash-back"), card.back);
    this.host.sources(face, card.sources, true);
    const row = el.createDiv("seshat-rate");
    for (const b of ratingButtons(card)) {
      const btn = row.createEl("button", { cls: `seshat-rate-btn is-${b.rating}`, attr: { "data-rating": b.rating } });
      btn.createDiv({ text: `${b.label} (${b.key})` });
      btn.createDiv({ cls: "seshat-hint", text: b.interval });
      btn.addEventListener("click", () => void this.rate(b.rating));
    }
    if (this.error) this.host.errorBox(el, this.error, () => { this.error = null; this.host.rerender(); });
  }

  private flip() {
    this.flipped = true;
    this.host.rerender();
  }

  /** Returns true when the key was ours. */
  handleKey(e: KeyboardEvent): boolean {
    if (this.screen !== "card" || !this.session || this.busy) return false;
    const t = e.target as HTMLElement | null;
    if (t && ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return false;
    if (!this.flipped && (e.key === " " || e.key === "Enter")) {
      e.preventDefault();
      this.flip();
      return true;
    }
    const r = KEY_TO_RATING[e.key];
    if (this.flipped && r) {
      e.preventDefault();
      void this.rate(r);
      return true;
    }
    return false;
  }

  async rate(rating: Rating) {
    const s = this.session;
    const card = s?.current;
    const vp = this.host.plugin.vaultPath();
    if (!s || !card || !vp || this.busy) return;
    this.busy = true;
    this.error = null;
    try {
      const res = await this.host.plugin.api.srsReview(vp, card.card_id, rating);
      s.rated(rating, res.leech);
      this.lastLine = `${card.front.length > 40 ? card.front.slice(0, 40) + "…" : card.front}: ${rating} · back in ${res.interval_label}${res.leech ? " · you keep forgetting this one" : ""}`;
      this.flipped = false;
      this.hintShown = false;
      if (s.done) this.screen = "done";
    } catch (e) {
      this.error = e; // nothing was recorded; the same card stays up so you can retry
    } finally {
      this.busy = false;
    }
    this.host.rerender();
  }

  private finish() {
    if (this.session && this.session.reviewed > 0) this.screen = "done";
    else {
      this.session = null;
      this.screen = "home";
    }
    this.host.rerender();
  }

  private renderDone(el: HTMLElement, s: ReviewSession) {
    const box = el.createDiv("seshat-form");
    box.createEl("h3", { text: s.done ? "All done for now" : "Session ended" });
    box.createDiv({ cls: "seshat-score-line", text: s.summary() });
    if (s.remaining) box.createDiv({ cls: "seshat-hint", text: `${s.remaining} cards left in this sitting stay due.` });
    if (s.leeches.length) box.createDiv({ cls: "seshat-hint", text: `Cards you keep forgetting: ${s.leeches.map((c) => c.front).join("; ")}. Consider rewriting them.` });
    const row = box.createDiv("seshat-form-row");
    row.createEl("button", { cls: "mod-cta", text: "Review more" }).addEventListener("click", () => void this.start());
    row.createEl("button", { text: "Back to summary" }).addEventListener("click", () => {
      this.session = null;
      this.screen = "home";
      this.host.rerender();
    });
  }
}
