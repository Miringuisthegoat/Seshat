import { Notice } from "obsidian";
import type { StudyView } from "../views/StudyView";
import { ApiError, errorMessage } from "../api/client";
import { confirmAction } from "./ConfirmModal";
import { Countdown, EXAM_DEFAULT_TYPES, EXAM_DURATION_CHOICES, EXAM_MARK_CHOICES, EXAM_QUESTION_CHOICES, ExamAttempt, buildExamRequest, durationLabel, examRowLabel, formatClock, marksLabel, marksLine, submitWarning, timeUsedLine, weakTopicsLine } from "./exam";
import { noteName } from "./search";
import { DIFFICULTY_LABELS, QUESTION_TYPE_LABELS, SourceKind, percent, shortDate } from "./study";
import type { Difficulty, ExamMeta, ExamQuestion, ExamReport, ExamSummary, ExamView, QuestionType } from "../types";

type Screen = "home" | "loading" | "intro" | "run" | "report";
const AUTOSAVE_EVERY = 20; // seconds

/** The Exams tab: set up a paper, sit it against the clock, get a marked report. Owns its own screens inside the tab. */
export class ExamPanel {
  kind: SourceKind = "note";
  private screen: Screen = "home";
  private el: HTMLElement | null = null;
  private n = 10;
  private types = new Set<QuestionType>(EXAM_DEFAULT_TYPES);
  private difficulty: Difficulty = "mixed";
  private minutes = 60;
  private marks = 50;
  private title = "";

  private exam: ExamMeta | null = null;
  private questions: ExamQuestion[] = [];
  private attempt: ExamAttempt | null = null;
  private countdown: Countdown | null = null;
  private report: ExamReport | null = null;
  private timer: number | null = null;
  private ticks = 0;
  private submitting = false;
  private autoTried = false;
  private clockEl: HTMLElement | null = null;
  private countEl: HTMLElement | null = null;
  private paletteEl: HTMLElement | null = null;
  private loadingText = "";

  constructor(private host: StudyView) {}

  dispose() {
    this.stopTimer();
  }

  /** Called when the tab is opened from a command: back to the setup form, unless a paper is being sat or marked. */
  prepare() {
    if (this.screen !== "run" && this.screen !== "loading") this.screen = "home";
  }

  render(el: HTMLElement) {
    this.el = el;
    el.empty();
    this.clockEl = this.countEl = this.paletteEl = null;
    switch (this.screen) {
      case "home": return this.renderHome(el);
      case "loading": return this.renderLoading(el);
      case "intro": return this.renderIntro(el);
      case "run": return this.renderRun(el);
      case "report": return this.renderReport(el);
    }
  }

  private show(s: Screen) {
    this.screen = s;
    this.host.rerender();
  }

  // ----------------------------------------------------------------- home
  private renderHome(el: HTMLElement) {
    const form = el.createDiv("seshat-form");
    form.createEl("h3", { text: "New mock exam" });
    form.createDiv({ cls: "seshat-hint", text: "An AI-written practice paper based on your notes. It is not an official university examination." });
    const src = this.host.sourceControls(form, this.kind, (k) => (this.kind = k));
    const row = (label: string) => {
      const r = form.createDiv("seshat-form-row");
      r.createEl("label", { text: label });
      return r;
    };
    const select = (r: HTMLElement, values: [string, string][], cur: string, on: (v: string) => void) => {
      const sel = r.createEl("select", { cls: "dropdown" });
      values.forEach(([v, t]) => sel.createEl("option", { value: v, text: t }));
      sel.value = cur;
      sel.addEventListener("change", () => on(sel.value));
    };
    select(row("Questions"), EXAM_QUESTION_CHOICES.map((x) => [String(x), String(x)]), String(this.n), (v) => (this.n = Number(v)));
    select(row("Time allowed"), EXAM_DURATION_CHOICES.map((x) => [String(x), durationLabel(x)]), String(this.minutes), (v) => (this.minutes = Number(v)));
    select(row("Total marks"), EXAM_MARK_CHOICES.map((x) => [String(x), String(x)]), String(this.marks), (v) => (this.marks = Number(v)));
    select(row("Difficulty"), (Object.keys(DIFFICULTY_LABELS) as Difficulty[]).map((d) => [d, DIFFICULTY_LABELS[d]]), this.difficulty, (v) => (this.difficulty = v as Difficulty));
    const tRow = row("Question types");
    const box = tRow.createDiv("seshat-type-list");
    (Object.keys(QUESTION_TYPE_LABELS) as QuestionType[]).forEach((t) => {
      const l = box.createEl("label", { cls: "seshat-check" });
      const c = l.createEl("input", { type: "checkbox" });
      c.checked = this.types.has(t);
      c.addEventListener("change", () => (c.checked ? this.types.add(t) : this.types.delete(t)));
      l.createSpan({ text: QUESTION_TYPE_LABELS[t] });
    });
    const titleRow = row("Title (optional)");
    const inp = titleRow.createEl("input", { type: "text", cls: "seshat-form-input", attr: { placeholder: "e.g. SIT 101 midterm practice" } });
    inp.value = this.title;
    inp.addEventListener("input", () => (this.title = inp.value));
    this.host.modeControl(form);
    this.host.privacy(form, src.read);
    form.createEl("button", { cls: "mod-cta seshat-start", text: "Create exam" }).addEventListener("click", () => void this.create());

    const list = el.createDiv("seshat-list");
    list.createEl("h3", { text: "Your exams" });
    const vp = this.host.plugin.vaultPath();
    if (!vp) return;
    const body = list.createDiv();
    body.createDiv({ cls: "seshat-hint", text: "Loading…" });
    this.host.plugin.api
      .examList(vp)
      .then((rows) => {
        if (!body.isConnected) return;
        body.empty();
        if (!rows.length) return void body.createDiv({ cls: "seshat-hint", text: "None yet. Create one above." });
        rows.forEach((r) => this.examRow(body, r));
      })
      .catch((e) => {
        if (!body.isConnected) return;
        body.empty();
        body.createDiv({ cls: "seshat-hint", text: `Could not load exams: ${errorMessage(e)}` });
      });
  }

