"""Chat history in its own SQLite file (conversations.db), separate from every vault index.

Stores only what the user typed and what the assistant answered, plus source references (paths and
headings). Retrieved note text, selected text and current-note text are never stored here.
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
CREATE TABLE IF NOT EXISTS conversations(
  id TEXT PRIMARY KEY, vault_id TEXT NOT NULL, title TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS conv_vault ON conversations(vault_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('user','assistant')), content TEXT NOT NULL, created_at TEXT NOT NULL,
  provider TEXT, model TEXT, mode TEXT, sources TEXT NOT NULL DEFAULT '[]', warnings TEXT NOT NULL DEFAULT '[]');
CREATE INDEX IF NOT EXISTS msg_conv ON messages(conversation_id, id);
"""
TITLE_MAX = 60


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def make_title(text: str) -> str:
    t = " ".join(text.split())
    return (t[: TITLE_MAX - 1].rstrip() + "…") if len(t) > TITLE_MAX else (t or "New conversation")


def _like(s: str) -> str:
    return s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


class ConversationStore:
    def __init__(self, directory: Path) -> None:
        directory.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(directory / "conversations.db", check_same_thread=False, isolation_level=None)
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

    # ---- reads --------------------------------------------------------
    def get(self, conv_id: str, vault_id: Optional[str] = None) -> Optional[dict[str, Any]]:
        with self._lock:
            r = self._conn.execute("SELECT * FROM conversations WHERE id=?", (conv_id,)).fetchone()
        if r is None or (vault_id is not None and r["vault_id"] != vault_id):
            return None
        d = dict(r)
        d["scope"] = json.loads(d["scope"] or "{}")
        return d

    def list(self, vault_id: str, q: str = "", limit: int = 50, offset: int = 0) -> list[dict[str, Any]]:
        sql = ("SELECT c.id, c.title, c.created_at, c.updated_at, "
               "(SELECT COUNT(*) FROM messages m WHERE m.conversation_id=c.id) AS message_count "
               "FROM conversations c WHERE c.vault_id=?")
        args: list[Any] = [vault_id]
        q = q.strip()
        if q:
            like = f"%{_like(q)}%"
            sql += (" AND (c.title LIKE ? ESCAPE '\\' OR EXISTS(SELECT 1 FROM messages m WHERE m.conversation_id=c.id "
                    "AND m.content LIKE ? ESCAPE '\\'))")
            args += [like, like]
        sql += " ORDER BY c.updated_at DESC, c.rowid DESC LIMIT ? OFFSET ?"
        args += [limit, offset]
        with self._lock:
            return [dict(r) for r in self._conn.execute(sql, args).fetchall()]

    def messages(self, conv_id: str, last: Optional[int] = None) -> list[dict[str, Any]]:
        with self._lock:
            if last is None:
                rows = self._conn.execute("SELECT * FROM messages WHERE conversation_id=? ORDER BY id", (conv_id,)).fetchall()
            else:
                rows = list(reversed(self._conn.execute(
                    "SELECT * FROM messages WHERE conversation_id=? ORDER BY id DESC LIMIT ?", (conv_id, last)).fetchall()))
        out = []
        for r in rows:
            d = dict(r)
            d["sources"] = json.loads(d["sources"] or "[]")
            d["warnings"] = json.loads(d["warnings"] or "[]")
            out.append(d)
        return out

    # ---- writes -------------------------------------------------------
    def create(self, vault_id: str, title: str, scope: Optional[dict[str, Any]] = None) -> str:
        cid = uuid.uuid4().hex
        now = _now()
        with self._tx() as c:
            c.execute("INSERT INTO conversations(id,vault_id,title,scope,created_at,updated_at) VALUES (?,?,?,?,?,?)",
                      (cid, vault_id, make_title(title), json.dumps(scope or {}), now, now))
        return cid

    def append_exchange(self, conv_id: str, user_text: str, assistant_text: str, *, provider: Optional[str],
                        model: Optional[str], mode: str, sources: list[dict[str, Any]], warnings: list[str]) -> int:
        """Store a user message and its answer together, so history never holds an unanswered question."""
        now = _now()
        with self._tx() as c:
            c.execute("INSERT INTO messages(conversation_id,role,content,created_at) VALUES (?,?,?,?)",
                      (conv_id, "user", user_text, now))
            cur = c.execute(
                "INSERT INTO messages(conversation_id,role,content,created_at,provider,model,mode,sources,warnings) "
                "VALUES (?,?,?,?,?,?,?,?,?)",
                (conv_id, "assistant", assistant_text, now, provider, model, mode, json.dumps(sources), json.dumps(warnings)))
            c.execute("UPDATE conversations SET updated_at=? WHERE id=?", (now, conv_id))
            return int(cur.lastrowid or 0)

    def rename(self, conv_id: str, title: str, vault_id: Optional[str] = None) -> bool:
        if self.get(conv_id, vault_id) is None:
            return False
        with self._tx() as c:
            c.execute("UPDATE conversations SET title=? WHERE id=?", (make_title(title), conv_id))
        return True

    def delete(self, conv_id: str, vault_id: Optional[str] = None) -> bool:
        if self.get(conv_id, vault_id) is None:
            return False
        with self._tx() as c:
            c.execute("DELETE FROM conversations WHERE id=?", (conv_id,))
        return True

    def clear(self, vault_id: str) -> int:
        with self._tx() as c:
            return c.execute("DELETE FROM conversations WHERE vault_id=?", (vault_id,)).rowcount
