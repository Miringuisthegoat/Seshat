# Phase 3e: plugin chat UI

- `api/client.ts`: `chatStream` (SSE over `fetch`, because `requestUrl` cannot stream; aborting cancels the engine call),
  `chat`, history list/get/rename/delete/clear. `ApiError.retryAfter` carries the provider's wait time.
- `components/sse.ts`: incremental SSE parser (chunk-boundary and CRLF safe).
- `components/chat.ts`: citation marker linking (unverified markers are dropped), scope building, "sent to" summary,
  settings-fixable error codes, rate-limit / quota / balance states (`quotaState`, `formatWait`).
- `views/ChatView.ts`: streaming render (plain text while streaming, Markdown with verified links when done), Sources and
  "Also retrieved, not cited" lists, "Sent to provider" panel, mode / scope / open-note controls (the checkbox names the open
  note), provider and vault indicator, Stop, history drawer, quota state with countdown and Retry.
- Commands: Explain selected text (and editor context menu), Summarise current note.
- Engine: CORS allows PATCH. Types module lives at `obsidian-plugin/src/types/index.ts`.

Known limits: the engine cannot tell a per-minute rate limit from an exhausted daily quota (both are HTTP 429), so both show
as "Rate limit or quota reached". Quiz, flashcards, mock exams and note generation are Phase 4.
