"""Study data in its own SQLite file (study.db): quiz sessions, attempts, flashcard decks and reviews.

Stays local, separate from the vault indexes and from chat history. It holds model-written questions
and cards (derived from notes) plus the user's own answers; it never holds raw note text.
Correct answers are stored here and only handed to the client after an attempt or an explicit reveal.
"""
from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Optional

SCHEMA = """
CREATE TABLE IF NOT EXISTS quiz_sessions(
  id TEXT PRIMARY KEY, vault_id TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT '{}',
  params TEXT NOT NULL DEFAULT '{}', provider TEXT, model TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS qs_vault ON quiz_sessions(vault_id, created_at DESC);
CREATE TABLE IF NOT EXISTS quiz_questions(
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES quiz_sessions(id) ON DELETE CASCADE, idx INTEGER NOT NULL,
  type TEXT NOT NULL, prompt TEXT NOT NULL, options TEXT NOT NULL DEFAULT '[]', correct TEXT NOT NULL,
  explanation TEXT NOT NULL DEFAULT '', key_points TEXT NOT NULL DEFAULT '[]', topic TEXT NOT NULL DEFAULT '',
  difficulty TEXT NOT NULL DEFAULT 'medium', sources TEXT NOT NULL DEFAULT '[]', grounded INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS qq_session ON quiz_questions(session_id, idx);
CREATE TABLE IF NOT EXISTS quiz_attempts(
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES quiz_sessions(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL, vault_id TEXT NOT NULL, answer TEXT NOT NULL DEFAULT '', verdict TEXT NOT NULL,
  score REAL NOT NULL, feedback TEXT NOT NULL DEFAULT '', revealed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  UNIQUE(session_id, question_id));
CREATE TABLE IF NOT EXISTS flashcard_decks(
  id TEXT PRIMARY KEY, vault_id TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL DEFAULT '{}',
  provider TEXT, model TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS fd_vault ON flashcard_decks(vault_id, created_at DESC);
CREATE TABLE IF NOT EXISTS flashcards(
  id TEXT PRIMARY KEY, deck_id TEXT NOT NULL REFERENCES flashcard_decks(id) ON DELETE CASCADE, idx INTEGER NOT NULL,
  front TEXT NOT NULL, back TEXT NOT NULL, hint TEXT NOT NULL DEFAULT '', topic TEXT NOT NULL DEFAULT '',
  sources TEXT NOT NULL DEFAULT '[]', grounded INTEGER NOT NULL DEFAULT 1);
CREATE INDEX IF NOT EXISTS fc_deck ON flashcards(deck_id, idx);
CREATE TABLE IF NOT EXISTS flashcard_reviews(
  id INTEGER PRIMARY KEY AUTOINCREMENT, card_id TEXT NOT NULL REFERENCES flashcards(id) ON DELETE CASCADE,
  vault_id TEXT NOT NULL, rating TEXT NOT NULL CHECK(rating IN ('again','hard','good','easy')), created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS fr_card ON flashcard_reviews(card_id, id);
"""
RATINGS = ("again", "hard", "good", "easy")
WEAK_BELOW = 0.6  # topic accuracy under this (with >= 2 attempts) counts as weak


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def new_id() -> str:
    return uuid.uuid4().hex[:16]


def _j(x: Any) -> str:
    return json.dumps(x, ensure_ascii=False)


