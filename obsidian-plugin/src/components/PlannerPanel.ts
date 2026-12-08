import { Notice } from "obsidian";
import type { StudyView } from "../views/StudyView";
import { confirmAction } from "./ConfirmModal";
import { tzOffsetMinutes } from "./review";
import { DEFAULT_MINUTES, DIFFICULTY_LABELS, PRIORITY_LABELS, WEEKDAYS, WEEKDAY_LABELS, addDays, completionLine, dayLabel, formatMinutes, groupByDay, isIsoDate, loadMinutes,
  mondayOf, parseMinutes, saveMinutes, sessionTitle, topicMeta } from "./plan";
import type { GenerateResult, PlanSession, PlanTopic, TopicStatus } from "../types/phase5";

type Section = "week" | "topics" | "report";
const SECTIONS: [Section, string][] = [["week", "This week"], ["topics", "Topics and exams"], ["report", "Weekly report"]];
const STATUS_LABELS: Record<TopicStatus, string> = { todo: "To do", in_progress: "In progress", done: "Done" };

/** The Plan tab: topics, exam dates, a weekly schedule and a report. All local; no AI provider is involved. */
export class PlannerPanel {
  private section: Section = "week";
  private weekStart = mondayOf();
  private minutes = loadMinutes();
  private sessionLength = 45;
  private lastGen: GenerateResult | null = null;
  private formOpen = false;

  constructor(private host: StudyView) {}

  prepare() {
    this.weekStart = mondayOf();
  }

  private get vp(): string | null {
    return this.host.plugin.vaultPath();
  }
  private get api() {
    return this.host.plugin.api;
  }

