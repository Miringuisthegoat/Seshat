// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Notice, TFile } from "obsidian";
import { ApiError } from "../src/api/client";
import { StudyView } from "../src/views/StudyView";
import { installObsidianDom } from "./dom-polyfill";
import type { NotesResult } from "../src/types";

beforeAll(() => installObsidianDom());
beforeEach(() => {
  Notice.messages.length = 0;
});

const flush = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const click = (el: Element | null) => (el as HTMLElement).click();
const byText = (root: HTMLElement, sel: string, text: string) => [...root.querySelectorAll(sel)].find((e) => e.textContent?.includes(text)) ?? null;

const sref = { id: "N1", path: "Daystar/SIT 101/Memory.md", heading: "Paging", link: "[[x]]" };
const base = { mode: "vault_only" as const, provider: "gemini", model: "gem", warnings: [] as string[], sent: { provider: "gemini", model: "gem", passages: [{ path: "Daystar/SIT 101/Memory.md", kind: "note" }], tokens_estimate: 50 } };
const revision = (): NotesResult => ({
  ...base, kind: "revision", title: "Memory management", overview: "Memory is split up.",
  sections: [{ heading: "Paging", points: ["Fixed-sized pages."], sources: [sref], grounded: true }],
  key_terms: [{ term: "Page", definition: "A block.", topic: "", sources: [sref], grounded: true }],
});
const links = (n = 1): NotesResult => ({
  ...base, kind: "links", note_path: "Daystar/SIT 101/Memory.md",
  links: Array.from({ length: n }, () => ({ path: "Daystar/SIT 101/Virtual Memory.md", heading: "Page faults", link: "[[y]]", reason: "Builds on paging." })),
});

function setup(over: Record<string, unknown> = {}) {
  const api: Record<string, any> = {
    getSettings: vi.fn(async () => ({ active_provider: "gemini", model: "gem", answer_mode: "vault_only" })),
    quizSessions: vi.fn(async () => []), decks: vi.fn(async () => []), examList: vi.fn(async () => []), studyProgress: vi.fn(),
    notesGenerate: vi.fn(async () => revision()), ...over,
  };
  const saveDraft = vi.fn(async (_d: unknown) => {});
  const file = new TFile("Daystar/SIT 101/Memory.md");
  const app = { workspace: { getActiveFile: () => file, openLinkText: vi.fn() }, vault: { cachedRead: async () => "# Memory\nPaging divides memory." } };
  const plugin = { api, vaultPath: () => "C:/vault", openSettings: vi.fn(), saveDraft, settings: { cardFormat: "inline", cardTag: "flashcards", noteFolder: "Seshat" } };
  const view = new StudyView({ app } as never, plugin as never);
  return { api, view, saveDraft, el: (view as any).contentEl as HTMLElement };
}

