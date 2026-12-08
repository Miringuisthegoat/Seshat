// @vitest-environment happy-dom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Notice, TFile } from "obsidian";
import { ApiError } from "../src/api/client";
import { StudyView } from "../src/views/StudyView";
import { confirmLinkEdit } from "../src/views/LinkEditModal";
import { installObsidianDom } from "./dom-polyfill";

vi.mock("../src/views/LinkEditModal", () => ({ confirmLinkEdit: vi.fn(async () => true) }));

beforeAll(() => installObsidianDom());
beforeEach(() => {
  Notice.messages.length = 0;
  vi.mocked(confirmLinkEdit).mockClear().mockResolvedValue(true);
});
const flush = async (n = 8) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const click = (el: Element | null | undefined) => (el as HTMLElement).click();
const q = (root: HTMLElement, sel: string) => root.querySelector(sel) as HTMLElement | null;
const byText = (root: HTMLElement, sel: string, text: string) => [...root.querySelectorAll(sel)].find((e) => e.textContent?.includes(text)) as HTMLElement | undefined;

const NOTE = "Course/Memory Management.md";
const OTHER = "Course/Scheduling.md";
const ref = (path: string, title: string) => ({ path, title, link: `[[${path.replace(/\.md$/, "")}]]` });
const related = {
  note_path: NOTE, title: "Memory Management", semantic_used: false, notes: ["Semantic matching is off: the embedding model is not installed."],
  stats: { candidates: 5, links_out: 1, links_in: 0 },
  suggestions: [
    { ...ref("Course/Thrashing.md", "Thrashing"), relation: "none", signals: ["text", "tags"], strength: "moderate", reasons: ["Shares terms: thrashing, pages", "Shared tags: #os"], score: 1 },
    { ...ref(OTHER, "Scheduling"), relation: "linked_from", signals: ["links"], strength: "weak", reasons: ["Both connect to: Virtual Memory"], score: 0.4 },
  ],
  linked: [{ ...ref("Course/Virtual Memory.md", "Virtual Memory"), relation: "links_to", signals: ["text"], strength: "weak", reasons: [], score: 1 }],
};
const mentions = {
  note_path: NOTE, title: "Memory Management", names: ["Memory Management"],
  outgoing: [{ ...ref("Course/Thrashing.md", "Thrashing"), matched: "thrashing", name: "Thrashing", count: 2, heading: "Paging", snippet: "Paging is fast but thrashing is slow." }],
  incoming: [{ ...ref(OTHER, "Scheduling"), matched: "Memory Management", count: 1, heading: "", snippet: "Compare with Memory Management here." }],
};
const overview = {
  stats: { notes: 7, links: 3, unresolved_links: 1, orphans: 2, linked_notes: 5, avg_links_per_note: 0.4 },
  hubs: [{ ...ref("Course/Virtual Memory.md", "Virtual Memory"), linked_from: 2, links_to: 0 }],
  orphans: [{ ...ref("Other/Cooking.md", "Cooking"), words: 80 }, { ...ref("Other/Orphan.md", "Orphan"), words: 60 }], orphans_truncated: 0, folders: [],
};
const gaps = {
  unresolved_links: [{ target: "Missing Concept", count: 1, from: [{ path: NOTE, title: "Memory Management" }] }], unresolved_total: 1,
  stubs: [{ path: "Course/Stub.md", title: "Stub", words: 3, linked_from: 0 }], stubs_total: 1,
  undefined_terms: [{ term: "page table", source: "bold", defined_in: NOTE, defined_in_title: "Memory Management", notes: 2, mentioned_in: [{ path: NOTE, title: "Memory Management" }, { path: "Course/Virtual Memory.md", title: "Virtual Memory" }] }], undefined_total: 1,
  planner_topics: [{ id: "t1", title: "Deadlocks", course: "OS", note_path: "", reason: "no note or heading is titled like this", possible: [{ path: "Course/Processes.md", title: "Processes" }] }], planner_total: 1,
  method: "Heuristics on your indexed notes. These are hints, not proof that something is missing.",
};