  render(el: HTMLElement) {
    const nav = el.createDiv("seshat-subtabs");
    for (const [id, label] of SECTIONS) {
      const b = nav.createEl("button", { cls: "seshat-subtab" + (this.section === id ? " is-active" : ""), text: label });
      b.addEventListener("click", () => {
        this.section = id;
        this.host.rerender();
      });
    }
    if (!this.vp) return void el.createDiv({ cls: "seshat-error", text: "Could not find the vault folder." });
    if (this.section === "week") this.renderWeek(el);
    else if (this.section === "topics") this.renderTopics(el);
    else this.renderReport(el);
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

  private weekNav(el: HTMLElement) {
    const row = el.createDiv("seshat-week-nav");
    const go = (delta: number) => {
      this.weekStart = delta === 0 ? mondayOf() : addDays(this.weekStart, delta);
      this.lastGen = null;
      this.host.rerender();
    };
    row.createEl("button", { text: "‹", attr: { "aria-label": "Previous week" } }).addEventListener("click", () => go(-7));
    row.createSpan({ cls: "seshat-week-label", text: `Week of ${dayLabel(this.weekStart)}` });
    row.createEl("button", { text: "›", attr: { "aria-label": "Next week" } }).addEventListener("click", () => go(7));
    if (this.weekStart !== mondayOf()) row.createEl("button", { cls: "seshat-link-btn", text: "This week" }).addEventListener("click", () => go(0));
  }

  // ------------------------------------------------------------------------ week
  private renderWeek(el: HTMLElement) {
    const vp = this.vp as string;
    const tz = tzOffsetMinutes();
    this.weekNav(el);
    this.paintGenerateForm(el);
    if (this.lastGen) this.paintGenResult(el, this.lastGen);
    this.fill(el, () => this.api.plannerSchedule(vp, tz, this.weekStart), (box, sch) => {
      const days = groupByDay(sch.sessions, this.weekStart);
      box.createDiv({ cls: "seshat-score-line", text: `${formatMinutes(sch.minutes.planned)} planned · ${formatMinutes(sch.minutes.done)} done` });
      if (!sch.sessions.length) box.createDiv({ cls: "seshat-hint", text: "Nothing scheduled this week. Add topics, then press “Build schedule”." });
      for (const d of days) {
        if (!d.sessions.length) continue;
        const day = box.createDiv("seshat-day");
        day.createDiv({ cls: "seshat-day-title", text: `${dayLabel(d.day)} · ${formatMinutes(d.minutes)}` });
        for (const s of d.sessions) this.paintSession(day, s);
      }
    });
    this.fill(el, () => this.api.plannerPriorities(vp, tz, 5), (box, p) => {
      box.createEl("h4", { text: "What to study next" });
      if (!p.topics.length) return void box.createDiv({ cls: "seshat-hint", text: "No open topics yet." });
      for (const t of p.topics) {
        const row = box.createDiv("seshat-list-row");
        const info = row.createDiv("seshat-list-info");
        info.createDiv({ text: t.title });
        info.createDiv({ cls: "seshat-hint", text: t.reasons.join(" · ") });
        row.createSpan({ cls: "seshat-hint", text: `${formatMinutes(t.remaining)} left` });
      }
    });
  }

  private paintGenerateForm(el: HTMLElement) {
    const form = el.createDiv("seshat-form seshat-plan-form");
    const head = form.createDiv("seshat-form-row");
    head.createEl("h3", { text: "Plan this week" });
    head.createEl("button", { cls: "seshat-link-btn seshat-plan-toggle", text: this.formOpen ? "Hide" : "Set minutes per day" }).addEventListener("click", () => {
      this.formOpen = !this.formOpen;
      this.host.rerender();
    });
    form.createDiv({ cls: "seshat-hint", text: "Fills your free minutes from today onward, highest priority first. Sessions you have done, skipped or moved are never replaced." });
    const inputs: Record<string, HTMLInputElement> = {};
    if (this.formOpen) {
      const grid = form.createDiv("seshat-minutes-grid");
      WEEKDAYS.forEach((d, i) => {
        const cell = grid.createDiv("seshat-minutes-cell");
        cell.createDiv({ cls: "seshat-hint", text: WEEKDAY_LABELS[i] });
        const inp = cell.createEl("input", { type: "number", attr: { min: "0", max: "600", "data-day": d } });
        inp.value = String(this.minutes[d] ?? DEFAULT_MINUTES[d]);
        inputs[d] = inp;
      });
      const row = form.createDiv("seshat-form-row");
      row.createEl("label", { text: "Longest session" });
      const sel = row.createEl("select", { cls: "dropdown seshat-session-len" });
      for (const m of [30, 45, 60, 90]) sel.createEl("option", { value: String(m), text: `${m} minutes` });
      sel.value = String(this.sessionLength);
      sel.addEventListener("change", () => (this.sessionLength = Number(sel.value)));
    }
    form.createEl("button", { cls: "mod-cta seshat-start seshat-build", text: "Build schedule" }).addEventListener("click", () => {
      const next = { ...this.minutes };
      for (const d of WEEKDAYS) {
        if (!inputs[d]) continue;
        const n = parseMinutes(inputs[d].value);
        if (n === null) return void new Notice(`Seshat: ${WEEKDAY_LABELS[WEEKDAYS.indexOf(d)]} needs whole minutes from 0 to 600.`);
        next[d] = n;
      }
      this.minutes = next;
      saveMinutes(next);
      void this.build();
    });
  }

  async build() {
    const vp = this.vp;
    if (!vp) return;
    try {
      const res = await this.api.plannerGenerate(vp, { week_start: this.weekStart, tz_offset_minutes: tzOffsetMinutes(), minutes_per_day: this.minutes, session_minutes: this.sessionLength });
      this.lastGen = res;
    } catch (e) {
      new Notice(`Seshat: ${(e as Error).message}`);
    }
    this.host.rerender();
  }

  private paintGenResult(el: HTMLElement, g: GenerateResult) {
    const box = el.createDiv("seshat-plan-block seshat-gen-result");
    box.createDiv({ cls: "seshat-score-line", text: `Added ${g.created.length} session${g.created.length === 1 ? "" : "s"}${g.cleared ? ` (replaced ${g.cleared} earlier suggestions)` : ""}.` });
    for (const w of g.warnings) box.createDiv({ cls: "seshat-warning", text: w });
    for (const u of g.unscheduled) box.createDiv({ cls: "seshat-hint", text: `Not scheduled: ${u.title} (${formatMinutes(u.minutes)})` });
    if (g.note) box.createDiv({ cls: "seshat-hint", text: g.note });
  }

  private paintSession(day: HTMLElement, s: PlanSession) {
    const vp = this.vp as string;
    const row = day.createDiv({ cls: `seshat-list-row seshat-session is-${s.status}`, attr: { "data-session": s.id } });
    const info = row.createDiv("seshat-list-info");
    info.createDiv({ cls: s.status === "skipped" ? "seshat-struck" : "", text: `${sessionTitle(s)} · ${formatMinutes(s.actual_minutes ?? s.minutes)}` });
    info.createDiv({ cls: "seshat-hint", text: s.status === "planned" ? (s.generated ? "suggested" : "added by you") : s.status });
    const act = async (patch: Parameters<typeof this.api.plannerPatchSession>[2]) => {
      try {
        const r = await this.api.plannerPatchSession(vp, s.id, patch);
        if (r.suggest_complete) new Notice(`Seshat: you have logged the estimated time for “${s.topic_title}”. Mark it done in Topics when you feel ready.`);
      } catch (e) {
        new Notice(`Seshat: ${(e as Error).message}`);
      }
      this.host.rerender();
    };
    if (s.status === "planned") {
      const mins = row.createEl("input", { type: "number", cls: "seshat-actual", attr: { min: "1", max: "600", placeholder: String(s.minutes), "aria-label": "Minutes you actually studied" } });
      row.createEl("button", { cls: "seshat-session-done", text: "Done" }).addEventListener("click", () => {
        const raw = mins.value.trim();
        const n = raw ? parseMinutes(raw) : null;
        if (raw && (n === null || n < 1)) return void new Notice("Seshat: minutes studied must be a whole number from 1 to 600.");
        void act({ status: "done", ...(n ? { actual_minutes: n } : {}) });
      });
      row.createEl("button", { cls: "seshat-session-skip", text: "Skip" }).addEventListener("click", () => void act({ status: "skipped" }));
      const move = row.createEl("select", { cls: "dropdown seshat-session-move", attr: { "aria-label": "Move to another day" } });
      move.createEl("option", { value: "", text: "Move…" });
      for (let i = 0; i < 7; i++) {
        const d = addDays(this.weekStart, i);
        if (d !== s.day) move.createEl("option", { value: d, text: dayLabel(d) });
      }
      move.addEventListener("change", () => move.value && void act({ day: move.value }));
    } else {
      row.createEl("button", { cls: "seshat-session-undo", text: "Undo" }).addEventListener("click", () => void act({ status: "planned" }));
    }
    row.createEl("button", { cls: "clickable-icon seshat-session-del", text: "✕", attr: { "aria-label": "Delete session" } }).addEventListener("click", async () => {
      try {
        await this.api.plannerDeleteSession(vp, s.id);
      } catch (e) {
        new Notice(`Seshat: ${(e as Error).message}`);
      }
      this.host.rerender();
    });
  }

  // ---------------------------------------------------------------------- topics
  private renderTopics(el: HTMLElement) {
    const vp = this.vp as string;
    this.paintTopicForm(el);
    this.fill(el, () => this.api.plannerTopics(vp), (box, { topics }) => {
      box.createEl("h4", { text: `Topics (${topics.length})` });
      if (!topics.length) box.createDiv({ cls: "seshat-hint", text: "No topics yet. Add the things you need to learn, or use the current note." });
      for (const status of ["in_progress", "todo", "done"] as TopicStatus[]) {
        const list = topics.filter((t) => t.status === status);
        if (!list.length) continue;
        box.createDiv({ cls: "seshat-hint seshat-group", text: STATUS_LABELS[status] });
        for (const t of list) this.paintTopic(box, t);
      }
    });
    this.paintExams(el);
  }

  private paintTopicForm(el: HTMLElement) {
    const vp = this.vp as string;
    const form = el.createDiv("seshat-form seshat-topic-form");
    form.createEl("h3", { text: "Add a topic" });
    const r1 = form.createDiv("seshat-form-row");
    const title = r1.createEl("input", { type: "text", cls: "seshat-form-input seshat-topic-title", attr: { placeholder: "e.g. Page replacement algorithms" } });
    const course = r1.createEl("input", { type: "text", cls: "seshat-form-input seshat-topic-course", attr: { placeholder: "Course (optional), e.g. SIT 101" } });
    const r2 = form.createDiv("seshat-form-row");
    const pri = r2.createEl("select", { cls: "dropdown seshat-topic-priority" });
    for (const k of [3, 2, 1]) pri.createEl("option", { value: String(k), text: `${PRIORITY_LABELS[k]} priority` });
    pri.value = "2";
    const dif = r2.createEl("select", { cls: "dropdown seshat-topic-difficulty" });
    for (const k of [1, 2, 3, 4, 5]) dif.createEl("option", { value: String(k), text: DIFFICULTY_LABELS[k] });
    dif.value = "3";
    const est = r2.createEl("input", { type: "number", cls: "seshat-topic-minutes", attr: { min: "5", max: "1200", "aria-label": "Minutes needed" } });
    est.value = "45";
    r2.createSpan({ cls: "seshat-hint", text: "minutes needed" });
    const add = async (t: { title: string; course?: string; note_path?: string }) => {
      const minutes = Math.floor(Number(est.value));
      if (!t.title.trim()) return void new Notice("Seshat: give the topic a title.");
      if (!Number.isFinite(minutes) || minutes < 5 || minutes > 1200) return void new Notice("Seshat: minutes needed must be between 5 and 1200.");
      try {
        await this.api.plannerAddTopic(vp, { ...t, title: t.title.trim(), priority: Number(pri.value), difficulty: Number(dif.value), est_minutes: minutes });
      } catch (e) {
        return void new Notice(`Seshat: ${(e as Error).message}`);
      }
      this.host.rerender();
    };
    const row = form.createDiv("seshat-form-row");
    row.createEl("button", { cls: "mod-cta seshat-topic-add", text: "Add topic" }).addEventListener("click", () => void add({ title: title.value, course: course.value.trim() }));
    row.createEl("button", { cls: "seshat-topic-from-note", text: "Use the open note" }).addEventListener("click", async () => {
      await this.host.refreshActive();
      const name = this.host.activeNoteName();
      const path = this.host.activePath ?? "";
      if (!name) return void new Notice("Seshat: open a Markdown note first.");
      void add({ title: name, course: course.value.trim(), note_path: path });
    });
  }

  private paintTopic(box: HTMLElement, t: PlanTopic) {
    const vp = this.vp as string;
    const row = box.createDiv({ cls: "seshat-list-row seshat-topic", attr: { "data-topic": t.id } });
    const info = row.createDiv("seshat-list-info");
    info.createDiv({ cls: t.status === "done" ? "seshat-struck" : "", text: t.title });
    info.createDiv({ cls: "seshat-hint", text: topicMeta(t) });
    const sel = row.createEl("select", { cls: "dropdown seshat-topic-status", attr: { "aria-label": "Status" } });
    for (const k of ["todo", "in_progress", "done"] as TopicStatus[]) sel.createEl("option", { value: k, text: STATUS_LABELS[k] });
    sel.value = t.status;
    sel.addEventListener("change", async () => {
      try {
        await this.api.plannerPatchTopic(vp, t.id, { status: sel.value as TopicStatus });
      } catch (e) {
        new Notice(`Seshat: ${(e as Error).message}`);
      }
      this.host.rerender();
    });
    row.createEl("button", { cls: "seshat-topic-flag", text: t.flagged ? "Unflag" : "Flag difficult" }).addEventListener("click", async () => {
      try {
        await this.api.plannerPatchTopic(vp, t.id, { flagged: !t.flagged });
      } catch (e) {
        new Notice(`Seshat: ${(e as Error).message}`);
      }
      this.host.rerender();
    });
    row.createEl("button", { cls: "clickable-icon seshat-topic-del", text: "✕", attr: { "aria-label": "Delete topic" } }).addEventListener("click", async () => {
      const ok = await confirmAction(this.host.app, "Delete topic?", `“${t.title}” and its scheduled sessions will be removed. Your notes are not touched.`, "Delete");
      if (!ok) return;
      try {
        await this.api.plannerDeleteTopic(vp, t.id);
      } catch (e) {
        new Notice(`Seshat: ${(e as Error).message}`);
      }
      this.host.rerender();
    });
  }

  private paintExams(el: HTMLElement) {
    const vp = this.vp as string;
    this.fill(el, () => this.api.plannerExams(vp), (box, { exams }) => {
      box.createEl("h4", { text: "Exam dates" });
      box.createDiv({ cls: "seshat-hint", text: "Topics in a course with an upcoming exam move up the priority list. Leave the course empty for an exam that covers everything." });
      for (const x of exams) {
        const row = box.createDiv({ cls: "seshat-list-row seshat-exam-row", attr: { "data-exam": x.id } });
        row.createDiv({ cls: "seshat-list-info", text: `${x.title}${x.course ? " · " + x.course : ""} · ${x.exam_date}` });
        row.createEl("button", { cls: "clickable-icon", text: "✕", attr: { "aria-label": "Delete exam" } }).addEventListener("click", async () => {
          try {
            await this.api.plannerDeleteExam(vp, x.id);
          } catch (e) {
            new Notice(`Seshat: ${(e as Error).message}`);
          }
          this.host.rerender();
        });
      }
      const form = box.createDiv("seshat-form-row");
      const title = form.createEl("input", { type: "text", cls: "seshat-form-input seshat-exam-title", attr: { placeholder: "e.g. SIT 101 CAT 1" } });
      const course = form.createEl("input", { type: "text", cls: "seshat-form-input seshat-exam-course", attr: { placeholder: "Course (optional)" } });
      const date = form.createEl("input", { type: "date", cls: "seshat-exam-date" });
      form.createEl("button", { cls: "seshat-exam-add", text: "Add exam" }).addEventListener("click", async () => {
        if (!title.value.trim()) return void new Notice("Seshat: give the exam a title.");
        if (!isIsoDate(date.value)) return void new Notice("Seshat: choose the exam date.");
        try {
          await this.api.plannerAddExam(vp, { title: title.value.trim(), course: course.value.trim(), exam_date: date.value });
        } catch (e) {
          return void new Notice(`Seshat: ${(e as Error).message}`);
        }
        this.host.rerender();
      });
    });
  }

  // ---------------------------------------------------------------------- report
  private renderReport(el: HTMLElement) {
    const vp = this.vp as string;
    this.weekNav(el);
    this.fill(el, () => this.api.plannerReport(vp, tzOffsetMinutes(), this.weekStart), (box, r) => {
      box.createEl("h3", { text: "Weekly report" });
      box.createDiv({ cls: "seshat-score-line", text: completionLine(r.minutes.completion) });
      box.createDiv({ cls: "seshat-hint", text: `${formatMinutes(r.minutes.done)} done of ${formatMinutes(r.minutes.planned)} planned · sessions: ${r.sessions.done} done, ${r.sessions.skipped} skipped, ${r.sessions.missed} missed` });
      box.createDiv({ cls: "seshat-hint", text: `Flashcard reviews ${r.activity.flashcard_reviews} · quiz answers ${r.activity.quiz_answers} · exams ${r.activity.exams} · active days ${r.activity.active_days}` });
      if (r.topics_worked.length) {
        box.createEl("h4", { text: "Topics worked on" });
        for (const t of r.topics_worked) box.createDiv({ cls: "seshat-hint", text: `${t.title}: ${formatMinutes(t.done)} done of ${formatMinutes(t.planned)}` });
      }
      if (r.topics_completed.length) box.createDiv({ cls: "seshat-score-line", text: `Completed: ${r.topics_completed.join(", ")}` });
      if (r.missed_sessions.length) {
        box.createEl("h4", { text: "Missed (reschedule or skip these)" });
        for (const m of r.missed_sessions) box.createDiv({ cls: "seshat-hint", text: `${dayLabel(m.day)}: ${m.title ?? "(deleted topic)"} (${formatMinutes(m.minutes)})` });
      }
      if (r.weak_topics.length) box.createDiv({ cls: "seshat-hint", text: `Weak topics: ${r.weak_topics.map((w) => `${w.topic}${w.mastery === null ? "" : " " + Math.round(w.mastery * 100) + "%"}`).join(", ")}` });
      if (r.next_focus.length) {
        box.createEl("h4", { text: "Next focus" });
        for (const f of r.next_focus) box.createDiv({ cls: "seshat-hint", text: `${f.title}: ${f.reasons.join(" · ")}` });
      }
      for (const n of r.notes) box.createDiv({ cls: "seshat-hint", text: n });
    });
  }
}