describe("Notes tab", () => {
  it("opens on the form with the privacy line and sends nothing until asked", async () => {
    const s = setup();
    await s.view.showNotes("revision", "note");
    await flush();
    expect(byText(s.el, ".seshat-tab", "Notes")?.className).toContain("is-active");
    expect(s.el.textContent).toContain("Nothing is saved to your vault until you approve it");
    expect(s.el.textContent).toContain("Sends the text of the open note to gemini · gem. Never the whole vault.");
    expect(s.api.notesGenerate).not.toHaveBeenCalled();
  });

  it("creates a preview from the open note and only then offers to save; saving hands the draft to the plugin", async () => {
    const s = setup();
    await s.view.showNotes("revision", "note");
    await flush();
    click(byText(s.el, "button", "Create preview"));
    await flush();
    const [vp, req] = s.api.notesGenerate.mock.calls[0];
    expect(vp).toBe("C:/vault");
    expect(req).toMatchObject({ kind: "revision", note: { path: "Daystar/SIT 101/Memory.md" }, answer_mode: "vault_only" });
    expect(s.el.textContent).toContain("Sent 1 passage(s) to gemini · gem");
    expect(s.saveDraft).not.toHaveBeenCalled(); // a preview is not a save
    click(byText(s.el, "button", "Save to vault"));
    const draft = s.saveDraft.mock.calls[0][0] as { kind: string; title: string; content: string };
    expect(draft.kind).toBe("revision");
    expect(draft.title).toBe("Memory management");
    expect(draft.content).toContain("seshat_generated: true");
    expect(draft.content).toContain("## Paging");
    expect(draft.content).toContain("*From: [[Daystar/SIT 101/Memory#Paging]]*");
  });

  it("copy puts the exact markdown on the clipboard", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(globalThis.navigator, "clipboard", { value: { writeText }, configurable: true });
    const s = setup();
    await s.view.showNotes("revision", "note");
    await flush();
    click(byText(s.el, "button", "Create preview"));
    await flush();
    click(byText(s.el, "button", "Copy markdown"));
    await flush();
    expect((writeText.mock.calls[0] as unknown as string[])[0]).toContain("# Memory management");
  });

  it("related notes: uses the open note only, no source picker, and the draft links to the suggested note", async () => {
    const s = setup({ notesGenerate: vi.fn(async () => links()) });
    await s.view.showNotes("links", "note");
    await flush();
    expect(s.el.textContent).toContain("Open note: Memory");
    expect(s.el.textContent).not.toContain("Questions come from");
    click(byText(s.el, "button", "Find related notes"));
    await flush();
    expect(s.api.notesGenerate.mock.calls[0][1]).toMatchObject({ kind: "links", note: { path: "Daystar/SIT 101/Memory.md" } });
    click(byText(s.el, "button", "Save to vault"));
    const draft = s.saveDraft.mock.calls[0][0] as { kind: string; content: string };
    expect(draft.kind).toBe("related");
    expect(draft.content).toContain("- [[Daystar/SIT 101/Virtual Memory#Page faults]]: Builds on paging.");
  });

  it("no related notes found: says so and offers nothing to save", async () => {
    const s = setup({ notesGenerate: vi.fn(async () => ({ ...links(0), warnings: ["No other notes matched."] })) });
    await s.view.showNotes("links", "note");
    await flush();
    click(byText(s.el, "button", "Find related notes"));
    await flush();
    expect(s.el.textContent).toContain("No clearly related notes were found.");
    expect(s.el.textContent).toContain("No other notes matched.");
    expect(byText(s.el, "button", "Save to vault")).toBeNull();
  });

  it("key concepts from selected text send the selection, not the note", async () => {
    const s = setup({ notesGenerate: vi.fn(async () => ({ ...base, kind: "concepts", title: "Key concepts", concepts: [{ term: "Paging", definition: "Fixed pages.", topic: "", sources: [sref], grounded: true }] })) });
    await s.view.showNotes("concepts", "selection", { selection: "Paging divides memory." });
    await flush();
    click(byText(s.el, "button", "Create preview"));
    await flush();
    const req = s.api.notesGenerate.mock.calls[0][1];
    expect(req).toMatchObject({ kind: "concepts", selected_text: "Paging divides memory.", selected_note_path: "Daystar/SIT 101/Memory.md" });
    expect(req.note).toBeUndefined();
  });

  it("a failed request returns to the form with the engine's message and sends nothing to save", async () => {
    const s = setup({ notesGenerate: vi.fn(async () => { throw new ApiError("provider_not_approved", "This provider is not approved to receive your notes.", 403); }) });
    await s.view.showNotes("revision", "note");
    await flush();
    click(byText(s.el, "button", "Create preview"));
    await flush();
    expect(s.el.textContent).toContain("not approved to receive your notes");
    expect(s.el.textContent).toContain("Notes from your notes");
    expect(s.saveDraft).not.toHaveBeenCalled();
  });

  it("a topic source without a topic makes no request", async () => {
    const s = setup();
    await s.view.showNotes("revision", "topic");
    await flush();
    click(byText(s.el, "button", "Create preview"));
    await flush();
    expect(s.api.notesGenerate).not.toHaveBeenCalled();
    expect(Notice.messages.at(-1)).toMatch(/Type a topic/);
  });
});
