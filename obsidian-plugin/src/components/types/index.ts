export type ProviderId = "gemini" | "deepseek";

export interface PluginSettings {
  backendUrl: string;
  tokenFilePath: string; // optional override; empty = default location
  autoSync: boolean; // re-index shortly after notes change
}

export const DEFAULT_PLUGIN_SETTINGS: PluginSettings = {
  backendUrl: "http://127.0.0.1:8765",
  tokenFilePath: "",
  autoSync: true,
};

/** Mirrors engine/app/models/settings.py (AppSettings). No secrets live here. */
export interface EngineSettings {
  app_name: string;
  port: number;
  active_provider: ProviderId;
  model: string;
  temperature: number;
  max_output_tokens: number;
  streaming: boolean;
  fallback_provider: ProviderId | null;
  fallback_model: string;
  allowed_providers: ProviderId[];
  free_only: boolean;
  paid_requests_approved: boolean;
  gemini_free_tier_key: boolean;
  answer_mode: "vault_only" | "extended";
  include_current_note: boolean;
  retrieval_top_k: number;
  retrieval_threshold: number;
  retrieval_candidates: number;
  indexing_enabled: boolean;
  included_folders: string[];
  excluded_folders: string[];
  excluded_files: string[];
  chunk_tokens: number;
  chunk_overlap: number;
  embeddings_enabled: boolean;
  embedding_batch_size: number;
  embedding_threads: number;
}

export interface EngineStatus {
  app_name: string;
  version: string;
  uptime_seconds: number;
  python: string;
  data_dir: string;
  disk_free_gb: number;
  active_provider: ProviderId;
  free_only: boolean;
  indexing: { enabled: boolean; state: string };
}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  implemented: boolean;
  pricing: string;
  pricing_class: "free" | "paid" | "unknown";
  has_key: boolean;
  key_source: "keyring" | "env" | "none";
  allowed_to_receive_content: boolean;
}

export type IndexState = "idle" | "scanning" | "indexing" | "embedding" | "paused" | "cancelling";

export interface IndexStatus {
  vault_id: string;
  vault_path: string;
  state: IndexState;
  last_result: "completed" | "cancelled" | "error" | "interrupted" | null;
  error: string | null;
  errors: { path: string; error: string }[];
  total: number;
  done: number;
  current: string;
  plan: { new: number; modified: number; renamed: number; deleted: number; unchanged: number } | null;
  started_at: string | null;
  finished_at: string | null;
  counts: { files: number; chunks: number; embedded: number };
  embedding: { enabled: boolean; skipped: string | null; pending: number };
}

export interface EmbeddingStatus {
  model: string;
  installed: boolean;
  state: "idle" | "downloading" | "error";
  error: string | null;
  dim: number | null;
  declared_size_mb: number | null;
  installed_size_mb: number | null;
  library_available: boolean;
  enabled: boolean;
  disk_free_gb: number;
  loaded: boolean;
}

export interface ProviderModel {
  id: string;
  label: string;
  input_token_limit: number | null;
  output_token_limit: number | null;
  pricing: "free" | "paid" | "unknown";
}

export interface ProviderTestResult {
  ok: boolean;
  provider: ProviderId;
  models_count: number;
  latency_ms: number;
  generation?: { model: string; text: string; usage: { prompt_tokens: number | null; completion_tokens: number | null }; latency_ms: number };
}

export interface RetrievalHit {
  chunk_id: string;
  path: string;
  heading: string;
  heading_path: string;
  chunk_index: number;
  preview: string;
  tags: string[];
  modified_at: string;
  score: number;
  channels: ("semantic" | "keyword")[];
  semantic_score: number | null;
  semantic_rank: number | null;
  keyword_rank: number | null;
}

export interface RetrievalResponse {
  mode: "hybrid" | "semantic_only" | "keyword_only";
  notes: string[];
  candidates: Record<string, number>;
  results: RetrievalHit[];
}

export interface RetrievalQuery {
  query: string;
  top_k?: number;
  threshold?: number;
  mode?: "hybrid" | "semantic" | "keyword";
  folders?: string[];
  tags?: string[];
  courses?: string[];
}
