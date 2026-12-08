import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SeshatApi } from "../src/api/client";
import type { RequestUrlParam } from "obsidian";

const TOKEN = "t".repeat(43);
const VP = "C:\\Users\\me\\My Vault";
function api() {
  const seen: RequestUrlParam[] = [];
  const p = join(mkdtempSync(join(tmpdir(), "seshat-")), "token.txt");
  writeFileSync(p, TOKEN + "\n");
  const a = new SeshatApi(() => ({ backendUrl: "http://127.0.0.1:8765/", tokenFilePath: p }), (async (r: RequestUrlParam) => {
    seen.push(r);
    return { status: 200, json: {}, text: "" };
  }) as never);
  return { a, seen };
}

describe("phase 5d client", () => {
  it("posts each connections call to its path with the token and the vault", async () => {
    const { a, seen } = api();
    await a.connectionsOverview(VP);
    await a.connectionsGaps(VP, { folders: ["Course"] });
    await a.connectionsRelated(VP, "A.md", { path: "A.md", content: "x" }, 5);
    await a.connectionsMentions(VP, "A.md", undefined, "incoming", 10);
    expect(seen.map((s) => new URL(s.url).pathname)).toEqual(["/connections/overview", "/connections/gaps", "/connections/related", "/connections/mentions"]);
    expect(seen.every((s) => s.method === "POST" && s.headers?.Authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(JSON.parse(seen[0].body as string)).toEqual({ vault_path: VP });
    expect(JSON.parse(seen[1].body as string)).toEqual({ vault_path: VP, folders: ["Course"] });
    expect(JSON.parse(seen[2].body as string)).toEqual({ vault_path: VP, note_path: "A.md", limit: 5, note: { path: "A.md", content: "x" } });
    expect(JSON.parse(seen[3].body as string)).toEqual({ vault_path: VP, note_path: "A.md", direction: "incoming", limit: 10 });
  });
});
