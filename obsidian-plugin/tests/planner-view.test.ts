// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Notice, TFile } from "obsidian";
import { ApiError } from "../src/api/client";
import { StudyView } from "../src/views/StudyView";
import { confirmAction } from "../src/components/ConfirmModal";
import { addDays, mondayOf } from "../src/components/plan";
import { installObsidianDom } from "./dom-polyfill";
import type { PlanSession, PlanTopic } from "../src/types/phase5";

vi.mock("../src/components/ConfirmModal", () => ({ confirmAction: vi.fn(async () => true) }));

// Some Node versions ship an experimental global localStorage that shadows happy-dom's and is unusable without a flag,
// so these tests bring their own in-memory storage instead of depending on the environment's.
const memory = new Map<string, string>();
const memoryStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k),
  clear: () => memory.clear(),
};
beforeAll(() => {
  installObsidianDom();
  for (const target of [window, globalThis]) {
    try {
      Object.defineProperty(target, "localStorage", { value: memoryStorage, configurable: true, writable: true });
    } catch {
      /* already defined and locked: the other target is enough */
    }
  }
});
beforeEach(() => {
  Notice.messages.length = 0;
  vi.mocked(confirmAction).mockClear().mockResolvedValue(true);
  memory.clear();
});
const flush = async (n = 8) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const click = (el: Element | null | undefined) => (el as HTMLElement).click();
const q = (root: HTMLElement, sel: string) => root.querySelector(sel) as HTMLElement | null;
const byText = (root: HTMLElement, sel: string, text: string) => [...root.querySelectorAll(sel)].find((e) => e.textContent?.includes(text)) as HTMLElement | undefined;
const setVal = (el: HTMLElement | null, v: string) => {
  (el as HTMLInputElement).value = v;
  el!.dispatchEvent(new Event("change"));
};

const WEEK = mondayOf();
const session = (id: string, over: Partial<PlanSession> = {}): PlanSession => ({
  id, topic_id: "t1", kind: "study", day: WEEK, minutes: 45, status: "planned", actual_minutes: null, generated: 1, topic_title: "Paging", course: "SIT 101", note_path: "", ...over,
});
const topic = (id: string, over: Partial<PlanTopic> = {}): PlanTopic => ({
  id, title: `Topic ${id}`, course: "SIT 101", note_path: "", priority: 2, difficulty: 3, est_minutes: 45, flagged: false, status: "todo", created_at: "", completed_at: null, ...over,
});
const report = () => ({
  week_start: WEEK, week_end: addDays(WEEK, 6), sessions: { planned: 3, done: 2, skipped: 0, missed: 1 }, minutes: { planned: 135, done: 90, completion: 0.667 }, review_blocks: { planned: 0, done: 0 },
  topics_worked: [{ title: "Paging", planned: 90, done: 90 }], topics_completed: ["Paging"], missed_sessions: [{ id: "s9", day: WEEK, title: "Segmentation", minutes: 45 }],
  activity: { flashcard_reviews: 12, quiz_answers: 5, exams: 0, active_days: 3 }, weak_topics: [{ topic: "Thrashing", mastery: 0.4 }], next_focus: [{ title: "Thrashing", score: 5, reasons: ["mastery 40% from your results"] }], notes: ["Minutes are what you logged."],
});

