// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { ChatView } from "../src/views/ChatView";
import { installObsidianDom } from "./dom-polyfill";

beforeAll(() => {
  installObsidianDom();
  // Obsidian helpers the shared polyfill does not provide.
  const p = HTMLElement.prototype as unknown as Record<string, unknown>;
  p.setAttr ??= function (this: HTMLElement, k: string, v: string) { this.setAttribute(k, v); };
  p.toggleClass ??= function (this: HTMLElement, c: string, on: boolean) { this.classList.toggle(c, on); };
});

const PDF = "Notes/Year 1/DAYSTAR.pdf";

async function setup() {
  const file = new TFile(PDF);
  Object.assign(file, { extension: "pdf", basename: "DAYSTAR" });
  const cachedRead = vi.fn(async () => "%PDF binary");
  const chat = vi.fn(async (_vp: string, _req: any) => ({
    conversation_id: "c", answer: "ok", citations: [], related: [], warnings: [], provider: "gemini", model: "gem", mode: "vault_only", sent: { passages: [] },
  }));
  const api = {
    health: async () => ({ version: "1" }), status: async () => ({ version: "1" }), indexStatus: async () => null,
    getSettings: async () => ({ active_provider: "gemini", model: "gem", answer_mode: "vault_only", include_current_note: true, streaming: false, free_only: true }),
    chat,
  };
  const app = { workspace: { getActiveFile: () => file, on: () => ({}) }, vault: { cachedRead, getName: () => "v" } };
  const view = new ChatView({ app } as never, { api, vaultPath: () => "C:/vault", settings: {} } as never);
  Object.assign(view, { registerEvent: () => {}, registerInterval: () => {} });
  await view.onOpen();
  return { view, chat, cachedRead, el: (view as any).contentEl as HTMLElement };
}

describe("chat with an open PDF", () => {
  it("labels it and sends its path without reading the file", async () => {
    const { view, chat, cachedRead, el } = await setup();
    expect(el.querySelector(".seshat-note-label")?.textContent).toBe("Open PDF: DAYSTAR");
    await view.ask("what is a header file?");
    expect(chat.mock.calls[0][1].current_note).toEqual({ path: PDF, content: "" });
    expect(chat.mock.calls[0][1].folders).toEqual([]);
    expect(cachedRead).not.toHaveBeenCalled();
    expect(el.textContent).toContain("with open PDF");
  });

  it("keeps summarise-current-note inside the PDF", async () => {
    const { view, chat } = await setup();
    await view.ask("Summarise this note", { forceNote: true });
    expect(chat.mock.calls[0][1].folders).toEqual([PDF]);
  });
});
