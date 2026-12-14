"""Incremental indexing for one vault, run on a background thread."""
from __future__ import annotations

import hashlib
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Optional

from app.indexing.chunker import chunk_sections
from app.indexing.markdown import parse_markdown
from app.indexing.pdf import MAX_PDF_BYTES, PdfCancelled, PdfSkipped, is_pdf, parse_pdf
from app.indexing.scanner import FileInfo, discover, hash_file
from app.embeddings.service import EmbeddingService
from app.models.settings import AppSettings
from app.security.redact import redact
from app.storage.index_db import IndexDB
from app.storage.vector_store import VectorStore

MAX_FILE_BYTES = 5 * 1024 * 1024


def _is_generated(frontmatter: dict[str, Any]) -> bool:
    v = frontmatter.get("seshat_generated")
    return v is True or (isinstance(v, str) and v.strip().lower() == "true")
def _size_limit(path: str) -> int:
    return MAX_PDF_BYTES if is_pdf(path) else MAX_FILE_BYTES


ACTIVE_STATES = ("scanning", "indexing", "embedding", "paused", "cancelling")
RUNNING_STATES = ("scanning", "indexing", "embedding")


class Busy(Exception):
    pass


class IndexingDisabled(Exception):
    pass


@dataclass
class Plan:
    new: list[FileInfo] = field(default_factory=list)
    modified: list[FileInfo] = field(default_factory=list)
    deleted: list[str] = field(default_factory=list)
    renamed: list[tuple[str, FileInfo]] = field(default_factory=list)
    touched: list[FileInfo] = field(default_factory=list)
    unchanged: int = 0

    def summary(self, sample: int = 0) -> dict[str, Any]:
        out: dict[str, Any] = {
            "new": len(self.new), "modified": len(self.modified), "deleted": len(self.deleted),
            "renamed": len(self.renamed), "unchanged": self.unchanged,
        }
        if sample:
            out["samples"] = {
                "new": [f.path for f in self.new[:sample]],
                "modified": [f.path for f in self.modified[:sample]],
                "deleted": self.deleted[:sample],
                "renamed": [{"from": o, "to": n.path} for o, n in self.renamed[:sample]],
            }
        return out


