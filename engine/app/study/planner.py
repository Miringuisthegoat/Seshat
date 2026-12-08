"""Study planner: prioritise topics and lay out a weekly schedule. Deterministic, local, no model calls.

Priority score (every term is shown back to the user as a reason):
  priority (1-3, yours) + difficulty (0-1, yours) + weakness (0-2 from your quiz/exam/card results; 0.5 if untested)
  + exam urgency (up to ~3 as an exam for the topic's course approaches) + flagged-difficult (1) + in-progress (0.3)
The schedule fills your available minutes per day, highest score first, in chunks of at most ``session_minutes``,
never putting the same topic twice on one day, and reserves a short flashcard-review block on days when cards are due.
"""
from __future__ import annotations

import math
from datetime import date, datetime, timedelta
from typing import Any, Callable, Optional

from app.storage.planner_store import PlannerStore
from app.study.analytics import AnalyticsService
from app.study.srs import SrsService, local_date

WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
MIN_CHUNK = 15
REVIEW_MIN, REVIEW_MAX, SECONDS_PER_CARD = 5, 30, 30
DEFAULT_DAY_MINUTES = 60


def monday_of(d: date) -> date:
    return d - timedelta(days=d.weekday())


def exam_urgency(days_left: int) -> float:
    return 0.0 if days_left < 0 else round(3 / (1 + days_left / 7), 3)


def allocate(topics: list[dict[str, Any]], days: list[tuple[date, int]], session_minutes: int,
             already: Optional[dict[str, set[date]]] = None) -> tuple[list[tuple[str, date, int]], dict[str, int]]:
    """Pure allocation. topics: [{id, remaining}] already ordered best-first; days: [(date, free_minutes)].
    Returns ([(topic_id, day, minutes)], leftover {topic_id: minutes not placed}). One chunk per topic per pass,
    earliest day with room, never the same topic twice on a day (``already`` seeds days a topic already has a session on)."""
    free = {d: m for d, m in days}
    order = [d for d, _ in days]
    placed: list[tuple[str, date, int]] = []
    used: dict[str, set[date]] = {t["id"]: set((already or {}).get(t["id"], ())) for t in topics}
    left = {t["id"]: int(t["remaining"]) for t in topics}
    progress = True
    while progress:
        progress = False
        for t in topics:
            tid = t["id"]
            if left[tid] <= 0:
                continue
            want = min(session_minutes, left[tid])
            for d in order:
                if d in used[tid]:
                    continue
                give = min(want, free[d])
                if give >= MIN_CHUNK or (give >= want and give >= 5):
                    placed.append((tid, d, give))
                    free[d] -= give
                    left[tid] -= give
                    used[tid].add(d)
                    progress = True
                    break
    return placed, {k: v for k, v in left.items() if v > 0}


