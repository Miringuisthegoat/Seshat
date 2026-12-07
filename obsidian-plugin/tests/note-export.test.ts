import { describe, expect, it } from "vitest";
import { buildDeckNote, buildNotesNote, buildQuizReviewNote, cleanTag, today, uniqueSources } from "../src/components/noteExport";
import type { FlashCard, QuizAnswerResult, QuizQuestion } from "../src/types";

const src = (path: string, heading = "") => ({ id: "N1", path, heading, link: "" });
const card = (id: string, front: string, back: string, extra: Partial<FlashCard> = {}): FlashCard => ({
  id, index: 0, front, back, hint: "", topic: "", sources: [], grounded: true, ...extra,
});
const base = { date: "2026-12-06", model: "gemini · gem-1", tag: "flashcards" };

describe("buildDeckNote (inline)", () => {
  const cards = [
    card("a", "What is paging?", "Fixed-sized pages.", { sources: [src("Daystar/SIT 101/Memory.md", "Paging")] }),
    card("b", "Define TLB", "A cache.\nIt speeds up translation.", { sources: [src("Daystar/SIT 101/Memory.md", "Paging"), src("Daystar/SIT 101/Virtual Memory.md")] }),
    card("c", "What is a page table?", "Maps pages to frames.", { grounded: false }),
  ];
  const note = buildDeckNote({ ...base, title: "Paging cards", cards, format: "inline" });

  it("marks the note as generated, tagged and attributed", () => {
    expect(note.kind).toBe("flashcards");
    expect(note.content.startsWith("---\nseshat_generated: true\nseshat_type: flashcards\nseshat_created: 2026-12-06\n")).toBe(true);
    expect(note.content).toContain('seshat_model: "gemini · gem-1"');
    expect(note.content).toContain("tags: [flashcards, seshat]");
    expect(note.content).toContain("Written by Seshat's AI from your notes");
  });
  it("writes one Front::Back line per card, newlines flattened", () => {
    expect(note.content).toContain("What is paging?::Fixed-sized pages.");
    expect(note.content).toContain("Define TLB::A cache.<br>It speeds up translation.");
  });
  it("keeps general-knowledge cards apart and unlinked, and lists each source once", () => {
    const own = note.content.indexOf("## From your notes");
    const general = note.content.indexOf("## General knowledge (not from your notes)");
    expect(own).toBeGreaterThan(-1);
    expect(general).toBeGreaterThan(own);
    expect(note.content.indexOf("What is a page table?::")).toBeGreaterThan(general);
    expect(note.content.match(/- \[\[Daystar\/SIT 101\/Memory#Paging\]\]/g)).toHaveLength(1);
    expect(note.content).toContain("- [[Daystar/SIT 101/Virtual Memory]]");
  });
  it("cannot be broken by model text containing the separator", () => {
    const n = buildDeckNote({ ...base, title: "t", format: "inline", cards: [card("x", "A::B?", "C::D")] });
    const line = n.content.split("\n").find((l) => l.includes("A: :B?"))!;
    expect(line).toBe("A: :B?::C: :D");
  });
  it("drops empty cards and omits empty sections", () => {
    const n = buildDeckNote({ ...base, title: "t", format: "inline", cards: [card("x", " ", "a"), card("y", "q", "a")] });
    expect(n.content).not.toMatch(/^::a$/m);
    expect(n.content).toContain("q::a");
    expect(n.content).not.toContain("General knowledge");
    expect(n.content).not.toContain("## Sources");
  });
});

describe("buildDeckNote (callout)", () => {
  it("writes collapsible callouts with answer, hint and sources", () => {
    const n = buildDeckNote({
      ...base, title: "Paging cards", format: "callout",
      cards: [card("a", "What is paging?\nGive the idea.", "Fixed-sized pages.\n- no external fragmentation", { hint: "size", sources: [src("N/Memory.md", "Paging")] })],
    });
    expect(n.content).toContain("> [!question]- What is paging?\n> Give the idea.\n> **Answer:** Fixed-sized pages.\n> - no external fragmentation\n> *Hint: size*\n> From: [[N/Memory#Paging]]");
  });
});

describe("front matter safety", () => {
  it("quotes values and cleans tags", () => {
    const n = buildDeckNote({ ...base, model: 'evil"\nmodel: x', tag: "#My Tag!", title: "t", format: "inline", cards: [card("a", "q", "a")] });
    const fm = n.content.split("---")[1];
    expect(fm).toContain('seshat_model: "evil\\" model: x"');
    expect(fm).toContain("tags: [MyTag, seshat]");
    expect(fm.split("\n").filter((l) => l.startsWith("model:"))).toHaveLength(0);
  });
  it("leaves out an empty tag and an unknown model", () => {
    const n = buildDeckNote({ ...base, model: null, tag: "", title: "t", format: "inline", cards: [card("a", "q", "a")] });
    expect(n.content).toContain("tags: [seshat]");
    expect(n.content).not.toContain("seshat_model");
  });
  it("cleanTag keeps letters, numbers, dashes and slashes", () => {
    expect(cleanTag("#sit-101/memory ok")).toBe("sit-101/memoryok");
  });
});

describe("buildQuizReviewNote", () => {
  const q = (id: string, i: number, type: QuizQuestion["type"], extra: Partial<QuizQuestion> = {}): QuizQuestion => ({
    id, index: i, type, prompt: `Prompt ${id}`, options: type === "mcq" ? ["Variable segments", "Fixed-sized pages"] : [], difficulty: "easy", topic: "Paging", grounded: true, ...extra,
  });
  const r = (id: string, verdict: QuizAnswerResult["verdict"], score: number, extra: Partial<QuizAnswerResult> = {}): QuizAnswerResult => ({
    question_id: id, verdict, score, feedback: "", correct_answer: "Fixed-sized pages", explanation: "Pages are fixed-sized.", key_points: [], sources: [src("N/Memory.md", "Paging")], grounded: true,
    progress: { answered: 1, total: 2, points: score }, ...extra,
  });
  it("includes score, options, the student's answer, the key and sources; unanswered questions are marked", () => {
    const questions = [q("q1", 0, "mcq"), q("q2", 1, "short_answer")];
    const n = buildQuizReviewNote({
      title: "Memory quiz", questions, outcomes: new Map([["q1", r("q1", "correct", 1)]]), answers: new Map([["q1", "Fixed-sized pages"]]),
      date: "2026-12-06", model: "gemini · gem-1", tag: "quiz",
    });
    expect(n.kind).toBe("quiz-review");
    expect(n.content).toContain("seshat_type: quiz-review");
    expect(n.content).toContain("not an official examination");
    expect(n.content).toContain("**Score:** 50% (1 of 2 answered)");
    expect(n.content).toContain("- Variable segments");
    expect(n.content).toContain("**Result:** Correct · **Your answer:** Fixed-sized pages");
    expect(n.content).toContain("**Correct answer:** Fixed-sized pages");
    expect(n.content).toContain("From: [[N/Memory#Paging]]");
    expect(n.content).toContain("*Not answered.*");
  });
  it("labels revealed answers and general-knowledge questions", () => {
    const n = buildQuizReviewNote({
      title: "t", questions: [q("q1", 0, "short_answer", { grounded: false })],
      outcomes: new Map([["q1", r("q1", "incorrect", 0, { revealed: true, sources: [], grounded: false })]]), answers: new Map(), date: "2026-12-06", model: null, tag: "",
    });
    expect(n.content).toContain("**Result:** Answer shown");
    expect(n.content).toContain("*General knowledge, not from your notes.*");
  });
});

describe("small helpers", () => {
  it("uniqueSources dedupes by link and sorts", () => {
    const out = uniqueSources([[src("b.md", "X"), src("a.md")], [src("b.md", "X")]]);
    expect(out.map((s) => s.path)).toEqual(["a.md", "b.md"]);
  });
  it("today formats local dates", () => {
    expect(today(new Date(2026, 11, 6))).toBe("2026-12-06");
  });
});

describe("buildNotesNote (4d-2)", () => {
  const sref = (path: string, heading = "") => ({ id: "N1", path, heading, link: "" });
  const base = { mode: "vault_only" as const, provider: "gemini", model: "gem-1", warnings: [], sent: { provider: "gemini", model: "gem-1", passages: [], tokens_estimate: 1 } };
  const term = (t: string, d: string, grounded = true) => ({ term: t, definition: d, topic: "", sources: grounded ? [sref("N/Memory.md", "Paging")] : [], grounded });

  it("revision notes: overview, sections with sources, key terms, general-knowledge label, sources list", () => {
    const n = buildNotesNote({
      date: "2026-12-07",
      result: {
        ...base, kind: "revision", title: "Memory management", overview: "Memory is split up.",
        sections: [
          { heading: "Paging", points: ["Fixed-sized pages.", "Pages map\nto frames."], sources: [sref("N/Memory.md", "Paging")], grounded: true },
          { heading: "Extra", points: ["From general knowledge."], sources: [], grounded: false },
        ],
        key_terms: [term("Page", "A fixed-sized block.")],
      },
    });
    expect(n.kind).toBe("revision");
    expect(n.content).toContain("seshat_generated: true\nseshat_type: revision-notes");
    expect(n.content).toContain("tags: [revision, seshat]");
    expect(n.content).toContain("## Overview\n\nMemory is split up.");
    expect(n.content).toContain("## Paging\n\n- Fixed-sized pages.\n- Pages map to frames.\n\n*From: [[N/Memory#Paging]]*");
    expect(n.content).toContain("## Extra\n\n- From general knowledge.\n\n*General knowledge, not from your notes.*");
    expect(n.content).toContain("- **Page**: A fixed-sized block. ([[N/Memory#Paging]])");
    expect(n.content.match(/- \[\[N\/Memory#Paging\]\]/g)).toHaveLength(1);
  });

  it("key concepts: grouped by where they came from", () => {
    const n = buildNotesNote({ date: "2026-12-07", result: { ...base, kind: "concepts", title: "Key concepts", concepts: [term("Paging", "Fixed pages."), term("TLB", "A cache.", false)] } });
    expect(n.kind).toBe("concepts");
    expect(n.content).toContain("seshat_type: key-concepts");
    expect(n.content.indexOf("## From your notes")).toBeLessThan(n.content.indexOf("## General knowledge (not from your notes)"));
    expect(n.content).toContain("- **TLB**: A cache.\n");
  });

  it("model text cannot start a new bold run or break the list line", () => {
    const n = buildNotesNote({ date: "2026-12-07", result: { ...base, kind: "concepts", title: "t", concepts: [term("**Bad** term", "line one\nline two")] } });
    expect(n.content).toContain("- **Bad term**: line one line two");
  });

  it("related notes: wikilinks with reasons, named after the note", () => {
    const n = buildNotesNote({
      date: "2026-12-07", noteName: "Memory Management",
      result: { ...base, kind: "links", note_path: "Daystar/Memory Management.md", links: [{ path: "Daystar/Virtual Memory.md", heading: "Page faults", link: "", reason: "Page faults follow\nfrom paging." }] },
    });
    expect(n.kind).toBe("related");
    expect(n.title).toBe("Related notes for Memory Management");
    expect(n.content).toContain("# Related notes for Memory Management");
    expect(n.content).toContain("- [[Daystar/Virtual Memory#Page faults]]: Page faults follow from paging.");
    expect(n.content).toContain("seshat_type: related-notes");
  });
});
