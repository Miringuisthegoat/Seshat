import { describe, expect, it, vi } from "vitest";
import { runLinkJob } from "../src/vault/linkEditFlow";

function setup(content: string, approve = true, path = "A.md") {
  const state = { content, writes: 0 };
  const file = { path, extension: "md" };
  const requests: any[] = [];
  const deps = {
    vault: {
      getAbstractFileByPath: (p: string) => (p === path ? file : null),
      read: vi.fn(async () => state.content),
      process: async (_f: unknown, fn: (d: string) => string) => {
        state.content = fn(state.content);
        state.writes++;
        return state.content;
      },
    },
    approve: vi.fn(async (r: any) => {
      requests.push(r);
      return approve;
    }),
    linktext: (t: string) => t.replace(/\.md$/, "").split("/").pop() as string,
  };
  return { state, deps, requests };
}
const mention = { kind: "mention" as const, notePath: "A.md", targetPath: "C/Thrashing.md", targetTitle: "Thrashing", names: ["Thrashing"] };

describe("runLinkJob", () => {
  it("shows the exact change first and writes it only after approval", async () => {
    const s = setup("Intro\nWe see thrashing here.\nEnd");
    const out = await runLinkJob(mention, s.deps as never);
    expect(out.status).toBe("applied");
    expect(s.requests[0].diff.filter((d: any) => d.type === "add").map((d: any) => d.text)).toEqual(["We see [[Thrashing|thrashing]] here."]);
    expect(s.requests[0].path).toBe("A.md");
    expect(s.state.content).toBe("Intro\nWe see [[Thrashing|thrashing]] here.\nEnd");
  });
  it("writes nothing when the user cancels", async () => {
    const s = setup("We see Thrashing.", false);
    expect((await runLinkJob(mention, s.deps as never)).status).toBe("cancelled");
    expect(s.state.writes).toBe(0);
  });
  it("writes nothing if the note changes between the preview and Apply", async () => {
    const s = setup("We see Thrashing.");
    s.deps.approve = vi.fn(async () => {
      s.state.content += " (edited while the window was open)";
      return true;
    });
    const out = await runLinkJob(mention, s.deps as never);
    expect(out).toEqual({ status: "error", message: expect.stringContaining("changed since the preview") });
    expect(s.state.content).toBe("We see Thrashing. (edited while the window was open)");
  });
  it("says so when there is nothing to link, without opening a preview", async () => {
    const s = setup("We see `Thrashing` and [[Thrashing]].");
    expect((await runLinkJob(mention, s.deps as never)).status).toBe("nothing");
    expect(s.deps.approve).not.toHaveBeenCalled();
  });
  it("adds related links under a Related heading and skips ones already there", async () => {
    const s = setup("# A\n\n## Related\n- [[B]]\n");
    const out = await runLinkJob({ kind: "related", notePath: "A.md", targets: [{ path: "x/B.md", title: "B" }, { path: "x/C.md", title: "C" }] }, s.deps as never);
    expect(out.status).toBe("applied");
    expect(s.state.content).toBe("# A\n\n## Related\n- [[B]]\n- [[C]]\n");
    expect((await runLinkJob({ kind: "related", notePath: "A.md", targets: [{ path: "x/C.md", title: "C" }] }, s.deps as never)).status).toBe("nothing");
  });
  it("refuses unsafe or missing notes and read failures", async () => {
    const s = setup("x");
    expect((await runLinkJob({ ...mention, notePath: "../A.md" }, s.deps as never)).status).toBe("error");
    expect((await runLinkJob({ ...mention, notePath: "Gone.md" }, s.deps as never)).status).toBe("error");
    s.deps.vault.read = vi.fn(async () => {
      throw new Error("locked");
    });
    expect(await runLinkJob(mention, s.deps as never)).toEqual({ status: "error", message: "Could not read the note: locked" });
    expect(s.state.writes).toBe(0);
  });
});
