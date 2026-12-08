// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Notice, TFile } from "obsidian";
import { ApiError } from "../src/api/client";
import { StudyView } from "../src/views/StudyView";
import { installObsidianDom } from "./dom-polyfill";
import type { CardsGenerateResult, QuizAnswerResult, QuizGenerateResult, QuizQuestion, StudyProgress } from "../src/types";

beforeAll(() => installObsidianDom());

const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const q = (id: string, type: QuizQuestion["type"], i: number, extra: Partial<QuizQuestion> = {}): QuizQuestion => ({
  id, index: i, type, prompt: `Prompt ${id}`, options: type === "mcq" ? ["Variable segments", "Fixed-sized pages", "Processes"] : type === "true_false" ? ["True", "False"] : [],
  difficulty: "easy", topic: "Paging", grounded: true, ...extra,
});
const quiz: QuizGenerateResult = {
  session_id: "s1", title: "Memory quiz", mode: "vault_only", provider: "gemini", model: "gem", warnings: [],
  sent: { provider: "gemini", model: "gem", passages: [], tokens_estimate: 10 },
  questions: [q("q1", "mcq", 0), q("q2", "true_false", 1), q("q3", "short_answer", 2)],
};
const res = (id: string, verdict: QuizAnswerResult["verdict"], score: number, extra: Partial<QuizAnswerResult> = {}): QuizAnswerResult => ({
  question_id: id, verdict, score, feedback: verdict === "correct" ? "" : "Not quite, see below.", correct_answer: "B. Fixed-sized pages", explanation: "Pages are fixed-sized.",
  key_points: [], sources: [{ id: "N1", path: "Daystar/SIT 101/Memory.md", heading: "Paging", link: "[[x]]" }], grounded: true,
  progress: { answered: 1, total: 3, points: score }, ...extra,
});
const deck: CardsGenerateResult = {
  deck_id: "d1", title: "Paging cards", mode: "vault_only", provider: "gemini", model: "gem", warnings: [], sent: { provider: "gemini", model: "gem", passages: [], tokens_estimate: 5 },
  cards: [
    { id: "c1", index: 0, front: "What is paging?", back: "Fixed-sized pages.", hint: "size", topic: "Paging", sources: [], grounded: true },
    { id: "c2", index: 1, front: "What is a TLB?", back: "A cache for translations.", hint: "", topic: "", sources: [], grounded: false },
  ],
};

function setup(over: Record<string, unknown> = {}) {
  const api: Record<string, any> = {
    getSettings: vi.fn(async () => ({ active_provider: "gemini", model: "gem", answer_mode: "vault_only" })),
    quizSessions: vi.fn(async () => []), decks: vi.fn(async () => []),
    quizGenerate: vi.fn(async () => quiz), quizAnswer: vi.fn(), quizReveal: vi.fn(), quizSession: vi.fn(), quizDelete: vi.fn(),
    cardsGenerate: vi.fn(async () => deck), cardReview: vi.fn(async () => ({})), deck: vi.fn(), deckDelete: vi.fn(),
    studyProgress: vi.fn(), clearStudyData: vi.fn(), analyticsOverview: vi.fn(async () => ({ lifetime: { reviews: 0, quiz_answers: 0, exams: 0, active_days: 0 } })), ...over,
  };
  const openSettings = vi.fn();
  const openLinkText = vi.fn();
  const file = new TFile("Daystar/SIT 101/Memory.md");
  const app = { workspace: { getActiveFile: () => file, openLinkText }, vault: { cachedRead: async () => "# Memory\nPaging divides memory." } };
  const saveDraft = vi.fn(async (_d: unknown) => {});
  const plugin = { api, vaultPath: () => "C:/vault", openSettings, saveDraft, settings: { cardFormat: "inline", cardTag: "flashcards", noteFolder: "Seshat" } };
  const view = new StudyView({ app } as never, plugin as never);
  return { api, view, openSettings, openLinkText, saveDraft, el: (view as any).contentEl as HTMLElement };
}
const click = (el: Element | null) => (el as HTMLElement).click();
const byText = (root: HTMLElement, sel: string, text: string) => [...root.querySelectorAll(sel)].find((e) => e.textContent?.includes(text)) ?? null;

beforeEach(() => {
  Notice.messages.length = 0;
});

