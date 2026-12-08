# Phase 5c: plugin UI for spaced repetition, planner and analytics

Three new places in the Study view (it now has 7 tabs):

* **Review**: spaced repetition. Summary (due now, new available today, 30-day retention, 14-day forecast, leeches), then a sitting:
  front, Show answer (Space), answer + sources, four rating buttons showing the next interval (keys 1-4). "Again" brings the card back
  later in the same sitting. Ratings are saved to the engine one by one; if a save fails the same card stays up with the error and
  nothing is lost. Everything is local: no AI provider is contacted from this tab.
* **Plan**: three sections.
  * *This week*: the schedule grouped by day, "What to study next" with reasons, and "Plan this week" (minutes per weekday remembered on this
    device, longest session, Build schedule). Per session: Done (with optional minutes actually studied), Skip, Undo, Move, Delete.
  * *Topics and exams*: add topics (priority, difficulty, minutes needed, flag), "Use the open note", change status, delete (asks first),
    exam dates (raise priority of that course's topics).
  * *Weekly report*: planned vs done, missed sessions, activity, weak topics, next focus.
* **Progress** (existing tab) now also shows revision analytics under it: streak, this week vs last, retention, 30-day activity bars,
  weekly quiz accuracy, mock-exam trend, focus topics and topic mastery.

Commands added: "Review due flashcards (spaced repetition)" and "Study planner".

## Install
```
python scripts\apply_phase5c.py     (project root; anchored edits, safe to run twice, stops before writing anything if an anchor is missing)
cd obsidian-plugin
npm test
npm run build
```
The script edits `src/api/client.ts` (adds the API methods), `src/views/StudyView.ts` (tabs, panels, key hook, `showTab`), `src/main.ts`
(two commands), `styles.css` (appended), and two existing test files (the tab count is now 7 and the Progress tab loads analytics).
Everything else is new files.

## Limits
* Not yet seen in real Obsidian; tested with happy-dom and a mocked engine, plus a field-by-field check of the TypeScript types against
  the real engine's JSON for every new endpoint.
* The planner's week uses your device's calendar; the minutes-per-day are remembered with the browser's local storage on this device only.
* No drag-and-drop, no calendar sync, no suspend/bury of cards.
* The Flashcards tab's own rating buttons still record reviews as before; those reviews feed the same schedule.
