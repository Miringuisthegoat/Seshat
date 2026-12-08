import type { StudyView } from "../views/StudyView";
import { activityTitle, evidenceText, masteryClass, masteryText, streakLine, weekCompare } from "./analytics";
import { barHeights, retentionLine, tzOffsetMinutes } from "./review";
import type { AnalyticsOverview } from "../types/phase5";

/** Revision analytics, shown on the Progress tab under the quiz/flashcard progress. Counts and ratios only; no model involved. */
export class AnalyticsPanel {
  constructor(private host: StudyView) {}

  render(el: HTMLElement) {
    const vp = this.host.plugin.vaultPath();
    if (!vp) return;
    const box = el.createDiv("seshat-analytics");
    box.createDiv({ cls: "seshat-hint", text: "Loading revision analytics…" });
    this.host.plugin.api
      .analyticsOverview(vp, tzOffsetMinutes(), 30)
      .then((o) => {
        if (!box.isConnected) return;
        box.empty();
        this.paint(box, o);
      })
      .catch((e) => {
        if (!box.isConnected) return;
        box.empty();
        this.host.errorBox(box, e, () => this.host.rerender());
      });
  }

  private paint(box: HTMLElement, o: AnalyticsOverview) {
    box.createEl("h3", { text: "Revision analytics" });
    const empty = !o.lifetime.reviews && !o.lifetime.quiz_answers && !o.lifetime.exams;
    if (empty) {
      box.createDiv({ cls: "seshat-hint", text: "Nothing to show yet. Review flashcards, answer quiz questions or take a mock exam and your numbers appear here." });
      return;
    }
    box.createDiv({ cls: "seshat-score-line", text: streakLine(o.streak) });
    box.createDiv({ cls: "seshat-hint", text: weekCompare(o.this_week, o.previous_week) });
    box.createDiv({ cls: "seshat-hint", text: retentionLine(o.retention) });

    box.createEl("h4", { text: "Last 30 days" });
    const bars = box.createDiv("seshat-activity");
    const hs = barHeights(o.daily.map((d) => d.total));
    o.daily.forEach((d, i) => {
      const col = bars.createDiv({ cls: "seshat-activity-col", attr: { title: activityTitle(d) } });
      const bar = col.createDiv({ cls: "seshat-activity-bar" + (d.total ? " has-activity" : "") });
      bar.style.height = `${hs[i]}%`;
    });

    const acc = o.quiz_accuracy_weekly.filter((w) => w.accuracy !== null);
    if (acc.length) {
      box.createEl("h4", { text: "Quiz accuracy by week" });
      for (const w of acc) this.barRow(box, `${w.from.slice(5)} – ${w.to.slice(5)}`, w.accuracy as number, `${w.answers} answers`);
    }
    if (o.exam_trend.length) {
      box.createEl("h4", { text: "Mock exams" });
      for (const x of o.exam_trend) this.barRow(box, x.title, x.percent, x.submitted_at.slice(0, 10));
    }

    if (o.focus.length) {
      box.createEl("h4", { text: "Focus on these" });
      for (const t of o.focus) box.createDiv({ cls: "seshat-hint seshat-focus", text: `${t.topic}: ${masteryText(t)}${evidenceText(t) ? " (" + evidenceText(t) + ")" : ""}` });
    }
    if (o.topics.length) {
      box.createEl("h4", { text: "Topic mastery" });
      for (const t of o.topics.slice(0, 15)) {
        if (t.mastery === null) box.createDiv({ cls: "seshat-hint", text: `${t.topic}: ${masteryText(t)}${t.cards_due ? ` · ${t.cards_due} cards due` : ""}` });
        else this.barRow(box, t.topic, t.mastery, evidenceText(t), masteryClass(t.mastery));
      }
    }
    for (const n of o.notes) box.createDiv({ cls: "seshat-hint", text: n });
  }

  private barRow(parent: HTMLElement, label: string, value: number, note: string, cls = "") {
    const row = parent.createDiv("seshat-bar-row");
    row.createSpan({ text: label });
    const track = row.createDiv("seshat-bar-track");
    const fill = track.createDiv({ cls: "seshat-bar-fill " + cls });
    fill.style.width = `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;
    row.createSpan({ cls: "seshat-hint", text: `${Math.round(value * 100)}% · ${note}` });
  }
}
