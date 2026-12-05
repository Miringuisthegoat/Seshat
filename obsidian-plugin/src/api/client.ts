import { requestUrl } from "obsidian";
import type { RequestUrlParam, RequestUrlResponse } from "obsidian";
import type { EmbeddingStatus, EngineSettings, EngineStatus, IndexStatus, ProviderId, ProviderInfo, ProviderModel, ProviderTestResult, RetrievalQuery, RetrievalResponse } from "../types";
import { readToken } from "./token";

export class ApiError extends Error {
  constructor(public code: string, message: string, public status = 0) {
    super(message);
    this.name = "ApiError";
  }
}

export type RequestFn = (p: RequestUrlParam) => Promise<RequestUrlResponse>;
export interface ApiConfig {
  backendUrl: string;
  tokenFilePath: string;
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export class SeshatApi {
  constructor(private getConfig: () => ApiConfig, private request: RequestFn = requestUrl) {}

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
    try {
      const err = res.json?.error;
      if (err) {
        code = err.code ?? code;
        message = err.message ?? message;
      }
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(code, message, res.status);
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
}
