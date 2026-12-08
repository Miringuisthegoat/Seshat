"""Study-planner data in its own SQLite file (planner.db): topics, exam dates and scheduled sessions.

Local only, per vault. It holds the user's own plan (titles, dates, minutes) and note PATHS, never note text.
"""
from __future__ import annotations

import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Optional

SCHEMA = """
CREATE TABLE IF NOT EXISTS plan_topics(
  id TEXT PRIMARY KEY, vault_id TEXT NOT NULL, title TEXT NOT NULL, course TEXT NOT NULL DEFAULT '', note_path TEXT NOT NULL DEFAULT '',
  priority INTEGER NOT NULL DEFAULT 2 CHECK(priority BETWEEN 1 AND 3), difficulty INTEGER NOT NULL DEFAULT 3 CHECK(difficulty BETWEEN 1 AND 5),
  est_minutes INTEGER NOT NULL DEFAULT 45 CHECK(est_minutes BETWEEN 5 AND 1200), flagged INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo','in_progress','done')), created_at TEXT NOT NULL, completed_at TEXT,
  UNIQUE(vault_id, course, title COLLATE NOCASE));
CREATE INDEX IF NOT EXISTS pt_vault ON plan_topics(vault_id, status);
CREATE TABLE IF NOT EXISTS plan_exams(
  id TEXT PRIMARY KEY, vault_id TEXT NOT NULL, title TEXT NOT NULL, course TEXT NOT NULL DEFAULT '', exam_date TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS pe_vault ON plan_exams(vault_id, exam_date);
CREATE TABLE IF NOT EXISTS plan_sessions(
  id TEXT PRIMARY KEY, vault_id TEXT NOT NULL, topic_id TEXT REFERENCES plan_topics(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'study' CHECK(kind IN ('study','review')),
  day TEXT NOT NULL, minutes INTEGER NOT NULL CHECK(minutes BETWEEN 5 AND 600), status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','done','skipped')),
  actual_minutes INTEGER, generated INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, completed_at TEXT);
CREATE INDEX IF NOT EXISTS ps_day ON plan_sessions(vault_id, day);
CREATE INDEX IF NOT EXISTS ps_topic ON plan_sessions(topic_id);
"""
TOPIC_FIELDS = {"title", "course", "note_path", "priority", "difficulty", "est_minutes", "flagged"}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def new_id() -> str:
    return uuid.uuid4().hex[:16]


