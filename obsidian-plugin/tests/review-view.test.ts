// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Notice, TFile } from "obsidian";
import { ApiError } from "../src/api/client";
import { StudyView } from "../src/views/StudyView";
import { installObsidianDom } from "./dom-polyfill";
import type { SrsCard, SrsSummary } from "../src/types/phase5";

beforeAll(() => installObsidianDom());
beforeEach(() => {
  Notice.messages.length = 0;
});
const flush = async (n = 8) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const click = (el: Element | null) => (el as HTMLElement).click();
const q = (root: HTMLElement, sel: string) => root.querySelector(sel) as HTMLElement | null;
const byText = (root: HTMLElement, sel: string, text: string) => [...root.querySelectorAll(sel)].find((e) => e.textContent?.includes(text)) as HTMLElement | undefined;

const forecast = Array.from({ length: 14 }, (_, i) => ({ date: `2026-12-${String(7 + i).padStart(2, "0")}`, due: i === 0 ? 3 : 0 }));
const summary = (over: Partial<SrsSummary> = {}): SrsSummary => ({
  cards: 5, kinds: { new: 2, learning: 0, young: 3, mature: 0 }, due_now: 3, due_today: 3, overdue: 0, new_available_today: 2, reviewed_today: 4,
  retention: { window_days: 30, reviews: 10, rate: 0.9 }, forecast, leeches: 0, ...over,
});
const card = (id: string, over: Partial<SrsCard> = {}): SrsCard => ({
  card_id: id, deck_id: "d", deck: "Memory", front: `What is ${id}?`, back: `${id} is a thing.`, hint: null, topic: "Paging",
  sources: [{ id: "N1", path: "Daystar/SIT 101/Memory.md", heading: "Paging", link: "[[x]]" }], state: "new", reviews: 0, lapses: 0, ease: 2.5, interval_days: 0, due: null, overdue_days: 0,
  preview: { again: { interval_days: 0.007, label: "10m" }, hard: { interval_days: 1, label: "1d" }, good: { interval_days: 1, label: "1d" }, easy: { interval_days: 3, label: "3d" } }, ...over,
});
const queue = (cards: SrsCard[]) => ({ counts: { learning: 0, review: 0, new: cards.length, new_waiting: 0, new_introduced_today: 0, total_due: cards.length }, cards, generated_at: "" });
const reviewed = (label = "1d", leech = false) => ({ card_id: "x", state: "young", due: null, interval_days: 1, interval_label: label, ease: 2.5, lapses: 0, leech });

function setup(over: Record<string, unknown> = {}) {
  const api: Record<string, any> = {
    getSettings: vi.fn(async () => ({ active_provider: "gemini", model: "gem", answer_mode: "vault_only" })),
    quizSessions: vi.fn(async () => []), decks: vi.fn(async () => []), examList: vi.fn(async () => []),
    srsSummary: vi.fn(async () => summary()), srsQueue: vi.fn(async () => queue([card("a"), card("b")])), srsReview: vi.fn(async () => reviewed()),
    srsLeeches: vi.fn(async () => ({ cards: [] })), ...over,
  };
  const file = new TFile("Daystar/SIT 101/Memory.md");
  const openLinkText = vi.fn();
  const app = { workspace: { getActiveFile: () => file, openLinkText }, vault: { cachedRead: async () => "# Memory" } };
  const plugin = { api, vaultPath: () => "C:/vault", openSettings: vi.fn(), settings: {} };
  const view = new StudyView({ app } as never, plugin as never);
  return { api, view, openLinkText, el: (view as any).contentEl as HTMLElement };
}
async function open(s: ReturnType<typeof setup>) {
  await s.view.showTab("review");
  await flush();
}
const key = (el: HTMLElement, k: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));