  private examRow(parent: HTMLElement, e: ExamSummary) {
    const { title, state, detail } = examRowLabel(e);
    const row = parent.createDiv("seshat-list-row");
    const info = row.createDiv("seshat-list-info");
    info.createDiv({ cls: "seshat-list-title", text: title });
    info.createDiv({ cls: "seshat-hint", text: `${shortDate(e.created_at)} · ${detail}` });
    row.createEl("button", { text: state === "graded" ? "Report" : state === "in_progress" ? "Resume" : "Start" }).addEventListener("click", () => void this.open(e.id));
    this.host.iconButton(row, "trash-2", "Delete exam", async () => {
      const vp = this.host.plugin.vaultPath();
      if (!vp || !(await confirmAction(this.host.app, "Delete this exam?", "The paper, your answers and the report are removed from Seshat's local study data. Your notes are not touched.", "Delete"))) return;
      try {
        await this.host.plugin.api.examDelete(vp, e.id);
        this.host.rerender();
      } catch (err) {
        new Notice(`Seshat: ${errorMessage(err)}`);
      }
    });
  }

  // ------------------------------------------------------------ create / open
  async create() {
    await this.host.refreshActive();
    const vp = this.host.plugin.vaultPath();
    if (!vp) return void new Notice("Seshat: could not find the vault folder.");
    const { source, problem } = this.host.sourceFor(this.kind);
    if (problem) return void new Notice(`Seshat: ${problem}`);
    const req = buildExamRequest(source, { n: this.n, types: [...this.types], difficulty: this.difficulty, minutes: this.minutes, marks: this.marks, title: this.title });
    if ("problem" in req) return void new Notice(`Seshat: ${req.problem}`);
    this.loadingText = `Writing a ${req.num_questions}-question paper…`;
    this.screen = "loading";
    this.host.rerender();
    try {
      const r = await this.host.plugin.api.examGenerate(vp, req);
      this.exam = r.exam;
      this.questions = r.questions;
      this.screen = "intro";
      this.host.rerender();
      if (r.warnings.length) new Notice(`Seshat: ${r.warnings[0]}`, 8000);
    } catch (e) {
      this.screen = "home";
      this.host.rerender();
      if (this.el) this.host.errorBox(this.el, e, () => void this.create());
    }
  }

  private async open(id: string) {
    const vp = this.host.plugin.vaultPath();
    if (!vp) return;
    try {
      const v = await this.host.plugin.api.examGet(vp, id);
      this.exam = v.exam;
      this.questions = v.questions;
      if (v.report) {
        this.report = v.report;
        this.show("report");
      } else if (v.exam.status === "in_progress") this.beginRun(v);
      else this.show("intro");
    } catch (e) {
      new Notice(`Seshat: ${errorMessage(e)}`);
    }
  }