describe("StudyView", () => {
  it("opens on the quiz tab with setup form, privacy line and empty history", async () => {
    const { view, el } = setup();
    await view.onOpen();
    await flush();
    expect(el.querySelectorAll(".seshat-tab").length).toBe(8);
    expect(el.textContent).toContain("New quiz");
    expect(el.textContent).toContain("Open note: Memory");
    expect(el.textContent).toContain("Sends the text of the open note to gemini · gem. Never the whole vault.");
    expect(el.textContent).toContain("None yet");
  });

  it("runs a whole quiz: generate, answer, reveal, results; answers stay hidden until attempted", async () => {
    const { api, view, el } = setup();
    api.quizAnswer.mockResolvedValueOnce(res("q1", "correct", 1));
    api.quizAnswer.mockResolvedValueOnce(res("q2", "incorrect", 0, { correct_answer: "True" }));
    api.quizReveal.mockResolvedValueOnce(res("q3", "incorrect", 0, { revealed: true, correct_answer: "Paging divides memory." }));
    await view.onOpen();
    await flush();
    click(byText(el, "button", "Start quiz"));
    await flush();
    expect(api.quizGenerate).toHaveBeenCalledOnce();
    const [vp, req] = api.quizGenerate.mock.calls[0];
    expect(vp).toBe("C:/vault");
    expect(req).toMatchObject({ note: { path: "Daystar/SIT 101/Memory.md", content: "# Memory\nPaging divides memory." }, num_questions: 5, difficulty: "mixed", answer_mode: "vault_only" });
    expect(req.types).toEqual(["mcq", "true_false", "short_answer"]);

    // question 1: submit is locked until an option is picked; no answer text on screen yet
    expect(el.textContent).toContain("Question 1 of 3");
    expect(el.textContent).not.toContain("Pages are fixed-sized.");
    const submit = byText(el, "button", "Submit answer") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    const radios = el.querySelectorAll<HTMLInputElement>("input[type=radio]");
    expect(radios.length).toBe(3);
    radios[1].checked = true;
    radios[1].dispatchEvent(new Event("change"));
    expect(submit.disabled).toBe(false);
    click(submit);
    await flush();
    expect(api.quizAnswer).toHaveBeenCalledWith("C:/vault", "s1", "q1", 1);
    expect(el.textContent).toContain("Correct");
    expect(el.textContent).toContain("Your answer: Fixed-sized pages");
    expect(el.textContent).toContain("B. Fixed-sized pages");
    expect(el.textContent).toContain("Memory › Paging"); // verified source link
    click(byText(el, "button", "Next question"));

    // question 2: true/false
    expect(el.textContent).toContain("Question 2 of 3");
    click(byText(el, ".seshat-tf-btn", "False"));
    click(byText(el, "button", "Submit answer"));
    await flush();
    expect(api.quizAnswer).toHaveBeenLastCalledWith("C:/vault", "s1", "q2", false);
    expect(el.textContent).toContain("Not quite");
    click(byText(el, "button", "Next question"));

    // question 3: give up
    expect(el.querySelector("textarea")).not.toBeNull();
    click(byText(el, "button", "Show answer"));
    await flush();
    expect(api.quizReveal).toHaveBeenCalledWith("C:/vault", "s1", "q3");
    expect(el.textContent).toContain("Answer shown");
    click(byText(el, "button", "See results"));
    expect(el.querySelector(".seshat-score")?.textContent).toBe("33%");
    expect(el.textContent).toContain("1 correct · 0 partly · 2 incorrect · 3/3 answered");
    expect(el.textContent).toContain("Worth another look: Paging");
    expect(el.querySelectorAll(".seshat-review").length).toBe(3);
  });

  it("text answers are trimmed, sent once, and a failed marking can be retried without losing the answer", async () => {
    const { api, view, el } = setup({ quizGenerate: vi.fn(async () => ({ ...quiz, questions: [q("q3", "short_answer", 0)] })) });
    api.quizAnswer.mockRejectedValueOnce(new ApiError("rate_limited", "quota", 429, 0));
    api.quizAnswer.mockResolvedValueOnce(res("q3", "partial", 0.55, { feedback: "Half there.", missing_points: ["called pages"] }));
    await view.begin("quiz", "note");
    await flush();
    const ta = el.querySelector("textarea") as HTMLTextAreaElement;
    ta.value = "  blocks  ";
    ta.dispatchEvent(new Event("input"));
    click(byText(el, "button", "Submit answer"));
    await flush();
    expect(el.textContent).toContain("Rate limit or quota reached");
    expect((el.querySelector("textarea") as HTMLTextAreaElement).value).toBe("  blocks  "); // still there
    click(byText(el, "button", "Try again"));
    await flush();
    expect(api.quizAnswer).toHaveBeenCalledTimes(2);
    expect(api.quizAnswer).toHaveBeenLastCalledWith("C:/vault", "s1", "q3", "blocks");
    expect(el.textContent).toContain("Partly correct");
    expect(el.textContent).toContain("55%");
    expect(el.textContent).toContain("You missed:");
    expect(el.textContent).toContain("called pages");
  });

  it("generation errors show settings shortcut and keep the form", async () => {
    const { api, view, el, openSettings } = setup({ quizGenerate: vi.fn(async () => { throw new ApiError("free_only_blocked", "Blocked by the free-only setting.", 403); }) });
    await view.onOpen();
    await flush();
    click(byText(el, "button", "Start quiz"));
    await flush();
    expect(api.quizGenerate).toHaveBeenCalledOnce();
    expect(el.textContent).toContain("Blocked by the free-only setting.");
    expect(el.textContent).toContain("New quiz"); // back on the form
    click(byText(el, "button", "Open Seshat settings"));
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it("selected text is a source only when one was given, and is sent with its note path", async () => {
    const { api, view, el } = setup();
    await view.onOpen();
    await flush();
    expect([...el.querySelectorAll("select option")].some((o) => (o as HTMLOptionElement).value === "selection")).toBe(false);
    await view.begin("quiz", "selection", { selection: "Paging splits memory." });
    await flush();
    const req = api.quizGenerate.mock.calls[0][1];
    expect(req.selected_text).toBe("Paging splits memory.");
    expect(req.selected_note_path).toBe("Daystar/SIT 101/Memory.md");
    expect(req.note).toBeUndefined();
  });

  it("an unusable source shows a notice and makes no request", async () => {
    const { api, view } = setup();
    await view.onOpen();
    await flush();
    await view.begin("quiz", "topic"); // empty topic
    expect(api.quizGenerate).not.toHaveBeenCalled();
    expect(Notice.messages.at(-1)).toMatch(/Type a topic/);
  });

  it("flashcards: reveal, rate, 'again' returns, finish", async () => {
    const { api, view, el } = setup();
    await view.begin("cards", "note");
    await flush();
    expect(api.cardsGenerate.mock.calls[0][1]).toMatchObject({ num_cards: 10, note: { path: "Daystar/SIT 101/Memory.md" } });
    expect(el.textContent).toContain("What is paging?");
    expect(el.textContent).not.toContain("Fixed-sized pages.");
    click(byText(el, "button", "Show answer"));
    expect(el.textContent).toContain("Fixed-sized pages.");
    click(byText(el, ".seshat-rate-btn", "Again"));
    await flush();
    expect(api.cardReview).toHaveBeenLastCalledWith("C:/vault", "c1", "again");
    expect(el.textContent).toContain("What is a TLB?");
    expect(el.textContent).toContain("General knowledge");
    click(byText(el, "button", "Show answer"));
    click(byText(el, ".seshat-rate-btn", "Good"));
    await flush();
    expect(el.textContent).toContain("What is paging?"); // came back
    click(byText(el, "button", "Show answer"));
    click(byText(el, ".seshat-rate-btn", "Easy"));
    await flush();
    expect(el.textContent).toContain("3 reviews");
    expect(api.cardReview).toHaveBeenCalledTimes(3);
  });

  it("flashcard keyboard: space reveals, 1-4 rate, typing in fields is ignored", async () => {
    const { api, view, el } = setup();
    await view.begin("cards", "note");
    await flush();
    el.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(el.textContent).toContain("Fixed-sized pages.");
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }));
    await flush();
    expect(api.cardReview).toHaveBeenCalledWith("C:/vault", "c1", "good");
  });

  it("a rating that fails to save keeps the card on screen", async () => {
    const { api, view, el } = setup();
    api.cardReview.mockRejectedValueOnce(new ApiError("offline", "Cannot reach the Seshat engine."));
    await view.begin("cards", "note");
    await flush();
    click(byText(el, "button", "Show answer"));
    click(byText(el, ".seshat-rate-btn", "Good"));
    await flush();
    expect(Notice.messages.at(-1)).toMatch(/could not save the rating/);
    expect(el.textContent).toContain("What is paging?");
    expect(el.textContent).toContain("Fixed-sized pages."); // still revealed so the user can retry
  });

  it("resumes an unfinished quiz at the first unanswered question", async () => {
    const answered = q("q1", "mcq", 0, { attempt: { verdict: "correct", score: 1, feedback: "", revealed: false, answer: "Fixed-sized pages" }, correct_answer: "B. Fixed-sized pages", explanation: "e", key_points: [], sources: [] });
    const { api, view, el } = setup({
      quizSessions: vi.fn(async () => [{ id: "s1", title: "Memory quiz", created_at: "2026-12-06T10:00:00Z", provider: "gemini", model: "gem", total: 2, answered: 1, points: 1 }]),
      quizSession: vi.fn(async () => ({ session: { id: "s1", title: "Memory quiz", created_at: "", provider: null, model: null, source: {}, params: {} }, questions: [answered, q("q2", "true_false", 1)], progress: { answered: 1, total: 2, points: 1 } })),
    });
    await view.onOpen();
    await flush();
    expect(el.textContent).toContain("Memory quiz · 1/2 answered");
    click(byText(el, "button", "Resume"));
    await flush();
    expect(api.quizSession).toHaveBeenCalledWith("C:/vault", "s1");
    expect(el.textContent).toContain("Question 2 of 2");
  });

  it("progress tab shows the headline and weak topics", async () => {
    const p: StudyProgress = {
      quiz: { sessions: 2, questions_answered: 4, correct: 2, partial: 0, incorrect: 2, revealed: 1, accuracy: 0.5, weak_topics: [{ topic: "paging", attempts: 2, accuracy: 0.25 }], by_topic: [{ topic: "paging", attempts: 2, accuracy: 0.25 }], by_note: [{ path: "Daystar/SIT 101/Memory.md", attempts: 4, accuracy: 0.5 }], recent_sessions: [] },
      flashcards: { decks: 1, cards: 2, reviews: 3, ratings: { again: 1, hard: 0, good: 1, easy: 1 }, difficult: [{ card_id: "c1", front: "What is paging?", deck: "Paging cards", reviews: 2, again: 2 }] },
    };
    const { view, el } = setup({ studyProgress: vi.fn(async () => p) });
    await view.onOpen();
    await flush();
    click(byText(el, ".seshat-tab", "Progress"));
    await flush();
    expect(el.textContent).toContain("50% accuracy over 4 questions in 2 quizzes");
    expect(el.textContent).toContain("Weak topics");
    expect(el.textContent).toContain("paging");
    expect(el.textContent).toContain("What is paging? (Paging cards)");
    expect((el.querySelector(".seshat-bar-fill") as HTMLElement).style.width).toBe("25%");
  });

  it("source links open the real note at the heading", async () => {
    const { api, view, el, openLinkText } = setup();
    api.quizAnswer.mockResolvedValueOnce(res("q1", "correct", 1));
    await view.begin("quiz", "note");
    await flush();
    const r = el.querySelectorAll<HTMLInputElement>("input[type=radio]")[1];
    r.checked = true;
    r.dispatchEvent(new Event("change"));
    click(byText(el, "button", "Submit answer"));
    await flush();
    click(el.querySelector(".seshat-source"));
    expect(openLinkText).toHaveBeenCalledWith("Daystar/SIT 101/Memory.md#Paging", "", false);
  });
});


