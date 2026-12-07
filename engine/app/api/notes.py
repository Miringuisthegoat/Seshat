"""Note intelligence endpoint. Generates structured suggestions only; it never writes to the vault. Requires the engine token."""
from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Request

from app.api.index import _mgr
from app.api.study import SourceBody, err
from app.security.auth import require_token
from app.study.notes import NotesRequest
from app.study.service import StudyError

router = APIRouter(prefix="/notes", dependencies=[Depends(require_token)])


class NotesBody(SourceBody):
    kind: Literal["revision", "concepts", "links"]


@router.post("/generate")
async def notes_generate(body: NotesBody, request: Request) -> dict[str, Any]:
    """Revision notes, key concepts, or related-note suggestions. Returns data for a preview; nothing is saved here."""
    mgr = _mgr(request, body.vault_path)
    try:
        return await request.app.state.notes.generate(mgr, NotesRequest(body.kind, body.source(), body.answer_mode))
    except StudyError as e:
        raise err(e)
