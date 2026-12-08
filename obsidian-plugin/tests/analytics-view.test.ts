// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { ApiError } from "../src/api/client";
import { StudyView } from "../src/views/StudyView";
import { installObsidianDom } from "./dom-polyfill";
import type { AnalyticsOverview } from "../src/types/phase5";

beforeAll(() => installObsidianDom());
const flush = async (n = 8) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const click = (el: Element | null | undefined) => (el as HTMLElement).click();
const byText = (root: HTMLElement, sel: string, text: string) => [...root.querySelectorAll(sel)].find((e) => e.textContent?.includes(text)) as HTMLElement | undefined;

const daily = Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, reviews: i % 3 === 0 ? 5 : 0, quiz_answers: 0, exams: 0, total: i % 3 === 0 ? 5 : 0 }));
const overview = (over: Partial<AnalyticsOverview> = {}): AnalyticsOverview => ({
  generated_at: "", days: 30, streak: { current: 4, longest: 9, active_today: true, at_risk: false }, daily,
  this_week: { reviews: 20, quiz_answers: 5, exams: 0, active_days: 4 }, previous_week: { reviews: 10, quiz_answers: 0, exams: 0, active_days: 2 },
  lifetime: { reviews: 100, quiz_answers: 20, exams: 1, active_days: 12 }, retention: { window_days: 30, reviews: 40, rate: 0.875 },
  quiz_accuracy_weekly: [{ from: "2026-11-24", to: "2026-11-30", answers: 0, accuracy: null }, { from: "2026-12-01", to: "2026-12-07", answers: 8, accuracy: 0.75 }],
  exam_trend: [{ id: "e", title: "Mock 1", percent: 0.6, submitted_at: "2026-12-05T10:00:00+00:00" }],
  topics: [
    { topic: "Thrashing", mastery: 0.4, signals: { quiz_accuracy: 0.4 }, evidence: { quiz_answers: 5, exam_marks: 0, card_reviews: 0 }, cards_due: 2, weak: true },
    { topic: "Paging", mastery: 0.9, signals: { quiz_accuracy: 0.9 }, evidence: { quiz_answers: 10, exam_marks: 0, card_reviews: 0 }, cards_due: 0, weak: false },
    { topic: "Segmentation", mastery: null, signals: {}, evidence: { quiz_answers: 0, exam_marks: 0, card_reviews: 1 }, cards_due: 3, weak: false },
  ],
  focus: [{ topic: "Thrashing", mastery: 0.4, signals: { quiz_accuracy: 0.4 }, evidence: { quiz_answers: 5, exam_marks: 0, card_reviews: 0 }, cards_due: 2, weak: true }],
  notes: ["Study time is not reported: the engine does not record how long you spend."], ...over,
});

function setup(analytics: () => Promise<unknown>) {
  const api: Record<string, any> = {
    getSettings: vi.fn(async () => ({ active_provider: "gemini", model: "gem", answer_mode: "vault_only" })),
    quizSessions: vi.fn(async () => []), decks: vi.fn(async () => []), examList: vi.fn(async () => []),
    studyProgress: vi.fn(async () => ({
      quiz: { sessions: 0, questions_answered: 0, correct: 0, partial: 0, incorrect: 0, revealed: 0, accuracy: null, weak_topics: [], by_topic: [], by_note: [], recent_sessions: [] },
      flashcards: { decks: 0, cards: 0, reviews: 0, ratings: { again: 0, hard: 0, good: 0, easy: 0 }, difficult: [] },
      exams: { taken: 0, average: null, best: null, weak_topics: [], recent: [] },
    })),
    analyticsOverview: vi.fn(analytics),
  };
  const file = new TFile("A.md");
  const app = { workspace: { getActiveFile: () => file, openLinkText: vi.fn() }, vault: { cachedRead: async () => "x" } };
  const plugin = { api, vaultPath: () => "C:/vault", openSettings: vi.fn(), settings: {} };
  const view = new StudyView({ app } as never, plugin as never);
  return { api, view, el: (view as any).contentEl as HTMLElement };
}
async function openProgress(s: ReturnType<typeof setup>) {
  await (s.view as any).onOpen();
  click(byText(s.el, ".seshat-tab", "Progress"));
  await flush();
}

describe("Progress tab: revision analytics", () => {
  it("shows streak, week comparison, retention, activity bars, accuracy, exams, focus and mastery", async () => {
    const s = setup(async () => overview());
    await openProgress(s);
    expect(s.api.analyticsOverview).toHaveBeenCalledWith("C:/vault", expect.any(Number), 30);
    const t = s.el.textContent as string;
    expect(t).toContain("4-day streak (longest 9)");
    expect(t).toContain("20 items this week".replace("20", "25"));
    expect(t).toContain("15 more than last week (10)");
    expect(t).toContain("88% of 40 reviews in the last 30 days were remembered.");
    expect(s.el.querySelectorAll(".seshat-activity-col")).toHaveLength(30);
    expect(s.el.querySelectorAll(".seshat-activity-bar.has-activity")).toHaveLength(10);
    expect(t).toContain("12-01 – 12-07");
    expect(t).not.toContain("11-24 – 11-30"); // a week with no answers is not drawn as 0%
    expect(t).toContain("Mock 1");
    expect(t).toContain("Focus on these");
    expect(t).toContain("Thrashing: 40% (5 quiz answers, 2 cards due)");
    expect(t).toContain("Segmentation: not enough results yet · 3 cards due");
    expect(t).toContain("Study time is not reported");
  });
  it("colours mastery bars by strength", async () => {
    const s = setup(async () => overview());
    await openProgress(s);
    expect(s.el.querySelector(".seshat-bar-fill.is-weak")).toBeTruthy();
    expect(s.el.querySelector(".seshat-bar-fill.is-strong")).toBeTruthy();
  });
  it("a brand-new vault shows an empty-state message, not zeros and charts", async () => {
    const s = setup(async () => overview({ lifetime: { reviews: 0, quiz_answers: 0, exams: 0, active_days: 0 }, topics: [], focus: [] }));
    await openProgress(s);
    expect(s.el.textContent).toContain("Nothing to show yet");
    expect(s.el.querySelector(".seshat-activity")).toBeNull();
  });
  it("an analytics failure shows an error with retry and leaves the existing progress view alone", async () => {
    const s = setup(async () => { throw new ApiError("offline", "Cannot reach the Seshat engine. Is it running?"); });
    await openProgress(s);
    expect(s.el.querySelector(".seshat-analytics")?.textContent).toContain("Cannot reach the Seshat engine");
    expect(byText(s.el, "button", "Try again")).toBeTruthy();
    expect(s.el.textContent).toContain("Your progress");
  });
  it("shows the at-risk streak nudge", async () => {
    const s = setup(async () => overview({ streak: { current: 3, longest: 3, active_today: false, at_risk: true } }));
    await openProgress(s);
    expect(s.el.textContent).toContain("3-day streak. Study today to keep it going.");
  });
});
