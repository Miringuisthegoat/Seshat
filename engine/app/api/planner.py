"""Study-planner endpoints (Phase 5b). All require the engine token. Everything is local."""
from __future__ import annotations

import asyncio
from datetime import date
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field, field_validator

from app.api.index import VaultBody, _mgr
from app.api.srs import TZ, _analytics, _srs
from app.security.auth import require_token
from app.storage.planner_store import PlannerStore
from app.study.planner import WEEKDAYS, PlannerService, monday_of
from app.study.srs import local_date

router = APIRouter(prefix="/planner", dependencies=[Depends(require_token)])
VP = Query(min_length=1, max_length=1024)


def _planner(request: Request) -> PlannerService:
    st = request.app.state
    if getattr(st, "planner", None) is None:
        store = getattr(st, "planner_store", None) or PlannerStore(st.data_dir)
        st.planner_store = store
        st.planner = PlannerService(store, _srs(request), _analytics(request))
    return st.planner


def _vid(request: Request, vault_path: str) -> str:
    return _mgr(request, vault_path).vault_id


def _iso(v: str) -> str:
    try:
        return date.fromisoformat(v).isoformat()
    except ValueError:
        raise ValueError("must be a YYYY-MM-DD date")


def ApiError(status: int, code: str, message: str) -> HTTPException:  # same error shape as the other routers
    return HTTPException(status, {"code": code, "message": message})


def _not_found(what: str) -> HTTPException:
    return ApiError(404, f"{what}_not_found", f"No such {what} in this vault.")


class TopicIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    course: str = Field(default="", max_length=120)
    note_path: str = Field(default="", max_length=1024)
    priority: int = Field(default=2, ge=1, le=3)
    difficulty: int = Field(default=3, ge=1, le=5)
    est_minutes: int = Field(default=45, ge=5, le=1200)
    flagged: bool = False


class TopicCreate(VaultBody, TopicIn):
    pass


class TopicBulk(VaultBody):
    topics: list[TopicIn] = Field(min_length=1, max_length=200)


class TopicPatch(VaultBody):
    title: Optional[str] = Field(default=None, min_length=1, max_length=200)
    course: Optional[str] = Field(default=None, max_length=120)
    note_path: Optional[str] = Field(default=None, max_length=1024)
    priority: Optional[int] = Field(default=None, ge=1, le=3)
    difficulty: Optional[int] = Field(default=None, ge=1, le=5)
    est_minutes: Optional[int] = Field(default=None, ge=5, le=1200)
    flagged: Optional[bool] = None
    status: Optional[Literal["todo", "in_progress", "done"]] = None


class ExamCreate(VaultBody):
    title: str = Field(min_length=1, max_length=200)
    course: str = Field(default="", max_length=120)
    exam_date: str

    _d = field_validator("exam_date")(lambda cls, v: _iso(v))


class GenerateBody(VaultBody):
    week_start: Optional[str] = None
    tz_offset_minutes: int = Field(default=0, ge=-840, le=840)
    minutes_per_day: dict[str, int] = Field(default_factory=lambda: {d: 60 for d in WEEKDAYS})
    session_minutes: int = Field(default=45, ge=15, le=180)

    @field_validator("week_start")
    @classmethod
    def _ws(cls, v: Optional[str]) -> Optional[str]:
        return None if v is None else _iso(v)

    @field_validator("minutes_per_day")
    @classmethod
    def _mpd(cls, v: dict[str, int]) -> dict[str, int]:
        bad = [k for k in v if k not in WEEKDAYS]
        if bad or any(not 0 <= m <= 600 for m in v.values()):
            raise ValueError("keys must be mon..sun and minutes 0-600")
        return v


class SessionCreate(VaultBody):
    topic_id: Optional[str] = Field(default=None, max_length=64)
    kind: Literal["study", "review"] = "study"
    day: str
    minutes: int = Field(ge=5, le=600)

    _d = field_validator("day")(lambda cls, v: _iso(v))


class SessionPatch(VaultBody):
    status: Optional[Literal["planned", "done", "skipped"]] = None
    actual_minutes: Optional[int] = Field(default=None, ge=1, le=600)
    day: Optional[str] = None

    @field_validator("day")
    @classmethod
    def _dy(cls, v: Optional[str]) -> Optional[str]:
        return None if v is None else _iso(v)


