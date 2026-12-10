export type ProviderId = "gemini" | "deepseek";

export interface PluginSettings {
  backendUrl: string;
  tokenFilePath: string; // optional override; empty = default location
  autoSync: boolean; // re-index shortly after notes change
  noteFolder: string; // where Seshat saves new notes (vault-relative; created on first save)
  cardFormat: CardFormat; // how flashcard decks are written into a note
  cardTag: string; // tag put on saved flashcard notes (empty = none)
  engineProjectPath: string; // folder that contains engine\.venv (empty = ~/Projects/Seshat)
  autoStartEngine: boolean; // start the engine when Obsidian opens
  stopEngineOnExit: boolean; // stop an engine that Obsidian started when Obsidian closes
}

export type CardFormat = "inline" | "callout";

export const DEFAULT_PLUGIN_SETTINGS: PluginSettings = {
  backendUrl: "http://127.0.0.1:8765",
  tokenFilePath: "",
  autoSync: true,
  noteFolder: "Seshat",
  cardFormat: "inline",
  cardTag: "flashcards",
  engineProjectPath: "",
  autoStartEngine: false,
  stopEngineOnExit: true,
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

// ---- study (mirrors engine/app/api/study.py and study/service.py) ----
export type QuestionType = "mcq" | "true_false" | "short_answer" | "definition" | "application";
export type Difficulty = "easy" | "medium" | "hard" | "mixed";
export type Verdict = "correct" | "partial" | "incorrect";
export type Rating = "again" | "hard" | "good" | "easy";

export interface StudySourceRef {
  id: string;
  path: string;
  heading: string;
  link: string;
}

/** What to study. Any combination; the engine needs at least one of them. */
export interface StudySourceBody {
  note?: { path: string; content: string };
  selected_text?: string;
  selected_note_path?: string;
  topic?: string;
  folders?: string[];
  tags?: string[];
  courses?: string[];
  answer_mode?: AnswerMode;
}

export interface QuizRequest extends StudySourceBody {
  num_questions: number;
  types: QuestionType[];
  difficulty: Difficulty;
}
export interface CardsRequest extends StudySourceBody {
  num_cards: number;
}

export interface QuizAttempt {
  verdict: Verdict;
  score: number;
  feedback: string;
  revealed: boolean;
  answer: string;
}

/** A question as the engine sends it: no answer until it has been attempted or revealed. */
export interface QuizQuestion {
  id: string;
  index: number;
  type: QuestionType;
  prompt: string;
  options: string[];
  difficulty: string;
  topic: string;
  grounded: boolean;
  // present only after an attempt / reveal (GET /quiz/session/{id} fills these for answered questions)
  attempt?: QuizAttempt;
  correct_answer?: string;
  explanation?: string;
  key_points?: string[];
  sources?: StudySourceRef[];
}

export interface StudySent {
  provider: string;
  model: string;
  passages: { id: string; path: string; heading: string; kind: string; flagged?: boolean }[];
  tokens_estimate: number;
}

export interface QuizGenerateResult {
  session_id: string;
  title: string;
  mode: AnswerMode;
  provider: string;
  model: string;
  questions: QuizQuestion[];
  warnings: string[];
  sent: StudySent;
}

export interface QuizProgress {
  answered: number;
  total: number;
  points: number;
}

export interface QuizAnswerResult {
  question_id: string;
  verdict: Verdict;
  score: number;
  feedback: string;
  missing_points?: string[];
  revealed?: boolean;
  correct_answer: string;
  explanation: string;
  key_points: string[];
  sources: StudySourceRef[];
  grounded: boolean;
  progress: QuizProgress;
}

export interface QuizSessionSummary {
  id: string;
  title: string;
  created_at: string;
  provider: string | null;
  model: string | null;
  total: number;
  answered: number;
  points: number;
}

export interface QuizSessionView {
  session: { id: string; title: string; created_at: string; provider: string | null; model: string | null; source: Record<string, unknown>; params: Record<string, unknown> };
  questions: QuizQuestion[];
  progress: QuizProgress;
}

export interface FlashCard {
  id: string;
  index: number;
  front: string;
  back: string;
  hint: string;
  topic: string;
  sources: StudySourceRef[];
  grounded: boolean;
}

export interface CardsGenerateResult {
  deck_id: string;
  title: string;
  mode: AnswerMode;
  provider: string;
  model: string;
  cards: FlashCard[];
  warnings: string[];
  sent: StudySent;
}

export interface DeckSummary {
  id: string;
  title: string;
  created_at: string;
  provider: string | null;
  model: string | null;
  cards: number;
  reviewed: number;
}

export interface StudyProgress {
  quiz: {
    sessions: number;
    questions_answered: number;
    correct: number;
    partial: number;
    incorrect: number;
    revealed: number;
    accuracy: number | null;
    weak_topics: { topic: string; attempts: number; accuracy: number }[];
    by_topic: { topic: string; attempts: number; accuracy: number }[];
    by_note: { path: string; attempts: number; accuracy: number }[];
    recent_sessions: QuizSessionSummary[];
  };
  flashcards: {
    decks: number;
    cards: number;
    reviews: number;
    ratings: Record<Rating, number>;
    difficult: { card_id: string; front: string; deck: string; reviews: number; again: number }[];
  };
  exams?: {
    taken: number;
    average: number | null;
    best: number | null;
    weak_topics: { topic: string; percent: number; marks: number }[];
    recent: { id: string; title: string; percent: number; submitted_at: string | null }[];
  };
}

// ------------------------------------------------------------------ mock exams (4c)
export type ExamAnswerValue = number | boolean | string;

export interface ExamRequest extends StudySourceBody {
  num_questions: number;
  types: QuestionType[];
  difficulty: Difficulty;
  duration_minutes: number;
  total_marks: number;
  title?: string;
}

export interface ExamMeta {
  id: string;
  title: string;
  status: "ready" | "in_progress" | "graded";
  total_marks: number;
  duration_minutes: number;
  created_at: string;
  started_at: string | null;
  remaining_seconds: number | null;
  provider: string | null;
  model: string | null;
  mode: AnswerMode | null | undefined;
  disclaimer: string;
}

export interface ExamSummary {
  id: string;
  title: string;
  created_at: string;
  started_at: string | null;
  submitted_at: string | null;
  total_marks: number;
  duration_minutes: number;
  score: number | null;
  questions: number;
  provider: string | null;
  model: string | null;
}

/** A question as the student sees it: no answers, schemes or explanations. */
export interface ExamQuestion {
  id: string;
  index: number;
  section: string;
  type: QuestionType;
  prompt: string;
  options: string[];
  marks: number;
  topic: string;
  difficulty: Difficulty;
  grounded: boolean;
}

export interface ExamView {
  exam: ExamMeta;
  questions: ExamQuestion[];
  answers?: Record<string, ExamAnswerValue>; // saved draft, while in progress
  report?: ExamReport; // once graded
}

export interface ExamGenerateResult {
  exam: ExamMeta;
  questions: ExamQuestion[];
  warnings: string[];
  sent: { provider: string; model: string; passages: unknown[]; tokens_estimate: number };
}

export interface ExamReportQuestion {
  id: string;
  index: number;
  section: string;
  type: QuestionType;
  prompt: string;
  options: string[];
  marks: number;
  awarded: number;
  verdict: Verdict;
  answer: string;
  correct_answer: string;
  marking_scheme: { point: string; marks: number }[];
  feedback: string;
  missing_points: string[];
  explanation: string;
  topic: string;
  sources: StudySourceRef[];
  grounded: boolean;
}

export interface ExamReport {
  exam: ExamMeta;
  score: number;
  total: number;
  percent: number;
  band: string;
  elapsed_seconds: number | null;
  overtime: boolean;
  sections: { name: string; score: number; total: number }[];
  topics: { topic: string; score: number; total: number; percent: number }[];
  weak_topics: { topic: string; percent: number }[];
  revision: { topic: string; percent: number; sources: StudySourceRef[] }[];
  questions: ExamReportQuestion[];
  disclaimer: string;
}

// ------------------------------------------------------------ note intelligence (4d-2)
export type NotesKind = "revision" | "concepts" | "links";

export interface NotesRequest extends StudySourceBody {
  kind: NotesKind;
}

export interface NotesSection {
  heading: string;
  points: string[];
  sources: StudySourceRef[];
  grounded: boolean;
}

export interface NotesTerm {
  term: string;
  definition: string;
  topic: string;
  sources: StudySourceRef[];
  grounded: boolean;
}

export interface NotesRelated {
  path: string;
  heading: string;
  link: string;
  reason: string;
}

interface NotesResultBase {
  mode: AnswerMode;
  provider: string | null;
  model: string | null;
  warnings: string[];
  sent: { provider: string | null; model: string | null; passages: { path: string; kind: string }[]; tokens_estimate: number };
}
export type NotesResult =
  | (NotesResultBase & { kind: "revision"; title: string; overview: string; sections: NotesSection[]; key_terms: NotesTerm[] })
  | (NotesResultBase & { kind: "concepts"; title: string; concepts: NotesTerm[] })
  | (NotesResultBase & { kind: "links"; note_path: string; links: NotesRelated[] });
