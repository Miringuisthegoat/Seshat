// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Notice, TFile } from "obsidian";
import { ApiError } from "../src/api/client";
import { StudyView } from "../src/views/StudyView";
import { installObsidianDom } from "./dom-polyfill";
import { confirmAction } from "../src/components/ConfirmModal";
import type { ExamMeta, ExamQuestion, ExamReport, ExamView } from "../src/types";

vi.mock("../src/components/ConfirmModal", () => ({ confirmAction: vi.fn(async () => true) }));
beforeAll(() => installObsidianDom());

const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const click = (el: Element | null) => (el as HTMLElement).click();
const byText = (root: HTMLElement, sel: string, text: string) => [...root.querySelectorAll(sel)].find((e) => e.textContent?.includes(text)) ?? null;

const meta = (over: Partial<ExamMeta> = {}): ExamMeta => ({
  id: "e1", title: "Midterm practice", status: "ready", total_marks: 10, duration_minutes: 60, created_at: "2026-12-06T10:00:00Z", started_at: null, remaining_seconds: null,
  provider: "gemini", model: "gem", mode: "vault_only", disclaimer: "AI-generated practice paper based on your own notes. It is not an official university examination.", ...over,
});
const Q = (i: number, type: ExamQuestion["type"], marks: number): ExamQuestion => ({
  id: `q${i + 1}`, index: i, section: type === "short_answer" ? "Section B: Short answer questions" : "Section A: Objective questions", type, prompt: `Prompt ${i + 1}`,
  options: type === "mcq" ? ["Variable segments", "Fixed-sized pages", "Processes"] : type === "true_false" ? ["True", "False"] : [], marks, topic: "Paging", difficulty: "easy", grounded: true,
});
const questions = [Q(0, "mcq", 3), Q(1, "true_false", 2), Q(2, "short_answer", 5)];
const report = (over: Partial<ExamReport> = {}): ExamReport => ({
  exam: meta({ status: "graded" }), score: 9, total: 10, percent: 0.9, band: "Strong", elapsed_seconds: 1500, overtime: false,
  sections: [{ name: "Section A: Objective questions", score: 5, total: 5 }, { name: "Section B: Short answer questions", score: 4, total: 5 }],
  topics: [{ topic: "Paging", score: 9, total: 10, percent: 0.9 }], weak_topics: [],
  revision: [{ topic: "Segmentation", percent: 0.4, sources: [{ id: "N1", path: "Daystar/SIT 101/Memory.md", heading: "Paging", link: "[[x]]" }] }],
  questions: questions.map((q, i) => ({
    id: q.id, index: i, section: q.section, type: q.type, prompt: q.prompt, options: q.options, marks: q.marks, awarded: i === 2 ? 4 : q.marks, verdict: i === 2 ? "partial" : "correct",
    answer: i === 2 ? "Paging uses fixed blocks" : "x", correct_answer: i === 2 ? "Paging divides memory into pages." : "B. Fixed-sized pages",
    marking_scheme: i === 2 ? [{ point: "fixed-sized blocks", marks: 3 }, { point: "called pages", marks: 2 }] : [{ point: "Correct answer", marks: q.marks }],
    feedback: i === 2 ? "You named the idea but not the term." : "", missing_points: i === 2 ? ["called pages"] : [], explanation: "Pages are fixed.", topic: "Paging",
    sources: [{ id: "N1", path: "Daystar/SIT 101/Memory.md", heading: "Paging", link: "[[x]]" }], grounded: true,
  })),
  disclaimer: "AI-generated practice paper based on your own notes. It is not an official university examination.", ...over,
});
const started = (remaining = 3600, answers?: ExamView["answers"]): ExamView => ({ exam: meta({ status: "in_progress", started_at: "2026-12-06T10:01:00Z", remaining_seconds: remaining }), questions, ...(answers ? { answers } : {}) });

let tickFn: (() => void) | null = null;
let now = 1_700_000_000_000;
beforeEach(() => {
  Notice.messages.length = 0;
  vi.mocked(confirmAction).mockClear();
  vi.mocked(confirmAction).mockResolvedValue(true);
  tickFn = null;
  now = 1_700_000_000_000;
  vi.spyOn(window, "setInterval").mockImplementation(((fn: () => void) => {
    tickFn = fn;
    return 7 as unknown as number;
  }) as never);
  vi.spyOn(window, "clearInterval").mockImplementation((() => {
    tickFn = null;
  }) as never);
  vi.spyOn(Date, "now").mockImplementation(() => now);
});
const tick = (seconds = 1) => {
  for (let i = 0; i < seconds; i++) {
    now += 1000;
    tickFn?.();
  }
};

