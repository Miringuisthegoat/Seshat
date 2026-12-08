import { describe, expect, it } from "vitest";
import { EditConflict, EditError, applyEdit, checkEditPath, findMention, isAdditive, lineDiff, maskForLinking, planMentionLink, planRelatedLinks, validLinkText, wikilink } from "../src/vault/linkEdit";

describe("maskForLinking", () => {
  it("keeps the length and hides frontmatter, code, links, urls, tags and headings", () => {
    const t = "---\naliases: [Paging]\n---\n# Paging heading\nplain Paging, [[Paging]], `Paging`, [Paging](x.md), https://a.b/Paging #Paging\n```\nPaging\n```\nlast Paging";
    const m = maskForLinking(t);
    expect(m.length).toBe(t.length);
    expect(m.split("\n").length).toBe(t.split("\n").length);
    expect(m.match(/Paging/g)?.length).toBe(2); // the plain one and the last one
  });
  it("handles Windows line endings in frontmatter", () => {
    const t = "---\r\ntags: [a]\r\n---\r\nParging text Paging\r\n";
    expect(maskForLinking(t)).not.toContain("tags");
  });
  it("closes a tilde fence only with a matching fence", () => {
    const m = maskForLinking("~~~\nPaging\n```\nPaging\n~~~\nPaging");
    expect(m.match(/Paging/g)?.length).toBe(1);
  });
});

describe("findMention", () => {
  it("finds whole words in any case, outside code and links", () => {
    const t = "Use `paging` and [[Paging]]. The pagination of paging works. Paging again.";
    const m = findMention(t, ["Paging"])!;
    expect(m.matched).toBe("paging");
    expect(t.slice(m.start, m.end)).toBe("paging");
    expect(m.start).toBeGreaterThan(t.indexOf("pagination"));
  });
  it("does not match inside a longer word or in a heading", () => {
    expect(findMention("# Paging\nrepaging pagings", ["Paging"])).toBeNull();
  });
  it("prefers the longer of two overlapping names and supports unicode and regex characters", () => {
    expect(findMention("see virtual memory now", ["memory", "virtual memory"])!.matched).toBe("virtual memory");
    expect(findMention("la méthode (a+b) ok", ["méthode (a+b)"])!.matched).toBe("méthode (a+b)");
  });
  it("ignores names that are too short", () => {
    expect(findMention("an ab thing", ["ab"])).toBeNull();
  });
});

describe("planMentionLink", () => {
  const before = "# Note\n\nWe discuss Thrashing here. Thrashing again.\n";
  it("wraps only the first mention and keeps the written case as the shown text", () => {
    const p = planMentionLink("A.md", before.replace("Thrashing here", "thrashing here"), ["Thrashing"], "Thrashing", "Thrashing")!;
    expect(p.after).toContain("We discuss [[Thrashing|thrashing]] here. Thrashing again.");
    expect(isAdditive(p.before, p.after)).toBe(true);
  });
  it("writes a plain link when the text already matches", () => {
    expect(planMentionLink("A.md", before, ["Thrashing"], "Thrashing", "T")!.after).toContain("We discuss [[Thrashing]] here.");
  });
  it("uses the full path as link text when asked and refuses unsafe link text", () => {
    expect(planMentionLink("A.md", before, ["Thrashing"], "Course/Thrashing", "T")!.after).toContain("[[Course/Thrashing|Thrashing]]");
    expect(planMentionLink("A.md", before, ["Thrashing"], "bad]]name", "T")).toBeNull();
    expect(planMentionLink("A.md", "nothing here", ["Thrashing"], "Thrashing", "T")).toBeNull();
  });
  it("leaves everything else byte-for-byte unchanged", () => {
    const p = planMentionLink("A.md", before, ["Thrashing"], "Thrashing", "T")!;
    expect(p.after.replace("[[Thrashing]]", "Thrashing")).toBe(before);
  });
});

