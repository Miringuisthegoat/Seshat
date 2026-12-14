// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TFile } from "obsidian";
import { linkMarkers } from "../src/components/chat";
import { linkTarget, wikilink } from "../src/components/search";
import { buildSource } from "../src/components/study";
import { isReadable } from "../src/vault/readable";
import { StudyView } from "../src/views/StudyView";
import { installObsidianDom } from "./dom-polyfill";

beforeAll(() => installObsidianDom());

const PDF = "Notes/Year 1/DAYSTAR.pdf";
const inputs = { topic: "", activeContent: "", selection: null, mode: "vault_only" as const };

describe("PDF support", () => {
  it("accepts notes and PDFs only", () => {
    expect([{ extension: "md" }, { extension: "pdf" }, { extension: "png" }, null].map(isReadable)).toEqual([true, true, false, false]);
  });

  it("links a page label to the PDF page, and leaves note headings alone", () => {
    expect(linkTarget(PDF, "Page 4")).toBe(`${PDF}#page=4`);
    expect(wikilink(PDF, "Page 4")).toBe(`[[${PDF}#page=4]]`);
    expect(linkTarget("a.md", "Page 4")).toBe("a.md#Page 4");
    const c = { sid: "S1", n: 1, path: PDF, heading: "Page 4", link: "" };
    expect(linkMarkers("x [S1]", [c])).toContain(`[[${PDF}#page=4|1]]`);
  });

  it("studies an open PDF by path only", () => {
    const r = buildSource("note", { ...inputs, activePath: PDF });
    expect(r.problem).toBeNull();
    expect(r.source).toEqual({ answer_mode: "vault_only", folders: [PDF] });
  });

  it("the study view picks up an open PDF without reading the binary file", async () => {
    const file = new TFile(PDF);
    (file as unknown as { extension: string }).extension = "pdf";
    const cachedRead = vi.fn(async () => "%PDF binary");
    const app = { workspace: { getActiveFile: () => file }, vault: { cachedRead } };
    const view = new StudyView({ app } as never, {} as never);
    await view.refreshActive();
    expect(view.activePath).toBe(PDF);
    expect(cachedRead).not.toHaveBeenCalled();
    expect(view.sourceFor("note").source.folders).toEqual([PDF]);
  });
});