  private async startExam() {
    const vp = this.host.plugin.vaultPath();
    if (!vp || !this.exam) return;
    try {
      this.beginRun(await this.host.plugin.api.examStart(vp, this.exam.id));
    } catch (e) {
      new Notice(`Seshat: ${errorMessage(e)}`);
    }
  }

  private beginRun(v: ExamView) {
    this.exam = v.exam;
    this.questions = v.questions;
    this.attempt = new ExamAttempt(v.questions, v.answers ?? {});
    const left = v.exam.remaining_seconds ?? v.exam.duration_minutes * 60;
    this.countdown = new Countdown(left);
    this.autoTried = left <= 0; // resumed after time ran out: let the student press Submit themselves
    this.submitting = false;
    this.ticks = 0;
    this.startTimer();
    this.show("run");
  }

  // --------------------------------------------------------------- intro
  private renderIntro(el: HTMLElement) {
    const x = this.exam;
    if (!x) return void this.show("home");
    const box = el.createDiv("seshat-form");
    box.createEl("h3", { text: x.title });
    box.createDiv({ text: `${this.questions.length} questions · ${x.total_marks} marks · ${durationLabel(x.duration_minutes)}` });
    box.createDiv({ cls: "seshat-hint", text: x.disclaimer });
    const ul = box.createEl("ul", { cls: "seshat-exam-rules" });
    ["The clock starts when you press Start and cannot be paused or restarted.", "Your answers are saved as you go, so closing the tab does not lose them.", "When time runs out your answers are submitted and marked automatically.", "Answers, marking scheme and feedback appear after you submit."].forEach((t) => ul.createEl("li", { text: t }));
    const nav = box.createDiv("seshat-q-nav");
    nav.createEl("button", { cls: "mod-cta", text: "Start exam" }).addEventListener("click", () => void this.startExam());
    nav.createEl("button", { text: "Back" }).addEventListener("click", () => this.show("home"));
  }

  private renderLoading(el: HTMLElement) {
    const box = el.createDiv("seshat-loading");
    box.createDiv({ cls: "seshat-spinner" });
    box.createDiv({ cls: "seshat-loading-title", text: this.loadingText });
    box.createDiv({ cls: "seshat-hint", text: "This can take a little while." });
  }

  // ------------------------------------------------------------------ timer
  private startTimer() {
    this.stopTimer();
    this.timer = window.setInterval(() => this.tick(), 1000);
  }
  private stopTimer() {
    if (this.timer !== null) window.clearInterval(this.timer);
    this.timer = null;
  }

  private tick() {
    if (!this.countdown || !this.attempt) return;
    this.ticks++;
    if (this.clockEl?.isConnected) {
      this.clockEl.setText(formatClock(this.countdown.remaining()));
      this.clockEl.toggleClass("is-low", this.countdown.low());
    }
    if (this.ticks % AUTOSAVE_EVERY === 0) void this.saveDraft();
    if (this.countdown.expired() && !this.autoTried && !this.submitting) {
      this.autoTried = true;
      new Notice("Seshat: time is up. Submitting your answers.", 6000);
      void this.submit(true);
    }
  }

  private async saveDraft() {
    const a = this.attempt;
    const vp = this.host.plugin.vaultPath();
    if (!a || !this.exam || !vp || !a.needsSave || this.screen === "report") return;
    const v = a.version;
    try {
      await this.host.plugin.api.examDraft(vp, this.exam.id, a.payload());
      a.markSaved(v);
    } catch {
      /* stays dirty; the next tick retries */
    }
  }

  // ---------------------------------------------------------------- the paper
  private renderRun(el: HTMLElement) {
    const a = this.attempt;
    const x = this.exam;
    if (!a || !x || !this.countdown) return void this.show("home");
    const top = el.createDiv("seshat-exam-top");
    top.createDiv({ cls: "seshat-list-title", text: x.title });
    this.clockEl = top.createDiv({ cls: "seshat-clock" + (this.countdown.low() ? " is-low" : ""), text: formatClock(this.countdown.remaining()) });
    this.countEl = top.createDiv({ cls: "seshat-hint" });
    this.paletteEl = el.createDiv("seshat-palette");
    const stage = el.createDiv("seshat-q-card");
    const err = el.createDiv("seshat-q-err");
    const nav = el.createDiv("seshat-q-nav");
    this.paintPalette();
    this.paintQuestion(stage);
    nav.createEl("button", { text: "Previous" }).addEventListener("click", () => this.go(a.position - 1));
    nav.createEl("button", { text: "Next" }).addEventListener("click", () => this.go(a.position + 1));
    const flag = nav.createEl("button", { text: a.flagged.has(a.current().id) ? "Unflag" : "Flag for review" });
    flag.addEventListener("click", () => {
      a.toggleFlag(a.current().id);
      flag.setText(a.flagged.has(a.current().id) ? "Unflag" : "Flag for review");
      this.paintPalette();
    });
    const sub = nav.createEl("button", { cls: "mod-warning seshat-submit-exam", text: "Submit exam" });
    sub.addEventListener("click", () => void this.submit(false, err));
    this.runErr = err;
  }
  private runErr: HTMLElement | null = null;