class IndexManager:
    def __init__(
        self,
        root: Path,
        vault_id: str,
        db: IndexDB,
        get_settings: Callable[[], AppSettings],
        vectors: Optional[VectorStore] = None,
        embeddings: Optional[EmbeddingService] = None,
    ) -> None:
        self.root = root
        self.vault_id = vault_id
        self.db = db
        self.vectors = vectors
        self.embeddings = embeddings
        self._phase = "indexing"
        self._embed_note: Optional[str] = None
        self._settings = get_settings
        self._lock = threading.RLock()
        self._thread: Optional[threading.Thread] = None
        self._resume = threading.Event()
        self._resume.set()
        self._cancel = False
        self._state = "idle"
        self._result: Optional[str] = None
        self._error: Optional[str] = None
        self._errors: list[dict[str, str]] = []
        self._progress = {"total": 0, "done": 0, "current": ""}
        self._plan: Optional[dict[str, int]] = None
        self._started: Optional[str] = None
        self._finished: Optional[str] = None
        db.set_meta("vault_path", str(root))
        db.set_meta("vault_id", vault_id)
        if db.get_meta("sync_in_progress") == "1":  # process died mid-run; data is still consistent
            self._result = "interrupted"
            db.set_meta("sync_in_progress", "0")

    # ---- planning (read-only) -----------------------------------------
    def plan(self) -> Plan:
        s = self._settings()
        found = discover(self.root, s.included_folders, s.excluded_folders, s.excluded_files)
        known = self.db.get_files()
        found_paths = {f.path for f in found}
        plan = Plan()
        candidates: list[FileInfo] = []
        for f in found:
            row = known.get(f.path)
            if row is None:
                candidates.append(f)
            elif row["status"] in ("indexed", "skipped") and row["size"] == f.size and row["mtime_ns"] == f.mtime_ns:
                plan.unchanged += 1
            elif row["status"] == "indexed" and f.size <= _size_limit(f.path) and self._same_hash(f, row["content_hash"]):
                plan.touched.append(f)  # timestamp changed, content did not
                plan.unchanged += 1
            else:
                plan.modified.append(f)
        deleted = sorted(p for p in known if p not in found_paths)
        by_hash: dict[str, list[str]] = {}
        for p in deleted:
            if known[p]["status"] == "indexed" and known[p]["content_hash"]:
                by_hash.setdefault(known[p]["content_hash"], []).append(p)
        renamed_old: set[str] = set()
        for f in sorted(candidates, key=lambda x: x.path):
            if by_hash and f.size <= _size_limit(f.path):
                try:
                    h = hash_file(self.root / f.path)
                except OSError:
                    h = None
                cands = by_hash.get(h or "")
                if cands:
                    same_name = [c for c in cands if c.rsplit("/", 1)[-1].casefold() == f.path.rsplit("/", 1)[-1].casefold()]
                    old = (same_name or cands)[0]
                    cands.remove(old)
                    plan.renamed.append((old, f))
                    renamed_old.add(old)
                    continue
            plan.new.append(f)
        plan.deleted = [p for p in deleted if p not in renamed_old]
        return plan

    def _same_hash(self, f: FileInfo, expected: Optional[str]) -> bool:
        try:
            return bool(expected) and hash_file(self.root / f.path) == expected
        except OSError:
            return False

    # ---- control ------------------------------------------------------
    def start_sync(self, rebuild: bool = False) -> None:
        if not self._settings().indexing_enabled:
            raise IndexingDisabled()
        with self._lock:
            if self._state in ACTIVE_STATES:
                raise Busy()
            self._state = "scanning"
            self._cancel = False
            self._resume.set()
            self._result = None
            self._error = None
            self._errors = []
            self._plan = None
            self._embed_note = None
            self._phase = "indexing"
            self._progress = {"total": 0, "done": 0, "current": ""}
            self._started = time.strftime("%Y-%m-%dT%H:%M:%S")
            self._finished = None
            self._thread = threading.Thread(target=self._run, args=(rebuild,), name="seshat-index", daemon=True)
            self._thread.start()

    def pause(self) -> bool:
        with self._lock:
            if self._state not in RUNNING_STATES:
                return False
            self._resume.clear()
            return True

    def resume(self) -> bool:
        with self._lock:
            if self._state != "paused" and self._resume.is_set():
                return False
            self._resume.set()
            return True

    def cancel(self) -> bool:
        with self._lock:
            if self._state not in ACTIVE_STATES:
                return False
            self._cancel = True
            self._state = "cancelling"
            self._resume.set()
            return True

    def join(self, timeout: Optional[float] = None) -> None:
        t = self._thread
        if t:
            t.join(timeout)

    def is_active(self) -> bool:
        return self._state in ACTIVE_STATES

    # ---- worker -------------------------------------------------------
    def _set(self, state: str) -> None:
        with self._lock:
            if self._state != "cancelling":
                self._state = state

    def _checkpoint(self) -> bool:
        """Returns False if the run should stop. Blocks while paused."""
        if not self._resume.is_set():
            self._set("paused")
            self._resume.wait()
            if not self._cancel:
                self._set(self._phase)
        return not self._cancel

    def _run(self, rebuild: bool) -> None:
        result = "completed"
        try:
            self.db.set_meta("sync_in_progress", "1")
            if rebuild:
                self.db.clear_all()
                self.db.clear_vec_deletes()
                if self.vectors is not None:
                    self.vectors.reset()
            plan = self.plan()
            self._plan = plan.summary()
            todo = plan.new + plan.modified
            with self._lock:
                self._progress["total"] = len(plan.renamed) + len(plan.deleted) + len(todo)
            self.db.apply_housekeeping(plan.renamed, plan.deleted, plan.touched)
            with self._lock:
                self._progress["done"] = len(plan.renamed) + len(plan.deleted)
            self._phase = "indexing"
            self._set("indexing")
            for f in todo:
                if not self._checkpoint():
                    result = "cancelled"
                    break
                with self._lock:
                    self._progress["current"] = f.path
                self._index_one(f)
                if self._cancel:  # stopped inside a large PDF
                    result = "cancelled"
                    break
                with self._lock:
                    self._progress["done"] += 1
            if result == "completed":
                if not self._embed_phase():
                    result = "cancelled"
        except Exception as e:  # noqa: BLE001
            result = "error"
            self._error = redact(str(e))[:300]
        finally:
            try:
                self.db.set_meta("sync_in_progress", "0")
            except Exception:  # noqa: BLE001
                pass
            with self._lock:
                self._progress["current"] = ""
                self._result = result
                self._finished = time.strftime("%Y-%m-%dT%H:%M:%S")
                self._state = "idle"

    def _embed_phase(self) -> bool:
        """Embed chunks that have no vector yet. Returns False if cancelled."""
        s = self._settings()
        if not s.embeddings_enabled:
            self._embed_note = "disabled"
            return True
        if self.vectors is None or self.embeddings is None or not self.embeddings.is_ready():
            self._embed_note = "model_not_installed"
            return True
        try:
            while True:  # vectors of deleted/changed chunks
                stale = self.db.pending_vec_deletes()
                if not stale:
                    break
                self.vectors.delete(stale)
                self.db.clear_vec_deletes(stale)
            total = self.db.count_pending()
            with self._lock:
                self._progress = {"total": total, "done": 0, "current": ""}
            if total == 0:
                return True
            self._phase = "embedding"
            self._set("embedding")
            embedder = self.embeddings.get_embedder()
            while True:
                if not self._checkpoint():
                    return False
                rows = self.db.pending_embeddings(s.embedding_batch_size)
                if not rows:
                    return True
                ids = [r["chunk_id"] for r in rows]
                texts = [f"{r['title']} > {r['heading_path']}\n{r['content']}" if r["heading_path"] else f"{r['title']}\n{r['content']}" for r in rows]
                self.vectors.add(ids, embedder.embed_passages(texts))
                kept = self.db.mark_embedded(ids)
                gone = [i for i in ids if i not in kept]
                if gone:  # chunk vanished while embedding: don't keep an orphan vector
                    self.vectors.delete(gone)
                with self._lock:
                    self._progress["done"] += len(rows)
        finally:
            if self.embeddings is not None:
                self.embeddings.unload()  # free RAM on small machines

    def _index_one(self, f: FileInfo) -> None:
        s = self._settings()
        try:
            if f.size > _size_limit(f.path):
                self.db.mark_file(f, "skipped", f"File larger than {_size_limit(f.path) // (1024 * 1024)} MB")
                return
            if is_pdf(f.path):
                try:
                    parsed, data = parse_pdf(self.root / f.path, Path(f.path).stem, self._checkpoint)
                except PdfSkipped as e:
                    self.db.mark_file(f, "skipped", str(e))
                    return
                except PdfCancelled:
                    return  # left as it was; the next sync picks it up
                chunks = chunk_sections(parsed.sections, s.chunk_tokens, s.chunk_overlap)
                self.db.replace_file(f, hashlib.sha256(data).hexdigest(), parsed, chunks)
                return
            data = (self.root / f.path).read_bytes()
            parsed = parse_markdown(data.decode("utf-8", errors="replace"), Path(f.path).stem)
            if _is_generated(parsed.frontmatter):
                # Notes Seshat wrote (flashcard decks, quiz reviews) are model-written; indexing them would let
                # them come back as if they were lecture notes. Remove the property to index one on purpose.
                self.db.mark_file(f, "skipped", "Generated by Seshat (not indexed)")
                return
            chunks = chunk_sections(parsed.sections, s.chunk_tokens, s.chunk_overlap)
            self.db.replace_file(f, hashlib.sha256(data).hexdigest(), parsed, chunks)
        except Exception as e:  # noqa: BLE001
            msg = redact(str(e))[:200]
            with self._lock:
                if len(self._errors) < 20:
                    self._errors.append({"path": f.path, "error": msg})
            try:
                self.db.mark_file(f, "error", msg)
            except Exception:  # noqa: BLE001
                pass

    # ---- reporting ----------------------------------------------------
    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "vault_id": self.vault_id,
                "vault_path": str(self.root),
                "state": self._state,
                "last_result": self._result,
                "error": self._error,
                "errors": list(self._errors),
                "total": self._progress["total"],
                "done": self._progress["done"],
                "current": self._progress["current"],
                "plan": self._plan,
                "started_at": self._started,
                "finished_at": self._finished,
                "counts": self.db.counts(),
                "embedding": {"enabled": self._settings().embeddings_enabled, "skipped": self._embed_note, "pending": self.db.count_pending()},
            }