describe("Review tab: summary", () => {
  it("opens on the summary with due counts, retention and the 14-day forecast, and says nothing is sent to a provider", async () => {
    const s = setup();
    await open(s);
    expect(byText(s.el, ".seshat-tab", "Review")?.className).toContain("is-active");
    expect(s.el.textContent).toContain("3 due now · 2 new available today");
    expect(s.el.textContent).toContain("90% of 10 reviews in the last 30 days were remembered.");
    expect(s.el.textContent).toContain("nothing is sent to an AI provider");
    expect(s.el.querySelectorAll(".seshat-forecast-col")).toHaveLength(14);
    expect(s.api.srsSummary).toHaveBeenCalledWith("C:/vault", expect.any(Number));
    expect(s.api.srsQueue).not.toHaveBeenCalled(); // nothing starts until asked
  });
  it("tells you when there are no flashcards and disables Start", async () => {
    const s = setup({ srsSummary: vi.fn(async () => summary({ cards: 0, due_now: 0, new_available_today: 0, kinds: { new: 0, learning: 0, young: 0, mature: 0 } })) });
    await open(s);
    expect(s.el.textContent).toContain("No flashcards yet");
    expect((q(s.el, ".seshat-start") as HTMLButtonElement).disabled).toBe(true);
  });
  it("shows an engine error with a way to retry", async () => {
    const s = setup({ srsSummary: vi.fn(async () => { throw new ApiError("offline", "Cannot reach the Seshat engine. Is it running?"); }) });
    await open(s);
    expect(s.el.textContent).toContain("Cannot reach the Seshat engine");
    expect(byText(s.el, "button", "Try again")).toBeTruthy();
  });
  it("lists leeches on request and only then asks the engine", async () => {
    const s = setup({ srsSummary: vi.fn(async () => summary({ leeches: 2 })), srsLeeches: vi.fn(async () => ({ cards: [card("hard", { lapses: 5 })] })) });
    await open(s);
    expect(s.el.textContent).toContain("2 cards you keep forgetting");
    expect(s.api.srsLeeches).not.toHaveBeenCalled();
    click(byText(s.el, "button", "Show them") ?? null);
    await flush();
    expect(s.el.textContent).toContain("What is hard?");
    expect(s.el.textContent).toContain("5 lapses");
  });
  it("clamps the new-cards-per-day box and sends it with the queue request", async () => {
    const s = setup();
    await open(s);
    const inp = q(s.el, ".seshat-review-new") as HTMLInputElement;
    inp.value = "500";
    inp.dispatchEvent(new Event("change"));
    expect(inp.value).toBe("100");
    click(q(s.el, ".seshat-start"));
    await flush();
    expect(s.api.srsQueue).toHaveBeenCalledWith("C:/vault", { tz: expect.any(Number), limit: 50, newLimit: 100 });
  });
});

