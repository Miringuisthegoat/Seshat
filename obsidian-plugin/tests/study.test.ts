import { describe, expect, it } from "vitest";
import { FlashQueue, QuizRun, answerPayload, buildCardsRequest, buildQuizRequest, buildSource, canSubmit, inputFor, percent, privacyLine, progressHeadline, sessionLabel, verdictLabel } from "../src/components/study";
import type { FlashCard, QuizAnswerResult, QuizQuestion, QuizSessionView, StudyProgress } from "../src/types";

const inputs = { topic: "", activePath: "Daystar/SIT 101/Memory.md", activeContent: "# Memory\ntext", selection: null, mode: "vault_only" as const };

describe("buildSource", () => {
  it("uses the open note, with the engine's content limit", () => {
    const r = buildSource("note", inputs);
    expect(r.problem).toBeNull();
    expect(r.source.note).toEqual({ path: "Daystar/SIT 101/Memory.md", content: "# Memory\ntext" });
    expect(r.source.answer_mode).toBe("vault_only");
    const big = buildSource("note", { ...inputs, activeContent: "x".repeat(400_000) });
    expect(big.source.note?.content.length).toBe(300_000);
  });
  it("explains why a source cannot be used", () => {
    expect(buildSource("note", { ...inputs, activePath: null, activeContent: null }).problem).toMatch(/Open a Markdown note/);
    expect(buildSource("note", { ...inputs, activeContent: "  \n" }).problem).toMatch(/empty/);
    expect(buildSource("selection", inputs).problem).toMatch(/Select some text/);
    expect(buildSource("topic", inputs).problem).toMatch(/topic/);
    expect(buildSource("course", inputs).problem).toMatch(/course/);
    expect(buildSource("tag", inputs).problem).toMatch(/tag/);
    expect(buildSource("folder", { ...inputs, activePath: "Root.md" }).problem).toMatch(/vault root/);
    expect(buildSource("folder", { ...inputs, activePath: null }).problem).toMatch(/Open a note/);
  });
  it("builds topic, folder, course and tag scopes", () => {
    expect(buildSource("topic", { ...inputs, topic: " paging " }).source.topic).toBe("paging");
    expect(buildSource("folder", inputs).source.folders).toEqual(["Daystar/SIT 101"]);
    expect(buildSource("course", { ...inputs, topic: "SIT 101, SIT 102" }).source.courses).toEqual(["SIT 101", "SIT 102"]);
    expect(buildSource("tag", { ...inputs, topic: "#SIT101" }).source.tags).toEqual(["SIT101"]);
  });
  it("sends selected text with its note path, clipped to the engine limit", () => {
    const r = buildSource("selection", { ...inputs, selection: "y".repeat(60_000) });
    expect(r.source.selected_text?.length).toBe(50_000);
    expect(r.source.selected_note_path).toBe("Daystar/SIT 101/Memory.md");
    expect(r.source.note).toBeUndefined(); // the selection is not accompanied by the whole note
  });
});

describe("requests", () => {
  it("clamps counts and requires a question type", () => {
    expect(buildQuizRequest({}, 99, ["mcq"], "mixed")).toMatchObject({ num_questions: 20 });
    expect(buildQuizRequest({}, 0, ["mcq"], "easy")).toMatchObject({ num_questions: 1, difficulty: "easy" });
    expect(buildQuizRequest({}, 5, [], "mixed")).toEqual({ problem: "Choose at least one question type." });
    expect(buildCardsRequest({}, 100).num_cards).toBe(30);
  });
  it("tells the user what leaves the computer", () => {
    expect(privacyLine("note", "gemini", "gem-1")).toBe("Sends the text of the open note to gemini · gem-1. Never the whole vault.");
    expect(privacyLine("topic", "deepseek", "")).toMatch(/passages from your notes that match the topic to deepseek\./);
  });
});

describe("answer input", () => {
  const q = (type: QuizQuestion["type"]) => ({ type });
  it("validates per question type and builds the payload", () => {
    const m = inputFor(q("mcq"));
    expect(canSubmit(m)).toBe(false);
    if (m.kind === "mcq") m.index = 0;
    expect(canSubmit(m)).toBe(true);
    expect(answerPayload(m)).toBe(0); // index 0 is a valid answer
    const t = inputFor(q("true_false"));
    expect(canSubmit(t)).toBe(false);
    if (t.kind === "true_false") t.value = false;
    expect(canSubmit(t)).toBe(true);
    expect(answerPayload(t)).toBe(false);
    const s = inputFor(q("application"));
    if (s.kind === "text") s.text = "   ";
    expect(canSubmit(s)).toBe(false);
    if (s.kind === "text") s.text = " pages ";
    expect(answerPayload(s)).toBe("pages");
  });
  it("labels verdicts", () => {
    expect(verdictLabel("correct")).toBe("Correct");
    expect(verdictLabel("partial")).toBe("Partly correct");
    expect(verdictLabel("incorrect")).toBe("Not quite");
    expect(verdictLabel("incorrect", true)).toBe("Answer shown");
    expect(percent(0.856)).toBe("86%");
    expect(percent(null)).toBe("–");
  });
});