function setup(over: Record<string, unknown> = {}) {
  const api: Record<string, any> = {
    getSettings: vi.fn(async () => ({ active_provider: "gemini", model: "gem", answer_mode: "vault_only" })),
    quizSessions: vi.fn(async () => []), decks: vi.fn(async () => []), examList: vi.fn(async () => []),
    plannerSchedule: vi.fn(async () => ({ week_start: WEEK, week_end: addDays(WEEK, 6), sessions: [session("s1"), session("s2", { day: addDays(WEEK, 1), generated: 0, topic_title: "Segmentation" })], minutes: { planned: 90, done: 0 } })),
    plannerPriorities: vi.fn(async () => ({ topics: [{ topic_id: "t1", title: "Paging", course: "SIT 101", note_path: "", status: "todo", score: 6, components: {}, reasons: ["priority 3/3", "CAT in 3 days"], done: 0, planned: 45, remaining: 90 }], total: 1 })),
    plannerGenerate: vi.fn(async () => ({ week_start: WEEK, created: [session("n1")], cleared: 2, unscheduled: [{ topic_id: "t9", title: "Big topic", minutes: 120 }], warnings: ["Not everything fits."], note: "Review blocks use cards currently due." })),
    plannerPatchSession: vi.fn(async () => session("s1", { status: "done" })), plannerDeleteSession: vi.fn(async () => ({ deleted: true })),
    plannerTopics: vi.fn(async () => ({ topics: [topic("a", { status: "in_progress" }), topic("b"), topic("c", { status: "done", flagged: true })] })),
    plannerAddTopic: vi.fn(async (_v: string, t: any) => ({ ...topic("new"), ...t })), plannerPatchTopic: vi.fn(async () => topic("a")), plannerDeleteTopic: vi.fn(async () => ({ deleted: true })),
    plannerExams: vi.fn(async () => ({ exams: [{ id: "e1", title: "CAT 1", course: "SIT 101", exam_date: "2026-12-20" }] })), plannerAddExam: vi.fn(async () => ({})), plannerDeleteExam: vi.fn(async () => ({ deleted: true })),
    plannerReport: vi.fn(async () => report()), ...over,
  };
  const file = new TFile("Daystar/SIT 101/Memory Management.md");
  const app = { workspace: { getActiveFile: () => file, openLinkText: vi.fn() }, vault: { cachedRead: async () => "# Memory" } };
  const plugin = { api, vaultPath: () => "C:/vault", openSettings: vi.fn(), settings: {} };
  const view = new StudyView({ app } as never, plugin as never);
  return { api, view, el: (view as any).contentEl as HTMLElement };
}
async function open(s: ReturnType<typeof setup>, section?: string) {
  await s.view.showTab("plan");
  await flush();
  if (section) {
    click(byText(s.el, ".seshat-subtab", section));
    await flush();
  }
}