function setup(over: Record<string, unknown> = {}, files: Record<string, string> = {}) {
  const content: Record<string, string> = {
    [NOTE]: "# Memory Management\n\nPaging is fast but thrashing is slow.\n",
    [OTHER]: "# Scheduling\n\nCompare with Memory Management here.\n", ...files,
  };
  const api: Record<string, any> = {
    getSettings: vi.fn(async () => ({ active_provider: "gemini", model: "gem", answer_mode: "vault_only" })),
    quizSessions: vi.fn(async () => []), decks: vi.fn(async () => []), examList: vi.fn(async () => []),
    connectionsRelated: vi.fn(async () => related), connectionsMentions: vi.fn(async () => mentions),
    connectionsOverview: vi.fn(async () => overview), connectionsGaps: vi.fn(async () => gaps), ...over,
  };
  const active = new TFile(NOTE);
  const writes: string[] = [];
  const app = {
    workspace: { getActiveFile: () => active, openLinkText: vi.fn() },
    metadataCache: { fileToLinktext: (f: TFile) => f.path.replace(/\.md$/, "").split("/").pop() },
    vault: {
      cachedRead: async (f: TFile) => content[f.path],
      read: async (f: TFile) => content[f.path],
      getAbstractFileByPath: (p: string) => (p in content ? new TFile(p) : p === "Course/Thrashing.md" ? new TFile(p) : null),
      process: async (f: TFile, fn: (d: string) => string) => {
        content[f.path] = fn(content[f.path] ?? "");
        writes.push(f.path);
        return content[f.path];
      },
    },
  };
  content["Course/Thrashing.md"] ??= "# Thrashing\n";
  const saveDraft = vi.fn(async (_d: unknown) => {});
  const plugin = { api, vaultPath: () => "C:/vault", openSettings: vi.fn(), saveDraft, settings: {} };
  const view = new StudyView({ app } as never, plugin as never);
  return { api, app, view, content, writes, saveDraft, el: (view as any).contentEl as HTMLElement };
}
async function open(s: ReturnType<typeof setup>, section?: string) {
  await s.view.showTab("connect");
  await flush();
  if (section) {
    click(byText(s.el, ".seshat-subtab", section));
    await flush();
  }
}

describe("Connect tab: this note", () => {
  it("asks the engine about the open note's current text and shows reasons, strength and one-way links", async () => {
    const s = setup();
    await open(s);
    expect(byText(s.el, ".seshat-tab", "Connect")?.className).toContain("is-active");
    expect(s.api.connectionsRelated).toHaveBeenCalledWith("C:/vault", NOTE, { path: NOTE, content: s.content[NOTE] });
    expect(s.api.connectionsMentions).toHaveBeenCalledWith("C:/vault", NOTE, { path: NOTE, content: s.content[NOTE] });
    const t = s.el.textContent as string;
    expect(t).toContain("Local only");
    expect(t).toContain("Thrashing");
    expect(t).toContain("Shares terms: thrashing, pages");
    expect(t).toContain("Likely related");
    expect(t).toContain("This note already links here, but you do not link back.");
    expect(t).toContain("Semantic matching is off");
    expect(t).toContain("Already linked (1)");
    expect(s.el.querySelectorAll(".seshat-diff").length).toBe(0);
  });
  it("shows unlinked mentions with the match in bold and where it is", async () => {
    const s = setup();
    await open(s);
    const strong = [...s.el.querySelectorAll(".seshat-conn-snippet strong")].map((x) => x.textContent);
    expect(strong).toEqual(["thrashing", "Memory Management"]);
    expect(s.el.textContent).toContain("2 mentions");
    expect(s.el.textContent).toContain("Under “Paging”");
  });
  it("Add link… previews the exact lines, then adds the link under Related and refreshes", async () => {
    const s = setup();
    await open(s);
    const row = byText(s.el, ".seshat-conn-row", "Shares terms")!;
    click(byText(row, "button", "Add link…"));
    await flush();
    const req = vi.mocked(confirmLinkEdit).mock.calls[0][1];
    expect(req.path).toBe(NOTE);
    expect(req.diff.filter((d) => d.type === "add").map((d) => d.text)).toContain("- [[Thrashing]]");
    expect(s.content[NOTE]).toBe("# Memory Management\n\nPaging is fast but thrashing is slow.\n\n## Related\n- [[Thrashing]]\n");
    expect(Notice.messages.join(" ")).toContain("Add 1 link");
    expect(s.api.connectionsRelated.mock.calls.length).toBeGreaterThan(1); // refreshed
  });
  it("Add all adds every suggestion in one preview", async () => {
    const s = setup();
    await open(s);
    click(byText(s.el, "button", "Add all 2"));
    await flush();
    expect(vi.mocked(confirmLinkEdit)).toHaveBeenCalledTimes(1);
    expect(s.content[NOTE]).toContain("- [[Thrashing]]\n- [[Scheduling]]");
  });
  it("Link it turns the mentioned words into a link in this note", async () => {
    const s = setup();
    await open(s);
    click(byText(byText(s.el, ".seshat-conn-row", "Paging is fast")!, "button", "Link it"));
    await flush();
    expect(s.content[NOTE]).toBe("# Memory Management\n\nPaging is fast but [[Thrashing|thrashing]] is slow.\n");
  });
  it("Link there… edits the OTHER note, after a preview naming it", async () => {
    const s = setup();
    await open(s);
    click(byText(byText(s.el, ".seshat-conn-row", "Compare with")!, "button", "Link there"));
    await flush();
    expect(vi.mocked(confirmLinkEdit).mock.calls[0][1].path).toBe(OTHER);
    expect(s.content[OTHER]).toBe("# Scheduling\n\nCompare with [[Memory Management]] here.\n");
    expect(s.writes).toEqual([OTHER]);
  });
  it("changes nothing when the preview is cancelled", async () => {
    const s = setup();
    vi.mocked(confirmLinkEdit).mockResolvedValue(false);
    await open(s);
    const before = { ...s.content };
    click(byText(byText(s.el, ".seshat-conn-row", "Paging is fast")!, "button", "Link it"));
    await flush();
    expect(s.writes).toEqual([]);
    expect(s.content).toEqual(before);
  });
  it("refuses, writes nothing and says so when the note changed while the preview was open", async () => {
    const s = setup();
    vi.mocked(confirmLinkEdit).mockImplementation(async () => {
      s.content[NOTE] += "typed meanwhile\n";
      return true;
    });
    await open(s);
    click(byText(byText(s.el, ".seshat-conn-row", "Paging is fast")!, "button", "Link it"));
    await flush();
    expect(s.writes).toEqual([]);
    expect(Notice.messages.join(" ")).toContain("changed since the preview");
  });
  it("never calls anything but the four local connection endpoints", async () => {
    const s = setup();
    await open(s);
    await open(s, "Vault");
    const used = Object.entries(s.api).filter(([, f]) => (f as any).mock.calls.length).map(([k]) => k).sort();
    expect(used).toEqual(["connectionsGaps", "connectionsMentions", "connectionsOverview", "connectionsRelated", "getSettings", "quizSessions"].sort());
  });
  it("asks for a note when none is open, and shows engine errors with a way to retry", async () => {
    const s = setup();
    (s.app.workspace as any).getActiveFile = () => null;
    await open(s);
    expect(s.el.textContent).toContain("Open a Markdown note");
    const e = setup({ connectionsRelated: vi.fn(async () => { throw new ApiError("note_not_indexed", "That note is not in the index yet. Run indexing first.", 404); }) });
    await open(e);
    expect(e.el.textContent).toContain("not in the index yet");
  });
  it("opens a related note when its title is clicked", async () => {
    const s = setup();
    await open(s);
    click(byText(s.el, ".seshat-conn-title", "Thrashing"));
    expect(s.app.workspace.openLinkText).toHaveBeenCalledWith("Course/Thrashing.md", "", false);
  });
});

