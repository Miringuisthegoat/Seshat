"""Cross-note connection endpoints (Phase 5d). Local only: no model is called and nothing is written. Requires the engine token."""
from __future__ import annotations

import asyncio
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app.api.chat import NoteCtx
from app.api.index import VaultBody, _mgr
from app.api.planner import _planner
from app.rag.citations import safe_vault_file
from app.rag.filters import Filters
from app.security.auth import require_token
from app.study import connections as cx
from app.study.notes import _query_for

router = APIRouter(prefix="/connections", dependencies=[Depends(require_token)])


class ScopeBody(VaultBody):
    folders: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    courses: list[str] = Field(default_factory=list)


class NoteScopeBody(ScopeBody):
    note_path: str = Field(min_length=1, max_length=1024)  # vault-relative


class RelatedBody(NoteScopeBody):
    limit: int = Field(default=8, ge=1, le=20)
    note: Optional[NoteCtx] = None  # the open note's text, used only to build the semantic query


class MentionsBody(NoteScopeBody):
    direction: Literal["both", "outgoing", "incoming"] = "both"
    limit: int = Field(default=20, ge=1, le=50)
    note: Optional[NoteCtx] = None  # the open note's current text (fresher than the index)


class GapsBody(ScopeBody):
    min_notes: int = Field(default=2, ge=2, le=10)
    limit: int = Field(default=15, ge=1, le=50)


def _err(e: cx.ConnectionsError) -> HTTPException:
    return HTTPException(e.status, {"code": e.code, "message": e.message})


def _filters(body: ScopeBody) -> Filters:
    try:
        return Filters.make(body.folders, body.tags, body.courses)
    except ValueError as e:
        raise HTTPException(422, {"code": "invalid_filter", "message": str(e)})


def _path(mgr: Any, raw: str) -> str:
    p = raw.replace("\\", "/")
    if safe_vault_file(mgr.root, p) is None or not p.lower().endswith(".md"):
        raise HTTPException(422, {"code": "invalid_note_path", "message": "note_path must be a vault-relative Markdown path inside the vault."})
    return p


async def _graph(request: Request, body: ScopeBody) -> tuple[Any, cx.VaultGraph]:
    mgr = _mgr(request, body.vault_path)
    return mgr, await asyncio.to_thread(cx.build_graph, mgr, _filters(body))


@router.post("/overview")
async def overview(body: ScopeBody, request: Request) -> dict[str, Any]:
    """How connected the vault is: link counts, hub notes, notes with no links at all."""
    _, g = await _graph(request, body)
    return cx.overview(g)


@router.post("/related")
async def related(body: RelatedBody, request: Request) -> dict[str, Any]:
    """Notes related to one note but not linked from it yet, each with the reasons."""
    mgr, g = await _graph(request, body)
    path = _path(mgr, body.note_path)
    retriever = request.app.state.retriever
    notes: list[str] = []

    def semantic(p: str) -> dict[str, float]:
        from app.rag.retriever import RetrievalUnavailable

        note = {"path": p, "content": body.note.content if body.note and body.note.path.replace("\\", "/") == p else "\n".join(t for _, t in g.notes[p].sections)}
        try:
            res = retriever.retrieve(mgr, _query_for(note), mode="semantic", top_k=40)
        except RetrievalUnavailable as e:
            notes.append(str(e))
            return {}
        best: dict[str, float] = {}
        for c in res.chunks:
            s = c.semantic_score or 0.0
            if c.path != p and s > best.get(c.path, 0.0):
                best[c.path] = s
        return best

    try:
        out = await asyncio.to_thread(cx.related, g, path, limit=body.limit, semantic=semantic)
    except cx.ConnectionsError as e:
        raise _err(e)
    out["notes"] = list(dict.fromkeys(notes))
    return out


@router.post("/mentions")
async def mentions(body: MentionsBody, request: Request) -> dict[str, Any]:
    """Unlinked mentions. outgoing: names of other notes this note's text uses without linking. incoming: notes that name this one without linking."""
    mgr, g = await _graph(request, body)
    path = _path(mgr, body.note_path)
    content = body.note.content if body.note and body.note.path.replace("\\", "/") == path else None
    try:
        return await asyncio.to_thread(cx.mentions, g, path, content=content, direction=body.direction, limit=body.limit)
    except cx.ConnectionsError as e:
        raise _err(e)


@router.post("/gaps")
async def gaps(body: GapsBody, request: Request) -> dict[str, Any]:
    """Apparent gaps: broken links, stub notes, terms that several notes use but no note covers, study-plan topics with no note."""
    mgr, g = await _graph(request, body)
    try:
        planner = _planner(request)
        topics = [cx.TopicRef(t["id"], t["title"], t.get("course", ""), t.get("note_path", "")) for t in request.app.state.planner_store.list_topics(mgr.vault_id)
                  if t.get("status") != "done"]
    except Exception:  # noqa: BLE001 - the planner is optional here; gaps still work without it
        topics = []

    def kw(title: str) -> list[str]:
        try:
            return list(dict.fromkeys(r["path"] for r in mgr.db.keyword_search(title, 3)))
        except Exception:  # noqa: BLE001
            return []

    return await asyncio.to_thread(cx.gaps, g, topics=topics, keyword_search=kw, min_notes=body.min_notes, limit=body.limit)
