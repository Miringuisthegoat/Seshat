import { requestUrl } from "obsidian";
import type { RequestUrlParam, RequestUrlResponse } from "obsidian";
import type { CardsGenerateResult, CardsRequest, ChatEvent, ExamAnswerValue, ExamGenerateResult, ExamReport, ExamRequest, ExamSummary, ExamView, NotesRequest, NotesResult, ChatRequest, ChatResult, ConversationSummary, DeckSummary, FlashCard, QuizAnswerResult, QuizGenerateResult, QuizRequest, QuizSessionSummary, QuizSessionView, Rating, StudyProgress, EmbeddingStatus, EngineSettings, EngineStatus, IndexStatus, ProviderId, ProviderInfo, ProviderModel, ProviderTestResult, RetrievalQuery, RetrievalResponse, StoredMessage } from "../types";
import type { AnalyticsOverview, GenerateRequest, GenerateResult, PlanExam, PlanPriority, PlanReport, PlanSchedule, PlanSession, PlanTopic, PlanTopicInput, SessionStatus, SrsCard, SrsQueue, SrsReviewResult, SrsSummary, TopicStatus } from "../types/phase5";
import type { ConnGaps, ConnMentionsResult, ConnOverview, ConnRelatedResult, ConnScope } from "../types/phase5d";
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

  // ---- study: quizzes ----
  /** Sends the chosen note text / selection / retrieved passages to the approved provider. Questions come back without answers. */
  quizGenerate(vaultPath: string, req: QuizRequest) {
    return this.call<QuizGenerateResult>("POST", "/quiz/generate", { vault_path: vaultPath, ...req });
  }
  quizAnswer(vaultPath: string, sessionId: string, questionId: string, answer: string | number | boolean) {
    return this.call<QuizAnswerResult>("POST", "/quiz/answer", { vault_path: vaultPath, session_id: sessionId, question_id: questionId, answer });
  }
  /** Shows the answer without answering; counts as incorrect unless selfMark is "correct". */
  quizReveal(vaultPath: string, sessionId: string, questionId: string, selfMark?: "correct" | "incorrect") {
    return this.call<QuizAnswerResult>("POST", "/quiz/reveal", { vault_path: vaultPath, session_id: sessionId, question_id: questionId, self_mark: selfMark ?? null });
  }
  async quizSessions(vaultPath: string, limit = 30): Promise<QuizSessionSummary[]> {
    return (await this.call<{ sessions: QuizSessionSummary[] }>("GET", `/quiz/sessions?vault_path=${encodeURIComponent(vaultPath)}&limit=${limit}`)).sessions;
  }
  quizSession(vaultPath: string, id: string) {
    return this.call<QuizSessionView>("GET", `/quiz/session/${encodeURIComponent(id)}?vault_path=${encodeURIComponent(vaultPath)}`);
  }
  quizDelete(vaultPath: string, id: string) {
    return this.call<void>("DELETE", `/quiz/session/${encodeURIComponent(id)}?vault_path=${encodeURIComponent(vaultPath)}`);
  }

  // ---- study: flashcards ----
  cardsGenerate(vaultPath: string, req: CardsRequest) {
    return this.call<CardsGenerateResult>("POST", "/flashcards/generate", { vault_path: vaultPath, ...req });
  }
  async decks(vaultPath: string): Promise<DeckSummary[]> {
    return (await this.call<{ decks: DeckSummary[] }>("GET", `/flashcards/decks?vault_path=${encodeURIComponent(vaultPath)}`)).decks;
  }
  deck(vaultPath: string, id: string) {
    return this.call<{ deck: { id: string; title: string }; cards: FlashCard[] }>("GET", `/flashcards/decks/${encodeURIComponent(id)}?vault_path=${encodeURIComponent(vaultPath)}`);
  }
  deckDelete(vaultPath: string, id: string) {
    return this.call<void>("DELETE", `/flashcards/decks/${encodeURIComponent(id)}?vault_path=${encodeURIComponent(vaultPath)}`);
  }
  cardReview(vaultPath: string, cardId: string, rating: Rating) {
    return this.call<{ card_id: string; rating: Rating }>("POST", "/flashcards/review", { vault_path: vaultPath, card_id: cardId, rating });
  }

  // ---- study: mock exams ----
  /** Sends the chosen note text / passages to the approved provider. The paper has no answers; they arrive with the report. */
  examGenerate(vaultPath: string, req: ExamRequest) {
    return this.call<ExamGenerateResult>("POST", "/exam/generate", { vault_path: vaultPath, ...req });
  }
  /** Starts the clock (server side, once). Calling again returns the same start time. */
  examStart(vaultPath: string, examId: string) {
    return this.call<ExamView>("POST", "/exam/start", { vault_path: vaultPath, exam_id: examId });
  }
  examDraft(vaultPath: string, examId: string, answers: Record<string, ExamAnswerValue>) {
    return this.call<{ saved: number }>("PUT", "/exam/draft", { vault_path: vaultPath, exam_id: examId, answers });
  }
  examGrade(vaultPath: string, examId: string, answers: Record<string, ExamAnswerValue>) {
    return this.call<ExamReport>("POST", "/exam/grade", { vault_path: vaultPath, exam_id: examId, answers });
  }
  async examList(vaultPath: string, limit = 30): Promise<ExamSummary[]> {
    return (await this.call<{ exams: ExamSummary[] }>("GET", `/exam/list?vault_path=${encodeURIComponent(vaultPath)}&limit=${limit}`)).exams;
  }
  examGet(vaultPath: string, examId: string) {
    return this.call<ExamView>("GET", `/exam/${encodeURIComponent(examId)}?vault_path=${encodeURIComponent(vaultPath)}`);
  }
  examDelete(vaultPath: string, examId: string) {
    return this.call<void>("DELETE", `/exam/${encodeURIComponent(examId)}?vault_path=${encodeURIComponent(vaultPath)}`);
  }

  // ---- study: note intelligence ----
  /** Sends the chosen note text / passages to the approved provider. Returns suggestions only; nothing is written to the vault. */
  notesGenerate(vaultPath: string, req: NotesRequest) {
    return this.call<NotesResult>("POST", "/notes/generate", { vault_path: vaultPath, ...req });
  }

  // ---- study: progress ----
  studyProgress(vaultPath: string) {
    return this.call<StudyProgress>("GET", `/study/progress?vault_path=${encodeURIComponent(vaultPath)}`);
  }
  clearStudyData(vaultPath: string) {
    return this.call<{ deleted: { quiz_sessions: number; flashcard_decks: number } }>("DELETE", `/study/progress?vault_path=${encodeURIComponent(vaultPath)}&confirm=true`);
  }

  // ---- phase 5: spaced repetition, analytics, planner ----
  private q(vaultPath: string, extra: Record<string, string | number | undefined> = {}): string {
    const p = new URLSearchParams({ vault_path: vaultPath });
    for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== "") p.set(k, String(v));
    return "?" + p.toString();
  }
  srsQueue(vaultPath: string, o: { tz: number; limit?: number; newLimit?: number } ) {
    return this.call<SrsQueue>("GET", "/srs/queue" + this.q(vaultPath, { tz_offset_minutes: o.tz, limit: o.limit, new_limit: o.newLimit }));
  }
  srsReview(vaultPath: string, cardId: string, rating: Rating) {
    return this.call<SrsReviewResult>("POST", "/srs/review", { vault_path: vaultPath, card_id: cardId, rating });
  }
  srsSummary(vaultPath: string, tz: number) {
    return this.call<SrsSummary>("GET", "/srs/summary" + this.q(vaultPath, { tz_offset_minutes: tz }));
  }
  srsLeeches(vaultPath: string) {
    return this.call<{ cards: SrsCard[] }>("GET", "/srs/leeches" + this.q(vaultPath));
  }
  analyticsOverview(vaultPath: string, tz: number, days = 30) {
    return this.call<AnalyticsOverview>("GET", "/analytics/overview" + this.q(vaultPath, { tz_offset_minutes: tz, days }));
  }
  plannerTopics(vaultPath: string, status?: TopicStatus) {
    return this.call<{ topics: PlanTopic[] }>("GET", "/planner/topics" + this.q(vaultPath, { status }));
  }
  plannerAddTopic(vaultPath: string, t: PlanTopicInput) {
    return this.call<PlanTopic>("POST", "/planner/topics", { vault_path: vaultPath, ...t });
  }
  plannerPatchTopic(vaultPath: string, id: string, patch: Partial<PlanTopicInput> & { status?: TopicStatus }) {
    return this.call<PlanTopic>("PATCH", `/planner/topics/${encodeURIComponent(id)}`, { vault_path: vaultPath, ...patch });
  }
  plannerDeleteTopic(vaultPath: string, id: string) {
    return this.call<{ deleted: boolean }>("DELETE", `/planner/topics/${encodeURIComponent(id)}` + this.q(vaultPath));
  }
  plannerExams(vaultPath: string) {
    return this.call<{ exams: PlanExam[] }>("GET", "/planner/exams" + this.q(vaultPath));
  }
  plannerAddExam(vaultPath: string, e: { title: string; course?: string; exam_date: string }) {
    return this.call<PlanExam>("POST", "/planner/exams", { vault_path: vaultPath, ...e });
  }
  plannerDeleteExam(vaultPath: string, id: string) {
    return this.call<{ deleted: boolean }>("DELETE", `/planner/exams/${encodeURIComponent(id)}` + this.q(vaultPath));
  }
  plannerPriorities(vaultPath: string, tz: number, limit = 10) {
    return this.call<{ topics: PlanPriority[]; total: number }>("GET", "/planner/priorities" + this.q(vaultPath, { tz_offset_minutes: tz, limit }));
  }
  plannerGenerate(vaultPath: string, req: GenerateRequest) {
    return this.call<GenerateResult>("POST", "/planner/schedule/generate", { vault_path: vaultPath, ...req });
  }
  plannerSchedule(vaultPath: string, tz: number, weekStart?: string) {
    return this.call<PlanSchedule>("GET", "/planner/schedule" + this.q(vaultPath, { tz_offset_minutes: tz, week_start: weekStart }));
  }
  plannerPatchSession(vaultPath: string, id: string, patch: { status?: SessionStatus; actual_minutes?: number; day?: string }) {
    return this.call<PlanSession>("PATCH", `/planner/sessions/${encodeURIComponent(id)}`, { vault_path: vaultPath, ...patch });
  }
  plannerAddSession(vaultPath: string, s: { topic_id?: string; kind?: "study" | "review"; day: string; minutes: number }) {
    return this.call<PlanSession>("POST", "/planner/sessions", { vault_path: vaultPath, ...s });
  }
  plannerDeleteSession(vaultPath: string, id: string) {
    return this.call<{ deleted: boolean }>("DELETE", `/planner/sessions/${encodeURIComponent(id)}` + this.q(vaultPath));
  }
  plannerReport(vaultPath: string, tz: number, weekStart?: string) {
    return this.call<PlanReport>("GET", "/planner/report" + this.q(vaultPath, { tz_offset_minutes: tz, week_start: weekStart }));
  }

  // ---- phase 5d: cross-note connections (local) ----
  connectionsOverview(vaultPath: string, scope: ConnScope = {}) {
    return this.call<ConnOverview>("POST", "/connections/overview", { vault_path: vaultPath, ...scope });
  }
  connectionsRelated(vaultPath: string, notePath: string, note?: { path: string; content: string }, limit = 8, scope: ConnScope = {}) {
    return this.call<ConnRelatedResult>("POST", "/connections/related", { vault_path: vaultPath, note_path: notePath, limit, ...(note ? { note } : {}), ...scope });
  }
  connectionsMentions(vaultPath: string, notePath: string, note?: { path: string; content: string }, direction: "both" | "outgoing" | "incoming" = "both", limit = 20, scope: ConnScope = {}) {
    return this.call<ConnMentionsResult>("POST", "/connections/mentions", { vault_path: vaultPath, note_path: notePath, direction, limit, ...(note ? { note } : {}), ...scope });
  }
  connectionsGaps(vaultPath: string, scope: ConnScope = {}) {
    return this.call<ConnGaps>("POST", "/connections/gaps", { vault_path: vaultPath, ...scope });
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
