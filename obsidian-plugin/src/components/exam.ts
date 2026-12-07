import type { Difficulty, ExamAnswerValue, ExamQuestion, ExamReport, ExamRequest, ExamSummary, QuestionType, StudySourceBody } from "../types";
import { percent } from "./study";

export const EXAM_QUESTION_CHOICES = [5, 10, 15, 20, 30];
export const EXAM_DURATION_CHOICES = [15, 30, 45, 60, 90, 120, 180];
export const EXAM_MARK_CHOICES = [20, 40, 50, 60, 80, 100];
export const EXAM_DEFAULT_TYPES: QuestionType[] = ["mcq", "true_false", "short_answer", "application"];
export const LOW_TIME_SECONDS = 300;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.floor(x)));

/** Same limits as the engine. Total marks are never below the question count (every question carries at least 1 mark). */
export function buildExamRequest(source: StudySourceBody, o: { n: number; types: QuestionType[]; difficulty: Difficulty; minutes: number; marks: number; title: string }): ExamRequest | { problem: string } {
  if (!o.types.length) return { problem: "Choose at least one question type." };
  const n = clamp(o.n, 3, 30);
  const req: ExamRequest = { ...source, num_questions: n, types: o.types, difficulty: o.difficulty, duration_minutes: clamp(o.minutes, 5, 300), total_marks: Math.max(clamp(o.marks, 10, 200), n) };
  if (o.title.trim()) req.title = o.title.trim().slice(0, 100);
  return req;
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const two = (x: number) => String(x).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(r)}` : `${two(m)}:${two(r)}`;
}

export function durationLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export function marksLabel(m: number): string {
  return `${m} mark${m === 1 ? "" : "s"}`;
}

/** Counts down to a fixed deadline, so a slow tab or a throttled timer cannot stretch the exam. */
export class Countdown {
  private deadline: number;
  constructor(remainingSeconds: number, now = Date.now()) {
    this.deadline = now + remainingSeconds * 1000;
  }
  remaining(now = Date.now()): number {
    return Math.max(0, Math.ceil((this.deadline - now) / 1000));
  }
  expired(now = Date.now()): boolean {
    return this.remaining(now) <= 0;
  }
  low(now = Date.now()): boolean {
    return this.remaining(now) <= LOW_TIME_SECONDS;
  }
}

/** One sitting: the answers given so far, which questions are flagged, and where the student is. */
export class ExamAttempt {
  readonly answers = new Map<string, ExamAnswerValue>();
  readonly flagged = new Set<string>();
  private pos = 0;
  private ver = 0;
  private savedVer = 0;

  constructor(readonly questions: ExamQuestion[], draft: Record<string, ExamAnswerValue> = {}) {
    const ids = new Set(questions.map((q) => q.id));
    for (const [id, v] of Object.entries(draft)) if (ids.has(id) && this.isAnswer(v)) this.answers.set(id, v);
  }

  private isAnswer(v: ExamAnswerValue): boolean {
    return typeof v === "string" ? v.trim().length > 0 : true;
  }

  get position(): number {
    return this.pos;
  }
  current(): ExamQuestion {
    return this.questions[this.pos];
  }
  goTo(i: number): void {
    this.pos = Math.min(this.questions.length - 1, Math.max(0, i));
  }
  next(): void {
    this.goTo(this.pos + 1);
  }
  prev(): void {
    this.goTo(this.pos - 1);
  }

  setAnswer(id: string, v: ExamAnswerValue): void {
    if (this.isAnswer(v)) this.answers.set(id, v);
    else this.answers.delete(id); // clearing a text box means unanswered
    this.ver++;
  }
  isAnswered(id: string): boolean {
    return this.answers.has(id);
  }
  toggleFlag(id: string): void {
    if (!this.flagged.delete(id)) this.flagged.add(id);
  }
  get answeredCount(): number {
    return this.questions.filter((q) => this.answers.has(q.id)).length;
  }
  get unanswered(): number {
    return this.questions.length - this.answeredCount;
  }
  /** Bumps on every change, so a slow autosave cannot mark newer edits as saved. */
  get version(): number {
    return this.ver;
  }
  get needsSave(): boolean {
    return this.ver !== this.savedVer;
  }
  markSaved(version: number): void {
    this.savedVer = Math.max(this.savedVer, version);
  }
  /** What the engine receives: only answered questions; text trimmed. 0 and false are real answers. */
  payload(): Record<string, ExamAnswerValue> {
    const out: Record<string, ExamAnswerValue> = {};
    for (const q of this.questions) {
      const v = this.answers.get(q.id);
      if (v !== undefined) out[q.id] = typeof v === "string" ? v.trim() : v;
    }
    return out;
  }
  /** Status of question i in the palette. */
  status(q: ExamQuestion): "answered" | "flagged" | "open" {
    return this.flagged.has(q.id) ? "flagged" : this.answers.has(q.id) ? "answered" : "open";
  }
}

export function submitWarning(a: ExamAttempt): string {
  const un = a.unanswered;
  const base = "You cannot change your answers after submitting.";
  return un ? `${un} question${un === 1 ? " is" : "s are"} unanswered (they score 0). ${base}` : `All questions are answered. ${base}`;
}

export function marksLine(score: number, total: number): string {
  return `${score} / ${total} (${percent(total ? score / total : 0)})`;
}

export function timeUsedLine(r: Pick<ExamReport, "elapsed_seconds" | "overtime"> & { exam: { duration_minutes: number } }): string {
  if (r.elapsed_seconds === null) return "";
  const used = Math.round(r.elapsed_seconds / 60);
  return `${used} min used of ${r.exam.duration_minutes}${r.overtime ? " (over time)" : ""}`;
}

export function examRowLabel(e: ExamSummary): { title: string; state: "ready" | "in_progress" | "graded"; detail: string } {
  const state = e.submitted_at ? "graded" : e.started_at ? "in_progress" : "ready";
  const detail =
    state === "graded" ? `${marksLine(e.score ?? 0, e.total_marks)}` : state === "in_progress" ? "In progress" : `${e.questions} questions · ${durationLabel(e.duration_minutes)}`;
  return { title: e.title, state, detail };
}

/** Wording for the one-line revision hint under the report headline. */
export function weakTopicsLine(r: Pick<ExamReport, "weak_topics">): string {
  const t = r.weak_topics.slice(0, 4).map((x) => `${x.topic} (${percent(x.percent)})`);
  return t.length ? `Revise first: ${t.join(", ")}` : "No topic fell below 60%.";
}
