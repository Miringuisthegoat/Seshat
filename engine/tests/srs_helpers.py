"""Shared helpers for spaced-repetition / analytics tests (direct DB inserts so timestamps are exact)."""
from datetime import datetime, timedelta, timezone

from app.storage.study_store import StudyStore

T0 = datetime(2026, 12, 7, 9, 0, tzinfo=timezone.utc)


def make_deck(store: StudyStore, vault_id: str, fronts, title="Deck", topic="Paging"):
    cards = [{"front": f, "back": f"back of {f}", "topic": topic if isinstance(topic, str) else topic[i]} for i, f in enumerate(fronts)]
    return store.create_deck(vault_id, title, {}, "gemini", "m", cards)


def review(store: StudyStore, vault_id: str, card_id: str, rating: str, when: datetime):
    store._conn.execute("INSERT INTO flashcard_reviews(card_id,vault_id,rating,created_at) VALUES (?,?,?,?)",
                        (card_id, vault_id, rating, when.isoformat(timespec="microseconds")))


def attempt(store: StudyStore, vault_id: str, sid: str, qid: str, score: float, when: datetime, verdict="correct"):
    store._conn.execute("INSERT INTO quiz_attempts(session_id,question_id,vault_id,answer,verdict,score,feedback,revealed,created_at) "
                        "VALUES (?,?,?,?,?,?,?,?,?)", (sid, qid, vault_id, "a", verdict, score, "", 0, when.isoformat(timespec="microseconds")))


def day(n: float) -> timedelta:
    return timedelta(days=n)
