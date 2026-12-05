import { requestUrl } from "obsidian";
import type { RequestUrlParam, RequestUrlResponse } from "obsidian";
import type { ChatEvent, ChatRequest, ChatResult, ConversationSummary, EmbeddingStatus, EngineSettings, EngineStatus, IndexStatus, ProviderId, ProviderInfo, ProviderModel, ProviderTestResult, RetrievalQuery, RetrievalResponse, StoredMessage } from "../types";
import { SseParser } from "../components/sse";
import { readToken } from "./token";

export class ApiError extends Error {
  constructor(public code: string, message: string, public status = 0, public retryAfter?: number) {
    super(message);
    this.name = "ApiError";
  }
}

export type RequestFn = (p: RequestUrlParam) => Promise<RequestUrlResponse>;
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;
const CHAT_EVENTS = new Set(["meta", "delta", "fallback", "done", "error"]);

export interface ApiConfig {
  backendUrl: string;
  tokenFilePath: string;
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export class SeshatApi {
  constructor(
    private getConfig: () => ApiConfig,
    private request: RequestFn = requestUrl,
    private fetchFn: FetchFn = (url, init) => fetch(url, init)
  ) {}

  private async call<T>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
    const cfg = this.getConfig();
    const headers: Record<string, string> = {};
    if (auth) {
      const token = readToken(cfg.tokenFilePath || undefined);
      if (!token) {
        throw new ApiError("no_token", "Engine token not found. Start the engine once so it can create it.");
      }
      headers["Authorization"] = `Bearer ${token}`;
    }
    let res: RequestUrlResponse;
    try {
      res = await this.request({
        url: cfg.backendUrl.replace(/\/+$/, "") + path,
        method,
        headers,
        contentType: body !== undefined ? "application/json" : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        throw: false,
      });
    } catch {
      throw new ApiError("offline", "Cannot reach the Seshat engine. Is it running?");
    }
    if (res.status >= 200 && res.status < 300) {
      return (res.status === 204 ? undefined : res.json) as T;
    }
    let code = `http_${res.status}`;
    let message = `Engine returned HTTP ${res.status}`;
    let retryAfter: number | undefined;
    try {
      const err = res.json?.error;
      if (err) {
        code = err.code ?? code;
        message = err.message ?? message;
        if (typeof err.retry_after === "number") retryAfter = err.retry_after;
      }
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(code, message, res.status, retryAfter);
  }

  health() {
    return this.call<{ status: string; version: string }>("GET", "/health", undefined, false);
  }
  status() {
    return this.call<EngineStatus>("GET", "/status");
  }
  getSettings() {
    return this.call<EngineSettings>("GET", "/settings");
  }
  putSettings(s: EngineSettings) {
    return this.call<EngineSettings>("PUT", "/settings", s);
  }
  providers() {
    return this.call<ProviderInfo[]>("GET", "/providers");
  }
  setKey(p: ProviderId, apiKey: string) {
    return this.call<void>("PUT", `/providers/${p}/key`, { api_key: apiKey });
  }
  deleteKey(p: ProviderId) {
    return this.call<void>("DELETE", `/providers/${p}/key`);
  }
  providerModels(p: ProviderId) {
    return this.call<{ provider: ProviderId; models: ProviderModel[] }>("GET", `/providers/models?provider=${encodeURIComponent(p)}`);
  }
  /** Connection test lists models (no tokens spent). sendTestPrompt makes one tiny generation call, subject to the billing guard. */
  testProvider(provider: ProviderId, model?: string, sendTestPrompt = false) {
    return this.call<ProviderTestResult>("POST", "/providers/test", { provider, model: model || null, send_test_prompt: sendTestPrompt });
  }

  // ---- embeddings ----
  embeddingsStatus() {
    return this.call<EmbeddingStatus>("GET", "/embeddings/status");
  }
  /** Downloads the model. Only call after the user has confirmed. */
  embeddingsDownload() {
    return this.call<EmbeddingStatus>("POST", "/embeddings/download", { confirm: true });
  }

  // ---- indexing (vaultPath is the absolute folder of the open vault) ----
  indexStatus(vaultPath: string) {
    return this.call<IndexStatus>("GET", `/index/status?vault_path=${encodeURIComponent(vaultPath)}`);
  }
  indexSync(vaultPath: string) {
    return this.call<IndexStatus>("POST", "/index/sync", { vault_path: vaultPath });
  }
  indexRebuild(vaultPath: string) {
    return this.call<IndexStatus>("POST", "/index/rebuild", { vault_path: vaultPath });
  }
  indexPause(vaultPath: string) {
    return this.call<IndexStatus>("POST", "/index/pause", { vault_path: vaultPath });
  }
  indexResume(vaultPath: string) {
    return this.call<IndexStatus>("POST", "/index/resume", { vault_path: vaultPath });
  }
  indexCancel(vaultPath: string) {
    return this.call<IndexStatus>("POST", "/index/cancel", { vault_path: vaultPath });
  }

  // ---- retrieval (local only: no language model is called) ----
  searchVault(vaultPath: string, q: RetrievalQuery) {
    return this.call<RetrievalResponse>("POST", "/retrieval/search", { vault_path: vaultPath, ...q });
  }
  // ---- chat ----
  chat(vaultPath: string, req: ChatRequest) {
    return this.call<ChatResult>("POST", "/chat", { vault_path: vaultPath, ...req });
  }
  async chatHistory(vaultPath: string, q = "", limit = 50): Promise<ConversationSummary[]> {
    const qs = `vault_path=${encodeURIComponent(vaultPath)}&q=${encodeURIComponent(q)}&limit=${limit}`;
    return (await this.call<{ conversations: ConversationSummary[] }>("GET", `/chat/history?${qs}`)).conversations;
  }
  chatConversation(vaultPath: string, id: string) {
    return this.call<{ conversation: ConversationSummary; messages: StoredMessage[] }>("GET", `/chat/history/${encodeURIComponent(id)}?vault_path=${encodeURIComponent(vaultPath)}`);
  }
  renameConversation(vaultPath: string, id: string, title: string) {
    return this.call<{ conversation: ConversationSummary }>("PATCH", `/chat/history/${encodeURIComponent(id)}`, { vault_path: vaultPath, title });
  }
  deleteConversation(vaultPath: string, id: string) {
    return this.call<void>("DELETE", `/chat/history/${encodeURIComponent(id)}?vault_path=${encodeURIComponent(vaultPath)}`);
  }
  clearHistory(vaultPath: string) {
    return this.call<{ deleted: number }>("DELETE", `/chat/history?vault_path=${encodeURIComponent(vaultPath)}&confirm=true`);
  }

  /**
   * Streams a chat answer (Server-Sent Events over fetch, because requestUrl cannot stream).
   * Throws ApiError("stream_unavailable") if the stream could not be opened at all, so callers can fall
   * back to chat(). HTTP errors from the engine (guard, validation, provider) throw ApiError with their code.
   * Abort via the signal: the engine then stops and saves nothing.
   */
  async *chatStream(vaultPath: string, req: ChatRequest, signal?: AbortSignal): AsyncGenerator<ChatEvent> {
    const cfg = this.getConfig();
    const token = readToken(cfg.tokenFilePath || undefined);
    if (!token) throw new ApiError("no_token", "Engine token not found. Start the engine once so it can create it.");
    let res: Response;
    try {
      res = await this.fetchFn(cfg.backendUrl.replace(/\/+$/, "") + "/chat/stream", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ vault_path: vaultPath, ...req }),
        signal,
      });
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") throw e;
      throw new ApiError("stream_unavailable", "Could not open a streaming connection to the engine.");
    }
    if (!res.ok) {
      let code = `http_${res.status}`;
      let message = `Engine returned HTTP ${res.status}`;
      let retryAfter: number | undefined;
      try {
        const err = (await res.json())?.error;
        if (err) {
          code = err.code ?? code;
          message = err.message ?? message;
          if (typeof err.retry_after === "number") retryAfter = err.retry_after;
        }
      } catch {
        /* non-JSON error body */
      }
      throw new ApiError(code, message, res.status, retryAfter);
    }
    if (!res.body) throw new ApiError("stream_unavailable", "The engine response had no body.");
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const parser = new SseParser();
    const toEvent = (m: { event: string; data: string }): ChatEvent | null => {
      if (!CHAT_EVENTS.has(m.event)) return null;
      try {
        return { event: m.event, data: JSON.parse(m.data) } as ChatEvent;
      } catch {
        return null;
      }
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const m of parser.feed(decoder.decode(value, { stream: true }))) {
          const ev = toEvent(m);
          if (ev) yield ev;
        }
      }
      for (const m of parser.flush()) {
        const ev = toEvent(m);
        if (ev) yield ev;
      }
    } finally {
      try {
        await reader.cancel(); // releases the connection if we stop early or the user pressed Stop
      } catch {
        /* already closed */
      }
    }
  }
}
