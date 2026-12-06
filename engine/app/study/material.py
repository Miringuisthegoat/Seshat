"""Collects the note material a study tool may send to a provider, with the same safety rules as chat.

Sources, in order of precedence of what the user supplied: the current note, selected text, a topic search
over the vault, or a random spread of chunks from a folder/tag/course scope. Everything is sanitised, budgeted
and flagged for instruction-like text. Only this material (never the whole vault) goes to the model.
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field
from typing import Any, Optional

from app.indexing.chunker import estimate_tokens
from app.rag.citations import safe_vault_file
from app.rag.context import ContextBuilder, truncate_to_tokens
from app.rag.filters import Filters, build_where
from app.rag.sanitize import clean_user_text, detect_injection, neutralize

PASSAGE_BUDGET = 5000
NOTE_BUDGET = 6000
SELECTION_BUDGET = 3000
MIN_CHUNK_CHARS = 150


class InvalidStudyNotePath(Exception):
    pass


@dataclass
class StudySource:
    note: Optional[dict[str, str]] = None  # {"path", "content"}
    selected_text: Optional[str] = None
    selected_note_path: Optional[str] = None
    topic: str = ""
    folders: list[str] = field(default_factory=list)
    tags: list[str] = field(default_factory=list)
    courses: list[str] = field(default_factory=list)

    def describe(self) -> dict[str, Any]:
        """Stored with the session: what it was built from (paths and filters, never note text)."""
        kind = "note" if self.note else "selection" if (self.selected_text or "").strip() else "topic" if self.topic.strip() else "scope"
        return {"kind": kind, "note": (self.note or {}).get("path"), "topic": self.topic.strip(),
                "folders": self.folders, "tags": self.tags, "courses": self.courses}


@dataclass
class Material:
    text: str
    refs: dict[str, dict[str, str]]  # id -> {"path", "heading"}
    flagged: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    sent: list[dict[str, Any]] = field(default_factory=list)
    tokens: int = 0
    notes: list[str] = field(default_factory=list)  # retrieval notes (e.g. semantic search off)

    @property
    def empty(self) -> bool:
        return not self.refs


def _attr(v: str) -> str:
    return neutralize(v).replace('"', "'").replace("\n", " ").replace("<", "\u2039").replace(">", "\u203a")[:200]


def sample_chunks(mgr: Any, filters: Filters, n: int, rng: random.Random) -> list[dict[str, Any]]:
    """A spread of chunks over the scoped notes (round robin across notes), preferring substantial chunks."""
    ids = sorted(mgr.db.allowed_chunk_ids(build_where(filters)))
    rows: dict[str, dict[str, Any]] = {}
    for i in range(0, len(ids), 500):
        rows.update(mgr.db.chunks_by_ids(ids[i:i + 500]))
    by_path: dict[str, list[dict[str, Any]]] = {}
    for r in rows.values():
        by_path.setdefault(r["path"], []).append(r)
    for path, lst in by_path.items():
        big = [c for c in lst if len(c["content"]) >= MIN_CHUNK_CHARS]
        by_path[path] = big or lst
        rng.shuffle(by_path[path])
    paths = sorted(by_path)
    rng.shuffle(paths)
    out: list[dict[str, Any]] = []
    while len(out) < n and any(by_path.values()):
        for p in paths:
            if by_path[p] and len(out) < n:
                c = by_path[p].pop()
                out.append({"chunk_id": c["chunk_id"], "path": c["path"], "heading": c["heading"] or "", "content": c["content"], "score": 0.0})
    return out


def gather(mgr: Any, retriever: Any, src: StudySource, *, top_k: int = 10, app_name: str = "Seshat",
           rng: Optional[random.Random] = None) -> Material:
    rng = rng or random.Random()
    for p in (src.note or {}).get("path", ""), src.selected_note_path or "":
        if p and safe_vault_file(mgr.root, p) is None:
            raise InvalidStudyNotePath(p)
    filters = Filters.make(src.folders, src.tags, src.courses)  # ValueError on bad input

    blocks: list[str] = []
    refs: dict[str, dict[str, str]] = {}
    flagged: list[str] = []
    warnings: list[str] = []
    sent: list[dict[str, Any]] = []
    notes: list[str] = []

    if src.note and (src.note.get("content") or "").strip():
        body, cut = truncate_to_tokens(neutralize(src.note["content"]), NOTE_BUDGET)
        if cut:
            warnings.append("The note was long; only the first part was used.")
        path = src.note["path"].replace("\\", "/")
        if detect_injection(body):
            flagged.append("N1")
        refs["N1"] = {"path": path, "heading": ""}
        blocks.append(f'<current_note id="N1" note="{_attr(path)}">\n{body}\n</current_note>')
        sent.append({"id": "N1", "path": path, "heading": "", "kind": "note"})
    if (src.selected_text or "").strip():
        sel, cut = truncate_to_tokens(neutralize(clean_user_text(src.selected_text or "", 20000)), SELECTION_BUDGET)
        if cut:
            warnings.append("The selected text was truncated.")
        path = (src.selected_note_path or "").replace("\\", "/")
        if detect_injection(sel):
            flagged.append("T1")
        refs["T1"] = {"path": path, "heading": ""}
        blocks.append(f'<selected_text id="T1" note="{_attr(path)}">\n{sel}\n</selected_text>')
        sent.append({"id": "T1", "path": path, "heading": "", "kind": "selection"})

    hits: list[Any] = []
    if src.topic.strip():
        res = retriever.retrieve(mgr, src.topic.strip(), filters=filters, top_k=top_k)
        hits, notes = list(res.chunks), [n for n in res.notes if n]
    elif not refs and not filters.is_empty:
        hits = sample_chunks(mgr, filters, top_k, rng)
    if hits:
        builder = ContextBuilder(token_budget=PASSAGE_BUDGET, max_passages=top_k, max_per_note=4, app_name=app_name)
        passages, _ = builder.select_passages(hits)
        for p in passages:
            attrs = f'id="{p.sid}" note="{_attr(p.path)}"' + (f' heading="{_attr(p.heading)}"' if p.heading else "")
            blocks.append(f"<source {attrs}>\n{p.content}\n</source>")
            refs[p.sid] = {"path": p.path, "heading": p.heading}
            sent.append({"id": p.sid, "path": p.path, "heading": p.heading, "kind": "passage", "flagged": bool(p.flags)})
            if p.flags:
                flagged.append(p.sid)
    if flagged:
        warnings.append("Instruction-like text found in " + ", ".join(flagged) + "; treated as data only.")
    text = "\n\n".join(blocks)
    return Material(text=text, refs=refs, flagged=flagged, warnings=warnings, sent=sent, tokens=estimate_tokens(text), notes=notes)