describe("Plan tab: this week", () => {
  it("shows the week's sessions by day, totals, and what to study next with reasons", async () => {
    const s = setup();
    await open(s);
    expect(byText(s.el, ".seshat-tab", "Plan")?.className).toContain("is-active");
    expect(s.el.textContent).toContain("1h 30m planned · 0m done");
    expect(s.el.textContent).toContain("Paging · 45m");
    expect(s.el.textContent).toContain("Segmentation · 45m");
    expect(s.el.textContent).toContain("suggested");
    expect(s.el.textContent).toContain("added by you");
    expect(s.el.textContent).toContain("What to study next");
    expect(s.el.textContent).toContain("priority 3/3 · CAT in 3 days");
    expect(s.api.plannerSchedule).toHaveBeenCalledWith("C:/vault", expect.any(Number), WEEK);
    expect(s.api.plannerGenerate).not.toHaveBeenCalled(); // never builds by itself
  });
  it("an empty week says what to do", async () => {
    const s = setup({ plannerSchedule: vi.fn(async () => ({ week_start: WEEK, week_end: WEEK, sessions: [], minutes: { planned: 0, done: 0 } })) });
    await open(s);
    expect(s.el.textContent).toContain("Nothing scheduled this week");
  });
  it("Build schedule sends the week, timezone, minutes and session length, then shows warnings and what did not fit", async () => {
    const s = setup();
    await open(s);
    click(q(s.el, ".seshat-build"));
    await flush();
    expect(s.api.plannerGenerate).toHaveBeenCalledWith("C:/vault", { week_start: WEEK, tz_offset_minutes: expect.any(Number), minutes_per_day: expect.objectContaining({ mon: 60, sun: 60 }), session_minutes: 45 });
    expect(s.el.textContent).toContain("Added 1 session (replaced 2 earlier suggestions).");
    expect(s.el.textContent).toContain("Not everything fits.");
    expect(s.el.textContent).toContain("Not scheduled: Big topic (2h)");
    expect(s.el.textContent).toContain("Review blocks use cards currently due.");
  });
  it("custom minutes are validated, sent, and remembered for next time", async () => {
    const s = setup();
    await open(s);
    click(q(s.el, ".seshat-plan-toggle"));
    setVal(q(s.el, '[data-day="tue"]'), "0");
    setVal(q(s.el, '[data-day="sat"]'), "120");
    setVal(q(s.el, ".seshat-session-len"), "90");
    click(q(s.el, ".seshat-build"));
    await flush();
    const body = s.api.plannerGenerate.mock.calls[0][1];
    expect(body.minutes_per_day).toMatchObject({ mon: 60, tue: 0, sat: 120 });
    expect(body.session_minutes).toBe(90);
    expect(JSON.parse(memory.get("seshat-plan-minutes") as string)).toMatchObject({ tue: 0, sat: 120 });
  });
  it("rejects bad minutes without calling the engine", async () => {
    const s = setup();
    await open(s);
    click(q(s.el, ".seshat-plan-toggle"));
    setVal(q(s.el, '[data-day="wed"]'), "9000");
    click(q(s.el, ".seshat-build"));
    await flush();
    expect(s.api.plannerGenerate).not.toHaveBeenCalled();
    expect(Notice.messages.some((m) => m.includes("Wed needs whole minutes"))).toBe(true);
    setVal(q(s.el, '[data-day="wed"]'), "");
    click(q(s.el, ".seshat-build"));
    expect(s.api.plannerGenerate).not.toHaveBeenCalled();
  });
  it("a failed build shows the engine's message and keeps the plan", async () => {
    const s = setup({ plannerGenerate: vi.fn(async () => { throw new ApiError("offline", "Cannot reach the Seshat engine. Is it running?"); }) });
    await open(s);
    click(q(s.el, ".seshat-build"));
    await flush();
    expect(Notice.messages.some((m) => m.includes("Cannot reach"))).toBe(true);
    expect(s.el.textContent).toContain("Paging · 45m");
  });
  it("Done sends the minutes you actually studied; blank means the planned length", async () => {
    const s = setup();
    await open(s);
    const row = q(s.el, '[data-session="s1"]') as HTMLElement;
    setVal(q(row, ".seshat-actual"), "50");
    click(q(row, ".seshat-session-done"));
    await flush();
    expect(s.api.plannerPatchSession).toHaveBeenCalledWith("C:/vault", "s1", { status: "done", actual_minutes: 50 });
    click(q(q(s.el, '[data-session="s2"]') as HTMLElement, ".seshat-session-done"));
    await flush();
    expect(s.api.plannerPatchSession).toHaveBeenLastCalledWith("C:/vault", "s2", { status: "done" });
  });
  it("rejects nonsense actual minutes", async () => {
    const s = setup();
    await open(s);
    const row = q(s.el, '[data-session="s1"]') as HTMLElement;
    setVal(q(row, ".seshat-actual"), "0");
    click(q(row, ".seshat-session-done"));
    await flush();
    expect(s.api.plannerPatchSession).not.toHaveBeenCalled();
    expect(Notice.messages.some((m) => m.includes("whole number from 1 to 600"))).toBe(true);
  });
  it("tells you when a topic's time is used up but never completes it for you", async () => {
    const s = setup({ plannerPatchSession: vi.fn(async () => session("s1", { status: "done", suggest_complete: true })) });
    await open(s);
    click(q(q(s.el, '[data-session="s1"]') as HTMLElement, ".seshat-session-done"));
    await flush();
    expect(Notice.messages.some((m) => m.includes("logged the estimated time for “Paging”"))).toBe(true);
    expect(s.api.plannerPatchTopic).not.toHaveBeenCalled();
  });
  it("skip, undo, move and delete all go to the engine", async () => {
    const s = setup({
      plannerSchedule: vi.fn(async () => ({ week_start: WEEK, week_end: WEEK, sessions: [session("s1"), session("s3", { status: "skipped" })], minutes: { planned: 45, done: 0 } })),
    });
    await open(s);
    click(q(q(s.el, '[data-session="s1"]') as HTMLElement, ".seshat-session-skip"));
    await flush();
    expect(s.api.plannerPatchSession).toHaveBeenLastCalledWith("C:/vault", "s1", { status: "skipped" });
    click(q(q(s.el, '[data-session="s3"]') as HTMLElement, ".seshat-session-undo"));
    await flush();
    expect(s.api.plannerPatchSession).toHaveBeenLastCalledWith("C:/vault", "s3", { status: "planned" });
    setVal(q(q(s.el, '[data-session="s1"]') as HTMLElement, ".seshat-session-move"), addDays(WEEK, 3));
    await flush();
    expect(s.api.plannerPatchSession).toHaveBeenLastCalledWith("C:/vault", "s1", { day: addDays(WEEK, 3) });
    click(q(q(s.el, '[data-session="s1"]') as HTMLElement, ".seshat-session-del"));
    await flush();
    expect(s.api.plannerDeleteSession).toHaveBeenCalledWith("C:/vault", "s1");
  });
  it("week navigation asks for the neighbouring week", async () => {
    const s = setup();
    await open(s);
    click(q(s.el, '[aria-label="Next week"]'));
    await flush();
    expect(s.api.plannerSchedule).toHaveBeenLastCalledWith("C:/vault", expect.any(Number), addDays(WEEK, 7));
    expect(byText(s.el, "button", "This week")).toBeTruthy();
    click(byText(s.el, ".seshat-link-btn", "This week"));
    await flush();
    expect(s.api.plannerSchedule).toHaveBeenLastCalledWith("C:/vault", expect.any(Number), WEEK);
  });
  it("shows a load error with retry instead of a blank tab", async () => {
    const s = setup({ plannerSchedule: vi.fn(async () => { throw new ApiError("offline", "Cannot reach the Seshat engine. Is it running?"); }) });
    await open(s);
    expect(s.el.textContent).toContain("Cannot reach the Seshat engine");
    expect(byText(s.el, "button", "Try again")).toBeTruthy();
  });
});

