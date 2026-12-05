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

// ---- chat (mirrors engine/app/api/chat.py and rag/chat.py) ----
export type AnswerMode = "vault_only" | "extended";

export interface ChatCitation {
  sid: string;
  n: number;
  path: string;
  heading: string;
  link: string;
}
export interface RelatedNote {
  path: string;
  heading: string;
  link: string;
}
export interface SentPassage {
  sid: string;
  path: string;
  heading: string;
  flagged: boolean;
}
export interface ChatMeta {
  conversation_id: string | null;
  mode: AnswerMode;
  provider: string | null;
  model: string | null;
  sent: SentPassage[];
  warnings: string[];
  retrieval: { mode: string; passages_sent: number; dropped: number };
}
export interface ChatResult {
  conversation_id: string;
  message_id: number;
  answer: string;
  mode: AnswerMode;
  provider: string | null;
  model: string | null;
  usage: { prompt_tokens: number | null; completion_tokens: number | null } | null;
  finish_reason: string | null;
  no_evidence: boolean;
  citations: ChatCitation[];
  related: RelatedNote[];
  warnings: string[];
  sent: { provider: string | null; model: string | null; passages: SentPassage[]; selected_text: boolean; current_note: boolean };
  retrieval: { mode: string; passages_sent: number; dropped: number };
}
export interface ChatRequest {
  message: string;
  conversation_id?: string;
  answer_mode?: AnswerMode;
  folders?: string[];
  tags?: string[];
  courses?: string[];
  current_note?: { path: string; content: string };
  selected_text?: string;
}
export interface ChatErrorData {
  code: string;
  message: string;
  provider: string | null;
  retry_after?: number;
}
export type ChatEvent =
  | { event: "meta"; data: ChatMeta }
  | { event: "delta"; data: { text: string } }
  | { event: "fallback"; data: { from: string; to: string; model: string; reason: string } }
  | { event: "done"; data: ChatResult }
  | { event: "error"; data: ChatErrorData };

export interface ConversationSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  message_count: number;
}
export interface StoredMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  created_at: string;
  provider: string | null;
  model: string | null;
  mode: string | null;
  sources: ChatCitation[];
  warnings: string[];
}
