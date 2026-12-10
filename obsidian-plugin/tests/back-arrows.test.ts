// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { StudyView } from "../src/views/StudyView";
import { installObsidianDom } from "./dom-polyfill";

beforeAll(() => installObsidianDom());
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

function setup() {
  const api: Record<string, any> = {
    getSettings: vi.fn(async () => ({ active_provider: "gemini", model: "gem", answer_mode: "vault_only" })),
    quizSessions: vi.fn(async () => []), decks: vi.fn(async () => []),
    quizGenerate: vi.fn(async () => ({ session_id: "s1", title: "Q", mode: "vault_only", provider: "gemini", model: "gem", warnings: [], sent: { provider: "gemini", model: "gem", passages: [], tokens_estimate: 1 },
      questions: [{ id: "q1", index: 0, type: "true_false", prompt: "P", options: ["True", "False"], difficulty: "easy", topic: "T", grounded: true }] })),
    cardsGenerate: vi.fn(async () => ({ deck_id: "d1", title: "D", mode: "vault_only", provider: "gemini", model: "gem", warnings: [], sent: { provider: "gemini", model: "gem", passages: [], tokens_estimate: 1 },
      cards: [{ id: "c1", index: 0, front: "F", back: "B", hint: "", topic: "", sources: [], grounded: true }] })),
    studyProgress: vi.fn(() => new Promise(() => {})), analyticsOverview: vi.fn(async () => ({ lifetime: { reviews: 0, quiz_answers: 0, exams: 0, active_days: 0 } })),
  };
  const file = new TFile("A/Note.md");
  const app = { workspace: { getActiveFile: () => file, openLinkText: vi.fn() }, vault: { cachedRead: async () => "# Note" } };
  const pending = new Promise(() => {}); // panels we are not testing just wait for data
  const apiProxy = new Proxy(api, { get: (t, k: string) => (k in t ? t[k] : () => pending) });
  const plugin = { api: apiProxy, vaultPath: () => "C:/vault", openSettings: vi.fn(), settings: { cardFormat: "inline", cardTag: "flashcards", noteFolder: "Seshat" } };
  const view = new StudyView({ app } as never, plugin as never);
  return { view, el: (view as any).contentEl as HTMLElement };
}
const back = (el: HTMLElement) => el.querySelector(".seshat-back") as HTMLElement;
const hidden = (el: HTMLElement) => back(el).classList.contains("is-hidden");

describe("back arrow", () => {
  it("is hidden on the main page", async () => {
    const { view, el } = setup(); await view.onOpen(); await flush();
    expect(back(el)).not.toBeNull();
    expect(hidden(el)).toBe(true);
  });

  it("shows on every other tab and returns to the main page", async () => {
    const { view, el } = setup(); await view.onOpen(); await flush();
    for (const tab of ["cards", "review", "exams", "notes", "connect", "plan", "progress"] as const) {
      view.showHome(tab); await flush();
      expect(hidden(el), tab).toBe(false);
      back(el).click(); await flush();
      expect(hidden(el), tab + " after back").toBe(true);
      expect(el.querySelector(".seshat-tab.is-active")?.textContent).toBe("Quiz");
    }
  });

  it("shows on in-flow screens (quiz question, flashcards) and goes back", async () => {
    const { view, el } = setup(); await view.onOpen(); await flush();
    await (view as any).startQuiz(); await flush();
    expect((view as any).screen).toBe("quiz");
    expect(hidden(el)).toBe(false);
    back(el).click(); await flush();
    expect(hidden(el)).toBe(true);
    view.showHome("cards"); await flush();
    await (view as any).startCards(); await flush();
    expect((view as any).screen).toBe("cards");
    expect(hidden(el)).toBe(false);
    back(el).click(); await flush();
    expect(hidden(el)).toBe(true);
    expect((view as any).tab).toBe("quiz");
  });

  it("does nothing while busy, and one button is reused across renders", async () => {
    const { view, el } = setup(); await view.onOpen(); await flush();
    view.showHome("plan"); await flush();
    (view as any).busy = true; back(el).click(); await flush();
    expect(hidden(el)).toBe(false);
    (view as any).busy = false;
    view.showHome("plan"); view.showHome("exams"); await flush();
    expect(el.querySelectorAll(".seshat-back").length).toBe(1);
  });
});