# ---------------------------------------------------------------- topics
@router.post("/topics", status_code=201)
async def add_topic(body: TopicCreate, request: Request) -> dict[str, Any]:
    vid = _vid(request, body.vault_path)
    t = await asyncio.to_thread(_planner(request).store.add_topic, vid, body.title, body.course, body.note_path, body.priority,
                                body.difficulty, body.est_minutes, body.flagged)
    if t is None:
        raise ApiError(409, "topic_exists", "A topic with this title already exists in that course.")
    return t


@router.post("/topics/bulk", status_code=201)
async def add_topics(body: TopicBulk, request: Request) -> dict[str, Any]:
    """Add many topics (e.g. one per note). Duplicates are skipped and reported, not errors."""
    vid = _vid(request, body.vault_path)
    store = _planner(request).store

    def work() -> dict[str, Any]:
        created, skipped = [], []
        for t in body.topics:
            r = store.add_topic(vid, t.title, t.course, t.note_path, t.priority, t.difficulty, t.est_minutes, t.flagged)
            (created if r else skipped).append(r or t.title)
        return {"created": created, "skipped_duplicates": skipped}

    return await asyncio.to_thread(work)


@router.get("/topics")
async def list_topics(request: Request, vault_path: str = VP, status: Optional[Literal["todo", "in_progress", "done"]] = None,
                      course: Optional[str] = Query(default=None, max_length=120)) -> dict[str, Any]:
    vid = _vid(request, vault_path)
    return {"topics": await asyncio.to_thread(_planner(request).store.list_topics, vid, status, course)}


@router.patch("/topics/{topic_id}")
async def patch_topic(topic_id: str, body: TopicPatch, request: Request) -> dict[str, Any]:
    vid = _vid(request, body.vault_path)
    store = _planner(request).store
    fields = body.model_dump(exclude_unset=True, exclude={"vault_path", "status"})
    fields = {k: v for k, v in fields.items() if v is not None}

    def work() -> Any:
        t = store.update_topic(topic_id, vid, **fields)
        if t is not None and t != "duplicate" and body.status:
            t = store.set_topic_status(topic_id, vid, body.status)
        return t

    t = await asyncio.to_thread(work)
    if t is None:
        raise _not_found("topic")
    if t == "duplicate":
        raise ApiError(409, "topic_exists", "A topic with this title already exists in that course.")
    return t


@router.delete("/topics/{topic_id}")
async def delete_topic(topic_id: str, request: Request, vault_path: str = VP) -> dict[str, Any]:
    vid = _vid(request, vault_path)
    if not await asyncio.to_thread(_planner(request).store.delete_topic, topic_id, vid):
        raise _not_found("topic")
    return {"deleted": True}


# ----------------------------------------------------------------- exams
@router.post("/exams", status_code=201)
async def add_exam(body: ExamCreate, request: Request) -> dict[str, Any]:
    vid = _vid(request, body.vault_path)
    return await asyncio.to_thread(_planner(request).store.add_exam, vid, body.title, body.course, body.exam_date)


@router.get("/exams")
async def list_exams(request: Request, vault_path: str = VP) -> dict[str, Any]:
    return {"exams": await asyncio.to_thread(_planner(request).store.list_exams, _vid(request, vault_path))}


@router.delete("/exams/{exam_id}")
async def delete_exam(exam_id: str, request: Request, vault_path: str = VP) -> dict[str, Any]:
    if not await asyncio.to_thread(_planner(request).store.delete_exam, exam_id, _vid(request, vault_path)):
        raise _not_found("exam")
    return {"deleted": True}


# ------------------------------------------------------------ priorities
@router.get("/priorities")
async def priorities(request: Request, vault_path: str = VP, tz_offset_minutes: int = TZ, limit: int = Query(default=20, ge=1, le=100)) -> dict[str, Any]:
    return await asyncio.to_thread(_planner(request).priorities, _vid(request, vault_path), tz_offset_minutes, limit)


# -------------------------------------------------------------- schedule
def _week(request_tz: int, week_start: Optional[str], svc: PlannerService) -> date:
    return date.fromisoformat(week_start) if week_start else monday_of(local_date(svc.clock(), request_tz))


