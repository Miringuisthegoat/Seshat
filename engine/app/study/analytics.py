"""Revision analytics, computed from what the study store already holds.

Nothing here is estimated by a model. Every number is a count or ratio over recorded reviews, quiz attempts
and submitted exams. Study TIME is not reported because the engine does not record durations; claiming it
would be invented. Topics are the labels the generator attached to questions and cards, so they are only as
consistent as those labels.
"""
from __future__ import annotations

import json
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable, Optional

from app.storage.study_store import WEAK_BELOW, StudyStore
from app.study.srs import SrsService, local_date, parse_ts

MIN_QUIZ_EVIDENCE = 2   # answered questions on a topic before its accuracy counts
MIN_CARD_EVIDENCE = 3   # reviews on a topic before its recall counts


class AnalyticsService:
    def __init__(self, store: StudyStore, srs: SrsService, clock: Optional[Callable[[], datetime]] = None) -> None:
        self.store, self.srs = store, srs
        self.clock = clock or srs.clock

    # ------------------------------------------------------------- activity
    def _activity_dates(self, vault_id: str, tz: int) -> dict[date, dict[str, int]]:
        days: dict[date, dict[str, int]] = defaultdict(lambda: {"reviews": 0, "quiz_answers": 0, "exams": 0})
        for r in self.store._all("SELECT created_at FROM flashcard_reviews WHERE vault_id=?", (vault_id,)):
            days[local_date(parse_ts(r["created_at"]), tz)]["reviews"] += 1
        for r in self.store._all("SELECT created_at FROM quiz_attempts WHERE vault_id=?", (vault_id,)):
            days[local_date(parse_ts(r["created_at"]), tz)]["quiz_answers"] += 1
        for r in self.store._all("SELECT submitted_at FROM exams WHERE vault_id=? AND submitted_at IS NOT NULL", (vault_id,)):
            days[local_date(parse_ts(r["submitted_at"]), tz)]["exams"] += 1
        return days

    @staticmethod
    def streaks(active: set[date], today: date) -> dict[str, Any]:
        """Current streak counts back from today, or from yesterday if you have not studied yet today."""
        cur, d = 0, today if today in active else today - timedelta(days=1)
        while d in active:
            cur += 1
            d -= timedelta(days=1)
        longest = run = 0
        prev: Optional[date] = None
        for d in sorted(active):
            run = run + 1 if prev is not None and (d - prev).days == 1 else 1
            longest, prev = max(longest, run), d
        return {"current": cur, "longest": longest, "active_today": today in active,
                "at_risk": cur > 0 and today not in active}

    # --------------------------------------------------------------- topics
    def topics(self, vault_id: str, events: list, cards: dict[str, dict[str, Any]], due_by_card: set[str]) -> list[dict[str, Any]]:
        t: dict[str, dict[str, Any]] = {}

        def slot(name: str) -> dict[str, Any]:
            return t.setdefault(name.strip().lower(), {"topic": name.strip(), "quiz": [0, 0.0], "exam": [0.0, 0.0], "cards": [0, 0], "due": 0})

        for r in self.store._all("SELECT q.topic, a.score FROM quiz_attempts a JOIN quiz_questions q ON q.id=a.question_id WHERE a.vault_id=?", (vault_id,)):
            if (r["topic"] or "").strip():
                s = slot(r["topic"])["quiz"]
                s[0] += 1
                s[1] += r["score"]
        for r in self.store._all("SELECT report FROM exams WHERE vault_id=? AND submitted_at IS NOT NULL AND report IS NOT NULL", (vault_id,)):
            for x in json.loads(r["report"]).get("topics", []):
                if str(x.get("topic", "")).strip() and x.get("total"):
                    s = slot(x["topic"])["exam"]
                    s[0] += x["score"]
                    s[1] += x["total"]
        for e in events:
            topic = (cards.get(e.card_id, {}).get("topic") or "").strip()
            if topic:
                s = slot(topic)["cards"]
                s[0] += 1
                s[1] += 0 if e.rating == "again" else 1
        for cid in due_by_card:
            topic = (cards.get(cid, {}).get("topic") or "").strip()
            if topic:
                slot(topic)["due"] += 1

        out = []
        for v in t.values():
            signals: dict[str, float] = {}
            if v["quiz"][0] >= MIN_QUIZ_EVIDENCE:
                signals["quiz_accuracy"] = v["quiz"][1] / v["quiz"][0]
            if v["exam"][1] > 0:
                signals["exam_accuracy"] = v["exam"][0] / v["exam"][1]
            if v["cards"][0] >= MIN_CARD_EVIDENCE:
                signals["card_recall"] = v["cards"][1] / v["cards"][0]
            if not signals and not v["due"]:
                continue
            mastery = sum(signals.values()) / len(signals) if signals else None
            out.append({"topic": v["topic"], "mastery": round(mastery, 3) if mastery is not None else None,
                        "signals": {k: round(x, 3) for k, x in signals.items()},
                        "evidence": {"quiz_answers": v["quiz"][0], "exam_marks": v["exam"][1], "card_reviews": v["cards"][0]},
                        "cards_due": v["due"], "weak": mastery is not None and mastery < WEAK_BELOW})
        # Weakest first; topics with no usable signal go last.
        return sorted(out, key=lambda x: (x["mastery"] is None, x["mastery"] if x["mastery"] is not None else 1, -x["cards_due"]))

    # --------------------------------------------------------------- overview
    def overview(self, vault_id: str, tz_offset: int = 0, days: int = 30) -> dict[str, Any]:
        now = self.clock()
        today = local_date(now, tz_offset)
        by_day = self._activity_dates(vault_id, tz_offset)
        active = {d for d, v in by_day.items() if sum(v.values()) > 0}
        series = []
        for i in range(days - 1, -1, -1):
            d = today - timedelta(days=i)
            v = by_day.get(d, {"reviews": 0, "quiz_answers": 0, "exams": 0})
            series.append({"date": d.isoformat(), **v, "total": sum(v.values())})

        def window(start_off: int, end_off: int) -> dict[str, int]:
            agg = {"reviews": 0, "quiz_answers": 0, "exams": 0, "active_days": 0}
            for i in range(start_off, end_off):
                d = today - timedelta(days=i)
                v = by_day.get(d)
                if v and sum(v.values()):
                    agg["active_days"] += 1
                    for k in ("reviews", "quiz_answers", "exams"):
                        agg[k] += v[k]
            return agg

        cards = self.srs._cards(vault_id)
        states, events = self.srs.replay(vault_id, cards)
        due = {s.card_id for s in states.values() if s.kind != "new" and s.due <= now}
        topics = self.topics(vault_id, events, cards, due)

        # Weekly quiz accuracy over the last 8 weeks (rolling 7-day buckets ending today).
        trend = []
        rows = [(local_date(parse_ts(r["created_at"]), tz_offset), r["score"])
                for r in self.store._all("SELECT created_at, score FROM quiz_attempts WHERE vault_id=?", (vault_id,))]
        for w in range(7, -1, -1):
            lo, hi = today - timedelta(days=7 * w + 6), today - timedelta(days=7 * w)
            sc = [s for d, s in rows if lo <= d <= hi]
            trend.append({"from": lo.isoformat(), "to": hi.isoformat(), "answers": len(sc),
                          "accuracy": round(sum(sc) / len(sc), 3) if sc else None})
        exams = [{"id": r["id"], "title": r["title"], "percent": round(r["score"] / r["total_marks"], 3), "submitted_at": r["submitted_at"]}
                 for r in self.store._all("SELECT id,title,score,total_marks,submitted_at FROM exams WHERE vault_id=? AND submitted_at IS NOT NULL AND total_marks>0 "
                                          "ORDER BY submitted_at DESC LIMIT 10", (vault_id,))][::-1]
        focus = [t for t in topics if t["weak"]][:5] or [t for t in topics if t["cards_due"]][:5]
        return {
            "generated_at": now.isoformat(), "days": days, "streak": self.streaks(active, today), "daily": series,
            "this_week": window(0, 7), "previous_week": window(7, 14),
            "lifetime": {"reviews": len(events), "quiz_answers": len(rows), "exams": len(exams), "active_days": len(active)},
            "retention": self.srs.retention(events, now), "quiz_accuracy_weekly": trend, "exam_trend": exams,
            "topics": topics[:40], "focus": focus,
            "notes": ["Topic mastery averages the signals available for that topic (quiz accuracy, exam accuracy, flashcard recall); "
                      "topics with too little evidence have no mastery score.",
                      "Study time is not reported: the engine does not record how long you spend."],
        }
