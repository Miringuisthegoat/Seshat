from __future__ import annotations

import asyncio
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app.api.index import VaultBody, _mgr
from app.rag.filters import Filters
from app.rag.retriever import RetrievalUnavailable, RetrievedChunk
from app.security.auth import require_token

router = APIRouter(prefix="/retrieval", dependencies=[Depends(require_token)])


class SearchBody(VaultBody):
    query: str = Field(min_length=1, max_length=2000)
    top_k: Optional[int] = Field(default=None, ge=1, le=30)
    threshold: Optional[float] = Field(default=None, ge=0.0, le=1.0)  # minimum cosine similarity for semantic hits
    mode: Literal["hybrid", "semantic", "keyword"] = "hybrid"
    folders: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    courses: list[str] = Field(default_factory=list)


def present(c: RetrievedChunk) -> dict[str, Any]:
    return {"chunk_id": c.chunk_id, "path": c.path, "heading": c.heading, "heading_path": c.heading_path,
            "chunk_index": c.chunk_index, "preview": c.content[:400], "tags": c.tags, "modified_at": c.modified_at,
            "score": c.score, "channels": c.channels, "semantic_score": c.semantic_score,
            "semantic_rank": c.semantic_rank, "keyword_rank": c.keyword_rank}


@router.post("/search")
async def search(body: SearchBody, request: Request) -> dict[str, Any]:
    """Retrieval only: no language model is called and nothing leaves the computer."""
    mgr = _mgr(request, body.vault_path)
    try:
        filters = Filters.make(body.folders, body.tags, body.courses)
    except ValueError as e:
        raise HTTPException(422, {"code": "invalid_filter", "message": str(e)})
    try:
        res = await asyncio.to_thread(request.app.state.retriever.retrieve, mgr, body.query, filters=filters,
                                      top_k=body.top_k, threshold=body.threshold, mode=body.mode)
    except RetrievalUnavailable as e:
        raise HTTPException(409, {"code": "semantic_unavailable", "message": str(e)})
    return {"mode": res.mode, "notes": res.notes, "candidates": res.candidates, "results": [present(c) for c in res.chunks]}
