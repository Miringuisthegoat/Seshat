import { describe, expect, it } from "vitest";
import { buildScope, clip, errorNeedsSettings, formatWait, linkMarkers, quotaState, selectionPrompt, sendSummary } from "../src/components/chat";
import type { ChatCitation } from "../src/types";

const cit = (sid: string, n: number, path: string, heading = ""): ChatCitation => ({ sid, n, path, heading, link: "" });

describe("linkMarkers", () => {
  const cites = [cit("S1", 1, "Daystar/SIT 101/Memory Management.md", "Paging"), cit("S2", 2, "Daystar/SIT 101/Virtual Memory.md")];

  it("turns verified markers into note links with the citation number", () => {
    expect(linkMarkers("Paging splits memory [S1].", cites)).toBe("Paging splits memory <sup>[[Daystar/SIT 101/Memory Management#Paging|1]]</sup>.");
  });
  it("handles groups and notes without a heading", () => {
    expect(linkMarkers("x [S1, S2]", cites)).toBe("x <sup>[[Daystar/SIT 101/Memory Management#Paging|1]]</sup> <sup>[[Daystar/SIT 101/Virtual Memory|2]]</sup>");
  });
  it("drops markers that have no verified citation", () => {
    expect(linkMarkers("a [S9] b [S1, S7].", cites)).toBe("a b <sup>[[Daystar/SIT 101/Memory Management#Paging|1]]</sup>.");
  });
  it("cleans characters that break Obsidian heading links", () => {
    expect(linkMarkers("x [S1]", [cit("S1", 1, "A.md", "C# [x] | y")])).toBe("x <sup>[[A#C x y|1]]</sup>");
  });
  it("leaves ordinary brackets alone", () => {
    expect(linkMarkers("see [1] and [link](http://x) [S]", cites)).toBe("see [1] and [link](http://x) [S]");
  });
});

describe("buildScope", () => {
  it("vault means no filters", () => {
    expect(buildScope("vault", "", "A/b.md")).toEqual({ scope: { folders: [], tags: [], courses: [] }, problem: null });
  });
  it("folder uses the open note's folder; a note at the vault root means the whole vault", () => {
    expect(buildScope("folder", "", "Daystar/SIT 101/Processes.md").scope.folders).toEqual(["Daystar/SIT 101"]);
    expect(buildScope("folder", "", "Root.md")).toEqual({ scope: { folders: [], tags: [], courses: [] }, problem: null });
  });
  it("note uses the note path (the engine accepts a single note as a folder entry)", () => {
    expect(buildScope("note", "", "A/b.md").scope.folders).toEqual(["A/b.md"]);
  });
  it("folder and note need an open note", () => {
    expect(buildScope("folder", "", null).problem).toMatch(/Open a note/);
    expect(buildScope("note", "", null).problem).toMatch(/Open a note/);
  });
  it("course and tag parse lists and require a value", () => {
    expect(buildScope("course", "SIT 101, BIL 113", null).scope.courses).toEqual(["SIT 101", "BIL 113"]);
    expect(buildScope("tag", "#SIT101; memory", null).scope.tags).toEqual(["SIT101", "memory"]);
    expect(buildScope("course", " ", null).problem).toBeTruthy();
    expect(buildScope("tag", "", null).problem).toBeTruthy();
  });
});

describe("misc", () => {
  it("clip limits length", () => {
    expect(clip("abcdef", 3)).toBe("abc");
    expect(clip("ab", 3)).toBe("ab");
  });
  it("sendSummary states what leaves the computer", () => {
    const sent = [{ sid: "S1", path: "A.md", heading: "", flagged: false }, { sid: "S2", path: "A.md", heading: "x", flagged: false }, { sid: "S3", path: "B.md", heading: "", flagged: false }];
    expect(sendSummary({ provider: "gemini", model: "m", sent }, true, false)).toBe("Sent to gemini · m: 3 passages from 2 notes + your selected text");
    expect(sendSummary({ provider: "gemini", model: "m", sent: [] }, false, false)).toBe("Sent to gemini · m: your question only");
  });
  it("settings-fixable errors are recognised", () => {
    expect(errorNeedsSettings("provider_not_approved")).toBe(true);
    expect(errorNeedsSettings("free_only_blocked")).toBe(true);
    expect(errorNeedsSettings("timeout")).toBe(false);
  });
});

describe("quotaState", () => {
  it("rate limits with a wait time give a countdown", () => {
    expect(quotaState("rate_limited", 12.2)).toMatchObject({ kind: "rate_limit", waitSeconds: 13 });
  });
  it("rate limits without a usable wait time ask the user to wait or switch", () => {
    for (const ra of [undefined, null, 0, -3, 99999]) {
      const q = quotaState("rate_limited", ra);
      expect(q?.waitSeconds).toBeNull();
      expect(q?.hint).toMatch(/reset daily/);
    }
  });
  it("low balance is its own state; other errors are not quota states", () => {
    expect(quotaState("insufficient_balance")?.kind).toBe("balance");
    expect(quotaState("timeout")).toBeNull();
    expect(quotaState("provider_not_approved")).toBeNull();
  });
  it("formats waits", () => {
    expect([formatWait(0), formatWait(45), formatWait(60), formatWait(125), formatWait(3.2)]).toEqual(["0 s", "45 s", "1 min", "2 min 5 s", "4 s"]);
  });
});


describe("selectionPrompt (4d-2)", () => {
  const sel = "Paging divides   memory\ninto fixed-sized blocks called pages.";
  it("each action asks for what it says and quotes the selection on one line", () => {
    expect(selectionPrompt("example", sel)).toContain("real-world example");
    expect(selectionPrompt("simplify", sel)).toContain("simpler language");
    expect(selectionPrompt("compare", sel)).toContain("related concept elsewhere in my notes");
    for (const a of ["example", "simplify", "compare"] as const) expect(selectionPrompt(a, sel)).toContain('"Paging divides memory into fixed-sized blocks called pages."');
  });
  it("long selections are shortened for the question (the full text still travels as context)", () => {
    const q = selectionPrompt("simplify", "word ".repeat(200));
    expect(q.length).toBeLessThan(400);
    expect(q).toContain("…");
  });
});
