"""Per-vault SQLite index: files, chunks, links and an FTS5 keyword index."""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Optional

from app.indexing.chunker import Chunk
from app.indexing.markdown import ParsedNote
from app.indexing.scanner import FileInfo

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS files(
  path TEXT PRIMARY KEY, size INTEGER, mtime_ns INTEGER, content_hash TEXT,
  title TEXT, frontmatter TEXT, chunk_count INTEGER DEFAULT 0,
  status TEXT NOT NULL, error TEXT, indexed_at TEXT);
CREATE TABLE IF NOT EXISTS chunks(
  rid INTEGER PRIMARY KEY AUTOINCREMENT, chunk_id TEXT UNIQUE NOT NULL, path TEXT NOT NULL,
  chunk_index INTEGER, heading TEXT, heading_path TEXT, content TEXT, tags TEXT,
  content_hash TEXT, modified_at TEXT, token_estimate INTEGER, embedded INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS chunks_path ON chunks(path);
CREATE TABLE IF NOT EXISTS links(src TEXT NOT NULL, target TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS links_src ON links(src);
CREATE TABLE IF NOT EXISTS vec_deletes(chunk_id TEXT PRIMARY KEY);
CREATE TRIGGER IF NOT EXISTS chunks_vd AFTER DELETE ON chunks WHEN old.embedded = 1 BEGIN
  INSERT OR IGNORE INTO vec_deletes(chunk_id) VALUES (old.chunk_id);
END;
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  heading, content, path, content='chunks', content_rowid='rid', tokenize='porter unicode61');
CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, heading, content, path) VALUES (new.rid, new.heading, new.content, new.path);
END;
CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, heading, content, path) VALUES('delete', old.rid, old.heading, old.content, old.path);
END;
CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, heading, content, path) VALUES('delete', old.rid, old.heading, old.content, old.path);
  INSERT INTO chunks_fts(rowid, heading, content, path) VALUES (new.rid, new.heading, new.content, new.path);
END;
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _iso(mtime_ns: int) -> str:
    return datetime.fromtimestamp(mtime_ns / 1e9, tz=timezone.utc).isoformat(timespec="seconds")


