import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError, SeshatApi } from "../src/api/client";
import type { ChatEvent } from "../src/types";

const TOKEN = "t".repeat(43);
function tokenFile(): string {
  const p = join(mkdtempSync(join(tmpdir(), "seshat-")), "token.txt");
  writeFileSync(p, TOKEN + "\n");
  return p;
}
const cfg = (tokenFilePath: string) => () => ({ backendUrl: "http://127.0.0.1:8765/", tokenFilePath });
const noRequest = async () => {
  throw new Error("requestUrl must not be used for streaming");
};

function sseResponse(chunks: string[], status = 200): Response {
  const enc = new TextEncoder();
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (i < chunks.length) c.enqueue(enc.encode(chunks[i++]));
      else c.close();
    },
  });
  return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
}
const ev = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

async function collect(it: AsyncGenerator<ChatEvent>) {
  const out: ChatEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe("SeshatApi.chatStream", () => {
  it("sends token and body, and yields events across chunk boundaries", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const full = ev("meta", { provider: "gemini" }) + ev("delta", { text: "Hel" }) + ev("delta", { text: "lo" }) + ev("done", { answer: "Hello" });
    const cut = Math.floor(full.length / 2);
    const api = new SeshatApi(cfg(tokenFile()), noRequest as never, async (url, init) => ((seen = { url, init }), sseResponse([full.slice(0, cut), full.slice(cut)])));
    const events = await collect(api.chatStream("C:/vault", { message: "hi", selected_text: "sel" }));
    expect(events.map((e) => e.event)).toEqual(["meta", "delta", "delta", "done"]);
    expect(seen!.url).toBe("http://127.0.0.1:8765/chat/stream");
    expect((seen!.init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(seen!.init.body as string)).toEqual({ vault_path: "C:/vault", message: "hi", selected_text: "sel" });
  });

  it("ignores unknown events and malformed data", async () => {
    const api = new SeshatApi(cfg(tokenFile()), noRequest as never, async () => sseResponse(["event: weird\ndata: {}\n\n", "event: delta\ndata: {not json\n\n", ev("delta", { text: "ok" })]));
    expect((await collect(api.chatStream("v", { message: "x" }))).map((e) => e.event)).toEqual(["delta"]);
  });

  it("turns an HTTP error before the stream into ApiError with the engine code", async () => {
    const body = JSON.stringify({ error: { code: "provider_not_approved", message: "gemini is not approved" } });
    const api = new SeshatApi(cfg(tokenFile()), noRequest as never, async () => new Response(body, { status: 403, headers: { "content-type": "application/json" } }));
    await expect(collect(api.chatStream("v", { message: "x" }))).rejects.toMatchObject({ code: "provider_not_approved", status: 403 });
  });

  it("reports stream_unavailable when fetch itself fails, so callers can fall back", async () => {
    const api = new SeshatApi(cfg(tokenFile()), noRequest as never, async () => {
      throw new TypeError(`Failed to fetch Bearer ${TOKEN}`);
    });
    const err = await collect(api.chatStream("v", { message: "x" })).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("stream_unavailable");
    expect(err.message).not.toContain(TOKEN);
  });

  it("propagates aborts untouched and passes the signal to fetch", async () => {
    const ctrl = new AbortController();
    let signal: AbortSignal | null | undefined;
    const api = new SeshatApi(cfg(tokenFile()), noRequest as never, async (_u, init) => {
      signal = init.signal;
      const e = new Error("aborted");
      e.name = "AbortError";
      throw e;
    });
    ctrl.abort();
    await expect(collect(api.chatStream("v", { message: "x" }, ctrl.signal))).rejects.toMatchObject({ name: "AbortError" });
    expect(signal).toBe(ctrl.signal);
  });

  it("fails clearly without a token", async () => {
    const api = new SeshatApi(cfg("/does/not/exist"), noRequest as never, async () => sseResponse([]));
    await expect(collect(api.chatStream("v", { message: "x" }))).rejects.toMatchObject({ code: "no_token" });
  });

  it("cancels the reader when the consumer stops early", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new TextEncoder().encode(ev("delta", { text: "a" }) + ev("delta", { text: "b" })));
      },
      cancel() {
        cancelled = true;
      },
    });
    const api = new SeshatApi(cfg(tokenFile()), noRequest as never, async () => new Response(body, { status: 200 }));
    for await (const _e of api.chatStream("v", { message: "x" })) break;
    expect(cancelled).toBe(true);
  });
});

describe("SeshatApi chat/history calls", () => {
  it("builds the right requests", async () => {
    const calls: any[] = [];
    const api = new SeshatApi(cfg(tokenFile()), async (p) => (calls.push(p), { status: p.method === "DELETE" && p.url.includes("/history/") ? 204 : 200, json: { conversations: [], deleted: 2 }, text: "" } as any));
    await api.chatHistory("C:/my vault", "paging", 20);
    await api.renameConversation("C:/v", "abc", "New title");
    await api.deleteConversation("C:/v", "abc");
    await api.clearHistory("C:/v");
    await api.chat("C:/v", { message: "q" });
    expect(calls[0].url).toBe("http://127.0.0.1:8765/chat/history?vault_path=C%3A%2Fmy%20vault&q=paging&limit=20");
    expect([calls[1].method, calls[1].url, JSON.parse(calls[1].body)]).toEqual(["PATCH", "http://127.0.0.1:8765/chat/history/abc", { vault_path: "C:/v", title: "New title" }]);
    expect([calls[2].method, calls[2].url]).toEqual(["DELETE", "http://127.0.0.1:8765/chat/history/abc?vault_path=C%3A%2Fv"]);
    expect(calls[3].url).toContain("confirm=true");
    expect(JSON.parse(calls[4].body)).toEqual({ vault_path: "C:/v", message: "q" });
  });
});

describe("retry_after is carried on ApiError", () => {
  it("from a normal request", async () => {
    const api = new SeshatApi(cfg(tokenFile()), async () => ({ status: 429, json: { error: { code: "rate_limited", message: "slow down", retry_after: 30 } }, text: "" } as any));
    await expect(api.chat("v", { message: "x" })).rejects.toMatchObject({ code: "rate_limited", status: 429, retryAfter: 30 });
  });
  it("from an HTTP error before the stream starts", async () => {
    const body = JSON.stringify({ error: { code: "rate_limited", message: "slow down", retry_after: 7 } });
    const api = new SeshatApi(cfg(tokenFile()), noRequest as never, async () => new Response(body, { status: 429, headers: { "content-type": "application/json" } }));
    await expect(collect(api.chatStream("v", { message: "x" }))).rejects.toMatchObject({ code: "rate_limited", retryAfter: 7 });
  });
  it("is undefined when the engine gives none", async () => {
    const api = new SeshatApi(cfg(tokenFile()), async () => ({ status: 500, json: { error: { code: "internal_error", message: "x" } }, text: "" } as any));
    expect((await api.chat("v", { message: "x" }).catch((e) => e)).retryAfter).toBeUndefined();
  });
});
