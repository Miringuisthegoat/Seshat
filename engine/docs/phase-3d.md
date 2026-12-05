# Phase 3d: chat API, streaming, plugin chat UI

Split into three deliverables.

## 3d-1 (delivered): conversations + POST /chat (no streaming)
- `storage/conversations.py`: conversations.db, separate from vault indexes. Stores questions, answers, provider/model,
  mode, source links and warnings. Never stores retrieved note text, selected text or current-note text.
- `rag/chat.py`: `ChatService.prepare()` (retrieve, build context) and `finalize()` (citations, persist). Reused by 3d-2.
- `api/chat.py`: POST /chat, GET /chat/history (search with `q`), GET/PATCH/DELETE /chat/history/{id},
  DELETE /chat/history?confirm=true.
- Rules: provider guard (approved provider, free-only) runs before any request; vault-only with nothing to ground on
  makes no model call; nothing is saved if the model call fails; short follow-ups reuse the previous question for retrieval.

## 3d-2 (delivered): POST /chat/stream (SSE)
Same body and rules as POST /chat. Events:
- `meta`: provider, model, mode, which passages are being sent, retrieval summary, warnings so far.
- `delta`: `{text}`, repeated. Raw model text; may contain `[S1]` markers and unvalidated ones.
- `fallback`: `{from, to, model, reason}` when the approved fallback provider takes over (before any text).
- `done`: the same object POST /chat returns (validated answer, citations, related, usage, warnings). Replace the live
  text with `done.answer`.
- `error`: `{code, message, provider, retry_after?}` for failures after the stream started. Nothing is saved.
Errors before the first byte (validation, guard, missing key, rate limit, connection) are normal HTTP errors with JSON bodies.
Saved only after a complete, non-empty answer; a client disconnect closes the provider stream and saves nothing.
Empty answers (e.g. safety blocks) are errors; answers cut off by max output tokens get a warning.
`settings.streaming` is for the plugin to read; the endpoint itself always streams.

## 3d-3: plugin chat UI
Streaming render, citation chips as Obsidian links, conversation list/search/rename/delete, mode and provider indicator,
"what was sent" panel, current-note and selected-text actions.
