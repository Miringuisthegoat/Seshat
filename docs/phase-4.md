# Phase 4: study features

Phase 4 is split into sub-phases:

| Sub-phase | Scope | Status |
|---|---|---|
| 4a | Study engine: quiz + flashcard generation, answer evaluation, progress (engine only, no UI) | done (below) |
| 4b | Plugin UI: quiz view, flashcard review, "Quiz me on this note", progress panel | done, see `phase-4b.md` |
| 4c | Mock exams: generate, marking scheme, timed attempt, grading, performance report | |
| 4d-1 | Approval-gated note writer; save flashcard decks and quiz reviews to the vault | done, see `phase-4d1.md` |
| 4d-2 | AI note generation (revision notes, key concepts, related-note suggestions) through the same writer; extra selected-text actions | done, see `phase-4d2.md` |

Explain-selection and summarise-note already exist (they go through `/chat`, Phase 3e).

## 4a: what was added

Engine only. New: `app/study/` (`structured.py`, `models.py`, `material.py`, `prompts.py`, `service.py`),
`app/storage/study_store.py` (`study.db`), `app/api/study.py`. Changed: `main.py` (wiring), `providers/service.py`
(`generate()` accepts per-call `max_output_tokens` / `temperature`; saved settings are not changed).

### Endpoints (all need the engine token; `vault_path` identifies the vault)

| Method | Path | Purpose |
|---|---|---|
| POST | `/quiz/generate` | Make a quiz. Returns questions **without answers**. |
| POST | `/quiz/answer` | Submit an answer. MCQ / true-false graded locally; text answers graded by the model. Reveals the answer. |
| POST | `/quiz/reveal` | Show the answer without answering (counts as incorrect unless `self_mark: "correct"`). |
| GET | `/quiz/sessions`, `/quiz/session/{id}` | List quizzes; resume one (answers shown only for answered questions). |
| DELETE | `/quiz/session/{id}` | Delete a quiz. |
| POST | `/flashcards/generate` | Make a deck. |
| GET | `/flashcards/decks`, `/flashcards/decks/{id}` | List decks; open one. |
| POST | `/flashcards/review` | Rate a card: again / hard / good / easy. |
| DELETE | `/flashcards/decks/{id}` | Delete a deck. |
| GET | `/study/progress` | Accuracy, weak topics, per-note accuracy, recent quizzes, flashcard ratings, difficult cards. |
| DELETE | `/study/progress?confirm=true` | Delete all quizzes, attempts, decks and reviews for the vault. |

What to study (`/quiz/generate`, `/flashcards/generate`): any of `note` (`{path, content}` of the open note),
`selected_text` (+ optional `selected_note_path`), `topic` (hybrid search over the vault), or `folders` / `tags` / `courses`
(a spread of chunks across those notes when no topic is given). Also `answer_mode` (`vault_only` default from settings, or
`extended`), `num_questions` 1-20 / `num_cards` 1-30, `types` (`mcq`, `true_false`, `short_answer`, `definition`,
`application`) and `difficulty` (`easy`, `medium`, `hard`, `mixed`).

### Behaviour worth knowing

- **Answers are not sent with questions.** They are stored in `study.db` and returned only after an attempt or reveal.
- **One attempt per question per quiz** (a second answer returns 409 `already_answered`).
- **MCQ options are shuffled by the engine** (models favour B and C); options such as "all of the above" keep their order.
- **Grounding.** Every question/card carries `sources` that are re-checked against the vault (unknown ids and missing notes are
  dropped; headings are kept only if they exist in the index). In `vault_only` mode an item with no source id from a single-note
  quiz is linked to that note; in `extended` mode it stays unlinked and is labelled `grounded: false` (general knowledge).
- **Explicit note requests ignore "include current note"** (that setting governs automatic inclusion in chat).
- **Malformed model output.** Fenced/chatty JSON is parsed; a truncated reply keeps its complete items; otherwise exactly one
  repair request is made, then a `bad_model_output` error. Broken items are dropped, the rest kept; nothing is saved on failure.
- **Output limit.** Study calls raise the output limit for that call only (`600 + 350 x questions`, `400 + 140 x cards`, max 8192),
  never below your saved setting.
- **Privacy / billing.** Same rules as chat: content only to approved providers, the free-only guard runs before any request.
  Selected/answer text is treated as untrusted data; the student's answer cannot close the grading prompt's tags.
  Quiz questions/cards (model-written, derived from your notes) and your answers are stored locally in `study.db`
  (`%LOCALAPPDATA%\Seshat\study.db`), outside the vault. Raw note text is never stored there.

### Limits

- Not run against the live Gemini/DeepSeek APIs in the build sandbox (mocked only). `scripts/smoke_study.ps1` does the live check.
- Models can still write a wrong answer key. Each answer shows its source link so you can check it against your note.
- No spaced-repetition scheduling yet (ratings are recorded for Phase 5).
