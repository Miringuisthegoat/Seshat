"""Spaced-repetition and analytics endpoints (Phase 5a). All require the engine token.

``tz_offset_minutes`` is the client's UTC offset (UTC+3 = 180) so "today" means the user's today.
"""
from __future__ import annotations

import asyncio
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.api.index import VaultBody, _mgr
from app.api.study import err
from app.security.auth import require_token
from app.study.analytics import AnalyticsService
from app.study.service import StudyError
from app.study.srs import DEFAULT_NEW_PER_DAY, SrsService

srs_router = APIRouter(prefix="/srs", dependencies=[Depends(require_token)])
analytics_router = APIRouter(prefix="/analytics", dependencies=[Depends(require_token)])

TZ = Query(default=0, ge=-840, le=840, description="Client UTC offset in minutes")


def _srs(request: Request) -> SrsService:
    st = request.app.state
    if getattr(st, "srs", None) is None:
        st.srs = SrsService(st.study_store)
    return st.srs


def _analytics(request: Request) -> AnalyticsService:
    st = request.app.state
    if getattr(st, "analytics", None) is None:
        st.analytics = AnalyticsService(st.study_store, _srs(request))
    return st.analytics


class SrsReviewBody(VaultBody):
    card_id: str = Field(min_length=1, max_length=64)
    rating: Literal["again", "hard", "good", "easy"]


@srs_router.get("/queue")
async def queue(request: Request, vault_path: str = Query(min_length=1, max_length=1024), tz_offset_minutes: int = TZ,
                limit: int = Query(default=20, ge=1, le=100), new_limit: int = Query(default=DEFAULT_NEW_PER_DAY, ge=0, le=100),
                deck_id: Optional[str] = Query(default=None, max_length=64)) -> dict[str, Any]:
    """Cards to study now: relearning first, then overdue reviews (most overdue first), then new cards up to the daily cap."""
    mgr = _mgr(request, vault_path)
    return await asyncio.to_thread(_srs(request).queue, mgr.vault_id, tz_offset_minutes, limit, new_limit, deck_id)


@srs_router.post("/review")
async def review(body: SrsReviewBody, request: Request) -> dict[str, Any]:
    """Record a rating (same record as /flashcards/review) and return the card's new schedule."""
    mgr = _mgr(request, body.vault_path)
    try:
        await asyncio.to_thread(request.app.state.study.review, mgr, body.card_id, body.rating)
    except StudyError as e:
        raise err(e)
    return await asyncio.to_thread(_srs(request).after_review, mgr.vault_id, body.card_id)


@srs_router.get("/summary")
async def summary(request: Request, vault_path: str = Query(min_length=1, max_length=1024), tz_offset_minutes: int = TZ,
                  forecast_days: int = Query(default=14, ge=1, le=60), new_limit: int = Query(default=DEFAULT_NEW_PER_DAY, ge=0, le=100)) -> dict[str, Any]:
    mgr = _mgr(request, vault_path)
    return await asyncio.to_thread(_srs(request).summary, mgr.vault_id, tz_offset_minutes, forecast_days, new_limit)


@srs_router.get("/leeches")
async def leeches(request: Request, vault_path: str = Query(min_length=1, max_length=1024)) -> dict[str, Any]:
    """Cards you keep failing. Rewrite or split them rather than drilling them."""
    mgr = _mgr(request, vault_path)
    return {"cards": await asyncio.to_thread(_srs(request).leeches, mgr.vault_id)}


@analytics_router.get("/overview")
async def overview(request: Request, vault_path: str = Query(min_length=1, max_length=1024), tz_offset_minutes: int = TZ,
                   days: int = Query(default=30, ge=7, le=180)) -> dict[str, Any]:
    mgr = _mgr(request, vault_path)
    return await asyncio.to_thread(_analytics(request).overview, mgr.vault_id, tz_offset_minutes, days)
