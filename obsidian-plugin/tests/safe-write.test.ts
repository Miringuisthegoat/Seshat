import { describe, expect, it } from "vitest";
import { MAX_NOTE_BYTES, VaultLike, WriteError, checkFolder, createNewNote, planNote, sanitizeFileName } from "../src/vault/safeWrite";

/** In-memory vault. Exposes only what safeWrite may call, and records every call. */
class FakeVault implements VaultLike {
  files = new Map<string, string>();
  folders = new Set<string>();
  calls: string[] = [];
  failCreateOnce: Error | null = null;
  constructor(files: Record<string, string> = {}, folders: string[] = []) {
    for (const [k, v] of Object.entries(files)) this.files.set(k, v);
    folders.forEach((f) => this.folders.add(f));
  }
  getAbstractFileByPath(p: string) {
    if (this.folders.has(p)) return { path: p, children: [] };
    if (this.files.has(p)) return { path: p };
    return null;
  }
  getAllLoadedFiles() {
    return [...this.files.keys(), ...this.folders].map((path) => ({ path }));
  }
  async create(p: string, data: string) {
    this.calls.push(`create ${p}`);
    if (this.failCreateOnce) {
      const e = this.failCreateOnce;
      this.failCreateOnce = null;
      this.files.set(p, "someone else");
      throw e;
    }
    if (this.files.has(p)) throw new Error("File already exists.");
    this.files.set(p, data);
    return { path: p };
  }
  async createFolder(p: string) {
    this.calls.push(`createFolder ${p}`);
    if (this.folders.has(p)) throw new Error("Folder already exists.");
    this.folders.add(p);
    return { path: p };
  }
}

describe("sanitizeFileName", () => {
  it("removes characters that break Windows paths or Obsidian links", () => {
    expect(sanitizeFileName('Paging: "fast" / slow?*<>|#^[x]')).toBe("Paging fast slow x");
    expect(sanitizeFileName("  cards.md ")).toBe("cards");
    expect(sanitizeFileName("name...")).toBe("name");
    expect(sanitizeFileName("..hidden")).toBe("hidden");
  });
  it("never returns something empty or reserved", () => {
    expect(sanitizeFileName("")).toBe("Untitled");
    expect(sanitizeFileName(' / : * ')).toBe("Untitled");
    expect(sanitizeFileName("CON")).toBe("CON note");
    expect(sanitizeFileName("lpt1")).toBe("lpt1 note");
  });
  it("caps the length", () => {
    expect(sanitizeFileName("a".repeat(300)).length).toBe(100);
  });
});

describe("checkFolder", () => {
  it("accepts vault-relative folders and normalises separators", () => {
    expect(checkFolder("Seshat")).toEqual({ ok: true, folder: "Seshat" });
    expect(checkFolder("  Revision\\Generated/ ")).toEqual({ ok: true, folder: "Revision/Generated" });
    expect(checkFolder("")).toEqual({ ok: true, folder: "" });
    expect(checkFolder("/Seshat")).toEqual({ ok: true, folder: "Seshat" });
  });
  it.each(["../outside", "a/../../b", "a/./b", "C:\\Users\\x", "c:/x", "~/x", ".obsidian", "Notes/.git", ".trash/x", "a/b:c", "a/b?", "Notes/con", "ends. "])(
    "rejects %s",
    (bad) => {
      expect(checkFolder(bad).ok).toBe(false);
    }
  );
});

describe("planNote", () => {
  it("uses the plain name when free and reports whether the folder exists", () => {
    const v = new FakeVault({}, ["Seshat"]);
    expect(planNote(v, "Seshat", "Paging cards")).toMatchObject({ ok: true, path: "Seshat/Paging cards.md", adjusted: false, folderExists: true });
    expect(planNote(v, "New/Deep", "x")).toMatchObject({ ok: true, path: "New/Deep/x.md", folderExists: false });
  });
  it("adds a number when the name is taken, including a different capitalisation (Windows)", () => {
    const v = new FakeVault({ "Seshat/Paging cards.md": "mine", "Seshat/Paging cards 2.md": "mine" }, ["Seshat"]);
    expect(planNote(v, "Seshat", "Paging cards")).toMatchObject({ path: "Seshat/Paging cards 3.md", adjusted: true });
    expect(planNote(v, "Seshat", "PAGING CARDS")).toMatchObject({ path: "Seshat/PAGING CARDS 3.md", adjusted: true });
    const v2 = new FakeVault({ "Seshat/Notes.md": "x" }, ["Seshat"]);
    expect(planNote(v2, "Seshat", "notes")).toMatchObject({ path: "Seshat/notes 2.md" });
  });
  it("refuses when a folder on the way is really a note", () => {
    const v = new FakeVault({ "Seshat": "a file called Seshat" });
    expect(planNote(v, "Seshat/Sub", "x")).toMatchObject({ ok: false });
  });
  it("refuses a path that would be too long and a folder that is not allowed", () => {
    const v = new FakeVault();
    expect(planNote(v, "a/".repeat(100), "x").ok).toBe(false);
    expect(planNote(v, "../x", "y").ok).toBe(false);
  });
  it("changes nothing", () => {
    const v = new FakeVault({}, []);
    planNote(v, "Seshat", "x");
    expect(v.calls).toEqual([]);
  });
});

describe("createNewNote", () => {
  it("creates missing folders one level at a time, then the note, and returns the path", async () => {
    const v = new FakeVault();
    const r = await createNewNote(v, "Revision/Generated", "Paging cards", "# Hi");
    expect(r.path).toBe("Revision/Generated/Paging cards.md");
    expect(v.calls).toEqual(["createFolder Revision", "createFolder Revision/Generated", "create Revision/Generated/Paging cards.md"]);
    expect(v.files.get(r.path)).toBe("# Hi\n");
  });
  it("never overwrites: an existing note is left byte-for-byte and the new one gets a free name", async () => {
    const v = new FakeVault({ "Seshat/Cards.md": "MY OWN NOTES" }, ["Seshat"]);
    const r = await createNewNote(v, "Seshat", "Cards", "new content\n");
    expect(v.files.get("Seshat/Cards.md")).toBe("MY OWN NOTES");
    expect(r.path).toBe("Seshat/Cards 2.md");
  });
  it("copes with a file appearing between the check and the write", async () => {
    const v = new FakeVault({}, ["Seshat"]);
    v.failCreateOnce = new Error("File already exists.");
    const r = await createNewNote(v, "Seshat", "Cards", "x");
    expect(r.path).toBe("Seshat/Cards 2.md");
    expect(v.files.get("Seshat/Cards.md")).toBe("someone else");
  });
  it("rejects bad folders, empty and oversized content, and wraps other failures", async () => {
    const v = new FakeVault();
    await expect(createNewNote(v, "../x", "n", "hi")).rejects.toBeInstanceOf(WriteError);
    await expect(createNewNote(v, "ok", "n", "   ")).rejects.toThrow(/nothing to save/);
    await expect(createNewNote(v, "ok", "n", "x".repeat(MAX_NOTE_BYTES + 1))).rejects.toThrow(/too large/);
    expect(v.calls).toEqual([]);
    v.failCreateOnce = new Error("disk is full");
    await expect(createNewNote(v, "ok", "n", "hi")).rejects.toThrow(/Could not save the note: disk is full/);
  });
  it("only ever calls create and createFolder (the VaultLike type has no way to modify or delete)", async () => {
    const v = new FakeVault({}, []);
    await createNewNote(v, "A", "B", "c");
    expect(v.calls.every((c) => c.startsWith("create"))).toBe(true);
  });
});
