import type { AnswerMode, CardsRequest, Difficulty, FlashCard, QuestionType, QuizAnswerResult, QuizQuestion, QuizRequest, QuizSessionView, Rating, StudySourceBody, StudyProgress, Verdict } from "../types";
import { MAX_NOTE_CHARS, MAX_SELECTION_CHARS, clip } from "./chat";
import { splitList } from "./search";
import { isPdfPath } from "../vault/readable";
import { MAX_PICKED_NOTES } from "./notePicker";

// ---------------------------------------------------------------- what to study
export type SourceKind = "note" | "notes" | "selection" | "topic" | "folder" | "course" | "tag";

export const SOURCE_LABELS: Record<SourceKind, string> = {
  note: "The open note",
  notes: "Specific notes I choose",
  selection: "Selected text",
  topic: "A topic (search my vault)",
  folder: "The open note's folder",
  course: "A course",
  tag: "A tag",
};

export interface SourceInputs {
  topic: string; // topic text, course name(s) or tag(s), depending on kind
  activePath: string | null;
  activeContent: string | null;
  selection: string | null;
  mode: AnswerMode;
  paths?: string[]; // notes picked for the "notes" source
}

/** Turns the setup form into the engine's source fields. `problem` says why it cannot be used yet. */
export function buildSource(kind: SourceKind, i: SourceInputs): { source: StudySourceBody; problem: string | null } {
  const base: StudySourceBody = { answer_mode: i.mode };
  switch (kind) {
    case "note":
      // A PDF is studied from the engine's index, so only its path is sent.
      if (i.activePath && isPdfPath(i.activePath)) return { source: { ...base, folders: [i.activePath] }, problem: null };
      if (!i.activePath || i.activeContent === null) return { source: base, problem: "Open a Markdown note first." };
      if (!i.activeContent.trim()) return { source: base, problem: "The open note is empty." };
      return { source: { ...base, note: { path: i.activePath, content: clip(i.activeContent, MAX_NOTE_CHARS) } }, problem: null };
    case "selection":
      if (!i.selection || !i.selection.trim()) return { source: base, problem: "Select some text in a note first." };
      return { source: { ...base, selected_text: clip(i.selection, MAX_SELECTION_CHARS), ...(i.activePath ? { selected_note_path: i.activePath } : {}) }, problem: null };
    case "notes": {
      const paths = [...new Set((i.paths ?? []).map((p) => p.replace(/\\/g, "/")))];
      if (!paths.length) return { source: base, problem: "Choose at least one note to be tested on." };
      if (paths.length > MAX_PICKED_NOTES) return { source: base, problem: `Choose at most ${MAX_PICKED_NOTES} notes at once. For more, study a folder or a course.` };
      return { source: { ...base, folders: paths }, problem: null };
    }
    case "topic":
      return i.topic.trim() ? { source: { ...base, topic: i.topic.trim() }, problem: null } : { source: base, problem: "Type a topic, for example: page replacement." };
    case "folder": {
      if (!i.activePath) return { source: base, problem: "Open a note first; its folder will be used." };
      const k = i.activePath.lastIndexOf("/");
      return k === -1 ? { source: base, problem: "That note is in the vault root. Pick a course, tag or topic instead." } : { source: { ...base, folders: [i.activePath.slice(0, k)] }, problem: null };
    }
    case "course": {
      const items = splitList(i.topic);
      return items.length ? { source: { ...base, courses: items }, problem: null } : { source: base, problem: "Type a course name (a folder name or the course: value in frontmatter)." };
    }
    case "tag": {
      const items = splitList(i.topic).map((t) => t.replace(/^#/, ""));
      return items.length ? { source: { ...base, tags: items }, problem: null } : { source: base, problem: "Type a tag, for example SIT101." };
    }
  }
}

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  mcq: "Multiple choice",
  true_false: "True / false",
  short_answer: "Short answer",
  definition: "Definition",
  application: "Application",
};
export const DIFFICULTY_LABELS: Record<Difficulty, string> = { mixed: "Mixed", easy: "Easy", medium: "Medium", hard: "Hard" };
export const COUNT_CHOICES = [3, 5, 10, 15, 20];
export const CARD_COUNT_CHOICES = [5, 10, 15, 20, 30];
export const DEFAULT_TYPES: QuestionType[] = ["mcq", "true_false", "short_answer"];

export function buildQuizRequest(source: StudySourceBody, n: number, types: QuestionType[], difficulty: Difficulty): QuizRequest | { problem: string } {
  if (!types.length) return { problem: "Choose at least one question type." };
  return { ...source, num_questions: Math.min(20, Math.max(1, Math.floor(n))), types, difficulty };
}
export function buildCardsRequest(source: StudySourceBody, n: number): CardsRequest {
  return { ...source, num_cards: Math.min(30, Math.max(1, Math.floor(n))) };
}

/** One line telling the user what leaves the computer for this action. */
export function privacyLine(kind: SourceKind, provider: string, model: string): string {
  const what: Record<SourceKind, string> = {
    note: "the text of the open note",
    notes: "a spread of passages from the notes you chose",
    selection: "your selected text",
    topic: "a few passages from your notes that match the topic",
    folder: "a spread of passages from that folder",
    course: "a spread of passages from that course",
    tag: "a spread of passages from notes with that tag",
  };
  return `Sends ${what[kind]} to ${provider}${model ? " · " + model : ""}. Never the whole vault.`;
}

// ------------------------------------------------------------------- answering
export type AnswerInput = { kind: "mcq"; index: number | null } | { kind: "true_false"; value: boolean | null } | { kind: "text"; text: string };

export function inputFor(q: Pick<QuizQuestion, "type">): AnswerInput {
  if (q.type === "mcq") return { kind: "mcq", index: null };
  if (q.type === "true_false") return { kind: "true_false", value: null };
  return { kind: "text", text: "" };
}

export function canSubmit(a: AnswerInput): boolean {
  return a.kind === "mcq" ? a.index !== null : a.kind === "true_false" ? a.value !== null : a.text.trim().length > 0;
}

export function answerPayload(a: AnswerInput): string | number | boolean {
  return a.kind === "mcq" ? (a.index as number) : a.kind === "true_false" ? (a.value as boolean) : a.text.trim();
}

export function verdictLabel(v: Verdict, revealed = false): string {
  if (revealed) return v === "correct" ? "Marked as known" : "Answer shown";
  return v === "correct" ? "Correct" : v === "partial" ? "Partly correct" : "Not quite";
}

export function percent(x: number | null | undefined): string {
  return x === null || x === undefined ? "–" : `${Math.round(x * 100)}%`;
}

// -------------------------------------------------------------------- quiz run
export interface QuizOutcome {
  question: QuizQuestion;
  result: QuizAnswerResult;
}

/** Holds the state of one quiz: which question is next, and what happened with the finished ones. */
export class QuizRun {
  readonly outcomes = new Map<string, QuizAnswerResult>();
  private i = 0;

  constructor(public readonly sessionId: string, public readonly title: string, public readonly questions: QuizQuestion[]) {
    this.i = this.firstOpen();
  }

  /** Rebuilds a run from the engine's stored session, so an unfinished quiz can be resumed. */
  static fromSession(v: QuizSessionView): QuizRun {
    const run = new QuizRun(v.session.id, v.session.title, v.questions);
    for (const q of v.questions) {
      if (q.attempt) {
        run.outcomes.set(q.id, {
          question_id: q.id, verdict: q.attempt.verdict, score: q.attempt.score, feedback: q.attempt.feedback, revealed: q.attempt.revealed,
          correct_answer: q.correct_answer ?? "", explanation: q.explanation ?? "", key_points: q.key_points ?? [], sources: q.sources ?? [], grounded: q.grounded,
          progress: v.progress,
        });
      }
    }
    run.i = run.firstOpen();
    return run;
  }

  private firstOpen(): number {
    const k = this.questions.findIndex((q) => !this.outcomes.has(q.id));
    return k === -1 ? this.questions.length : k;
  }

  get position(): number {
    return this.i;
  }
  get total(): number {
    return this.questions.length;
  }
  get finished(): boolean {
    return this.i >= this.questions.length;
  }
  current(): QuizQuestion | null {
    return this.finished ? null : this.questions[this.i];
  }
  /** True once the current question has been answered or revealed but the user has not moved on. */
  get currentDone(): boolean {
    const q = this.current();
    return !!q && this.outcomes.has(q.id);
  }
  record(result: QuizAnswerResult): void {
    this.outcomes.set(result.question_id, result);
  }
  next(): void {
    if (this.currentDone) this.i = this.firstOpenAfter(this.i);
  }
  private firstOpenAfter(from: number): number {
    for (let k = from + 1; k < this.questions.length; k++) if (!this.outcomes.has(this.questions[k].id)) return k;
    return this.questions.length;
  }

  summary(): { answered: number; total: number; correct: number; partial: number; incorrect: number; points: number; percent: number } {
    let correct = 0;
    let partial = 0;
    let incorrect = 0;
    let points = 0;
    for (const r of this.outcomes.values()) {
      points += r.score;
      if (r.verdict === "correct") correct++;
      else if (r.verdict === "partial") partial++;
      else incorrect++;
    }
    const total = this.total;
    return { answered: this.outcomes.size, total, correct, partial, incorrect, points: Math.round(points * 100) / 100, percent: total ? points / total : 0 };
  }

  /** Topics where the user lost points in this quiz, worst first. */
  missedTopics(): string[] {
    const lost = new Map<string, number>();
    for (const q of this.questions) {
      const r = this.outcomes.get(q.id);
      const topic = q.topic.trim();
      if (r && topic && r.score < 0.85) lost.set(topic, (lost.get(topic) ?? 0) + (1 - r.score));
    }
    return [...lost.entries()].sort((a, b) => b[1] - a[1]).map(([t]) => t);
  }
}

// ------------------------------------------------------------------ flashcards
/** How many cards later an "again" card returns, and how often (per card) in one sitting. */
const AGAIN_GAP = 3;
const MAX_REPEATS = 2;

/** The review queue for one sitting: "again" cards come back a few cards later (at most twice). */
export class FlashQueue {
  private queue: FlashCard[];
  private repeats = new Map<string, number>();
  readonly ratings = new Map<string, Rating>(); // last rating per card
  readonly totalCards: number;
  private reviewsDone = 0;

  constructor(cards: FlashCard[]) {
    this.queue = [...cards];
    this.totalCards = cards.length;
  }

  current(): FlashCard | null {
    return this.queue[0] ?? null;
  }
  get finished(): boolean {
    return this.queue.length === 0;
  }
  get remaining(): number {
    return this.queue.length;
  }
  get reviews(): number {
    return this.reviewsDone;
  }

  rate(r: Rating): void {
    const c = this.queue.shift();
    if (!c) return;
    this.reviewsDone++;
    this.ratings.set(c.id, r);
    const n = this.repeats.get(c.id) ?? 0;
    if (r === "again" && n < MAX_REPEATS) {
      this.repeats.set(c.id, n + 1);
      this.queue.splice(Math.min(AGAIN_GAP, this.queue.length), 0, c);
    }
  }

  counts(): Record<Rating, number> {
    const out: Record<Rating, number> = { again: 0, hard: 0, good: 0, easy: 0 };
    for (const r of this.ratings.values()) out[r]++;
    return out;
  }
}

export const RATING_LABELS: Record<Rating, string> = { again: "Again", hard: "Hard", good: "Good", easy: "Easy" };
export const RATING_KEYS: Record<string, Rating> = { "1": "again", "2": "hard", "3": "good", "4": "easy" };

// -------------------------------------------------------------------- progress
export function progressHeadline(p: StudyProgress): string {
  const q = p.quiz;
  if (!q.questions_answered) return "No quiz answers yet.";
  return `${percent(q.accuracy)} accuracy over ${q.questions_answered} question${q.questions_answered === 1 ? "" : "s"} in ${q.sessions} ${q.sessions === 1 ? "quiz" : "quizzes"}`;
}

export function sessionLabel(s: { title: string; answered: number; total: number; points: number }): string {
  const state = s.answered >= s.total ? `${percent(s.total ? s.points / s.total : 0)}` : `${s.answered}/${s.total} answered`;
  return `${s.title} · ${state}`;
}

export function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
