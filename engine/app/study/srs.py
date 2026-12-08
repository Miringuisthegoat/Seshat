"""Spaced repetition for flashcards.

Design choices (documented because they are simplifications of Anki's scheduler):

* No new table. A card's schedule is DERIVED by replaying its rows in ``flashcard_reviews`` (the ratings
  the study UI already records), so every review you have ever made counts and the schedule can never drift
  from the history. The trade-off is that it is recomputed on each call; that is a single query and a loop
  over a few thousand rows at most.
* SM-2 style ease/interval with the four ratings again/hard/good/easy, day-granular intervals, and one
  learning step: "again" brings a card back in 10 minutes. Lapsed cards return at 30% of their old interval.
* Deterministic: no random "fuzz", so tests and your own expectations are exact. ``clock`` is injectable.
* Day boundaries are computed in YOUR local time using the ``tz_offset_minutes`` the plugin sends
  (UTC+3 for Kenya = 180). Without it, evening reviews in UTC+3 would land on the wrong day.
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, replace
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Optional

from app.storage.study_store import StudyStore

START_EASE = 2.5
MIN_EASE = 1.3
MAX_INTERVAL = 365.0
LEARN_MINUTES = 10
MATURE_DAYS = 21
LAPSE_FACTOR = 0.3
LEECH_LAPSES = 4
DEFAULT_NEW_PER_DAY = 10
RETENTION_WINDOW_DAYS = 30
RATING_ORDER = ("again", "hard", "good", "easy")


def _round(x: float) -> int:
    return int(math.floor(x + 0.5))  # round half up (Python's round() is banker's rounding)


def parse_ts(s: str) -> datetime:
    d = datetime.fromisoformat(s)
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def day_bounds(now: datetime, tz_offset_minutes: int) -> tuple[datetime, datetime]:
    """UTC instants for the start and end of the user's local day containing ``now``."""
    off = timedelta(minutes=tz_offset_minutes)
    local = now + off
    start_local = local.replace(hour=0, minute=0, second=0, microsecond=0)
    return start_local - off, start_local - off + timedelta(days=1)


def local_date(dt: datetime, tz_offset_minutes: int):
    return (dt + timedelta(minutes=tz_offset_minutes)).date()


def format_interval(days: float) -> str:
    if days < 1:
        minutes = max(1, _round(days * 24 * 60))
        return f"{minutes}m" if minutes < 60 else f"{_round(minutes / 60)}h"
    if days < 30:
        return f"{_round(days)}d"
    if days < 365:
        return f"{round(days / 30, 1):g}mo"
    return f"{round(days / 365, 1):g}y"


@dataclass(frozen=True)
class CardState:
    card_id: str
    ease: float = START_EASE
    interval: float = 0.0      # days; for a card in (re)learning, the interval it will graduate to
    reps: int = 0              # successful reviews since the last lapse
    lapses: int = 0
    learning: bool = False
    reviews: int = 0
    due: Optional[datetime] = None
    last_review: Optional[datetime] = None
    first_review: Optional[datetime] = None

    @property
    def kind(self) -> str:
        if self.reviews == 0:
            return "new"
        if self.learning:
            return "learning"
        return "mature" if self.interval >= MATURE_DAYS else "young"


def apply_rating(st: CardState, rating: str, when: datetime) -> CardState:
    if rating not in RATING_ORDER:
        raise ValueError(f"unknown rating: {rating}")
    base = replace(st, reviews=st.reviews + 1, last_review=when, first_review=st.first_review or when)
    elapsed = max(0.0, (when - st.last_review).total_seconds() / 86400) if st.last_review else 0.0
    is_review_card = st.reviews > 0 and not st.learning and st.interval > 0

    if rating == "again":
        interval = max(1.0, float(_round(st.interval * LAPSE_FACTOR))) if is_review_card else st.interval
        return replace(base, ease=max(MIN_EASE, st.ease - 0.2) if is_review_card else st.ease,
                       lapses=st.lapses + (1 if is_review_card else 0), reps=0, interval=interval, learning=True,
                       due=when + timedelta(minutes=LEARN_MINUTES))

    if st.reviews == 0 or st.learning:  # graduating from new / (re)learning
        if rating == "hard":
            interval = max(1.0, float(_round(st.interval * 0.8)))
        elif rating == "good":
            interval = max(1.0, st.interval)
        else:
            interval = max(3.0, float(_round(st.interval * 1.3)))
        return replace(base, interval=min(interval, MAX_INTERVAL), learning=False, reps=st.reps + 1,
                       due=when + timedelta(days=interval))

    effective = min(MAX_INTERVAL, max(st.interval, elapsed))  # reviewing late earns credit, early earns none
    ease = st.ease
    if rating == "hard":
        ease = max(MIN_EASE, ease - 0.15)
        interval = max(st.interval + 1, _round(effective * 1.2))
    elif rating == "good":
        interval = max(st.interval + 1, _round(effective * ease))
    else:
        ease = ease + 0.15
        interval = max(st.interval + 1, _round(effective * ease * 1.3))
    interval = min(float(interval), MAX_INTERVAL)
    return replace(base, ease=ease, interval=interval, reps=st.reps + 1, learning=False, due=when + timedelta(days=interval))


