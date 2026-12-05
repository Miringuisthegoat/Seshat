"""Hybrid retrieval: local semantic search + FTS5 keyword search, fused with RRF."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Literal, Optional

from app.embeddings.service import EmbeddingService
from app.models.settings import AppSettings
from app.rag.filters import Filters, build_where
from app.rag.fusion import rrf
from app.security.redact import redact

Mode = Literal["hybrid", "semantic", "keyword"]

# Dropped from the keyword query only: with an OR query they would match almost every chunk.
STOPWORDS = frozenset(
    "a an and are as at be been but by can could did do does for from had has have how i if in into is it its me my "
    "of on or our please should so than that the their them then there these they this to was we were what when "
    "where which who whom why will with would you your about explain tell show give describe define".split())


class RetrievalUnavailable(Exception):
    """The requested retrieval channel cannot run (e.g. semantic search without an installed model)."""


@dataclass
class RetrievedChunk:
    chunk_id: str
    path: str
    heading: str
    heading_path: str
    chunk_index: int
    content: str
    tags: list[str]
    modified_at: str
    score: float                         # fused RRF score (ranking only; not a probability)
    channels: list[str]
    semantic_score: Optional[float] = None   # cosine similarity
    semantic_rank: Optional[int] = None
    keyword_rank: Optional[int] = None


@dataclass
class RetrievalResult:
    chunks: list[RetrievedChunk]
    mode: str                            # hybrid | semantic_only | keyword_only
    notes: list[str] = field(default_factory=list)
    candidates: dict[str, int] = field(default_factory=dict)


def keyword_query(query: str, fallback_all: bool = False) -> str:
    toks = [t.lower() for t in re.findall(r"\w+", query, flags=re.UNICODE)]
    keep = [t for t in toks if t not in STOPWORDS and (len(t) > 1 or t.isdigit())]
    if not keep and fallback_all:
        keep = toks
    return " ".join(dict.fromkeys(keep))  # de-duplicated, order kept


class HybridRetriever:
    def __init__(self, get_settings: Callable[[], AppSettings], embeddings: Optional[EmbeddingService]) -> None:
        self._settings = get_settings
        self._emb = embeddings

    def semantic_status(self, mgr: Any) -> tuple[bool, Optional[str]]:
        s = self._settings()
        if self._emb is None or mgr.vectors is None or not self._emb.is_installed():
            return False, "Semantic search is off: the embedding model is not installed."
        if not s.embeddings_enabled:
            return False, "Semantic search is off: embeddings are turned off in settings."
        if mgr.vectors.count() == 0:
            return False, "Semantic search is off: no notes have been embedded yet."
        return True, None

    def retrieve(self, mgr: Any, query: str, *, filters: Filters = Filters(), top_k: Optional[int] = None,
                 threshold: Optional[float] = None, mode: Mode = "hybrid") -> RetrievalResult:
        s = self._settings()
        top_k = top_k or s.retrieval_top_k
        thr = s.retrieval_threshold if threshold is None else threshold
        pool = max(s.retrieval_candidates, top_k)
        where = build_where(filters)
        has_filter = not filters.is_empty
        notes: list[str] = []
        cand: dict[str, int] = {}
        rankings: dict[str, list[str]] = {}
        sem_scores: dict[str, float] = {}

        use_sem = mode in ("hybrid", "semantic")
        use_kw = mode in ("hybrid", "keyword")

        if use_sem:
            ok, why = self.semantic_status(mgr)
            if not ok:
                if mode == "semantic":
                    raise RetrievalUnavailable(why)
                notes.append(why or "")
                use_sem = False
        if use_sem:
            try:
                qv = self._emb.get_embedder().embed_query(query)  # type: ignore[union-attr]
                n = pool if not has_filter else min(mgr.vectors.count(), max(pool * 10, 500))
                hits = mgr.vectors.search(qv, n)
                live = mgr.db.chunks_by_ids([h["chunk_id"] for h in hits])
                hits = [h for h in hits if h["chunk_id"] in live]          # drop vectors of deleted chunks
                if has_filter:
                    allowed = mgr.db.allowed_chunk_ids(where)
                    hits = [h for h in hits if h["chunk_id"] in allowed]
                cand["semantic_before_threshold"] = len(hits)
                hits = [h for h in hits if h["score"] >= thr][:pool]
                rankings["semantic"] = [h["chunk_id"] for h in hits]
                sem_scores = {h["chunk_id"]: h["score"] for h in hits}
                counts = mgr.db.counts()
                if counts["embedded"] < counts["chunks"]:
                    notes.append(f"Semantic index covers {counts['embedded']} of {counts['chunks']} chunks; "
                                 "the rest are matched by keywords only.")
            except Exception as e:  # noqa: BLE001
                if mode == "semantic":
                    raise RetrievalUnavailable(f"Semantic search failed: {redact(str(e))[:200]}")
                notes.append(f"Semantic search failed, using keywords only: {redact(str(e))[:200]}")
                use_sem = False
                rankings.pop("semantic", None)
        if use_kw:
            q = keyword_query(query, fallback_all=not use_sem)
            kw = mgr.db.keyword_search(q, pool, where if has_filter else None) if q else []
            rankings["keyword"] = [r["chunk_id"] for r in kw]
        cand.update({k: len(v) for k, v in rankings.items()})

        fused = rrf(rankings)[:top_k]
        rows = mgr.db.chunks_by_ids([cid for cid, _, _ in fused])
        out: list[RetrievedChunk] = []
        for cid, score, ranks in fused:
            r = rows.get(cid)
            if not r:
                continue
            out.append(RetrievedChunk(
                chunk_id=cid, path=r["path"], heading=r["heading"] or "", heading_path=r["heading_path"] or "",
                chunk_index=r["chunk_index"], content=r["content"], tags=json.loads(r.get("tags") or "[]"),
                modified_at=r.get("modified_at") or "", score=round(score, 5), channels=sorted(ranks),
                semantic_score=sem_scores.get(cid), semantic_rank=ranks.get("semantic"), keyword_rank=ranks.get("keyword")))
        eff = "hybrid" if "semantic" in rankings and "keyword" in rankings else \
            "semantic_only" if "semantic" in rankings else "keyword_only"
        return RetrievalResult(chunks=out, mode=eff, notes=notes, candidates=cand)