const Q = (id: string, topic = "T", i = 0): QuizQuestion => ({ id, index: i, type: "mcq", prompt: id, options: ["a", "b", "c"], difficulty: "easy", topic, grounded: true });
const R = (id: string, verdict: QuizAnswerResult["verdict"], score: number, revealed = false): QuizAnswerResult => ({
  question_id: id, verdict, score, feedback: "", correct_answer: "A. a", explanation: "", key_points: [], sources: [], grounded: true, revealed, progress: { answered: 1, total: 3, points: score },
});

describe("QuizRun", () => {
  it("walks the questions and summarises", () => {
    const run = new QuizRun("s", "Quiz", [Q("a", "Paging", 0), Q("b", "Paging", 1), Q("c", "TLB", 2)]);
    expect(run.current()?.id).toBe("a");
    expect(run.currentDone).toBe(false);
    run.next(); // cannot skip an unanswered question
    expect(run.current()?.id).toBe("a");
    run.record(R("a", "incorrect", 0));
    run.next();
    run.record(R("b", "partial", 0.5));
    run.next();
    run.record(R("c", "correct", 1));
    run.next();
    expect(run.finished).toBe(true);
    expect(run.summary()).toEqual({ answered: 3, total: 3, correct: 1, partial: 1, incorrect: 1, points: 1.5, percent: 0.5 });
    expect(run.missedTopics()).toEqual(["Paging"]);
  });
  it("resumes from a stored session at the first unanswered question", () => {
    const answered = { ...Q("a"), attempt: { verdict: "correct" as const, score: 1, feedback: "", revealed: false, answer: "a" }, correct_answer: "A. a", explanation: "e", key_points: [], sources: [] };
    const view: QuizSessionView = { session: { id: "s", title: "T", created_at: "", provider: null, model: null, source: {}, params: {} }, questions: [answered, Q("b", "T", 1)], progress: { answered: 1, total: 2, points: 1 } };
    const run = QuizRun.fromSession(view);
    expect(run.position).toBe(1);
    expect(run.current()?.id).toBe("b");
    expect(run.outcomes.get("a")?.correct_answer).toBe("A. a");
    expect(QuizRun.fromSession({ ...view, questions: [answered] }).finished).toBe(true);
  });
});

const C = (id: string): FlashCard => ({ id, index: 0, front: id, back: "b", hint: "", topic: "", sources: [], grounded: true });
describe("FlashQueue", () => {
  it("brings 'again' cards back a few cards later, at most twice", () => {
    const q = new FlashQueue([C("1"), C("2"), C("3"), C("4"), C("5")]);
    q.rate("again"); // 1 returns after three more cards
    expect([q.current()?.id, q.remaining]).toEqual(["2", 5]);
    q.rate("good");
    q.rate("good");
    q.rate("good");
    expect(q.current()?.id).toBe("1");
    q.rate("again");
    q.rate("good"); // 5
    expect(q.current()?.id).toBe("1");
    q.rate("again"); // third "again": no more repeats
    expect(q.finished).toBe(true);
    expect(q.reviews).toBe(7); // 5 cards + card 1 shown twice more
    expect(q.counts()).toEqual({ again: 1, hard: 0, good: 4, easy: 0 }); // last rating per card
    expect(q.ratings.get("1")).toBe("again");
  });
  it("a single-card deck with 'again' repeats immediately", () => {
    const q = new FlashQueue([C("1")]);
    q.rate("again");
    expect(q.current()?.id).toBe("1");
    q.rate("easy");
    expect(q.finished).toBe(true);
  });
});

describe("progress text", () => {
  const p = (n: number, s: number): StudyProgress => ({
    quiz: { sessions: s, questions_answered: n, correct: 0, partial: 0, incorrect: 0, revealed: 0, accuracy: 0.5, weak_topics: [], by_topic: [], by_note: [], recent_sessions: [] },
    flashcards: { decks: 0, cards: 0, reviews: 0, ratings: { again: 0, hard: 0, good: 0, easy: 0 }, difficult: [] },
  });
  it("words the headline", () => {
    expect(progressHeadline(p(0, 0))).toBe("No quiz answers yet.");
    expect(progressHeadline(p(1, 1))).toBe("50% accuracy over 1 question in 1 quiz");
    expect(progressHeadline(p(8, 2))).toBe("50% accuracy over 8 questions in 2 quizzes");
  });
  it("labels sessions", () => {
    expect(sessionLabel({ title: "Memory", answered: 3, total: 5, points: 2 })).toBe("Memory · 3/5 answered");
    expect(sessionLabel({ title: "Memory", answered: 5, total: 5, points: 4 })).toBe("Memory · 80%");
  });
});
