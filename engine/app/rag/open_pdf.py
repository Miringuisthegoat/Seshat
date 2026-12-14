"""Passages from the PDF the user has open.

A PDF is never sent whole and the client never sends its text: passages come from the local index,
so excluded files stay excluded. Selection: pages named in the question, else the best matches inside
the file, topped up with an even spread across the document.
"""
from __future__ import annotations

import re
from typing import Any

from app.indexing.pdf import page_heading
from app.rag.filters import Filters

_PAGES = re.compile(r"\b(?:pages?|pg\.?|p\.)\s*(\d{1,4})(?:\s*(?:-|–|to)\s*(\d{1,4}))?", re.IGNORECASE)
_OVERVIEW = re.compile(r"\b(summar\w*|overview|outline|main (?:points|ideas|topics)|what(?:'s| is) this)\b", re.IGNORECASE)
_PARTIAL = "Only some passages of the open PDF were used, not the whole document. Name a page or topic to focus."


def _hit(row: dict[str, Any]) -> dict[str, Any]:
    return {"chunk_id": row["chunk_id"], "path": row["path"], "heading": row["heading"] or "",
            "content": row["content"], "score": 0.0}


def _spread(rows: list[dict[str, Any]], n: int) -> list[dict[str, Any]]:
    if n <= 0 or not rows:
        return []
    if len(rows) <= n:
        return rows
    return [rows[i * len(rows) // n] for i in range(n)]


def open_pdf_hits(mgr: Any, retriever: Any, path: str, question: str, limit: int) -> tuple[list[Any], list[str]]:
    """Returns (hits for ContextBuilder, warnings)."""
    path = path.replace("\\", "/")
    row = mgr.db.get_files().get(path)
    if not row or row.get("status") != "indexed":
        why = (row or {}).get("error") or "not indexed yet; run Sync index"
        return [], [f"The open PDF was not used: {why}."]
    chunks = mgr.db.chunks_for(path)

    wanted: list[str] = []
    for m in _PAGES.finditer(question):
        first = int(m.group(1))
        last = int(m.group(2) or first)
        wanted += [page_heading(p) for p in range(first, min(last, first + limit - 1) + 1)]
    if wanted:
        named = [_hit(c) for c in chunks if c["heading"] in wanted]
        if named:
            return named[:limit], []
        missing = [f"No text was found on the requested page(s) of the open PDF."]
    else:
        missing = []

    hits: list[Any] = []
    if not _OVERVIEW.search(question):
        hits = list(retriever.retrieve(mgr, question, filters=Filters.make([path]), top_k=limit).chunks)
    seen = {h["chunk_id"] if isinstance(h, dict) else h.chunk_id for h in hits}
    hits += [_hit(c) for c in _spread([c for c in chunks if c["chunk_id"] not in seen], limit - len(hits))]
    return hits, missing + ([_PARTIAL] if len(chunks) > len(hits) else [])