class PlannerStore:
    def __init__(self, directory: Path) -> None:
        directory.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(directory / "planner.db", check_same_thread=False, isolation_level=None)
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

    # ----------------------------------------------------------------- topics
    @staticmethod
    def _topic(r: sqlite3.Row) -> dict[str, Any]:
        d = dict(r)
        d["flagged"] = bool(d["flagged"])
        return d

    def add_topic(self, vault_id: str, title: str, course: str = "", note_path: str = "", priority: int = 2, difficulty: int = 3,
                  est_minutes: int = 45, flagged: bool = False) -> Optional[dict[str, Any]]:
        """None if a topic with this title already exists in this course."""
        tid = new_id()
        try:
            with self._tx() as c:
                c.execute("INSERT INTO plan_topics(id,vault_id,title,course,note_path,priority,difficulty,est_minutes,flagged,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                          (tid, vault_id, title.strip(), course.strip(), note_path, priority, difficulty, est_minutes, 1 if flagged else 0, _now()))
        except sqlite3.IntegrityError:
            return None
        return self.get_topic(tid, vault_id)

    def get_topic(self, topic_id: str, vault_id: str) -> Optional[dict[str, Any]]:
        r = self._one("SELECT * FROM plan_topics WHERE id=? AND vault_id=?", (topic_id, vault_id))
        return self._topic(r) if r else None

    def list_topics(self, vault_id: str, status: Optional[str] = None, course: Optional[str] = None) -> list[dict[str, Any]]:
        sql, args = "SELECT * FROM plan_topics WHERE vault_id=?", [vault_id]
        if status:
            sql += " AND status=?"
            args.append(status)
        if course is not None:
            sql += " AND course=? COLLATE NOCASE"
            args.append(course)
        return [self._topic(r) for r in self._all(sql + " ORDER BY course COLLATE NOCASE, created_at, rowid", tuple(args))]

    def update_topic(self, topic_id: str, vault_id: str, **fields: Any) -> Optional[dict[str, Any] | str]:
        """The updated topic; None if missing; 'duplicate' if the new title/course clashes."""
        bad = set(fields) - TOPIC_FIELDS
        if bad:
            raise ValueError(f"cannot update: {sorted(bad)}")
        if self.get_topic(topic_id, vault_id) is None:
            return None
        if fields:
            if "flagged" in fields:
                fields["flagged"] = 1 if fields["flagged"] else 0
            sets = ", ".join(f"{k}=?" for k in fields)
            try:
                with self._tx() as c:
                    c.execute(f"UPDATE plan_topics SET {sets} WHERE id=? AND vault_id=?", (*fields.values(), topic_id, vault_id))
            except sqlite3.IntegrityError:
                return "duplicate"
        return self.get_topic(topic_id, vault_id)

    def set_topic_status(self, topic_id: str, vault_id: str, status: str) -> Optional[dict[str, Any]]:
        if self.get_topic(topic_id, vault_id) is None:
            return None
        with self._tx() as c:
            c.execute("UPDATE plan_topics SET status=?, completed_at=? WHERE id=? AND vault_id=?",
                      (status, _now() if status == "done" else None, topic_id, vault_id))
        return self.get_topic(topic_id, vault_id)

    def delete_topic(self, topic_id: str, vault_id: str) -> bool:
        with self._tx() as c:
            return c.execute("DELETE FROM plan_topics WHERE id=? AND vault_id=?", (topic_id, vault_id)).rowcount == 1

    # ------------------------------------------------------------------ exams
    def add_exam(self, vault_id: str, title: str, course: str, exam_date: str) -> dict[str, Any]:
        eid = new_id()
        with self._tx() as c:
            c.execute("INSERT INTO plan_exams(id,vault_id,title,course,exam_date,created_at) VALUES (?,?,?,?,?,?)",
                      (eid, vault_id, title.strip(), course.strip(), exam_date, _now()))
        return dict(self._one("SELECT * FROM plan_exams WHERE id=?", (eid,)))

    def list_exams(self, vault_id: str) -> list[dict[str, Any]]:
        return [dict(r) for r in self._all("SELECT * FROM plan_exams WHERE vault_id=? ORDER BY exam_date, rowid", (vault_id,))]

    def delete_exam(self, exam_id: str, vault_id: str) -> bool:
        with self._tx() as c:
            return c.execute("DELETE FROM plan_exams WHERE id=? AND vault_id=?", (exam_id, vault_id)).rowcount == 1

    # --------------------------------------------------------------- sessions
    _SESSION_SQL = ("SELECT s.*, t.title AS topic_title, t.course AS course, t.note_path AS note_path FROM plan_sessions s "
                    "LEFT JOIN plan_topics t ON t.id=s.topic_id ")

    def add_session(self, vault_id: str, topic_id: Optional[str], kind: str, day: str, minutes: int, generated: bool = False) -> dict[str, Any]:
        sid = new_id()
        with self._tx() as c:
            c.execute("INSERT INTO plan_sessions(id,vault_id,topic_id,kind,day,minutes,generated,created_at) VALUES (?,?,?,?,?,?,?,?)",
                      (sid, vault_id, topic_id, kind, day, minutes, 1 if generated else 0, _now()))
        return self.get_session(sid, vault_id)  # type: ignore[return-value]

    def get_session(self, session_id: str, vault_id: str) -> Optional[dict[str, Any]]:
        r = self._one(self._SESSION_SQL + "WHERE s.id=? AND s.vault_id=?", (session_id, vault_id))
        return dict(r) if r else None

    def list_sessions(self, vault_id: str, start: str, end: str) -> list[dict[str, Any]]:
        """Sessions with start <= day <= end (ISO dates compare correctly as strings)."""
        return [dict(r) for r in self._all(self._SESSION_SQL + "WHERE s.vault_id=? AND s.day>=? AND s.day<=? ORDER BY s.day, s.kind DESC, s.created_at, s.rowid",
                                           (vault_id, start, end))]

    def update_session(self, session_id: str, vault_id: str, status: str, actual_minutes: Optional[int]) -> Optional[dict[str, Any]]:
        if self.get_session(session_id, vault_id) is None:
            return None
        with self._tx() as c:
            c.execute("UPDATE plan_sessions SET status=?, actual_minutes=?, completed_at=? WHERE id=? AND vault_id=?",
                      (status, actual_minutes if status == "done" else None, _now() if status != "planned" else None, session_id, vault_id))
        return self.get_session(session_id, vault_id)

    def move_session(self, session_id: str, vault_id: str, day: str) -> Optional[dict[str, Any]]:
        if self.get_session(session_id, vault_id) is None:
            return None
        with self._tx() as c:
            c.execute("UPDATE plan_sessions SET day=?, generated=0 WHERE id=? AND vault_id=?", (day, session_id, vault_id))
        return self.get_session(session_id, vault_id)

    def delete_session(self, session_id: str, vault_id: str) -> bool:
        with self._tx() as c:
            return c.execute("DELETE FROM plan_sessions WHERE id=? AND vault_id=?", (session_id, vault_id)).rowcount == 1

    def clear_generated(self, vault_id: str, start: str, end: str) -> int:
        """Remove auto-generated sessions still 'planned' in the range. Done/skipped/hand-made sessions are never touched."""
        with self._tx() as c:
            return c.execute("DELETE FROM plan_sessions WHERE vault_id=? AND generated=1 AND status='planned' AND day>=? AND day<=?",
                             (vault_id, start, end)).rowcount

    def done_minutes_by_topic(self, vault_id: str) -> dict[str, int]:
        return {r["topic_id"]: r["m"] for r in self._all(
            "SELECT topic_id, SUM(COALESCE(actual_minutes, minutes)) m FROM plan_sessions WHERE vault_id=? AND status='done' AND kind='study' AND topic_id IS NOT NULL "
            "GROUP BY topic_id", (vault_id,))}

    def planned_minutes_by_topic(self, vault_id: str, from_day: str) -> dict[str, int]:
        return {r["topic_id"]: r["m"] for r in self._all(
            "SELECT topic_id, SUM(minutes) m FROM plan_sessions WHERE vault_id=? AND status='planned' AND kind='study' AND topic_id IS NOT NULL AND day>=? "
            "GROUP BY topic_id", (vault_id, from_day))}

    def clear(self, vault_id: str) -> dict[str, int]:
        with self._tx() as c:
            return {"topics": c.execute("DELETE FROM plan_topics WHERE vault_id=?", (vault_id,)).rowcount,
                    "exams": c.execute("DELETE FROM plan_exams WHERE vault_id=?", (vault_id,)).rowcount,
                    "sessions": c.execute("DELETE FROM plan_sessions WHERE vault_id=?", (vault_id,)).rowcount}