  private go(i: number) {
    const a = this.attempt;
    if (!a) return;
    a.goTo(i);
    void this.saveDraft();
    this.host.rerender();
  }

  private paintPalette() {
    const a = this.attempt;
    if (!a || !this.paletteEl) return;
    this.paletteEl.empty();
    for (const q of a.questions) {
      const b = this.paletteEl.createEl("button", { cls: `seshat-pal is-${a.status(q)}${q.index === a.position ? " is-current" : ""}`, text: String(q.index + 1), attr: { "aria-label": `Question ${q.index + 1}` } });
      b.addEventListener("click", () => this.go(q.index));
    }
    this.countEl?.setText(`Answered ${a.answeredCount} of ${a.questions.length}`);
  }

  private paintQuestion(stage: HTMLElement) {
    const a = this.attempt as ExamAttempt;
    const q = a.current();
    const meta = stage.createDiv("seshat-q-meta");
    meta.createSpan({ cls: "seshat-badge", text: q.section });
    meta.createSpan({ cls: "seshat-badge", text: marksLabel(q.marks) });
    meta.createSpan({ cls: "seshat-badge", text: `Question ${q.index + 1} of ${a.questions.length}` });
    if (!q.grounded) meta.createSpan({ cls: "seshat-badge is-general", text: "General knowledge" });
    this.host.md(stage.createDiv("seshat-q-prompt"), q.prompt);
    const area = stage.createDiv("seshat-q-inputs");
    const cur = a.answers.get(q.id);
    const changed = (v: number | boolean | string) => {
      a.setAnswer(q.id, v);
      this.paintPalette();
    };
    if (q.type === "mcq") {
      q.options.forEach((opt, i) => {
        const l = area.createEl("label", { cls: "seshat-option" });
        const r = l.createEl("input", { type: "radio", attr: { name: "seshat-exam-mcq" } });
        r.checked = cur === i;
        r.addEventListener("change", () => changed(i));
        l.createSpan({ cls: "seshat-option-letter", text: "ABCDE"[i] + "." });
        l.createSpan({ text: opt });
      });
    } else if (q.type === "true_false") {
      const row = area.createDiv("seshat-tf");
      for (const v of [true, false]) {
        const b = row.createEl("button", { cls: "seshat-tf-btn" + (cur === v ? " is-selected" : ""), text: v ? "True" : "False" });
        b.addEventListener("click", () => {
          changed(v);
          row.querySelectorAll(".seshat-tf-btn").forEach((x) => x.removeClass("is-selected"));
          b.addClass("is-selected");
        });
      }
    } else {
      const ta = area.createEl("textarea", { cls: "seshat-q-text", attr: { rows: q.type === "application" ? "10" : "6", placeholder: "Write your answer…" } });
      ta.value = typeof cur === "string" ? cur : "";
      ta.addEventListener("input", () => changed(ta.value));
    }
  }

  // ------------------------------------------------------------------ submit
  private async submit(auto: boolean, err?: HTMLElement) {
    const a = this.attempt;
    const x = this.exam;
    const vp = this.host.plugin.vaultPath();
    if (!a || !x || !vp || this.submitting) return;
    if (!auto && !(await confirmAction(this.host.app, "Submit exam?", submitWarning(a), "Submit"))) return;
    this.submitting = true;
    this.loadingText = "Marking your answers…";
    this.screen = "loading";
    this.host.rerender();
    try {
      const report = await this.host.plugin.api.examGrade(vp, x.id, a.payload());
      this.report = report;
      this.exam = report.exam;
      this.stopTimer();
      this.attempt = null;
      this.submitting = false;
      this.show("report");
    } catch (e) {
      this.submitting = false;
      this.screen = "run";
      this.host.rerender();
      const target = this.runErr ?? err;
      if (target) this.host.errorBox(target, e, () => void this.submit(true, target));
      if (e instanceof ApiError && e.code === "already_graded") await this.open(x.id); // graded elsewhere: show that report
    }
  }