class StudyStore:
    def __init__(self, directory: Path) -> None:
        directory.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(directory / "study.db", check_same_thread=False, isolation_level=None)
        self._conn.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA foreign_keys=ON")
            self._conn.executescript(SCHEMA)

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    @contextmanager
    def _tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                yield self._conn
            except BaseException:
                self._conn.execute("ROLLBACK")
                raise
            else:
                self._conn.execute("COMMIT")

    def _all(self, sql: str, args: tuple = ()) -> list[sqlite3.Row]:
        with self._lock:
            return self._conn.execute(sql, args).fetchall()

    def _one(self, sql: str, args: tuple = ()) -> Optional[sqlite3.Row]:
        with self._lock:
            return self._conn.execute(sql, args).fetchone()

    # ------------------------------------------------------------------ quizzes
    def create_session(self, vault_id: str, title: str, source: dict, params: dict, provider: Optional[str],
                       model: Optional[str], questions: list[dict[str, Any]]) -> tuple[str, list[str]]:
        sid, ids = new_id(), []
        with self._tx() as c:
            c.execute("INSERT INTO quiz_sessions(id,vault_id,title,source,params,provider,model,created_at) VALUES (?,?,?,?,?,?,?,?)",
                      (sid, vault_id, title[:120], _j(source), _j(params), provider, model, _now()))
            for i, q in enumerate(questions):
                qid = new_id()
                ids.append(qid)
                c.execute(
                    "INSERT INTO quiz_questions(id,session_id,idx,type,prompt,options,correct,explanation,key_points,topic,difficulty,sources,grounded) "
                    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (qid, sid, i, q["type"], q["prompt"], _j(q.get("options", [])), _j(q["correct"]), q.get("explanation", ""),
                     _j(q.get("key_points", [])), q.get("topic", ""), q.get("difficulty", "medium"), _j(q.get("sources", [])),
                     1 if q.get("grounded", True) else 0))
        return sid, ids

    @staticmethod
    def _q(r: sqlite3.Row) -> dict[str, Any]:
        d = dict(r)
        for k in ("options", "correct", "key_points", "sources"):
            d[k] = json.loads(d[k] or "null")
        d["grounded"] = bool(d["grounded"])
        return d

    def get_session(self, session_id: str, vault_id: Optional[str] = None) -> Optional[dict[str, Any]]:
        r = self._one("SELECT * FROM quiz_sessions WHERE id=?", (session_id,))
        if r is None or (vault_id is not None and r["vault_id"] != vault_id):
            return None
        d = dict(r)
        d["source"], d["params"] = json.loads(d["source"] or "{}"), json.loads(d["params"] or "{}")
        return d

    def list_sessions(self, vault_id: str, limit: int = 30) -> list[dict[str, Any]]:
        rows = self._all(
            "SELECT s.id, s.title, s.created_at, s.provider, s.model, "
            "(SELECT COUNT(*) FROM quiz_questions q WHERE q.session_id=s.id) AS total, "
            "(SELECT COUNT(*) FROM quiz_attempts a WHERE a.session_id=s.id) AS answered, "
            "(SELECT COALESCE(SUM(a.score),0) FROM quiz_attempts a WHERE a.session_id=s.id) AS points "
            "FROM quiz_sessions s WHERE s.vault_id=? ORDER BY s.created_at DESC, s.rowid DESC LIMIT ?", (vault_id, limit))
        return [dict(r) for r in rows]

    def questions(self, session_id: str) -> list[dict[str, Any]]:
        return [self._q(r) for r in self._all("SELECT * FROM quiz_questions WHERE session_id=? ORDER BY idx", (session_id,))]

    def get_question(self, session_id: str, question_id: str) -> Optional[dict[str, Any]]:
        r = self._one("SELECT * FROM quiz_questions WHERE session_id=? AND id=?", (session_id, question_id))
        return self._q(r) if r else None

    def attempts(self, session_id: str) -> dict[str, dict[str, Any]]:
        rows = self._all("SELECT * FROM quiz_attempts WHERE session_id=?", (session_id,))
        return {r["question_id"]: {**dict(r), "revealed": bool(r["revealed"])} for r in rows}

    def record_attempt(self, session_id: str, question_id: str, vault_id: str, answer: str, verdict: str, score: float,
                       feedback: str, revealed: bool) -> bool:
        """False if this question already has an attempt (one attempt per question per session)."""
        try:
            with self._tx() as c:
                c.execute("INSERT INTO quiz_attempts(session_id,question_id,vault_id,answer,verdict,score,feedback,revealed,created_at) "
                          "VALUES (?,?,?,?,?,?,?,?,?)",
                          (session_id, question_id, vault_id, answer[:4000], verdict, max(0.0, min(1.0, score)), feedback[:2000],
                           1 if revealed else 0, _now()))
            return True
        except sqlite3.IntegrityError:
            return False

    def delete_session(self, session_id: str, vault_id: str) -> bool:
        if self.get_session(session_id, vault_id) is None:
            return False
        with self._tx() as c:
            c.execute("DELETE FROM quiz_sessions WHERE id=?", (session_id,))
        return True

    # ---------------------------------------------------------------- flashcards
    def create_deck(self, vault_id: str, title: str, source: dict, provider: Optional[str], model: Optional[str],
                    cards: list[dict[str, Any]]) -> tuple[str, list[str]]:
        did, ids = new_id(), []
        with self._tx() as c:
            c.execute("INSERT INTO flashcard_decks(id,vault_id,title,source,provider,model,created_at) VALUES (?,?,?,?,?,?,?)",
                      (did, vault_id, title[:120], _j(source), provider, model, _now()))
            for i, k in enumerate(cards):
                cid = new_id()
                ids.append(cid)
                c.execute("INSERT INTO flashcards(id,deck_id,idx,front,back,hint,topic,sources,grounded) VALUES (?,?,?,?,?,?,?,?,?)",
                          (cid, did, i, k["front"], k["back"], k.get("hint", ""), k.get("topic", ""), _j(k.get("sources", [])),
                           1 if k.get("grounded", True) else 0))
        return did, ids

    @staticmethod
    def _card(r: sqlite3.Row) -> dict[str, Any]:
        d = dict(r)
        d["sources"] = json.loads(d["sources"] or "[]")
        d["grounded"] = bool(d["grounded"])
        return d

    def get_deck(self, deck_id: str, vault_id: Optional[str] = None) -> Optional[dict[str, Any]]:
        r = self._one("SELECT * FROM flashcard_decks WHERE id=?", (deck_id,))
        if r is None or (vault_id is not None and r["vault_id"] != vault_id):
            return None
        d = dict(r)
        d["source"] = json.loads(d["source"] or "{}")
        return d

    def cards(self, deck_id: str) -> list[dict[str, Any]]:
        return [self._card(r) for r in self._all("SELECT * FROM flashcards WHERE deck_id=? ORDER BY idx", (deck_id,))]

    def list_decks(self, vault_id: str, limit: int = 50) -> list[dict[str, Any]]:
        rows = self._all(
            "SELECT d.id, d.title, d.created_at, d.provider, d.model, "
            "(SELECT COUNT(*) FROM flashcards f WHERE f.deck_id=d.id) AS cards, "
            "(SELECT COUNT(DISTINCT r.card_id) FROM flashcard_reviews r JOIN flashcards f ON f.id=r.card_id WHERE f.deck_id=d.id) AS reviewed "
            "FROM flashcard_decks d WHERE d.vault_id=? ORDER BY d.created_at DESC, d.rowid DESC LIMIT ?", (vault_id, limit))
        return [dict(r) for r in rows]

    def card_in_vault(self, card_id: str, vault_id: str) -> Optional[dict[str, Any]]:
        r = self._one("SELECT f.* FROM flashcards f JOIN flashcard_decks d ON d.id=f.deck_id WHERE f.id=? AND d.vault_id=?", (card_id, vault_id))
        return self._card(r) if r else None

    def record_review(self, card_id: str, vault_id: str, rating: str) -> None:
        with self._tx() as c:
            c.execute("INSERT INTO flashcard_reviews(card_id,vault_id,rating,created_at) VALUES (?,?,?,?)", (card_id, vault_id, rating, _now()))

    def delete_deck(self, deck_id: str, vault_id: str) -> bool:
        if self.get_deck(deck_id, vault_id) is None:
            return False
        with self._tx() as c:
            c.execute("DELETE FROM flashcard_decks WHERE id=?", (deck_id,))
        return True

    # ------------------------------------------------------------------ progress
    def progress(self, vault_id: str) -> dict[str, Any]:
        rows = self._all(
            "SELECT a.score, a.verdict, a.revealed, q.topic, q.sources, q.type, s.title, s.id AS sid "
            "FROM quiz_attempts a JOIN quiz_questions q ON q.id=a.question_id JOIN quiz_sessions s ON s.id=a.session_id "
            "WHERE a.vault_id=?", (vault_id,))
        verdicts = {"correct": 0, "partial": 0, "incorrect": 0}
        by_topic: dict[str, list[float]] = {}
        by_note: dict[str, list[float]] = {}
        revealed = 0
        for r in rows:
            verdicts[r["verdict"]] = verdicts.get(r["verdict"], 0) + 1
            revealed += int(r["revealed"])
            topic = (r["topic"] or "").strip()
            if topic:
                by_topic.setdefault(topic.lower(), []).append(r["score"])
            srcs = json.loads(r["sources"] or "[]")
            if srcs and srcs[0].get("path"):
                by_note.setdefault(srcs[0]["path"], []).append(r["score"])
        n = len(rows)

        def agg(d: dict[str, list[float]], key: str) -> list[dict[str, Any]]:
            return sorted(({key: k, "attempts": len(v), "accuracy": round(sum(v) / len(v), 3)} for k, v in d.items()),
                          key=lambda x: (x["accuracy"], -x["attempts"]))

        topics, notes = agg(by_topic, "topic"), agg(by_note, "path")
        ratings = {k: 0 for k in RATINGS}
        for r in self._all("SELECT rating, COUNT(*) n FROM flashcard_reviews WHERE vault_id=? GROUP BY rating", (vault_id,)):
            ratings[r["rating"]] = r["n"]
        hard: list[dict[str, Any]] = []
        for c in self._all(
                "SELECT f.id, f.front, d.title AS deck, "
                "(SELECT COUNT(*) FROM flashcard_reviews r WHERE r.card_id=f.id) AS reviews, "
                "(SELECT COUNT(*) FROM flashcard_reviews r WHERE r.card_id=f.id AND r.rating='again') AS agains, "
                "(SELECT r.rating FROM flashcard_reviews r WHERE r.card_id=f.id ORDER BY r.id DESC LIMIT 1) AS last "
                "FROM flashcards f JOIN flashcard_decks d ON d.id=f.deck_id WHERE d.vault_id=?", (vault_id,)):
            if c["reviews"] and (c["last"] == "again" or (c["reviews"] >= 2 and c["agains"] / c["reviews"] >= 0.5)):
                hard.append({"card_id": c["id"], "front": c["front"], "deck": c["deck"], "reviews": c["reviews"], "again": c["agains"]})
        return {
            "quiz": {
                "sessions": self._one("SELECT COUNT(*) n FROM quiz_sessions WHERE vault_id=?", (vault_id,))["n"],
                "questions_answered": n, **verdicts, "revealed": revealed,
                "accuracy": round(sum(r["score"] for r in rows) / n, 3) if n else None,
                "weak_topics": [t for t in topics if t["attempts"] >= 2 and t["accuracy"] < WEAK_BELOW][:10],
                "by_topic": topics[:30], "by_note": notes[:30],
                "recent_sessions": self.list_sessions(vault_id, 5),
            },
            "flashcards": {
                "decks": self._one("SELECT COUNT(*) n FROM flashcard_decks WHERE vault_id=?", (vault_id,))["n"],
                "cards": self._one("SELECT COUNT(*) n FROM flashcards f JOIN flashcard_decks d ON d.id=f.deck_id WHERE d.vault_id=?", (vault_id,))["n"],
                "reviews": sum(ratings.values()), "ratings": ratings, "difficult": hard[:10],
            },
        }

    def clear(self, vault_id: str) -> dict[str, int]:
        with self._tx() as c:
            q = c.execute("DELETE FROM quiz_sessions WHERE vault_id=?", (vault_id,)).rowcount
            d = c.execute("DELETE FROM flashcard_decks WHERE vault_id=?", (vault_id,)).rowcount
        return {"quiz_sessions": q, "flashcard_decks": d}
