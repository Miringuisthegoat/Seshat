"""Mock exam endpoints. All require the engine token."""
from __future__ import annotations

import asyncio
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.api.index import VaultBody, _mgr
from app.api.study import QuizBody, err
from app.security.auth import require_token
from app.study.exam import ExamRequest
from app.study.service import StudyError

router = APIRouter(prefix="/exam", dependencies=[Depends(require_token)])


class ExamBody(QuizBody):
    num_questions: int = Field(default=10, ge=3, le=30)
    types: list[str] = Field(default_factory=lambda: ["mcq", "true_false", "short_answer", "application"], min_length=1, max_length=5)
    duration_minutes: int = Field(default=60, ge=5, le=300)
    total_marks: int = Field(default=50, ge=10, le=200)
    title: str = Field(default="", max_length=100)


class ExamRef(VaultBody):
    exam_id: str = Field(min_length=1, max_length=64)


class AnswersBody(ExamRef):
    answers: dict[str, Any] = Field(default_factory=dict, max_length=100)


@router.post("/generate")
async def exam_generate(body: ExamBody, request: Request) -> dict[str, Any]:
    """Make a practice paper. The paper has no answers or marking scheme; those come with the report after grading."""
    mgr = _mgr(request, body.vault_path)
    allowed = {"mcq", "true_false", "short_answer", "definition", "application"}
    if not set(body.types) <= allowed:
        raise HTTPException(422, {"code": "invalid_types", "message": f"types must be from: {', '.join(sorted(allowed))}."})
    try:
        return await request.app.state.exam.generate(mgr, ExamRequest(
            body.source(), body.num_questions, list(body.types), body.difficulty, body.answer_mode, body.duration_minutes, body.total_marks, body.title))
    except StudyError as e:
        raise err(e)


@router.post("/start")
async def exam_start(body: ExamRef, request: Request) -> dict[str, Any]:
    """Starts the clock (once). Calling it again returns the same start time."""
    mgr = _mgr(request, body.vault_path)
    try:
        return await asyncio.to_thread(request.app.state.exam.start, mgr, body.exam_id)
    except StudyError as e:
        raise err(e)


@router.put("/draft")
async def exam_draft(body: AnswersBody, request: Request) -> dict[str, Any]:
    """Autosave your answers so a closed window or crash does not lose them."""
    mgr = _mgr(request, body.vault_path)
    try:
        return await asyncio.to_thread(request.app.state.exam.save_draft, mgr, body.exam_id, body.answers)
    except StudyError as e:
        raise err(e)


@router.post("/grade")
async def exam_grade(body: AnswersBody, request: Request) -> dict[str, Any]:
    """Submit and grade. All-or-nothing: if marking fails nothing is graded and you can submit again."""
    mgr = _mgr(request, body.vault_path)
    try:
        return await request.app.state.exam.grade(mgr, body.exam_id, body.answers)
    except StudyError as e:
        raise err(e)


@router.get("/list")
async def exam_list(request: Request, vault_path: str = Query(min_length=1, max_length=1024), limit: int = Query(default=30, ge=1, le=100)) -> dict[str, Any]:
    mgr = _mgr(request, vault_path)
    return {"exams": await asyncio.to_thread(request.app.state.study_store.list_exams, mgr.vault_id, limit)}


@router.get("/{exam_id}")
async def exam_get(exam_id: str, request: Request, vault_path: str = Query(min_length=1, max_length=1024)) -> dict[str, Any]:
    mgr = _mgr(request, vault_path)
    try:
        return await asyncio.to_thread(request.app.state.exam.view, mgr, exam_id)
    except StudyError as e:
        raise err(e)


@router.delete("/{exam_id}", status_code=204)
async def exam_delete(exam_id: str, request: Request, vault_path: str = Query(min_length=1, max_length=1024)) -> None:
    mgr = _mgr(request, vault_path)
    if not request.app.state.study_store.delete_exam(exam_id, mgr.vault_id):
        raise HTTPException(404, {"code": "exam_not_found", "message": "Exam not found for this vault."})
