# Phase 5 plan and 5a (spaced repetition + revision analytics)

Phase 5 is split because it is too large for one verified drop:

| Sub-phase | Scope | Status |
|---|---|---|
| 5a | Spaced repetition scheduler, review queue, revision analytics (engine + API) | this drop |
| 5b | Study planner: topics, weekly schedule, completion, priorities, weekly report (engine + API) | next |
| 5c | Plugin UI: Review, Planner and Analytics tabs | after 5b |
| 5d | Cross-note knowledge connections / link suggestions | |
| 5e | Optional Model Arena, extra providers (Groq, OpenRouter...) after checking current official docs | |

## 5a: how it works
* No schema change. A card's schedule is derived by replaying `flashcard_reviews`, so every past review counts.
* SM-2 style: start ease 2.5, floor 1.3, again = back in 10 minutes (lapse: 30% of old interval, ease -0.2),
  hard x1.2 (ease -0.15), good x ease, easy x ease x1.3 (ease +0.15). New card: hard/good 1 day, easy 3 days.
  Late reviews earn credit, early ones do not. Max interval 365 days. Deterministic (no fuzz).
* "Today" uses `tz_offset_minutes` (UTC+3 = 180).
* New cards are capped per day (`new_limit`, default 10), counting cards first reviewed today.
* Leech = 4+ lapses.

## Endpoints (token required)
| Method | Path | Purpose |
|---|---|---|
| GET | /srs/queue | cards to study now (learning, overdue, new); each carries `preview` labels for the 4 buttons |
| POST | /srs/review | `{vault_path, card_id, rating}`; records a review, returns the new schedule |
| GET | /srs/summary | counts by state, due now/today, overdue, forecast, 30-day true retention, leeches |
| GET | /srs/leeches | cards you keep failing |
| GET | /analytics/overview | daily activity, streaks, week vs previous week, weekly quiz accuracy, exam trend, topic mastery, focus topics |

## Limits (stated, not hidden)
* One learning step only (10 min); no suspend/bury yet; no per-deck daily limits.
* Study time is not reported: durations are not recorded.
* Topic mastery depends on the topic labels the generator attached; topics with too little evidence get no score.
* Tested with synthetic data only; not run against your real vault or in Obsidian. No UI until 5c.