  // ------------------------------------------------------------------ report
  private renderReport(el: HTMLElement) {
    const r = this.report;
    if (!r) return void this.show("home");
    const head = el.createDiv("seshat-results");
    head.createEl("h3", { text: r.exam.title });
    head.createDiv({ cls: "seshat-score", text: marksLine(r.score, r.total) });
    head.createDiv({ cls: "seshat-score-line", text: r.band });
    const t = timeUsedLine(r);
    if (t) head.createDiv({ cls: "seshat-hint", text: t });
    head.createDiv({ cls: "seshat-hint", text: weakTopicsLine(r) });
    head.createDiv({ cls: "seshat-hint", text: r.disclaimer });

    if (r.sections.length) {
      const box = el.createDiv("seshat-bars");
      box.createEl("h4", { text: "By section" });
      for (const s of r.sections) {
        const row = box.createDiv("seshat-bar-row");
        row.createSpan({ cls: "seshat-bar-label", text: s.name });
        this.host.bar(row, s.total ? s.score / s.total : 0, `${s.score}/${s.total}`);
      }
    }
    if (r.topics.length) {
      const box = el.createDiv("seshat-bars");
      box.createEl("h4", { text: "By topic" });
      for (const s of r.topics) {
        const row = box.createDiv("seshat-bar-row");
        row.createSpan({ cls: "seshat-bar-label", text: s.topic });
        this.host.bar(row, s.percent, `${s.score}/${s.total}`);
      }
    }
    if (r.revision.length) {
      const box = el.createDiv("seshat-bars");
      box.createEl("h4", { text: "Where to revise" });
      for (const v of r.revision) {
        const row = box.createDiv("seshat-revise");
        row.createSpan({ text: `${v.topic} (${percent(v.percent)}) → ` });
        if (v.sources.length) this.host.sources(row, v.sources, true);
        else row.createSpan({ cls: "seshat-hint", text: "no linked note" });
      }
    }
    el.createEl("h4", { text: "Question by question" });
    for (const q of r.questions) {
      const d = el.createEl("details", { cls: "seshat-review" });
      const sum = d.createEl("summary");
      sum.createSpan({ cls: `seshat-dot-verdict is-${q.verdict}` });
      sum.createSpan({ text: ` ${q.index + 1}. ${q.prompt.replace(/\s+/g, " ").slice(0, 80)}${q.prompt.length > 80 ? "…" : ""}  `});
      sum.createSpan({ cls: "seshat-hint", text: `${q.awarded}/${q.marks}` });
      const body = d.createDiv("seshat-review-body");
      this.host.md(body.createDiv(), q.prompt);
      body.createDiv({ cls: "seshat-your-answer", text: q.answer ? `Your answer: ${q.answer}` : "Your answer: (none)" });
      const fb = body.createDiv(`seshat-feedback is-${q.verdict}`);
      fb.createDiv({ cls: "seshat-verdict", text: `${q.awarded} / ${q.marks} marks` });
      if (q.feedback) this.host.md(fb.createDiv("seshat-feedback-text"), q.feedback);
      const ans = fb.createDiv("seshat-correct");
      ans.createEl("strong", { text: "Model answer: " });
      this.host.md(ans.createSpan(), q.correct_answer);
      if (q.type !== "mcq" && q.type !== "true_false") {
        fb.createDiv({ cls: "seshat-hint", text: "Marking scheme:" });
        const ul = fb.createEl("ul");
        q.marking_scheme.forEach((p) => ul.createEl("li", { text: `${p.point} (${p.marks})${q.missing_points.includes(p.point) ? " missed" : ""}` }));
        if (q.missing_points.length && !q.marking_scheme.some((p) => q.missing_points.includes(p.point))) {
          fb.createDiv({ cls: "seshat-hint", text: `You missed: ${q.missing_points.join("; ")}` });
        }
      }
      if (q.explanation) this.host.md(fb.createDiv("seshat-explanation"), q.explanation);
      this.host.sources(fb, q.sources, q.grounded);
    }
    const nav = el.createDiv("seshat-q-nav");
    nav.createEl("button", { cls: "mod-cta", text: "New exam" }).addEventListener("click", () => {
      this.report = null;
      this.show("home");
    });
    nav.createEl("button", { text: "All exams" }).addEventListener("click", () => {
      this.report = null;
      this.show("home");
    });
  }
}
