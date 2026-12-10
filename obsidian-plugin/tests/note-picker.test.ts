import { describe, expect, it } from "vitest";
import { MAX_PICKED_NOTES, dropMissing, filterPaths, isPickable, pickedSummary, togglePick } from "../src/components/notePicker";
import { buildSource, privacyLine } from "../src/components/study";

const inputs = { topic: "", activePath: null, activeContent: null, selection: null, mode: "vault_only" as const };
const vault = ["Notes/OS/Deadlocks.md", "Notes/OS/Memory Management.md", "Notes/ACS/Network.md", "Notes/Year 1/Control S.pdf", "Notes/OS/Deadlocks.png"];

describe("note picker logic", () => {
  it("accepts only markdown and pdf files", () => {
    expect(vault.filter(isPickable)).toEqual(vault.slice(0, 4));
    expect(isPickable("README")).toBe(false);
  });

  it("filters by every typed word in the path, name matches first, never more than the limit", () => {
    expect(filterPaths(vault.filter(isPickable), "os dead")).toEqual(["Notes/OS/Deadlocks.md"]);
    expect(filterPaths(["a/network.md", "network/zzz.md"], "network")).toEqual(["a/network.md", "network/zzz.md"]);
    expect(filterPaths(["network/zzz.md", "a/network.md"], "network")[0]).toBe("a/network.md");
    expect(filterPaths(vault, "nothing like this")).toEqual([]);
    expect(filterPaths(Array.from({ length: 500 }, (_, i) => `n${i}.md`), "")).toHaveLength(150);
  });

  it("toggles picks and stops at the limit without dropping earlier picks", () => {
    let picked: string[] = [];
    picked = togglePick(picked, "a.md").picked;
    expect(picked).toEqual(["a.md"]);
    expect(togglePick(picked, "a.md").picked).toEqual([]);
    const full = Array.from({ length: MAX_PICKED_NOTES }, (_, i) => `n${i}.md`);
    const r = togglePick(full, "extra.md");
    expect(r.full).toBe(true);
    expect(r.picked).toEqual(full);
    expect(togglePick(full, "n3.md").picked).toHaveLength(MAX_PICKED_NOTES - 1); // un-picking still works when full
  });

  it("drops picks whose file is gone", () => {
    expect(dropMissing(["a.md", "b.md"], ["b.md"])).toEqual(["b.md"]);
  });

  it("summarises the choice", () => {
    expect(pickedSummary([])).toBe("No notes chosen yet.");
    expect(pickedSummary(["a.md"])).toContain("1 note chosen");
    expect(pickedSummary(["a.md", "b.md"])).toContain("2 notes chosen");
  });
});

describe("buildSource for specific notes", () => {
  it("sends the chosen paths as the engine's path scope, never their text", () => {
    const r = buildSource("notes", { ...inputs, paths: ["Notes/OS/Deadlocks.md", "Notes/OS/Memory Management.md"] });
    expect(r.problem).toBeNull();
    expect(r.source.folders).toEqual(["Notes/OS/Deadlocks.md", "Notes/OS/Memory Management.md"]);
    expect(r.source.note).toBeUndefined();
    expect(r.source.answer_mode).toBe("vault_only");
  });

  it("normalises slashes and removes duplicates", () => {
    const r = buildSource("notes", { ...inputs, paths: ["Notes\\OS\\Deadlocks.md", "Notes/OS/Deadlocks.md"] });
    expect(r.source.folders).toEqual(["Notes/OS/Deadlocks.md"]);
  });

  it("asks for a choice when none was made, and refuses more than the limit", () => {
    expect(buildSource("notes", inputs).problem).toMatch(/at least one note/i);
    expect(buildSource("notes", { ...inputs, paths: [] }).problem).toMatch(/at least one note/i);
    const many = Array.from({ length: MAX_PICKED_NOTES + 1 }, (_, i) => `n${i}.md`);
    expect(buildSource("notes", { ...inputs, paths: many }).problem).toMatch(/at most 20/i);
  });

  it("has a privacy line that names the chosen notes' passages", () => {
    expect(privacyLine("notes", "gemini", "m")).toMatch(/notes you chose/i);
  });
});
