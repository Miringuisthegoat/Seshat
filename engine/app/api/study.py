"""Quiz, flashcard and progress endpoints. All require the engine token."""
from __future__ import annotations

import asyncio
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.api.chat import NoteCtx
from app.api.index import VaultBody, _mgr
from app.security.auth import require_token
from app.study.models import Difficulty, QuestionType
from app.study.material import StudySource
from app.study.service import CardsRequest, QuizRequest, StudyError

quiz_router = APIRouter(prefix="/quiz", dependencies=[Depends(require_token)])
cards_router = APIRouter(prefix="/flashcards", dependencies=[Depends(require_token)])
study_router = APIRouter(prefix="/study", dependencies=[Depends(require_token)])


def err(e: StudyError) -> HTTPException:
    return HTTPException(e.status, {"code": e.code, "message": e.message})


class SourceBody(VaultBody):
    """What to study. Give a note, selected text, a topic, or a folder/tag/course scope (or combine them)."""
    note: Optional[NoteCtx] = None  # the open note: explicit request, so the 'include current note' setting does not apply
    selected_text: Optional[str] = Field(default=None, max_length=50_000)
    selected_note_path: Optional[str] = Field(default=None, max_length=1024)
    topic: str = Field(default="", max_length=300)
    folders: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    courses: list[str] = Field(default_factory=list)
    answer_mode: Optional[Literal["vault_only", "extended"]] = None

    def source(self) -> StudySource:
        return StudySource(note=self.note.model_dump() if self.note else None, selected_text=self.selected_text,
                           selected_note_path=self.selected_note_path, topic=self.topic, folders=self.folders, tags=self.tags,
                           courses=self.courses)


class QuizBody(SourceBody):
    num_questions: int = Field(default=5, ge=1, le=20)
    types: list[QuestionType] = Field(default_factory=lambda: ["mcq", "true_false", "short_answer"], min_length=1, max_length=5)
    difficulty: Difficulty = "mixed"


class CardsBody(SourceBody):
    num_cards: int = Field(default=10, ge=1, le=30)


class AnswerBody(VaultBody):
    session_id: str = Field(min_length=1, max_length=64)
    question_id: str = Field(min_length=1, max_length=64)
    answer: Any = None  # mcq: option index or letter; true_false: true/false; others: text


class RevealBody(VaultBody):
    session_id: str = Field(min_length=1, max_length=64)
    question_id: str = Field(min_length=1, max_length=64)
    self_mark: Optional[Literal["correct", "incorrect"]] = None


class ReviewBody(VaultBody):
    card_id: str = Field(min_length=1, max_length=64)
    rating: Literal["again", "hard", "good", "easy"]


# ------------------------------------------------------------------ quiz
@quiz_router.post("/generate")
async def quiz_generate(body: QuizBody, request: Request) -> dict[str, Any]:
    """Generate a quiz. Questions come back WITHOUT answers; answers are revealed after an attempt."""
    mgr = _mgr(request, body.vault_path)
    try:
        return await request.app.state.study.generate_quiz(
            mgr, QuizRequest(body.source(), body.num_questions, list(body.types), body.difficulty, body.answer_mode))
    except StudyError as e:
        raise err(e)


@quiz_router.post("/answer")
async def quiz_answer(body: AnswerBody, request: Request) -> dict[str, Any]:
    mgr = _mgr(request, body.vault_path)
    try:
        return await request.app.state.study.answer(mgr, body.session_id, body.question_id, body.answer)
    except StudyError as e:
        raise err(e)


@quiz_router.post("/reveal")
async def quiz_reveal(body: RevealBody, request: Request) -> dict[str, Any]:
    mgr = _mgr(request, body.vault_path)
    try:
        return await request.app.state.study.reveal(mgr, body.session_id, body.question_id, body.self_mark)
    except StudyError as e:
        raise err(e)


