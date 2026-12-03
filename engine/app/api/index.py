from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.indexing.manager import Busy, IndexingDisabled, IndexManager
from app.indexing.registry import VaultError
from app.security.auth import require_token

router = APIRouter(prefix="/index", dependencies=[Depends(require_token)])


class VaultBody(BaseModel):
    vault_path: str = Field(min_length=1, max_length=1024)


class KeywordBody(VaultBody):
    query: str = Field(min_length=1, max_length=500)
    k: int = Field(default=8, ge=1, le=50)


def _mgr(request: Request, vault_path: str) -> IndexManager:
    try:
        return request.app.state.indexes.get(vault_path)
    except VaultError as e:
        raise HTTPException(400, {"code": "invalid_vault", "message": str(e)})


def _start(mgr: IndexManager, rebuild: bool) -> dict[str, Any]:
    try:
        mgr.start_sync(rebuild)
    except Busy:
        raise HTTPException(409, {"code": "index_busy", "message": "Indexing is already running"})
    except IndexingDisabled:
        raise HTTPException(409, {"code": "indexing_disabled", "message": "Indexing is turned off in settings"})
    return mgr.status()


@router.post("/scan")
async def scan(body: VaultBody, request: Request) -> dict[str, Any]:
    """Dry run: report what a sync would do. Changes nothing."""
    mgr = _mgr(request, body.vault_path)
    return (await asyncio.to_thread(mgr.plan)).summary(sample=20)


@router.post("/sync", status_code=202)
async def sync(body: VaultBody, request: Request) -> dict[str, Any]:
    return _start(_mgr(request, body.vault_path), rebuild=False)


@router.post("/rebuild", status_code=202)
async def rebuild(body: VaultBody, request: Request) -> dict[str, Any]:
    """Deletes only Seshat's own index data, then re-reads the vault. Notes are never touched."""
    return _start(_mgr(request, body.vault_path), rebuild=True)


@router.get("/status")
async def status(request: Request, vault_path: str = Query(min_length=1, max_length=1024)) -> dict[str, Any]:
    return _mgr(request, vault_path).status()


def _control(request: Request, body: VaultBody, action: str) -> dict[str, Any]:
    mgr = _mgr(request, body.vault_path)
    if not getattr(mgr, action)():
        raise HTTPException(409, {"code": "index_not_running", "message": f"Cannot {action}: no matching indexing run"})
    return mgr.status()


@router.post("/pause")
async def pause(body: VaultBody, request: Request) -> dict[str, Any]:
    return _control(request, body, "pause")


@router.post("/resume")
async def resume(body: VaultBody, request: Request) -> dict[str, Any]:
    return _control(request, body, "resume")


@router.post("/cancel")
async def cancel(body: VaultBody, request: Request) -> dict[str, Any]:
    return _control(request, body, "cancel")


@router.get("/files")
async def files(request: Request, vault_path: str = Query(min_length=1, max_length=1024)) -> list[dict[str, Any]]:
    return await asyncio.to_thread(_mgr(request, vault_path).db.list_files)


@router.post("/semantic-search")
async def semantic_search(body: KeywordBody, request: Request) -> dict[str, Any]:
    """Diagnostic vector search. Hybrid retrieval arrives in Phase 3."""
    mgr = _mgr(request, body.vault_path)
    svc = request.app.state.embeddings
    if not svc.is_installed() or mgr.vectors is None:
        raise HTTPException(409, {"code": "embeddings_not_ready", "message": "Embedding model is not installed"})

    def work() -> list[dict[str, Any]]:
        qv = svc.get_embedder().embed_query(body.query)
        hits = mgr.vectors.search(qv, body.k)
        rows = mgr.db.chunks_by_ids([h["chunk_id"] for h in hits])
        out = []
        for h in hits:
            r = rows.get(h["chunk_id"])  # vectors of deleted chunks are dropped here
            if r:
                out.append({"chunk_id": h["chunk_id"], "path": r["path"], "heading": r["heading"], "heading_path": r["heading_path"],
                            "snippet": r["content"][:200], "score": h["score"]})
        return out

    return {"results": await asyncio.to_thread(work)}


@router.post("/keyword-search")
async def keyword_search(body: KeywordBody, request: Request) -> dict[str, Any]:
    """Diagnostic keyword (FTS5) search. Hybrid retrieval arrives in Phase 3."""
    mgr = _mgr(request, body.vault_path)
    return {"results": await asyncio.to_thread(mgr.db.keyword_search, body.query, body.k)}