class PlannerService:
    def __init__(self, store: PlannerStore, srs: SrsService, analytics: AnalyticsService, clock: Optional[Callable[[], datetime]] = None) -> None:
        self.store, self.srs, self.analytics = store, srs, analytics
        self.clock = clock or srs.clock

    # --------------------------------------------------------------- scoring
    def _remaining(self, vault_id: str, topics: list[dict[str, Any]], today: date) -> dict[str, dict[str, int]]:
        done = self.store.done_minutes_by_topic(vault_id)
        planned = self.store.planned_minutes_by_topic(vault_id, today.isoformat())
        return {t["id"]: {"done": done.get(t["id"], 0), "planned": planned.get(t["id"], 0),
                          "remaining": max(0, t["est_minutes"] - done.get(t["id"], 0))} for t in topics}

    def priorities(self, vault_id: str, tz_offset: int = 0, limit: int = 20) -> dict[str, Any]:
        now = self.clock()
        today = local_date(now, tz_offset)
        topics = [t for t in self.store.list_topics(vault_id) if t["status"] != "done"]
        exams = [e for e in self.store.list_exams(vault_id) if date.fromisoformat(e["exam_date"]) >= today]
        mastery = {m["topic"].strip().lower(): m for m in self.analytics.overview(vault_id, tz_offset, 7)["topics"]}
        rem = self._remaining(vault_id, topics, today)
        out = []
        for t in topics:
            parts: dict[str, float] = {"priority": float(t["priority"]), "difficulty": round((t["difficulty"] - 1) / 4, 3)}
            reasons = [f"priority {t['priority']}/3", f"difficulty {t['difficulty']}/5"]
            m = mastery.get(t["title"].strip().lower())
            if m and m["mastery"] is not None:
                parts["weakness"] = round((1 - m["mastery"]) * 2, 3)
                reasons.append(f"mastery {round(m['mastery'] * 100)}% from your results")
            else:
                parts["weakness"] = 0.5
                reasons.append("no results yet for this topic")
            if t["flagged"]:
                parts["flagged"] = 1.0
                reasons.append("you flagged it as difficult")
            if t["status"] == "in_progress":
                parts["in_progress"] = 0.3
            matching = [e for e in exams if not e["course"] or e["course"].lower() == t["course"].lower()]
            if matching:
                nxt = min(matching, key=lambda e: e["exam_date"])
                dl = (date.fromisoformat(nxt["exam_date"]) - today).days
                parts["exam"] = exam_urgency(dl)
                reasons.append(f"{nxt['title']} in {dl} day{'s' if dl != 1 else ''}")
            out.append({"topic_id": t["id"], "title": t["title"], "course": t["course"], "note_path": t["note_path"], "status": t["status"],
                        "score": round(sum(parts.values()), 3), "components": parts, "reasons": reasons, **rem[t["id"]]})
        out.sort(key=lambda x: (-x["score"], x["title"].lower()))
        return {"topics": out[:limit], "total": len(out)}

    # -------------------------------------------------------------- schedule
    def generate_week(self, vault_id: str, week_start: date, tz_offset: int, minutes_per_day: dict[str, int], session_minutes: int = 45) -> dict[str, Any]:
        now = self.clock()
        today = local_date(now, tz_offset)
        end = week_start + timedelta(days=6)
        cleared = self.store.clear_generated(vault_id, week_start.isoformat(), end.isoformat())
        existing = self.store.list_sessions(vault_id, week_start.isoformat(), end.isoformat())
        warnings: list[str] = []
        usable = [week_start + timedelta(days=i) for i in range(7) if week_start + timedelta(days=i) >= today]
        if not usable:
            return {"week_start": week_start.isoformat(), "created": [], "cleared": cleared, "unscheduled": [], "warnings": ["This week is already in the past."]}

        forecast = {f["date"]: f["due"] for f in self.srs.summary(vault_id, tz_offset, forecast_days=21)["forecast"]}
        free: list[tuple[date, int]] = []
        created: list[dict[str, Any]] = []
        for d in usable:
            cap = int(minutes_per_day.get(WEEKDAYS[d.weekday()], 0))
            booked = sum(s["minutes"] for s in existing if s["day"] == d.isoformat() and s["status"] != "skipped" and not (s["generated"] and s["status"] == "planned"))
            cap = max(0, cap - booked)
            due = forecast.get(d.isoformat(), 0)
            if due and cap >= REVIEW_MIN:
                m = min(cap, max(REVIEW_MIN, min(REVIEW_MAX, math.ceil(due * SECONDS_PER_CARD / 60))))
                created.append(self.store.add_session(vault_id, None, "review", d.isoformat(), m, generated=True))
                cap -= m
            if cap > 0:
                free.append((d, cap))

        ranked = self.priorities(vault_id, tz_offset, limit=1000)["topics"]
        manual_planned = {}
        for s in existing:
            if s["topic_id"] and s["status"] == "planned" and not s["generated"] and s["kind"] == "study":
                manual_planned[s["topic_id"]] = manual_planned.get(s["topic_id"], 0) + s["minutes"]
        want = [{"id": r["topic_id"], "remaining": r["remaining"] - manual_planned.get(r["topic_id"], 0)} for r in ranked]
        want = [w for w in want if w["remaining"] > 0]
        if not ranked:
            warnings.append("No open topics. Add topics first.")
        already: dict[str, set[date]] = {}
        for s in existing:
            if s["topic_id"] and s["kind"] == "study" and s["status"] != "skipped" and not (s["generated"] and s["status"] == "planned"):
                already.setdefault(s["topic_id"], set()).add(date.fromisoformat(s["day"]))
        placed, leftover = allocate(want, free, max(MIN_CHUNK, session_minutes), already)
        for tid, d, m in placed:
            created.append(self.store.add_session(vault_id, tid, "study", d.isoformat(), m, generated=True))
        titles = {r["topic_id"]: r["title"] for r in ranked}
        unscheduled = [{"topic_id": k, "title": titles.get(k, ""), "minutes": v} for k, v in leftover.items()]
        if unscheduled:
            warnings.append("Not everything fits in the minutes you gave; the highest-priority topics were placed first.")
        created.sort(key=lambda s: (s["day"], 0 if s["kind"] == "review" else 1))
        return {"week_start": week_start.isoformat(), "created": created, "cleared": cleared, "unscheduled": unscheduled, "warnings": warnings,
                "note": "Review blocks use the flashcards currently scheduled to be due; cards you have not made yet are not counted."}

    # ---------------------------------------------------------------- report
    def report(self, vault_id: str, week_start: date, tz_offset: int = 0) -> dict[str, Any]:
        now = self.clock()
        today = local_date(now, tz_offset)
        end = week_start + timedelta(days=6)
        sessions = self.store.list_sessions(vault_id, week_start.isoformat(), end.isoformat())
        study = [s for s in sessions if s["kind"] == "study"]
        planned_min = sum(s["minutes"] for s in study if s["status"] != "skipped")
        done = [s for s in study if s["status"] == "done"]
        done_min = sum(s["actual_minutes"] or s["minutes"] for s in done)
        missed = [s for s in study if s["status"] == "planned" and date.fromisoformat(s["day"]) < today]
        by_topic: dict[str, dict[str, Any]] = {}
        for s in study:
            if s["status"] == "skipped":
                continue
            b = by_topic.setdefault(s["topic_id"] or "", {"title": s["topic_title"] or "(deleted topic)", "planned": 0, "done": 0})
            b["planned"] += s["minutes"]
            if s["status"] == "done":
                b["done"] += s["actual_minutes"] or s["minutes"]
        completed = [t for t in self.store.list_topics(vault_id, status="done")
                     if t["completed_at"] and week_start <= local_date(datetime.fromisoformat(t["completed_at"]), tz_offset) <= end]
        daily = {x["date"]: x for x in self.analytics.overview(vault_id, tz_offset, 60)["daily"]}
        wk = [daily[d.isoformat()] for d in (week_start + timedelta(days=i) for i in range(7)) if d.isoformat() in daily]
        rev = [s for s in sessions if s["kind"] == "review"]
        weak = [t for t in self.analytics.overview(vault_id, tz_offset, 7)["topics"] if t["weak"]][:5]
        nxt = self.priorities(vault_id, tz_offset, limit=5)["topics"]
        return {
            "week_start": week_start.isoformat(), "week_end": end.isoformat(),
            "sessions": {"planned": len([s for s in study if s["status"] != "skipped"]), "done": len(done), "skipped": len([s for s in study if s["status"] == "skipped"]),
                         "missed": len(missed)},
            "minutes": {"planned": planned_min, "done": done_min, "completion": round(done_min / planned_min, 3) if planned_min else None},
            "review_blocks": {"planned": len(rev), "done": len([s for s in rev if s["status"] == "done"])},
            "topics_worked": sorted(by_topic.values(), key=lambda b: -b["done"]), "topics_completed": [t["title"] for t in completed],
            "missed_sessions": [{"id": s["id"], "day": s["day"], "title": s["topic_title"], "minutes": s["minutes"]} for s in missed],
            "activity": {"flashcard_reviews": sum(x["reviews"] for x in wk), "quiz_answers": sum(x["quiz_answers"] for x in wk), "exams": sum(x["exams"] for x in wk),
                         "active_days": sum(1 for x in wk if x["total"])},
            "weak_topics": [{"topic": t["topic"], "mastery": t["mastery"]} for t in weak], "next_focus": [{"title": t["title"], "score": t["score"], "reasons": t["reasons"]} for t in nxt],
            "notes": ["Minutes are what you logged when marking sessions done (or the planned length if you gave none); the engine cannot see how long you actually studied."],
        }