describe("Plan tab: topics and exams", () => {
  it("lists topics grouped by status with their details", async () => {
    const s = setup();
    await open(s, "Topics and exams");
    expect(s.el.textContent).toContain("Topics (3)");
    expect(s.el.textContent).toContain("SIT 101 · Normal priority · Medium · 45m");
    expect(s.el.textContent).toContain("flagged difficult");
    const groups = [...s.el.querySelectorAll(".seshat-group")].map((g) => g.textContent);
    expect(groups).toEqual(["In progress", "To do", "Done"]);
    expect(s.el.textContent).toContain("CAT 1 · SIT 101 · 2026-12-20");
  });
  it("adds a topic with the chosen priority, difficulty and minutes", async () => {
    const s = setup();
    await open(s, "Topics and exams");
    setVal(q(s.el, ".seshat-topic-title"), "  Page replacement ");
    setVal(q(s.el, ".seshat-topic-course"), "SIT 101");
    setVal(q(s.el, ".seshat-topic-priority"), "3");
    setVal(q(s.el, ".seshat-topic-difficulty"), "5");
    setVal(q(s.el, ".seshat-topic-minutes"), "90");
    click(q(s.el, ".seshat-topic-add"));
    await flush();
    expect(s.api.plannerAddTopic).toHaveBeenCalledWith("C:/vault", { title: "Page replacement", course: "SIT 101", priority: 3, difficulty: 5, est_minutes: 90 });
  });
  it("validates before calling the engine: empty title, minutes out of range", async () => {
    const s = setup();
    await open(s, "Topics and exams");
    click(q(s.el, ".seshat-topic-add"));
    expect(Notice.messages).toContain("Seshat: give the topic a title.");
    setVal(q(s.el, ".seshat-topic-title"), "X");
    setVal(q(s.el, ".seshat-topic-minutes"), "2");
    click(q(s.el, ".seshat-topic-add"));
    expect(Notice.messages).toContain("Seshat: minutes needed must be between 5 and 1200.");
    expect(s.api.plannerAddTopic).not.toHaveBeenCalled();
  });
  it("shows the engine's duplicate error", async () => {
    const s = setup({ plannerAddTopic: vi.fn(async () => { throw new ApiError("topic_exists", "A topic with this title already exists in that course."); }) });
    await open(s, "Topics and exams");
    setVal(q(s.el, ".seshat-topic-title"), "Paging");
    click(q(s.el, ".seshat-topic-add"));
    await flush();
    expect(Notice.messages.some((m) => m.includes("already exists"))).toBe(true);
  });
  it("'Use the open note' adds the note's name and path", async () => {
    const s = setup();
    await open(s, "Topics and exams");
    click(q(s.el, ".seshat-topic-from-note"));
    await flush();
    expect(s.api.plannerAddTopic).toHaveBeenCalledWith("C:/vault", expect.objectContaining({ title: "Memory Management", note_path: "Daystar/SIT 101/Memory Management.md" }));
  });
  it("changes status and the difficult flag", async () => {
    const s = setup();
    await open(s, "Topics and exams");
    const row = q(s.el, '[data-topic="b"]') as HTMLElement;
    setVal(q(row, ".seshat-topic-status"), "done");
    await flush();
    expect(s.api.plannerPatchTopic).toHaveBeenLastCalledWith("C:/vault", "b", { status: "done" });
    click(q(q(s.el, '[data-topic="b"]') as HTMLElement, ".seshat-topic-flag"));
    await flush();
    expect(s.api.plannerPatchTopic).toHaveBeenLastCalledWith("C:/vault", "b", { flagged: true });
    click(q(q(s.el, '[data-topic="c"]') as HTMLElement, ".seshat-topic-flag"));
    await flush();
    expect(s.api.plannerPatchTopic).toHaveBeenLastCalledWith("C:/vault", "c", { flagged: false });
  });
  it("deleting a topic asks first and says notes are untouched", async () => {
    const s = setup();
    await open(s, "Topics and exams");
    vi.mocked(confirmAction).mockResolvedValueOnce(false);
    click(q(q(s.el, '[data-topic="b"]') as HTMLElement, ".seshat-topic-del"));
    await flush();
    expect(s.api.plannerDeleteTopic).not.toHaveBeenCalled();
    click(q(q(s.el, '[data-topic="b"]') as HTMLElement, ".seshat-topic-del"));
    await flush();
    expect(s.api.plannerDeleteTopic).toHaveBeenCalledWith("C:/vault", "b");
    expect(vi.mocked(confirmAction).mock.calls[0][2]).toContain("Your notes are not touched");
  });
  it("adds an exam only with a title and a real date, and can delete one", async () => {
    const s = setup();
    await open(s, "Topics and exams");
    click(q(s.el, ".seshat-exam-add"));
    expect(Notice.messages).toContain("Seshat: give the exam a title.");
    setVal(q(s.el, ".seshat-exam-title"), "CAT 2");
    click(q(s.el, ".seshat-exam-add"));
    expect(Notice.messages).toContain("Seshat: choose the exam date.");
    setVal(q(s.el, ".seshat-exam-course"), "SIT 101");
    setVal(q(s.el, ".seshat-exam-date"), "2026-12-22");
    click(q(s.el, ".seshat-exam-add"));
    await flush();
    expect(s.api.plannerAddExam).toHaveBeenCalledWith("C:/vault", { title: "CAT 2", course: "SIT 101", exam_date: "2026-12-22" });
    click(q(q(s.el, '[data-exam="e1"]') as HTMLElement, "button"));
    await flush();
    expect(s.api.plannerDeleteExam).toHaveBeenCalledWith("C:/vault", "e1");
  });
});