@quiz_router.get("/sessions")
async def quiz_sessions(request: Request, vault_path: str = Query(min_length=1, max_length=1024),
                        limit: int = Query(default=30, ge=1, le=100)) -> dict[str, Any]:
    mgr = _mgr(request, vault_path)
    return {"sessions": await asyncio.to_thread(request.app.state.study_store.list_sessions, mgr.vault_id, limit)}


@quiz_router.get("/session/{session_id}")
async def quiz_session(session_id: str, request: Request, vault_path: str = Query(min_length=1, max_length=1024)) -> dict[str, Any]:
    mgr = _mgr(request, vault_path)
    try:
        return await asyncio.to_thread(request.app.state.study.session_view, mgr, session_id)
    except StudyError as e:
        raise err(e)


@quiz_router.delete("/session/{session_id}", status_code=204)
async def quiz_delete(session_id: str, request: Request, vault_path: str = Query(min_length=1, max_length=1024)) -> None:
    mgr = _mgr(request, vault_path)
    if not request.app.state.study_store.delete_session(session_id, mgr.vault_id):
        raise HTTPException(404, {"code": "session_not_found", "message": "Quiz not found for this vault."})


# ------------------------------------------------------------ flashcards
@cards_router.post("/generate")
async def cards_generate(body: CardsBody, request: Request) -> dict[str, Any]:
    mgr = _mgr(request, body.vault_path)
    try:
        return await request.app.state.study.generate_cards(mgr, CardsRequest(body.source(), body.num_cards, body.answer_mode))
    except StudyError as e:
        raise err(e)


@cards_router.get("/decks")
async def decks(request: Request, vault_path: str = Query(min_length=1, max_length=1024)) -> dict[str, Any]:
    mgr = _mgr(request, vault_path)
    return {"decks": await asyncio.to_thread(request.app.state.study_store.list_decks, mgr.vault_id)}


@cards_router.get("/decks/{deck_id}")
async def deck(deck_id: str, request: Request, vault_path: str = Query(min_length=1, max_length=1024)) -> dict[str, Any]:
    mgr = _mgr(request, vault_path)
    store = request.app.state.study_store
    d = store.get_deck(deck_id, mgr.vault_id)
    if d is None:
        raise HTTPException(404, {"code": "deck_not_found", "message": "Flashcard deck not found for this vault."})
    return {"deck": {k: d[k] for k in ("id", "title", "created_at", "provider", "model", "source")}, "cards": store.cards(deck_id)}


@cards_router.delete("/decks/{deck_id}", status_code=204)
async def deck_delete(deck_id: str, request: Request, vault_path: str = Query(min_length=1, max_length=1024)) -> None:
    mgr = _mgr(request, vault_path)
    if not request.app.state.study_store.delete_deck(deck_id, mgr.vault_id):
        raise HTTPException(404, {"code": "deck_not_found", "message": "Flashcard deck not found for this vault."})


@cards_router.post("/review")
async def cards_review(body: ReviewBody, request: Request) -> dict[str, Any]:
    """Record how well you knew a card. Used for progress now and spaced repetition later."""
    mgr = _mgr(request, body.vault_path)
    try:
        return await asyncio.to_thread(request.app.state.study.review, mgr, body.card_id, body.rating)
    except StudyError as e:
        raise err(e)


# -------------------------------------------------------------- progress
@study_router.get("/progress")
async def progress(request: Request, vault_path: str = Query(min_length=1, max_length=1024)) -> dict[str, Any]:
    mgr = _mgr(request, vault_path)
    return await asyncio.to_thread(request.app.state.study_store.progress, mgr.vault_id)


@study_router.delete("/progress")
async def progress_clear(request: Request, vault_path: str = Query(min_length=1, max_length=1024), confirm: bool = False) -> dict[str, Any]:
    """Delete ALL quizzes, attempts, flashcard decks and reviews for this vault. Requires confirm=true."""
    if not confirm:
        raise HTTPException(400, {"code": "confirmation_required", "message": "Pass confirm=true to delete all study data."})
    mgr = _mgr(request, vault_path)
    return {"deleted": await asyncio.to_thread(request.app.state.study_store.clear, mgr.vault_id)}
