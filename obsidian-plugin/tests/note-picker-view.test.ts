// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installObsidianDom } from "./dom-polyfill";
import { Notice, TFile } from "obsidian";
import { StudyView } from "../src/views/StudyView";

const quiz = { session: { id: "s1", title: "Quiz", answered: 0, total: 1, points: 0 }, questions: [{ id: "q1", index: 0, type: "short_answer", prompt: "P", options: [], topic: "", sources: [], grounded: true }], progress: {} };

function setup() {
  const api: Record<string, any> = {
    getSettings: vi.fn(async () => ({ active_provider: "gemini", model: "gem", answer_mode: "vault_only" })),
    quizSessions: vi.fn(async () => []), decks: vi.fn(async () => []), quizGenerate: vi.fn(async () => quiz),
    analyticsOverview: vi.fn(async () => ({ lifetime: { reviews: 0, quiz_answers: 0, exams: 0, active_days: 0 } })),
  };
  const files = ["Notes/OS/Deadlocks.md", "Notes/OS/Memory Management.md", "Notes/OS/diagram.png"].map((p) => new TFile(p));
  const app = { workspace: { getActiveFile: () => files[0], openLinkText: vi.fn() }, vault: { cachedRead: async () => "# Deadlocks", getFiles: () => files } };
  const plugin = { api, vaultPath: () => "C:/vault", openSettings: vi.fn(), saveDraft: vi.fn(), settings: { cardFormat: "inline", cardTag: "flashcards", noteFolder: "Seshat" } };
  const view = new StudyView({ app } as never, plugin as never);
  return { api, view, el: (view as any).contentEl as HTMLElement };
}
const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeAll(() => installObsidianDom());

beforeEach(() => {
  Notice.messages.length = 0;
});

describe("Study from: specific notes", () => {
  it("is offered in the dropdown and shows a Choose notes button", async () => {
    const { view, el } = setup();
    await view.onOpen();
    await flush();
    const sel = el.querySelector("select") as HTMLSelectElement;
    expect([...sel.options].some((o) => o.value === "notes" && o.text === "Specific notes I choose")).toBe(true);
    sel.value = "notes";
    sel.dispatchEvent(new Event("change"));
    expect([...el.querySelectorAll("button")].some((b) => b.textContent?.startsWith("Choose notes"))).toBe(true);
    expect(el.textContent).toContain("No notes chosen yet.");
  });

  it("refuses to start a quiz with no notes chosen and does not call the engine", async () => {
    const { api, view, el } = setup();
    await view.onOpen();
    await flush();
    const sel = el.querySelector("select") as HTMLSelectElement;
    sel.value = "notes";
    sel.dispatchEvent(new Event("change"));
    ([...el.querySelectorAll("button")].find((b) => b.textContent?.includes("Start quiz")) as HTMLElement).click();
    await flush();
    expect(api.quizGenerate).not.toHaveBeenCalled();
    expect(Notice.messages.join(" ")).toMatch(/at least one note/i);
  });

  it("sends the chosen note paths to the engine as the scope", async () => {
    const { api, view } = setup();
    await view.onOpen();
    await flush();
    (view as any).pickedNotes = ["Notes/OS/Deadlocks.md", "Notes/OS/Memory Management.md"];
    await view.begin("quiz", "notes");
    await flush();
    const req = api.quizGenerate.mock.calls[0][1];
    expect(req.folders).toEqual(["Notes/OS/Deadlocks.md", "Notes/OS/Memory Management.md"]);
    expect(req.note).toBeUndefined();
  });
});
