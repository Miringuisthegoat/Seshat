import { describe, expect, it } from "vitest";
import { badges, cleanHeading, LatestGate, linkTarget, modeLabel, noteName, splitList, wikilink } from "../src/components/search";
import type { RetrievalHit } from "../src/types";

const hit = (o: Partial<RetrievalHit>): RetrievalHit => ({
  chunk_id: "c", path: "Daystar/SIT 101/Virtual Memory.md", heading: "Page faults", heading_path: "", chunk_index: 0, preview: "", tags: [],
  modified_at: "", score: 0.03, channels: ["semantic", "keyword"], semantic_score: 0.734, semantic_rank: 1, keyword_rank: 2, ...o,
});

describe("search helpers", () => {
  it("splits filter lists", () => {
    expect(splitList(" a, b ;#c ,, ")).toEqual(["a", "b", "#c"]);
    expect(splitList("")).toEqual([]);
  });
  it("builds link targets and wikilinks from real paths and headings", () => {
    expect(linkTarget("Daystar/SIT 101/Virtual Memory.md", "Page faults")).toBe("Daystar/SIT 101/Virtual Memory.md#Page faults");
    expect(wikilink("Daystar/SIT 101/Virtual Memory.md", "Page faults")).toBe("[[Daystar/SIT 101/Virtual Memory#Page faults]]");
    expect(wikilink("A.md", "")).toBe("[[A]]");
    expect(linkTarget("A.md", "")).toBe("A.md");
  });
  it("removes characters that break heading links", () => {
    expect(cleanHeading("Q&A: What | is #1 [x]^")).toBe("Q&A What is 1 x");
    expect(wikilink("A.md", "a #b")).toBe("[[A#a b]]");
  });
  it("names notes", () => {
    expect(noteName("Daystar/SIT 101/Virtual Memory.md")).toBe("Virtual Memory");
    expect(noteName("Loose.md")).toBe("Loose");
  });
  it("labels modes and badges", () => {
    expect(modeLabel({ mode: "keyword_only" })).toBe("Keywords only");
    expect(modeLabel({ mode: "hybrid" })).toContain("Hybrid");
    expect(badges(hit({}))).toEqual(["meaning 73%", "keywords"]);
    expect(badges(hit({ channels: ["keyword"], semantic_score: null }))).toEqual(["keywords"]);
  });
  it("only the newest request is current", () => {
    const g = new LatestGate();
    const a = g.next();
    const b = g.next();
    expect(g.isLatest(a)).toBe(false);
    expect(g.isLatest(b)).toBe(true);
    g.next(); // e.g. modal closed
    expect(g.isLatest(b)).toBe(false);
  });
});