@router.post("/schedule/generate")
async def generate(body: GenerateBody, request: Request) -> dict[str, Any]:
    """Build (or rebuild) the schedule for the 7 days starting at week_start (default: this Monday). Only replaces
    auto-generated sessions still marked planned; done, skipped and hand-made sessions are kept."""
    vid = _vid(request, body.vault_path)
    svc = _planner(request)
    ws = _week(body.tz_offset_minutes, body.week_start, svc)
    return await asyncio.to_thread(svc.generate_week, vid, ws, body.tz_offset_minutes, body.minutes_per_day, body.session_minutes)


@router.get("/schedule")
async def schedule(request: Request, vault_path: str = VP, week_start: Optional[str] = Query(default=None), tz_offset_minutes: int = TZ) -> dict[str, Any]:
    vid = _vid(request, vault_path)
    svc = _planner(request)
    try:
        ws = _week(tz_offset_minutes, week_start, svc)
    except ValueError:
        raise ApiError(422, "validation_error", "week_start must be YYYY-MM-DD")
    from datetime import timedelta
    end = ws + timedelta(days=6)
    sessions = await asyncio.to_thread(svc.store.list_sessions, vid, ws.isoformat(), end.isoformat())
    return {"week_start": ws.isoformat(), "week_end": end.isoformat(), "sessions": sessions,
            "minutes": {"planned": sum(s["minutes"] for s in sessions if s["status"] == "planned"),
                        "done": sum(s["actual_minutes"] or s["minutes"] for s in sessions if s["status"] == "done")}}


@router.post("/sessions", status_code=201)
async def add_session(body: SessionCreate, request: Request) -> dict[str, Any]:
    vid = _vid(request, body.vault_path)
    store = _planner(request).store
    if body.kind == "study":
        if not body.topic_id:
            raise ApiError(422, "validation_error", "A study session needs a topic_id.")
        if await asyncio.to_thread(store.get_topic, body.topic_id, vid) is None:
            raise _not_found("topic")
    return await asyncio.to_thread(store.add_session, vid, body.topic_id if body.kind == "study" else None, body.kind, body.day, body.minutes)


@router.patch("/sessions/{session_id}")
async def patch_session(session_id: str, body: SessionPatch, request: Request) -> dict[str, Any]:
    """Mark done/skipped (optionally with the minutes you really studied) or move to another day. Marking a study
    session done moves a 'todo' topic to 'in_progress'; the response says when a topic looks finished but never completes it for you."""
    vid = _vid(request, body.vault_path)
    svc = _planner(request)
    store = svc.store

    def work() -> Optional[dict[str, Any]]:
        s = store.get_session(session_id, vid)
        if s is None:
            return None
        if body.day:
            s = store.move_session(session_id, vid, body.day)
        if body.status:
            s = store.update_session(session_id, vid, body.status, body.actual_minutes)
        out = dict(s)  # type: ignore[arg-type]
        if body.status == "done" and s["topic_id"] and s["kind"] == "study":
            t = store.get_topic(s["topic_id"], vid)
            if t and t["status"] == "todo":
                store.set_topic_status(t["id"], vid, "in_progress")
            done = store.done_minutes_by_topic(vid).get(s["topic_id"], 0)
            out["topic_remaining_minutes"] = max(0, t["est_minutes"] - done) if t else None
            out["suggest_complete"] = bool(t and t["status"] != "done" and done >= t["est_minutes"])
        return out

    r = await asyncio.to_thread(work)
    if r is None:
        raise _not_found("session")
    return r


@router.delete("/sessions/{session_id}")
async def delete_session(session_id: str, request: Request, vault_path: str = VP) -> dict[str, Any]:
    if not await asyncio.to_thread(_planner(request).store.delete_session, session_id, _vid(request, vault_path)):
        raise _not_found("session")
    return {"deleted": True}


@router.get("/report")
async def report(request: Request, vault_path: str = VP, week_start: Optional[str] = Query(default=None), tz_offset_minutes: int = TZ) -> dict[str, Any]:
    vid = _vid(request, vault_path)
    svc = _planner(request)
    try:
        ws = _week(tz_offset_minutes, week_start, svc)
    except ValueError:
        raise ApiError(422, "validation_error", "week_start must be YYYY-MM-DD")
    return await asyncio.to_thread(svc.report, vid, ws, tz_offset_minutes)
