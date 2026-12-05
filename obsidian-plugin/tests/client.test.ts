import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError, SeshatApi } from "../src/api/client";

const TOKEN = "t".repeat(43);
function tokenFile(): string {
  const p = join(mkdtempSync(join(tmpdir(), "seshat-")), "token.txt");
  writeFileSync(p, TOKEN + "\n");
  return p;
}
const cfg = (tokenFilePath: string) => () => ({ backendUrl: "http://127.0.0.1:8765/", tokenFilePath });

describe("SeshatApi", () => {
  it("sends bearer token and normalises the URL", async () => {
    let seen: any;
    const api = new SeshatApi(cfg(tokenFile()), async (p) => ((seen = p), { status: 200, json: { ok: 1 }, text: "" } as any));
    await api.status();
    expect(seen.url).toBe("http://127.0.0.1:8765/status");
    expect(seen.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("does not send a token to /health", async () => {
    let seen: any;
    const api = new SeshatApi(cfg("/does/not/exist"), async (p) => ((seen = p), { status: 200, json: { status: "ok" }, text: "" } as any));
    await api.health();
    expect(seen.headers.Authorization).toBeUndefined();
  });

  it("maps the engine error envelope to ApiError", async () => {
    const api = new SeshatApi(cfg(tokenFile()), async () => ({ status: 422, json: { error: { code: "validation_error", message: "bad value" } }, text: "" } as any));
    await expect(api.getSettings()).rejects.toMatchObject({ code: "validation_error", message: "bad value", status: 422 });
  });

  it("reports offline when the request throws, without leaking the token", async () => {
    const api = new SeshatApi(cfg(tokenFile()), async () => {
      throw new Error(`connect failed Bearer ${TOKEN}`);
    });
    const err = await api.status().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("offline");
    expect(err.message).not.toContain(TOKEN);
  });

  it("fails clearly when the token file is missing", async () => {
    const api = new SeshatApi(cfg("/does/not/exist"), async () => ({ status: 200, json: {}, text: "" } as any));
    await expect(api.status()).rejects.toMatchObject({ code: "no_token" });
  });

  it("handles 204 and non-JSON errors", async () => {
    const ok = new SeshatApi(cfg(tokenFile()), async () => ({ status: 204, get json(): any { throw new Error("no body"); }, text: "" } as any));
    await expect(ok.deleteKey("gemini")).resolves.toBeUndefined();
    const bad = new SeshatApi(cfg(tokenFile()), async () => ({ status: 502, get json(): any { throw new Error("not json"); }, text: "" } as any));
    await expect(bad.status()).rejects.toMatchObject({ code: "http_502" });
  });

  it("sends API keys only in the request body", async () => {
    let seen: any;
    const api = new SeshatApi(cfg(tokenFile()), async (p) => ((seen = p), { status: 204, json: null, text: "" } as any));
    await api.setKey("gemini", "AIza-secret-value");
    expect(seen.url).not.toContain("secret");
    expect(JSON.parse(seen.body)).toEqual({ api_key: "AIza-secret-value" });
  });
});

describe("SeshatApi index calls", () => {
  it("url-encodes the vault path for status and posts it for sync", async () => {
    const seen: any[] = [];
    const api = new SeshatApi(cfg(tokenFile()), async (p) => (seen.push(p), { status: 200, json: {}, text: "" } as any));
    const vault = "C:\\Users\\user\\Obsidian Vault\\My & Notes";
    await api.indexStatus(vault);
    await api.indexSync(vault);
    expect(seen[0].url).toBe("http://127.0.0.1:8765/index/status?vault_path=" + encodeURIComponent(vault));
    expect(seen[0].url).not.toContain(" ");
    expect(seen[1].method).toBe("POST");
    expect(JSON.parse(seen[1].body)).toEqual({ vault_path: vault });
  });
  it("surfaces busy errors with their code", async () => {
    const api = new SeshatApi(cfg(tokenFile()), async () => ({ status: 409, json: { error: { code: "index_busy", message: "Indexing is already running" } }, text: "" } as any));
    await expect(api.indexSync("C:\\v")).rejects.toMatchObject({ code: "index_busy", status: 409 });
  });
});

describe("SeshatApi embeddings", () => {
  it("only downloads with an explicit confirm flag", async () => {
    let seen: any;
    const api = new SeshatApi(cfg(tokenFile()), async (p) => ((seen = p), { status: 202, json: { installed: false }, text: "" } as any));
    await api.embeddingsStatus();
    expect(seen.method).toBe("GET");
    await api.embeddingsDownload();
    expect(seen.url).toBe("http://127.0.0.1:8765/embeddings/download");
    expect(JSON.parse(seen.body)).toEqual({ confirm: true });
  });
});

describe("provider endpoints", () => {
  it("calls models and test endpoints with the expected shapes", async () => {
    const seen: any[] = [];
    const api = new SeshatApi(cfg(tokenFile()), async (p) => (seen.push(p), { status: 200, json: { ok: 1 }, text: "" } as any));
    await api.providerModels("gemini");
    await api.testProvider("deepseek", "m1", true);
    expect(seen[0].url).toBe("http://127.0.0.1:8765/providers/models?provider=gemini");
    expect(seen[1].method).toBe("POST");
    expect(JSON.parse(seen[1].body)).toEqual({ provider: "deepseek", model: "m1", send_test_prompt: true });
  });
});

describe("retrieval endpoint", () => {
  it("posts the vault path and filters to /retrieval/search", async () => {
    let seen: any;
    const api = new SeshatApi(cfg(tokenFile()), async (p) => ((seen = p), { status: 200, json: { results: [] }, text: "" } as any));
    await api.searchVault("C:\\Vault", { query: "paging", top_k: 3, tags: ["memory"] });
    expect(seen.url).toBe("http://127.0.0.1:8765/retrieval/search");
    expect(JSON.parse(seen.body)).toEqual({ vault_path: "C:\\Vault", query: "paging", top_k: 3, tags: ["memory"] });
  });
});
