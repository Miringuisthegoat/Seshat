import { describe, expect, it, vi } from "vitest";
import { saveDraft } from "../src/vault/saveNote";
import type { VaultLike } from "../src/vault/safeWrite";
import type { NoteDraft } from "../src/components/noteExport";

function vault(existing: Record<string, string> = {}) {
  const files = new Map(Object.entries(existing));
  const folders = new Set<string>();
  const v: VaultLike & { files: Map<string, string>; creates: string[] } = {
    files, creates: [],
    getAbstractFileByPath: (p) => (folders.has(p) ? { path: p, children: [] } : files.has(p) ? { path: p } : null),
    create: async (p, d) => { v.creates.push(p); files.set(p, d); return {}; },
    createFolder: async (p) => { folders.add(p); return {}; },
  };
  return v;
}
const draft: NoteDraft = { kind: "flashcards", title: "Paging cards", content: "---\nseshat_generated: true\n---\n\n# Paging cards\n\nQ::A\n" };

describe("saveDraft", () => {
  it("shows the exact content and the default folder and name before anything is written", async () => {
    const v = vault();
    const approve = vi.fn(async () => null);
    await saveDraft(draft, { vault: v, folder: "Seshat", approve });
    expect(approve).toHaveBeenCalledWith({ heading: "Save flashcards to your vault?", folder: "Seshat", name: "Paging cards", content: draft.content, vault: v });
  });
  it("writes nothing when the user cancels", async () => {
    const v = vault();
    expect(await saveDraft(draft, { vault: v, folder: "Seshat", approve: async () => null })).toEqual({ status: "cancelled" });
    expect(v.creates).toEqual([]);
    expect(v.files.size).toBe(0);
  });
  it("writes one new note after approval, using the folder and name the user chose", async () => {
    const v = vault();
    const r = await saveDraft(draft, { vault: v, folder: "Seshat", approve: async () => ({ folder: "Revision/Cards", name: "SIT101 paging" }) });
    expect(r).toEqual({ status: "saved", path: "Revision/Cards/SIT101 paging.md" });
    expect(v.files.get("Revision/Cards/SIT101 paging.md")).toBe(draft.content);
  });
  it("leaves an existing note untouched", async () => {
    const v = vault({ "Seshat/Paging cards.md": "MY NOTE" });
    const r = await saveDraft(draft, { vault: v, folder: "Seshat", approve: async (req) => ({ folder: req.folder, name: req.name }) });
    expect(r).toEqual({ status: "saved", path: "Seshat/Paging cards 2.md" });
    expect(v.files.get("Seshat/Paging cards.md")).toBe("MY NOTE");
  });
  it("turns an unsafe folder from the preview into an error and writes nothing", async () => {
    const v = vault();
    const r = await saveDraft(draft, { vault: v, folder: "Seshat", approve: async () => ({ folder: "../../Windows", name: "x" }) });
    expect(r.status).toBe("error");
    expect(v.creates).toEqual([]);
  });
  it("reports a failing vault write as an error", async () => {
    const v = vault();
    v.create = async () => { throw new Error("disk full"); };
    const r = await saveDraft(draft, { vault: v, folder: "", approve: async (req) => ({ folder: req.folder, name: req.name }) });
    expect(r).toMatchObject({ status: "error", message: expect.stringContaining("disk full") });
  });
  it("uses a different heading for a quiz review", async () => {
    const approve = vi.fn(async () => null);
    await saveDraft({ ...draft, kind: "quiz-review" }, { vault: vault(), folder: "Seshat", approve });
    expect(approve.mock.calls[0][0].heading).toBe("Save quiz review to your vault?");
  });
});