function setup(over: Record<string, unknown> = {}) {
  const api: Record<string, any> = {
    getSettings: vi.fn(async () => ({ active_provider: "gemini", model: "gem", answer_mode: "vault_only" })),
    quizSessions: vi.fn(async () => []), decks: vi.fn(async () => []), examList: vi.fn(async () => []),
    examGenerate: vi.fn(async () => ({ exam: meta(), questions, warnings: [], sent: { provider: "gemini", model: "gem", passages: [], tokens_estimate: 1 } })),
    examStart: vi.fn(async () => started()), examDraft: vi.fn(async () => ({ saved: 1 })), examGrade: vi.fn(async () => report()), examGet: vi.fn(), examDelete: vi.fn(),
    studyProgress: vi.fn(), analyticsOverview: vi.fn(async () => ({ lifetime: { reviews: 0, quiz_answers: 0, exams: 0, active_days: 0 } })), ...over,
  };
  const openSettings = vi.fn();
  const openLinkText = vi.fn();
  const file = new TFile("Daystar/SIT 101/Memory.md");
  const app = { workspace: { getActiveFile: () => file, openLinkText }, vault: { cachedRead: async () => "# Memory\nPaging divides memory." } };
  const view = new StudyView({ app } as never, { api, vaultPath: () => "C:/vault", openSettings } as never);
  return { api, view, openLinkText, openSettings, el: (view as any).contentEl as HTMLElement };
}

async function sit(s: ReturnType<typeof setup>) {
  await s.view.showExam("note");
  await flush();
  click(byText(s.el, "button", "Create exam"));
  await flush();
  click(byText(s.el, "button", "Start exam"));
  await flush();
}
const pick = (el: HTMLElement, i: number) => {
  const r = el.querySelectorAll<HTMLInputElement>("input[type=radio]")[i];
  r.checked = true;
  r.dispatchEvent(new Event("change"));
};

