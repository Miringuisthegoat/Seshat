import { describe, expect, it } from "vitest";
import { buildStubNote, gapsTotal, relationHint, showingLine, splitSnippet, statsLine } from "../src/components/connections";

describe("connections logic", () => {
  it("splits a snippet around the match, ignoring case", () => {
    expect(splitSnippet("We study Thrashing today", "thrashing")).toEqual(["We study ", "Thrashing", " today"]);
    expect(splitSnippet("no match", "zzz")).toEqual(["no match", "", ""]);
  });
  it("words the overview counts", () => {
    expect(statsLine({ notes: 1, links: 1, unresolved_links: 0, orphans: 0, linked_notes: 1, avg_links_per_note: 1 })).toBe("1 note · 1 link · 0 with no links");
    expect(statsLine({ notes: 7, links: 3, unresolved_links: 2, orphans: 4, linked_notes: 3, avg_links_per_note: 0.4 })).toBe("7 notes · 3 links · 4 with no links · 2 broken links");
    expect(showingLine(5, 9)).toBe("Showing 5 of 9.");
    expect(showingLine(9, 9)).toBe("");
  });
  it("totals the gaps and explains a one-way relation", () => {
    expect(gapsTotal({ unresolved_total: 1, stubs_total: 2, undefined_total: 3, planner_total: 4 } as never)).toBe(10);
    expect(relationHint({ relation: "linked_from" } as never)).toContain("do not link back");
    expect(relationHint({ relation: "none" } as never)).toBe("");
  });
  it("builds a small stub note with safe title and mentioned-in links", () => {
    const d = buildStubNote("Page: table/s?", [{ path: "C/Memory.md", title: "Memory" }]);
    expect(d.kind).toBe("stub");
    expect(d.title).toBe("Page table s");
    expect(d.content).toBe("# Page table s\n\n## Mentioned in\n- [[C/Memory|Memory]]\n");
    expect(buildStubNote("  ", []).content).toBe("# Untitled\n");
  });
});
