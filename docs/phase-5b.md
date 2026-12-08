# Phase 5b: study planner

Local and deterministic. No model calls, no network. Data lives in `planner.db` next to the other engine databases
(topic titles, course names, note paths, dates, minutes; never note text).

## Concepts
* **Topic**: something to study (title, optional course and note path, priority 1-3, difficulty 1-5, estimated minutes, status todo/in_progress/done, flagged difficult). Unique per course by title (case-insensitive).
* **Exam**: a title, optional course and a date. Raises the priority of that course's topics as the date approaches.
* **Session**: a block on a day (study for a topic, or a flashcard review block), status planned/done/skipped, optional actual minutes.

## Priority score (every term is returned as `components` and a plain-English `reasons` list)
priority (1-3) + difficulty ((d-1)/4) + weakness (2 x (1 - mastery) from your quiz/exam/card results; 0.5 if no results) +
exam urgency (3 / (1 + days/7)) + flagged (1) + in-progress (0.3). Topics are matched to results by title, case-insensitively.

## Weekly schedule
`POST /planner/schedule/generate` fills the 7 days from `week_start` (default: this Monday) from today onward:
1. each day's minutes come from `minutes_per_day` (default 60/day; this is an assumption, set your own);
2. a flashcard-review block (30 s per due card, 5-30 min) is reserved on days when cards are forecast due;
3. topics are placed best-score first, chunks of at most `session_minutes`, earliest day with room, never the same topic twice in a day;
4. anything that does not fit is returned in `unscheduled` with a warning. Nothing is silently dropped.

Regenerating replaces only auto-generated sessions still marked planned. Done, skipped, moved and hand-made sessions are kept
and counted against capacity and remaining minutes.

## Endpoints (token required)
| Method | Path | Purpose |
|---|---|---|
| POST/GET | /planner/topics, /planner/topics/bulk | add, list (filter status/course), bulk add (duplicates skipped) |
| PATCH/DELETE | /planner/topics/{id} | edit fields and/or status, delete (also deletes its sessions) |
| POST/GET/DELETE | /planner/exams[/{id}] | exam dates |
| GET | /planner/priorities | ranked topics with reasons |
| POST | /planner/schedule/generate | build the week |
| GET | /planner/schedule | the week's sessions |
| POST/PATCH/DELETE | /planner/sessions[/{id}] | add by hand, mark done/skipped (+actual_minutes), move to another day, delete |
| GET | /planner/report | weekly report |

Marking a study session done moves a todo topic to in_progress. When logged minutes reach the estimate the response says
`suggest_complete: true`; it never completes a topic for you.

## Weekly report
Planned vs done minutes and completion (null when nothing was planned), sessions planned/done/skipped/missed, minutes per topic,
topics completed that week, missed sessions to reschedule, flashcard/quiz/exam activity, weak topics, next focus.

## Limits (stated, not hidden)
* Minutes done are what you log; the engine cannot see real study time.
* Review blocks use cards already scheduled; weeks beyond the 21-day forecast window get no review blocks.
* No calendar integration, recurring sessions or drag-and-drop; the UI arrives in 5c.
* Tested with synthetic data only; not run in Obsidian or on your real vault.