describe("planRelatedLinks", () => {
  const link = (n: string) => ({ linktext: n, title: n });
  it("creates a Related section at the end", () => {
    const p = planRelatedLinks("A.md", "# A\n\nText.", [link("B"), link("C")])!;
    expect(p.after).toBe("# A\n\nText.\n\n## Related\n- [[B]]\n- [[C]]\n");
    expect(p.summary).toContain("2 links");
  });
  it("adds to an existing Related section without touching what follows it", () => {
    const before = "# A\n\n## Related\n- [[X]]\n\n## Later\nMore.\n";
    const p = planRelatedLinks("A.md", before, [link("B")])!;
    expect(p.after).toBe("# A\n\n## Related\n- [[X]]\n- [[B]]\n\n## Later\nMore.\n");
    expect(isAdditive(before, p.after)).toBe(true);
  });
  it("skips links that are already in the note (any case, with alias or heading) and duplicates", () => {
    const before = "# A\nSee [[b|the B]] and [[C#Part]].\n";
    expect(planRelatedLinks("A.md", before, [link("B"), link("C")])).toBeNull();
    const p = planRelatedLinks("A.md", before, [link("D"), link("d"), link("B")])!;
    expect(p.after.match(/\[\[D\]\]/g)?.length).toBe(1);
  });
  it("is not fooled by a Related heading inside a code block", () => {
    const p = planRelatedLinks("A.md", "```\n## Related\n```\ntext\n", [link("B")])!;
    expect(p.after.endsWith("\n\n## Related\n- [[B]]\n")).toBe(true);
    expect(p.after.startsWith("```\n## Related\n```\ntext\n")).toBe(true);
  });
  it("adds a newline when the note does not end with one", () => {
    expect(planRelatedLinks("A.md", "text", [link("B")])!.after).toBe("text\n\n## Related\n- [[B]]\n");
  });
});

describe("lineDiff and guards", () => {
  it("shows the changed lines with two lines of context", () => {
    const d = lineDiff("a\nb\nc\nd\ne\nf\ng", "a\nb\nc\nD2\nd\ne\nf\ng");
    expect(d.filter((x) => x.type === "add").map((x) => x.text)).toEqual(["D2"]);
    expect(d.filter((x) => x.type === "ctx").length).toBe(4);
    expect(d.some((x) => x.type === "del")).toBe(false);
  });
  it("is additive only when no old text is removed or altered", () => {
    expect(isAdditive("abc", "a[[b]]c")).toBe(true);
    expect(isAdditive("abc", "abcdef")).toBe(true);
    expect(isAdditive("abcdef", "abc")).toBe(false);
    expect(isAdditive("abc", "aXc!!")).toBe(false);
    expect(isAdditive("abc", "abc")).toBe(false);
  });
  it("accepts only normal vault-relative markdown paths", () => {
    expect(checkEditPath("Course/Note.md")).toBeNull();
    for (const bad of ["../x.md", "C:/x.md", "/x.md", ".obsidian/x.md", "a/.git/x.md", "a//b.md", "note.txt"]) expect(checkEditPath(bad), bad).not.toBeNull();
  });
  it("validates link text", () => {
    expect(validLinkText("A b")).toBe(true);
    for (const bad of ["", "a|b", "a#b", "a]b", "a^b", "a\nb"]) expect(validLinkText(bad)).toBe(false);
    expect(wikilink("A", "a")).toBe("[[A|a]]");
  });
});

function fakeVault(content: string, path = "A.md") {
  const state = { content, writes: 0 };
  const file = { path, extension: "md" };
  return {
    state,
    vault: {
      getAbstractFileByPath: (p: string) => (p === path ? file : null),
      process: async (_f: unknown, fn: (d: string) => string) => {
        const next = fn(state.content);
        state.content = next;
        state.writes++;
        return next;
      },
    },
  };
}

describe("applyEdit", () => {
  const plan = { path: "A.md", before: "text Paging here", after: "text [[Paging]] here", summary: "s" };
  it("writes the planned text when the note is unchanged", async () => {
    const f = fakeVault(plan.before);
    await applyEdit(f.vault as never, plan);
    expect(f.state.content).toBe(plan.after);
  });
  it("refuses, and writes nothing, if the note changed after the preview", async () => {
    const f = fakeVault(plan.before + " edited meanwhile");
    await expect(applyEdit(f.vault as never, plan)).rejects.toBeInstanceOf(EditConflict);
    expect(f.state.content).toBe(plan.before + " edited meanwhile");
  });
  it("refuses a plan that would delete or change text, even if the preview was approved", async () => {
    const f = fakeVault("keep this line\nand this");
    await expect(applyEdit(f.vault as never, { path: "A.md", before: "keep this line\nand this", after: "keep that line\nand this and more", summary: "" })).rejects.toBeInstanceOf(EditError);
    expect(f.state.writes).toBe(0);
  });
  it("refuses bad paths and missing notes before touching the vault", async () => {
    const f = fakeVault("x");
    await expect(applyEdit(f.vault as never, { ...plan, path: "../A.md" })).rejects.toThrow(/not a normal note/);
    await expect(applyEdit(f.vault as never, { ...plan, path: "Gone.md" })).rejects.toThrow(/no longer exists/);
    expect(f.state.writes).toBe(0);
  });
  it("turns a vault error into a clear message", async () => {
    const f = fakeVault(plan.before);
    f.vault.process = async () => {
      throw new Error("disk full");
    };
    await expect(applyEdit(f.vault as never, plan)).rejects.toThrow(/Could not edit the note: disk full/);
  });
});
