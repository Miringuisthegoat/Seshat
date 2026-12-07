import { describe, expect, it } from "vitest";
import { Countdown, ExamAttempt, buildExamRequest, durationLabel, examRowLabel, formatClock, marksLabel, marksLine, submitWarning, timeUsedLine, weakTopicsLine } from "../src/components/exam";
import type { ExamQuestion, ExamSummary } from "../src/types";

const Q = (i: number, type: ExamQuestion["type"] = "mcq"): ExamQuestion => ({ id: `q${i}`, index: i, section: "Section A", type, prompt: `P${i}`, options: ["a", "b", "c"], marks: 2, topic: "T", difficulty: "easy", grounded: true });
const opts = { n: 10, types: ["mcq" as const], difficulty: "mixed" as const, minutes: 60, marks: 50, title: "" };

describe("buildExamRequest", () => {
  it("passes the source through and applies the engine limits", () => {
    const r = buildExamRequest({ topic: "paging" }, opts);
    expect(r).toMatchObject({ topic: "paging", num_questions: 10, duration_minutes: 60, total_marks: 50, types: ["mcq"] });
    expect("title" in (r as object)).toBe(false);
    expect(buildExamRequest({}, { ...opts, n: 99, minutes: 1, marks: 5000 })).toMatchObject({ num_questions: 30, duration_minutes: 5, total_marks: 200 });
    expect(buildExamRequest({}, { ...opts, n: 1, marks: 1 })).toMatchObject({ num_questions: 3, total_marks: 10 });
  });
  it("keeps total marks at or above the question count and trims the title", () => {
    expect(buildExamRequest({}, { ...opts, n: 30, marks: 10 })).toMatchObject({ num_questions: 30, total_marks: 30 });
    expect(buildExamRequest({}, { ...opts, title: "  Midterm  " })).toMatchObject({ title: "Midterm" });
  });
  it("needs a question type", () => {
    expect(buildExamRequest({}, { ...opts, types: [] })).toEqual({ problem: "Choose at least one question type." });
  });
});

describe("labels", () => {
  it("formats the clock and durations", () => {
    expect(formatClock(3600)).toBe("1:00:00");
    expect(formatClock(59.2)).toBe("01:00");
    expect(formatClock(75)).toBe("01:15");
    expect(formatClock(-5)).toBe("00:00");
    expect(durationLabel(45)).toBe("45 min");
    expect(durationLabel(60)).toBe("1 h");
    expect(durationLabel(90)).toBe("1 h 30 min");
    expect(marksLabel(1)).toBe("1 mark");
    expect(marksLabel(5)).toBe("5 marks");
    expect(marksLine(36, 50)).toBe("36 / 50 (72%)");
    expect(marksLine(0, 0)).toBe("0 / 0 (0%)");
  });
  it("describes time used and row state", () => {
    const exam = { duration_minutes: 60 };
    expect(timeUsedLine({ elapsed_seconds: 2520, overtime: false, exam })).toBe("42 min used of 60");
    expect(timeUsedLine({ elapsed_seconds: 4000, overtime: true, exam })).toBe("67 min used of 60 (over time)");
    expect(timeUsedLine({ elapsed_seconds: null, overtime: false, exam })).toBe("");
    const base: ExamSummary = { id: "e", title: "T", created_at: "", started_at: null, submitted_at: null, total_marks: 50, duration_minutes: 90, score: null, questions: 10, provider: null, model: null };
    expect(examRowLabel(base)).toEqual({ title: "T", state: "ready", detail: "10 questions · 1 h 30 min" });
    expect(examRowLabel({ ...base, started_at: "x" })).toMatchObject({ state: "in_progress", detail: "In progress" });
    expect(examRowLabel({ ...base, started_at: "x", submitted_at: "y", score: 36 })).toMatchObject({ state: "graded", detail: "36 / 50 (72%)" });
    expect(weakTopicsLine({ weak_topics: [] })).toBe("No topic fell below 60%.");
    expect(weakTopicsLine({ weak_topics: [{ topic: "Paging", score: 1, total: 4, percent: 0.25 }] })).toBe("Revise first: Paging (25%)");
  });
});

describe("Countdown", () => {
  it("runs to a fixed deadline", () => {
    const c = new Countdown(600, 1_000_000);
    expect(c.remaining(1_000_000)).toBe(600);
    expect(c.remaining(1_000_000 + 59_500)).toBe(541);
    expect(c.low(1_000_000)).toBe(false);
    expect(c.low(1_000_000 + 301_000)).toBe(true);
    expect(c.expired(1_000_000 + 599_000)).toBe(false);
    expect(c.expired(1_000_000 + 600_000)).toBe(true);
    expect(c.remaining(1_000_000 + 900_000)).toBe(0); // never negative
    expect(new Countdown(0).expired()).toBe(true);
  });
});

describe("ExamAttempt", () => {
  const qs = [Q(0), Q(1, "true_false"), Q(2, "short_answer")];
  it("keeps 0 and false as real answers and drops blank text", () => {
    const a = new ExamAttempt(qs);
    a.setAnswer("q0", 0);
    a.setAnswer("q1", false);
    a.setAnswer("q2", "   ");
    expect(a.answeredCount).toBe(2);
    expect(a.payload()).toEqual({ q0: 0, q1: false });
    a.setAnswer("q2", "  pages  ");
    expect(a.payload().q2).toBe("pages");
    a.setAnswer("q2", ""); // clearing the box un-answers it
    expect(a.isAnswered("q2")).toBe(false);
    expect(a.unanswered).toBe(1);
  });
  it("restores a saved draft, ignoring unknown ids and blanks", () => {
    const a = new ExamAttempt(qs, { q0: 1, q2: "draft", gone: 5, q1: "" });
    expect(a.payload()).toEqual({ q0: 1, q2: "draft" });
  });
  it("navigates within bounds, flags and shows palette status", () => {
    const a = new ExamAttempt(qs);
    a.prev();
    expect(a.position).toBe(0);
    a.next();
    a.next();
    a.next();
    expect(a.position).toBe(2);
    a.goTo(99);
    expect(a.position).toBe(2);
    a.toggleFlag("q1");
    a.setAnswer("q0", 2);
    expect(qs.map((q) => a.status(q))).toEqual(["answered", "flagged", "open"]);
    a.toggleFlag("q1");
    expect(a.status(qs[1])).toBe("open");
  });
  it("tracks unsaved changes by version so a slow autosave cannot hide newer edits", () => {
    const a = new ExamAttempt(qs);
    expect(a.needsSave).toBe(false);
    a.setAnswer("q0", 1);
    const v = a.version;
    a.setAnswer("q0", 2); // edited while the save was in flight
    a.markSaved(v);
    expect(a.needsSave).toBe(true);
    a.markSaved(a.version);
    expect(a.needsSave).toBe(false);
  });
  it("words the submit warning", () => {
    const a = new ExamAttempt(qs);
    expect(submitWarning(a)).toMatch(/^3 questions are unanswered \(they score 0\)\. You cannot change your answers after submitting\.$/);
    a.setAnswer("q0", 0);
    a.setAnswer("q1", true);
    expect(submitWarning(a)).toMatch(/^1 question is unanswered/);
    a.setAnswer("q2", "x");
    expect(submitWarning(a)).toMatch(/^All questions are answered\./);
  });
});