def preview(st: CardState, when: datetime) -> dict[str, dict[str, Any]]:
    """What each button would schedule, for the labels under the rating buttons."""
    out = {}
    for r in RATING_ORDER:
        n = apply_rating(st, r, when)
        gap = (n.due - when).total_seconds() / 86400
        out[r] = {"interval_days": round(gap, 4), "label": format_interval(gap)}
    return out


@dataclass(frozen=True)
class ReviewEvent:
    card_id: str
    when: datetime
    rating: str
    before: str  # card kind before this review: new / learning / young / mature


class SrsService:
    def __init__(self, store: StudyStore, clock: Optional[Callable[[], datetime]] = None) -> None:
        self.store = store
        self.clock = clock or (lambda: datetime.now(timezone.utc))

    # ---------------------------------------------------------------- loading
    # Reads go through StudyStore's own locked connection (same package; no second SQLite handle on study.db).
    def _cards(self, vault_id: str, deck_id: Optional[str] = None) -> dict[str, dict[str, Any]]:
        sql = ("SELECT f.id, f.deck_id, f.front, f.back, f.hint, f.topic, f.sources, d.title AS deck FROM flashcards f "
               "JOIN flashcard_decks d ON d.id=f.deck_id WHERE d.vault_id=?")
        args: tuple = (vault_id,)
        if deck_id:
            sql += " AND d.id=?"
            args += (deck_id,)
        rows = self.store._all(sql + " ORDER BY d.created_at, f.idx", args)
        out = {}
        for r in rows:
            d = dict(r)
            d["sources"] = json.loads(d["sources"] or "[]")
            out[d["id"]] = d
        return out

    def replay(self, vault_id: str, cards: dict[str, dict[str, Any]]) -> tuple[dict[str, CardState], list[ReviewEvent]]:
        states = {cid: CardState(cid) for cid in cards}
        events: list[ReviewEvent] = []
        for r in self.store._all("SELECT card_id, rating, created_at FROM flashcard_reviews WHERE vault_id=? ORDER BY id", (vault_id,)):
            st = states.get(r["card_id"])
            if st is None:  # card belongs to a deck outside the requested filter (or was deleted)
                continue
            when = parse_ts(r["created_at"])
            events.append(ReviewEvent(st.card_id, when, r["rating"], st.kind))
            states[st.card_id] = apply_rating(st, r["rating"], when)
        return states, events

    def _all_events(self, vault_id: str) -> list[ReviewEvent]:
        return self.replay(vault_id, self._cards(vault_id))[1]

    @staticmethod
    def _card_out(card: dict[str, Any], st: CardState, now: datetime) -> dict[str, Any]:
        overdue = max(0.0, (now - st.due).total_seconds() / 86400) if st.due else 0.0
        return {"card_id": card["id"], "deck_id": card["deck_id"], "deck": card["deck"], "front": card["front"], "back": card["back"],
                "hint": card["hint"], "topic": card["topic"], "sources": card["sources"], "state": st.kind, "reviews": st.reviews,
                "lapses": st.lapses, "ease": round(st.ease, 2), "interval_days": round(st.interval, 2),
                "due": st.due.isoformat() if st.due else None, "overdue_days": round(overdue, 2)}

    # ------------------------------------------------------------------ queue
    def queue(self, vault_id: str, tz_offset: int = 0, limit: int = 20, new_limit: int = DEFAULT_NEW_PER_DAY,
              deck_id: Optional[str] = None) -> dict[str, Any]:
        now = self.clock()
        cards = self._cards(vault_id, deck_id)
        states, _ = self.replay(vault_id, cards)
        start, end = day_bounds(now, tz_offset)
        learning = sorted((s for s in states.values() if s.kind == "learning" and s.due <= now), key=lambda s: s.due)
        reviews = sorted((s for s in states.values() if s.kind in ("young", "mature") and s.due <= now), key=lambda s: s.due)
        new_cards = [s for s in states.values() if s.kind == "new"]
        introduced = sum(1 for s in states.values() if s.first_review and start <= s.first_review < end)
        new_allowed = max(0, new_limit - introduced)
        new_today = new_cards[:new_allowed]
        ordered = (learning + reviews + new_today)[:limit]
        return {
            "counts": {"learning": len(learning), "review": len(reviews), "new": len(new_today), "new_waiting": len(new_cards),
                       "new_introduced_today": introduced, "total_due": len(learning) + len(reviews) + len(new_today)},
            "cards": [{**self._card_out(cards[s.card_id], s, now), "preview": preview(s, now)} for s in ordered],
            "generated_at": now.isoformat(),
        }

    # --------------------------------------------------------------- grading
    def after_review(self, vault_id: str, card_id: str) -> dict[str, Any]:
        cards = self._cards(vault_id)
        states, _ = self.replay(vault_id, cards)
        st = states[card_id]
        return {"card_id": card_id, "state": st.kind, "due": st.due.isoformat() if st.due else None,
                "interval_days": round(st.interval, 2), "interval_label": format_interval((st.due - st.last_review).total_seconds() / 86400),
                "ease": round(st.ease, 2), "lapses": st.lapses, "leech": st.lapses >= LEECH_LAPSES}

    # --------------------------------------------------------------- summary
    def retention(self, events: list[ReviewEvent], now: datetime, days: int = RETENTION_WINDOW_DAYS) -> dict[str, Any]:
        """True retention: of reviews of cards you had already learned, the share you did not fail."""
        cutoff = now - timedelta(days=days)
        rel = [e for e in events if e.when >= cutoff and e.before in ("young", "mature")]
        passed = sum(1 for e in rel if e.rating != "again")
        return {"window_days": days, "reviews": len(rel), "rate": round(passed / len(rel), 3) if rel else None}

    def summary(self, vault_id: str, tz_offset: int = 0, forecast_days: int = 14, new_limit: int = DEFAULT_NEW_PER_DAY) -> dict[str, Any]:
        now = self.clock()
        cards = self._cards(vault_id)
        states, events = self.replay(vault_id, cards)
        start, end = day_bounds(now, tz_offset)
        kinds = {"new": 0, "learning": 0, "young": 0, "mature": 0}
        for s in states.values():
            kinds[s.kind] += 1
        scheduled = [s for s in states.values() if s.kind != "new"]
        due_now = [s for s in scheduled if s.due <= now]
        due_today = [s for s in scheduled if s.due < end]
        forecast = [{"date": (local_date(now, tz_offset) + timedelta(days=i)).isoformat(), "due": 0} for i in range(forecast_days)]
        for s in scheduled:
            idx = max(0, (local_date(s.due, tz_offset) - local_date(now, tz_offset)).days)
            if idx < forecast_days:
                forecast[idx]["due"] += 1
        introduced = sum(1 for s in states.values() if s.first_review and start <= s.first_review < end)
        reviewed_today = sum(1 for e in events if start <= e.when < end)
        return {"cards": len(cards), "kinds": kinds, "due_now": len(due_now), "due_today": len(due_today),
                "overdue": sum(1 for s in due_now if (now - s.due) >= timedelta(days=1)),
                "new_available_today": min(kinds["new"], max(0, new_limit - introduced)), "reviewed_today": reviewed_today,
                "retention": self.retention(events, now), "forecast": forecast,
                "leeches": sum(1 for s in states.values() if s.lapses >= LEECH_LAPSES)}

    def leeches(self, vault_id: str, limit: int = 20) -> list[dict[str, Any]]:
        now = self.clock()
        cards = self._cards(vault_id)
        states, _ = self.replay(vault_id, cards)
        bad = sorted((s for s in states.values() if s.lapses >= LEECH_LAPSES), key=lambda s: -s.lapses)
        return [self._card_out(cards[s.card_id], s, now) for s in bad[:limit]]