describe("Plan tab: weekly report", () => {
  it("shows completion, missed sessions, activity, weak topics and next focus, with the honesty note", async () => {
    const s = setup();
    await open(s, "Weekly report");
    expect(s.el.textContent).toContain("67% of planned minutes done");
    expect(s.el.textContent).toContain("1h 30m done of 2h 15m planned");
    expect(s.el.textContent).toContain("2 done, 0 skipped, 1 missed");
    expect(s.el.textContent).toContain("Flashcard reviews 12 · quiz answers 5");
    expect(s.el.textContent).toContain("Completed: Paging");
    expect(s.el.textContent).toContain("Segmentation (45m)");
    expect(s.el.textContent).toContain("Thrashing 40%");
    expect(s.el.textContent).toContain("mastery 40% from your results");
    expect(s.el.textContent).toContain("Minutes are what you logged.");
  });
  it("an empty week does not pretend a completion rate", async () => {
    const empty = { ...report(), minutes: { planned: 0, done: 0, completion: null }, topics_worked: [], topics_completed: [], missed_sessions: [], weak_topics: [], next_focus: [] };
    const s = setup({ plannerReport: vi.fn(async () => empty) });
    await open(s, "Weekly report");
    expect(s.el.textContent).toContain("Nothing was planned this week.");
    expect(s.el.textContent).not.toContain("NaN");
  });
});