describe("Connect tab: vault", () => {
  it("shows how connected the vault is and the possible gaps, with the engine's caveat", async () => {
    const s = setup();
    await open(s, "Vault");
    const t = s.el.textContent as string;
    expect(t).toContain("7 notes · 3 links · 2 with no links · 1 broken link");
    expect(t).toContain("Most linked notes (1)");
    expect(t).toContain("Notes with no links (2)");
    expect(t).toContain("Links to notes that do not exist (1)");
    expect(t).toContain("Missing Concept");
    expect(t).toContain("In 2 notes (written in bold in Memory Management)");
    expect(t).toContain("Very short notes (1)");
    expect(t).toContain("Deadlocks (OS)");
    expect(t).toContain("No note or heading is titled like this.");
    expect(t).toContain("not proof");
  });
  it("Create note… opens the normal save preview with a stub that lists where the term is used", async () => {
    const s = setup();
    await open(s, "Vault");
    click(byText(byText(s.el, ".seshat-conn-row", "page table")!, "button", "Create note"));
    await flush();
    const d = s.saveDraft.mock.calls[0][0] as { kind: string; title: string; content: string };
    expect(d.kind).toBe("stub");
    expect(d.title).toBe("page table");
    expect(d.content).toContain("[[Course/Memory Management|Memory Management]]");
    expect(s.writes).toEqual([]); // creating goes through saveDraft (create-only writer), never through the edit path
  });
  it("Create note… for a broken link uses the link text as the title", async () => {
    const s = setup();
    await open(s, "Vault");
    click(byText(byText(s.el, ".seshat-conn-row", "Missing Concept")!, "button", "Create note"));
    await flush();
    expect((s.saveDraft.mock.calls[0][0] as { title: string }).title).toBe("Missing Concept");
  });
  it("says nothing stands out when there are no gaps", async () => {
    const empty = { ...gaps, unresolved_links: [], unresolved_total: 0, stubs: [], stubs_total: 0, undefined_terms: [], undefined_total: 0, planner_topics: [], planner_total: 0 };
    const s = setup({ connectionsGaps: vi.fn(async () => empty) });
    await open(s, "Vault");
    expect(s.el.textContent).toContain("Nothing stands out.");
  });
});