describe("Exams tab", () => {
  it("shows the setup form with the not-official notice and an empty list", async () => {
    const s = setup();
    await s.view.showExam("note");
    await flush();
    expect(byText(s.el, ".seshat-tab", "Exams")?.className).toContain("is-active");
    expect(s.el.textContent).toContain("not an official university examination");
    expect(s.el.textContent).toContain("Sends the text of the open note to gemini · gem. Never the whole vault.");
    expect(s.el.textContent).toContain("None yet");
  });

  it("creates a paper from the open note, shows the rules, and only starts the clock on Start", async () => {
    const s = setup();
    await s.view.showExam("note");
    await flush();
    click(byText(s.el, "button", "Create exam"));
    await flush();
    const req = s.api.examGenerate.mock.calls[0][1];
    expect(req).toMatchObject({ note: { path: "Daystar/SIT 101/Memory.md" }, num_questions: 10, duration_minutes: 60, total_marks: 50, difficulty: "mixed", answer_mode: "vault_only" });
    expect(req.types).toEqual(["mcq", "true_false", "short_answer", "application"]);
    expect(s.el.textContent).toContain("3 questions · 10 marks · 1 h");
    expect(s.el.textContent).toContain("cannot be paused or restarted");
    expect(s.api.examStart).not.toHaveBeenCalled();
    click(byText(s.el, "button", "Start exam"));
    await flush();
    expect(s.api.examStart).toHaveBeenCalledWith("C:/vault", "e1");
    expect(s.el.querySelector(".seshat-clock")?.textContent).toBe("1:00:00");
    expect(s.el.querySelectorAll(".seshat-pal").length).toBe(3);
    expect(s.el.textContent).toContain("Answered 0 of 3");
    expect(s.el.textContent).not.toContain("Pages are fixed"); // no answers on the paper
  });

  it("answers, navigates, autosaves on navigation, and submits only answered questions (0 and false count)", async () => {
    const s = setup();
    await sit(s);
    pick(s.el, 0); // option index 0 is a real answer
    expect(s.el.textContent).toContain("Answered 1 of 3");
    click(byText(s.el, "button", "Next"));
    await flush();
    expect(s.api.examDraft).toHaveBeenLastCalledWith("C:/vault", "e1", { q1: 0 });
    click(byText(s.el, ".seshat-tf-btn", "False"));
    click(byText(s.el, "button", "Next"));
    await flush();
    const ta = s.el.querySelector("textarea") as HTMLTextAreaElement;
    ta.value = "  Paging uses fixed blocks  ";
    ta.dispatchEvent(new Event("input"));
    click(byText(s.el, "button", "Flag for review"));
    expect(byText(s.el, ".seshat-pal", "3")?.className).toContain("is-flagged");
    click(byText(s.el, ".seshat-pal", "1")); // jump back: the earlier choice is still selected
    await flush();
    expect(s.el.querySelectorAll<HTMLInputElement>("input[type=radio]")[0].checked).toBe(true);
    click(byText(s.el, "button", "Submit exam"));
    await flush();
    expect(confirmAction).toHaveBeenCalledOnce();
    expect(vi.mocked(confirmAction).mock.calls[0][2]).toContain("All questions are answered.");
    expect(s.api.examGrade).toHaveBeenCalledWith("C:/vault", "e1", { q1: 0, q2: false, q3: "Paging uses fixed blocks" });
    expect(tickFn).toBeNull(); // timer stopped after submitting
  });

  it("warns about unanswered questions and does nothing if the student cancels", async () => {
    const s = setup();
    vi.mocked(confirmAction).mockResolvedValueOnce(false);
    await sit(s);
    pick(s.el, 1);
    click(byText(s.el, "button", "Submit exam"));
    await flush();
    expect(vi.mocked(confirmAction).mock.calls[0][2]).toContain("2 questions are unanswered (they score 0)");
    expect(s.api.examGrade).not.toHaveBeenCalled();
    expect(s.el.querySelector(".seshat-clock")).not.toBeNull(); // still sitting the exam
  });

  it("shows the report: score, band, sections, where to revise, model answers and marking scheme", async () => {
    const s = setup();
    await sit(s);
    pick(s.el, 1);
    click(byText(s.el, "button", "Submit exam"));
    await flush();
    expect(s.el.querySelector(".seshat-score")?.textContent).toBe("9 / 10 (90%)");
    expect(s.el.textContent).toContain("Strong");
    expect(s.el.textContent).toContain("25 min used of 60");
    expect(s.el.textContent).toContain("not an official university examination");
    expect(s.el.textContent).toContain("Where to revise");
    expect(s.el.textContent).toContain("Segmentation (40%)");
    expect(s.el.textContent).toContain("fixed-sized blocks (3)");
    expect(s.el.textContent).toContain("called pages (2) missed");
    expect(s.el.textContent).toContain("Model answer: ");
    expect(s.el.querySelectorAll(".seshat-review").length).toBe(3);
    click(s.el.querySelector(".seshat-source"));
    expect(s.openLinkText).toHaveBeenCalledWith("Daystar/SIT 101/Memory.md#Paging", "", false);
  });

  it("a failed submission returns to the paper with answers intact, and retry works without asking again", async () => {
    const s = setup();
    s.api.examGrade.mockRejectedValueOnce(new ApiError("rate_limited", "quota", 429, 0));
    await sit(s);
    pick(s.el, 1);
    click(byText(s.el, "button", "Submit exam"));
    await flush();
    expect(s.el.textContent).toContain("Rate limit or quota reached");
    expect(s.el.querySelector(".seshat-clock")).not.toBeNull();
    expect(s.el.textContent).toContain("Answered 1 of 3");
    click(byText(s.el, "button", "Try again"));
    await flush();
    expect(s.api.examGrade).toHaveBeenCalledTimes(2);
    expect(confirmAction).toHaveBeenCalledOnce(); // the retry did not re-ask
    expect(s.el.querySelector(".seshat-score")?.textContent).toBe("9 / 10 (90%)");
  });

  it("counts down from the server's remaining time and auto-submits once when time is up", async () => {
    const s = setup({ examStart: vi.fn(async () => started(3)) });
    await sit(s);
    pick(s.el, 1);
    expect(s.el.querySelector(".seshat-clock")?.textContent).toBe("00:03");
    expect(s.el.querySelector(".seshat-clock")?.className).toContain("is-low");
    tick(2);
    expect(s.el.querySelector(".seshat-clock")?.textContent).toBe("00:01");
    expect(s.api.examGrade).not.toHaveBeenCalled();
    tick(1);
    await flush();
    expect(s.api.examGrade).toHaveBeenCalledOnce();
    expect(Notice.messages.some((m) => m.includes("time is up"))).toBe(true);
    expect(confirmAction).not.toHaveBeenCalled(); // no confirmation when the clock decides
    expect(s.el.querySelector(".seshat-score")).not.toBeNull();
  });

  it("autosaves dirty answers every 20 seconds, and only when something changed", async () => {
    const s = setup();
    await sit(s);
    tick(20);
    await flush();
    expect(s.api.examDraft).not.toHaveBeenCalled(); // nothing to save
    pick(s.el, 2);
    tick(20);
    await flush();
    expect(s.api.examDraft).toHaveBeenCalledWith("C:/vault", "e1", { q1: 2 });
    tick(20);
    await flush();
    expect(s.api.examDraft).toHaveBeenCalledTimes(1); // clean again
  });

  it("resumes an in-progress exam from the list with its draft and remaining time; no auto-submit if time already ran out", async () => {
    const row = { id: "e1", title: "Midterm practice", created_at: "2026-12-06T10:00:00Z", started_at: "x", submitted_at: null, total_marks: 10, duration_minutes: 60, score: null, questions: 3, provider: null, model: null };
    const s = setup({ examList: vi.fn(async () => [row]), examGet: vi.fn(async () => started(1800, { q1: 1, q3: "my draft" })) });
    await s.view.showExam("note");
    await flush();
    expect(s.el.textContent).toContain("In progress");
    click(byText(s.el, "button", "Resume"));
    await flush();
    expect(s.el.querySelector(".seshat-clock")?.textContent).toBe("30:00");
    expect(s.el.textContent).toContain("Answered 2 of 3");
    expect(s.el.querySelectorAll<HTMLInputElement>("input[type=radio]")[1].checked).toBe(true);

    const late = setup({ examList: vi.fn(async () => [row]), examGet: vi.fn(async () => started(0, { q1: 1 })) });
    await late.view.showExam("note");
    await flush();
    click(byText(late.el, "button", "Resume"));
    await flush();
    tick(3);
    await flush();
    expect(late.api.examGrade).not.toHaveBeenCalled();
    expect(late.el.querySelector(".seshat-clock")?.textContent).toBe("00:00");
    click(byText(late.el, "button", "Submit exam"));
    await flush();
    expect(late.api.examGrade).toHaveBeenCalledOnce();
  });

  it("opens a graded exam's report from the list, and an unstarted one at the intro", async () => {
    const done = { id: "e1", title: "Midterm practice", created_at: "2026-12-06T10:00:00Z", started_at: "x", submitted_at: "y", total_marks: 10, duration_minutes: 60, score: 9, questions: 3, provider: null, model: null };
    const s = setup({ examList: vi.fn(async () => [done]), examGet: vi.fn(async () => ({ exam: meta({ status: "graded" }), questions, report: report() })) });
    await s.view.showExam("note");
    await flush();
    expect(s.el.textContent).toContain("9 / 10 (90%)");
    click(byText(s.el, "button", "Report"));
    await flush();
    expect(s.el.querySelector(".seshat-score")?.textContent).toBe("9 / 10 (90%)");
    const fresh = setup({ examList: vi.fn(async () => [{ ...done, started_at: null, submitted_at: null, score: null }]), examGet: vi.fn(async () => ({ exam: meta(), questions })) });
    await fresh.view.showExam("note");
    await flush();
    click(byText(fresh.el, "button", "Start"));
    await flush();
    expect(fresh.el.textContent).toContain("3 questions · 10 marks");
    expect(fresh.api.examStart).not.toHaveBeenCalled();
  });

  it("generation errors keep the form and offer settings / retry; an unusable source makes no request", async () => {
    const s = setup({ examGenerate: vi.fn(async () => { throw new ApiError("provider_not_approved", "This provider is not approved to receive your notes.", 403); }) });
    await s.view.showExam("note");
    await flush();
    click(byText(s.el, "button", "Create exam"));
    await flush();
    expect(s.el.textContent).toContain("not approved to receive your notes");
    expect(s.el.textContent).toContain("New mock exam");
    click(byText(s.el, "button", "Open Seshat settings"));
    expect(s.openSettings).toHaveBeenCalledOnce();
    const t = setup();
    await t.view.showExam("topic");
    await flush();
    click(byText(t.el, "button", "Create exam"));
    await flush();
    expect(t.api.examGenerate).not.toHaveBeenCalled();
    expect(Notice.messages.at(-1)).toMatch(/Type a topic/);
  });
});