describe("StudyView: saving to the vault (4d-1)", () => {
  const stored = { deck: { id: "d1", title: "Paging cards" }, cards: deck.cards };
  const summary = { id: "d1", title: "Paging cards", created_at: "2026-12-06T10:00:00", provider: "gemini", model: "gem", cards: 2, reviewed: 0 };

  it("deck list: the save button loads the whole stored deck and hands a flashcard draft to the plugin", async () => {
    const { api, view, el, saveDraft } = setup({ decks: vi.fn(async () => [summary]), deck: vi.fn(async () => stored) });
    await view.onOpen();
    await flush();
    click(byText(el, ".seshat-tab", "Flashcards"));
    await flush();
    click(el.querySelector('button[aria-label="Save deck to vault as a note"]'));
    await flush();
    expect(api.deck).toHaveBeenCalledWith("C:/vault", "d1");
    expect(saveDraft).toHaveBeenCalledOnce();
    const draft = saveDraft.mock.calls[0][0] as { kind: string; title: string; content: string };
    expect(draft.kind).toBe("flashcards");
    expect(draft.title).toBe("Paging cards");
    expect(draft.content).toContain("seshat_generated: true");
    expect(draft.content).toContain("What is paging?::Fixed-sized pages.");
    expect(draft.content).toContain("## General knowledge (not from your notes)");
  });

  it("finished deck: 'Save deck to vault' saves the stored deck, even after re-reviewing only the hard cards", async () => {
    const { api, view, el, saveDraft } = setup({ deck: vi.fn(async () => stored) });
    await view.begin("cards", "note");
    await flush();
    click(byText(el, "button", "Show answer"));
    click(byText(el, ".seshat-rate-btn", "Good"));
    await flush();
    click(byText(el, "button", "Show answer"));
    click(byText(el, ".seshat-rate-btn", "Hard"));
    await flush();
    expect(el.textContent).toContain("2 reviews");
    click(byText(el, "button", "Review the 1 hard card"));
    await flush();
    click(byText(el, "button", "Show answer"));
    click(byText(el, ".seshat-rate-btn", "Good"));
    await flush();
    click(byText(el, "button", "Save deck to vault"));
    await flush();
    expect(api.deck).toHaveBeenCalledWith("C:/vault", "d1"); // full deck from the engine, not the 1-card subset
    const draft = saveDraft.mock.calls[0][0] as { content: string };
    expect(draft.content).toContain("What is paging?::Fixed-sized pages.");
    expect(draft.content).toContain("What is a TLB?::A cache for translations.");
  });

  it("a deck that cannot be loaded saves nothing and says why", async () => {
    const { view, el, saveDraft } = setup({ decks: vi.fn(async () => [summary]), deck: vi.fn(async () => { throw new ApiError("offline", "Cannot reach the Seshat engine."); }) });
    await view.onOpen();
    await flush();
    click(byText(el, ".seshat-tab", "Flashcards"));
    await flush();
    click(el.querySelector('button[aria-label="Save deck to vault as a note"]'));
    await flush();
    expect(saveDraft).not.toHaveBeenCalled();
    expect(Notice.messages.at(-1)).toMatch(/Cannot reach the Seshat engine/);
  });

  it("quiz results: 'Save review as note' builds a review with the student's answers", async () => {
    const { api, view, el, saveDraft } = setup({ quizGenerate: vi.fn(async () => ({ ...quiz, questions: [q("q1", "mcq", 0)] })) });
    api.quizAnswer.mockResolvedValueOnce(res("q1", "correct", 1, { progress: { answered: 1, total: 1, points: 1 } }));
    await view.begin("quiz", "note");
    await flush();
    const radios = el.querySelectorAll<HTMLInputElement>("input[type=radio]");
    radios[1].checked = true;
    radios[1].dispatchEvent(new Event("change"));
    click(byText(el, "button", "Submit answer"));
    await flush();
    click(byText(el, "button", "See results"));
    click(byText(el, "button", "Save review as note"));
    await flush();
    const draft = saveDraft.mock.calls[0][0] as { kind: string; title: string; content: string };
    expect(draft.kind).toBe("quiz-review");
    expect(draft.title).toBe("Memory quiz");
    expect(draft.content).toContain("**Your answer:** Fixed-sized pages");
    expect(draft.content).toContain("**Correct answer:** B. Fixed-sized pages");
    expect(draft.content).toContain("[[Daystar/SIT 101/Memory#Paging]]");
  });
});

describe("StudyView: exams in progress and commands (4c wiring)", () => {
  it("progress shows the mock-exam summary when exams were taken", async () => {
    const p = {
      quiz: { sessions: 0, questions_answered: 0, correct: 0, partial: 0, incorrect: 0, revealed: 0, accuracy: null, weak_topics: [], by_topic: [], by_note: [], recent_sessions: [] },
      flashcards: { decks: 0, cards: 0, reviews: 0, ratings: { again: 0, hard: 0, good: 0, easy: 0 }, difficult: [] },
      exams: { taken: 2, average: 0.7, best: 0.9, weak_topics: [{ topic: "segmentation", percent: 0.4, marks: 6 }], recent: [] },
    };
    const { view, el } = setup({ studyProgress: vi.fn(async () => p) });
    await view.onOpen();
    await flush();
    click(byText(el, ".seshat-tab", "Progress"));
    await flush();
    expect(el.textContent).toContain("2 taken · average 70% · best 90%");
    expect(el.textContent).toContain("segmentation");
  });
});