class IndexDB:
    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._conn.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
            self._conn.executescript(SCHEMA)

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                yield self._conn
            except BaseException:
                self._conn.execute("ROLLBACK")
                raise
            else:
                self._conn.execute("COMMIT")

    # ---- meta ---------------------------------------------------------
    def get_meta(self, key: str) -> Optional[str]:
        with self._lock:
            r = self._conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
        return r["value"] if r else None

    def set_meta(self, key: str, value: str) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value)
            )

    # ---- reads --------------------------------------------------------
    def get_files(self) -> dict[str, dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM files").fetchall()
        return {r["path"]: dict(r) for r in rows}

    def list_files(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT path,title,chunk_count,status,error,indexed_at FROM files ORDER BY path"
            ).fetchall()
        return [dict(r) for r in rows]

    def counts(self) -> dict[str, int]:
        with self._lock:
            f = self._conn.execute("SELECT COUNT(*) n FROM files WHERE status='indexed'").fetchone()["n"]
            c = self._conn.execute("SELECT COUNT(*) n FROM chunks").fetchone()["n"]
            e = self._conn.execute("SELECT COUNT(*) n FROM chunks WHERE embedded=1").fetchone()["n"]
        return {"files": f, "chunks": c, "embedded": e}

    def chunks_for(self, path: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute("SELECT * FROM chunks WHERE path=? ORDER BY chunk_index", (path,)).fetchall()
        return [dict(r) for r in rows]

    def links_for(self, path: str) -> list[str]:
        with self._lock:
            rows = self._conn.execute("SELECT target FROM links WHERE src=?", (path,)).fetchall()
        return [r["target"] for r in rows]

    def keyword_search(self, query: str, k: int = 8, where: Optional[tuple[str, list]] = None) -> list[dict[str, Any]]:
        """FTS5 OR-query. `where` is a parameterised fragment on alias `c` built by app.rag.filters."""
        tokens = re.findall(r"\w+", query, flags=re.UNICODE)[:12]  # \w only: safe to quote
        if not tokens:
            return []
        match = " OR ".join(f'"{t}"' for t in tokens)
        sql = (
            "SELECT c.chunk_id, c.path, c.heading, c.heading_path, c.chunk_index, "
            "snippet(chunks_fts, 1, '', '', '…', 24) AS snippet, bm25(chunks_fts, 3.0, 1.0, 0.5) AS score "
            "FROM chunks_fts JOIN chunks c ON c.rid = chunks_fts.rowid "
            "WHERE chunks_fts MATCH ?" + (f" AND {where[0]}" if where and where[0] else "") + " ORDER BY score LIMIT ?"
        )
        params = [match, *(where[1] if where and where[0] else []), k]
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
        return [{**dict(r), "score": round(-r["score"], 4)} for r in rows]

    # ---- embeddings ---------------------------------------------------
    def count_pending(self) -> int:
        with self._lock:
            return self._conn.execute("SELECT COUNT(*) n FROM chunks WHERE embedded=0").fetchone()["n"]

    def pending_embeddings(self, limit: int) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT c.chunk_id, c.heading_path, c.content, COALESCE(f.title, '') AS title FROM chunks c "
                "LEFT JOIN files f ON f.path = c.path WHERE c.embedded = 0 ORDER BY c.rid LIMIT ?", (limit,)
            ).fetchall()
        return [dict(r) for r in rows]

    def mark_embedded(self, chunk_ids: list[str]) -> set[str]:
        """Returns the ids that still existed (others were deleted while being embedded)."""
        done: set[str] = set()
        with self.tx() as c:
            for cid in chunk_ids:
                if c.execute("UPDATE chunks SET embedded=1 WHERE chunk_id=?", (cid,)).rowcount:
                    done.add(cid)
        return done

    def pending_vec_deletes(self, limit: int = 500) -> list[str]:
        with self._lock:
            rows = self._conn.execute("SELECT chunk_id FROM vec_deletes LIMIT ?", (limit,)).fetchall()
        return [r["chunk_id"] for r in rows]

    def clear_vec_deletes(self, ids: Optional[list[str]] = None) -> None:
        with self.tx() as c:
            if ids is None:
                c.execute("DELETE FROM vec_deletes")
            else:
                c.executemany("DELETE FROM vec_deletes WHERE chunk_id=?", [(i,) for i in ids])

    def reset_embedded_flags(self) -> None:
        with self.tx() as c:
            c.execute("UPDATE chunks SET embedded=0")
            c.execute("DELETE FROM vec_deletes")

    def allowed_chunk_ids(self, where: tuple[str, list]) -> set[str]:
        if not where[0]:
            with self._lock:
                return {r["chunk_id"] for r in self._conn.execute("SELECT chunk_id FROM chunks c").fetchall()}
        with self._lock:
            rows = self._conn.execute(f"SELECT c.chunk_id FROM chunks c WHERE {where[0]}", where[1]).fetchall()
        return {r["chunk_id"] for r in rows}

    def chunks_by_ids(self, ids: list[str]) -> dict[str, dict[str, Any]]:
        if not ids:
            return {}
        marks = ",".join("?" * len(ids))
        with self._lock:
            rows = self._conn.execute(
                f"SELECT chunk_id, path, heading, heading_path, chunk_index, content, tags, modified_at FROM chunks WHERE chunk_id IN ({marks})", ids
            ).fetchall()
        return {r["chunk_id"]: dict(r) for r in rows}

    # ---- writes (each is one atomic transaction) -----------------------
    def replace_file(self, f: FileInfo, content_hash: str, parsed: ParsedNote, chunks: list[Chunk]) -> None:
        modified = _iso(f.mtime_ns)
        tags = json.dumps(parsed.tags)
        with self.tx() as c:
            c.execute("DELETE FROM chunks WHERE path=?", (f.path,))
            c.execute("DELETE FROM links WHERE src=?", (f.path,))
            for ch in chunks:
                c.execute(
                    "INSERT INTO chunks(chunk_id,path,chunk_index,heading,heading_path,content,tags,content_hash,"
                    "modified_at,token_estimate) VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (uuid.uuid4().hex, f.path, ch.chunk_index, ch.heading, ch.heading_path, ch.content, tags,
                     hashlib.sha256(ch.content.encode("utf-8")).hexdigest()[:32], modified, ch.token_estimate),
                )
            c.executemany("INSERT INTO links(src,target) VALUES (?,?)", [(f.path, t) for t in parsed.wikilinks])
            c.execute(
                "INSERT INTO files(path,size,mtime_ns,content_hash,title,frontmatter,chunk_count,status,error,indexed_at) "
                "VALUES (?,?,?,?,?,?,?,'indexed',NULL,?) ON CONFLICT(path) DO UPDATE SET size=excluded.size, "
                "mtime_ns=excluded.mtime_ns, content_hash=excluded.content_hash, title=excluded.title, "
                "frontmatter=excluded.frontmatter, chunk_count=excluded.chunk_count, status='indexed', error=NULL, "
                "indexed_at=excluded.indexed_at",
                (f.path, f.size, f.mtime_ns, content_hash, parsed.title, json.dumps(parsed.frontmatter, default=str),
                 len(chunks), _now()),
            )

    def mark_file(self, f: FileInfo, status: str, error: str) -> None:
        """Record a file that could not be indexed. Stale chunks are removed."""
        with self.tx() as c:
            c.execute("DELETE FROM chunks WHERE path=?", (f.path,))
            c.execute("DELETE FROM links WHERE src=?", (f.path,))
            c.execute(
                "INSERT INTO files(path,size,mtime_ns,content_hash,chunk_count,status,error,indexed_at) "
                "VALUES (?,?,?,NULL,0,?,?,?) ON CONFLICT(path) DO UPDATE SET size=excluded.size, mtime_ns=excluded.mtime_ns, "
                "content_hash=NULL, chunk_count=0, status=excluded.status, error=excluded.error, indexed_at=excluded.indexed_at",
                (f.path, f.size, f.mtime_ns, status, error, _now()),
            )

    def apply_housekeeping(self, renamed: list[tuple[str, FileInfo]], deleted: list[str], touched: list[FileInfo]) -> None:
        with self.tx() as c:
            for old, new in renamed:
                c.execute("UPDATE files SET path=?, size=?, mtime_ns=? WHERE path=?", (new.path, new.size, new.mtime_ns, old))
                c.execute("UPDATE chunks SET path=?, modified_at=? WHERE path=?", (new.path, _iso(new.mtime_ns), old))
                c.execute("UPDATE links SET src=? WHERE src=?", (new.path, old))
            for p in deleted:
                c.execute("DELETE FROM chunks WHERE path=?", (p,))
                c.execute("DELETE FROM links WHERE src=?", (p,))
                c.execute("DELETE FROM files WHERE path=?", (p,))
            for t in touched:
                c.execute("UPDATE files SET size=?, mtime_ns=? WHERE path=?", (t.size, t.mtime_ns, t.path))

    def clear_all(self) -> None:
        with self.tx() as c:
            c.execute("DELETE FROM chunks")
            c.execute("DELETE FROM links")
            c.execute("DELETE FROM files")
