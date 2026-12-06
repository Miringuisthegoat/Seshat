# Phase 4b: study UI in Obsidian

Plugin only. The engine (4a) is unchanged.

## What you get

A **Seshat Study** tab (opens in the main area, because a quiz needs room) with three tabs: Quiz, Flashcards, Progress.

Open it from the graduation-cap ribbon icon or the command **Open Seshat study**.

### Commands (Command Palette)

| Command | What it does |
|---|---|
| Quiz me on this note | Builds a 5-question mixed quiz from the open note and starts it. |
| Make flashcards from this note | Builds 10 cards from the open note and starts reviewing. |
| Quiz me on selected text | Same, from the highlighted text (right-click menu also has quiz / flashcards from selection). |
| Open Seshat study | Opens the setup screen (choose source, count, types, difficulty, mode). |

### Quiz

- Setup: study from the open note, a topic (searches your vault), the open note's folder, a course, or a tag. Choose 3-20 questions, difficulty, question types, and Vault-only vs Extended. The line under the form says exactly what is sent and to which provider/model.
- One question at a time. **The answer is not shown until you submit or press "Show answer"** (which counts as incorrect).
- MCQ and true/false are graded instantly on your PC. Written answers are marked by the model with feedback and "you missed" points.
- After each question: verdict, correct answer, explanation, and links to the note (and heading) it came from. General-knowledge items are labelled.
- Results: score, worth-another-look topics, and a review of every question. Unfinished quizzes can be resumed; finished ones reviewed; any can be deleted.
- Rate limits show a countdown and a retry button; settings problems (free-only block, unapproved provider, no key) show an "Open Seshat settings" button. A failed submission keeps what you typed.

### Flashcards

Front first, hint on request, then the answer. Rate Again / Hard / Good / Easy (keys: Space shows the answer, 1-4 rate). "Again" cards return a few cards later (at most twice per sitting). At the end you can re-review just the hard ones. Ratings are stored locally and feed Progress.

### Progress

Accuracy, correct/partly/incorrect counts, weak topics (2+ tries under 60%), accuracy by topic and by note (clickable), flashcard ratings, cards you keep missing, and **Delete all study data** (confirmation required).

## Files

New: `src/views/StudyView.ts`, `src/components/study.ts` (pure logic), tests `study.test.ts`, `client-study.test.ts`, `study-view.test.ts`, `dom-polyfill.ts`.
Changed: `src/main.ts` (view, commands, menu items), `src/api/client.ts` (study calls), `src/types/index.ts`, `styles.css`, `tests/obsidian-mock.ts`, `package.json` / `package-lock.json` (dev dependency `happy-dom`, tests only).

## Notes and limits

- The view is tested with a fake API in a simulated DOM (happy-dom), not inside real Obsidian. Layout and theme look need your eyes; please check dark and light themes.
- Explicit quiz/flashcard actions send the note you chose even if "include current note" is off (that setting is for chat).
- Saving flashcards to the vault as notes, and note generation, come in 4d (with preview and approval).
- Quiz generation is a single request (no streaming), so it shows a spinner for a few seconds.