describe("Review tab: a sitting", () => {
  async function started(over: Record<string, unknown> = {}) {
    const s = setup(over);
    await open(s);
    click(q(s.el, ".seshat-start"));
    await flush();
    return s;
  }
  it("shows the front only, then the answer, sources and four buttons with the next interval", async () => {
    const s = await started();
    expect(s.el.textContent).toContain("Card 1 of 2");
    expect(s.el.textContent).toContain("What is a?");
    expect(s.el.textContent).not.toContain("a is a thing.");
    expect(q(s.el, ".seshat-rate-btn")).toBeNull();
    click(q(s.el, ".seshat-review-show"));
    expect(s.el.textContent).toContain("a is a thing.");
    expect(s.el.textContent).toContain("Memory › Paging");
    expect([...s.el.querySelectorAll(".seshat-rate-btn")].map((b) => b.textContent)).toEqual(["Again (1)10m", "Hard (2)1d", "Good (3)1d", "Easy (4)3d"]);
  });
  it("rating records through the engine, shows the next interval and moves to the next card", async () => {
    const s = await started({ srsReview: vi.fn(async () => reviewed("8d")) });
    click(q(s.el, ".seshat-review-show"));
    click(q(s.el, '[data-rating="good"]'));
    await flush();
    expect(s.api.srsReview).toHaveBeenCalledWith("C:/vault", "a", "good");
    expect(s.el.textContent).toContain("Card 2 of 2");
    expect(s.el.textContent).toContain("back in 8d");
    expect(s.el.textContent).toContain("What is b?");
    expect(s.el.textContent).not.toContain("b is a thing.");
  });
  it("Again brings the card back before the end; finishing shows the summary and offers more", async () => {
    const s = await started();
    click(q(s.el, ".seshat-review-show"));
    click(q(s.el, '[data-rating="again"]'));
    await flush();
    click(q(s.el, ".seshat-review-show"));
    click(q(s.el, '[data-rating="easy"]'));
    await flush();
    expect(s.el.textContent).toContain("What is a?"); // a is back
    click(q(s.el, ".seshat-review-show"));
    click(q(s.el, '[data-rating="good"]'));
    await flush();
    expect(s.el.textContent).toContain("All done for now");
    expect(s.el.textContent).toContain("3 reviews: 1 again · 0 hard · 1 good · 1 easy");
    expect(byText(s.el, "button", "Review more")).toBeTruthy();
  });
  it("keyboard: Space reveals, 1-4 rate, and keys are ignored while typing", async () => {
    const s = await started();
    key(s.el, "3");
    await flush();
    expect(s.api.srsReview).not.toHaveBeenCalled(); // not flipped yet: a stray 3 must not rate
    key(s.el, " ");
    expect(s.el.textContent).toContain("a is a thing.");
    const inp = s.el.createEl("input", { type: "text" });
    inp.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true }));
    await flush();
    expect(s.api.srsReview).not.toHaveBeenCalled();
    key(s.el, "4");
    await flush();
    expect(s.api.srsReview).toHaveBeenCalledWith("C:/vault", "a", "easy");
  });
  it("a failed save keeps the same card up, shows the error and records nothing locally", async () => {
    const fail = vi.fn().mockRejectedValueOnce(new ApiError("offline", "Cannot reach the Seshat engine. Is it running?")).mockResolvedValue(reviewed());
    const s = await started({ srsReview: fail });
    click(q(s.el, ".seshat-review-show"));
    click(q(s.el, '[data-rating="good"]'));
    await flush();
    expect(s.el.textContent).toContain("Cannot reach the Seshat engine");
    expect(s.el.textContent).toContain("Card 1 of 2");
    expect(s.el.textContent).toContain("a is a thing.");
    click(q(s.el, '[data-rating="good"]'));
    await flush();
    expect(s.el.textContent).toContain("Card 2 of 2");
  });
  it("ignores a second rating while the first is still saving (no double review)", async () => {
    let release!: () => void;
    const slow = vi.fn(() => new Promise((r) => (release = () => r(reviewed()))));
    const s = await started({ srsReview: slow });
    click(q(s.el, ".seshat-review-show"));
    const btn = q(s.el, '[data-rating="good"]');
    click(btn);
    click(btn);
    key(s.el, "3");
    expect(slow).toHaveBeenCalledTimes(1);
    release();
    await flush();
  });
  it("warns about a leech when the engine flags it", async () => {
    const s = await started({ srsReview: vi.fn(async () => reviewed("2d", true)) });
    click(q(s.el, ".seshat-review-show"));
    click(q(s.el, '[data-rating="again"]'));
    await flush();
    expect(s.el.textContent).toContain("you keep forgetting this one");
  });
  it("hint is hidden until asked", async () => {
    const s = await started({ srsQueue: vi.fn(async () => queue([card("a", { hint: "think pages" })])) });
    expect(s.el.textContent).not.toContain("think pages");
    click(q(s.el, ".seshat-review-hint"));
    expect(s.el.textContent).toContain("Hint: think pages");
  });
  it("nothing due: stays on the summary with a notice and no empty session", async () => {
    const s = setup({ srsQueue: vi.fn(async () => queue([])) });
    await open(s);
    click(q(s.el, ".seshat-start"));
    await flush();
    expect(Notice.messages).toContain("Seshat: nothing is due right now.");
    expect(s.el.textContent).toContain("3 due now");
  });
  it("a failed queue request returns to the summary with a notice", async () => {
    const s = setup({ srsQueue: vi.fn(async () => { throw new ApiError("offline", "Cannot reach the Seshat engine. Is it running?"); }) });
    await open(s);
    click(q(s.el, ".seshat-start"));
    await flush();
    expect(Notice.messages.some((m) => m.includes("Cannot reach"))).toBe(true);
    expect(byText(s.el, ".seshat-start", "Start review")).toBeTruthy();
  });
  it("ending early with nothing reviewed goes straight back; after some reviews it summarises", async () => {
    const s = await started();
    click(byText(s.el, "button", "End session") ?? null);
    await flush();
    expect(s.el.textContent).toContain("Spaced repetition");
    click(q(s.el, ".seshat-start"));
    await flush();
    click(q(s.el, ".seshat-review-show"));
    click(q(s.el, '[data-rating="good"]'));
    await flush();
    click(byText(s.el, "button", "End session") ?? null);
    await flush();
    expect(s.el.textContent).toContain("Session ended");
    expect(s.el.textContent).toContain("1 cards left in this sitting stay due");
  });
  it("a sitting survives switching tabs", async () => {
    const s = await started();
    click(byText(s.el, ".seshat-tab", "Quiz") ?? null);
    await flush();
    await s.view.showTab("review");
    expect(s.el.textContent).toContain("Card 1 of 2");
  });
});
