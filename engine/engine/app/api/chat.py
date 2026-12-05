from __future__ import annotations

import asyncio
import json
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.api.index import VaultBody, _mgr
from app.rag.chat import ChatInput, ConversationNotFound, InvalidNotePath
from app.security.auth import require_token

router = APIRouter(prefix="/chat", dependencies=[Depends(require_token)])


class NoteCtx(BaseModel):
    path: str = Field(min_length=1, max_length=1024)  # vault-relative; validated against the vault root
    content: str = Field(max_length=300_000)


class ChatBody(VaultBody):
    message: str = Field(min_length=1, max_length=8000)
    conversation_id: Optional[str] = Field(default=None, max_length=64)
    answer_mode: Optional[Literal["vault_only", "extended"]] = None  # None = use the saved setting
    folders: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    courses: list[str] = Field(default_factory=list)
    current_note: Optional[NoteCtx] = None
    selected_text: Optional[str] = Field(default=None, max_length=50_000)  # temporary context, never stored


def to_input(b: ChatBody) -> ChatInput:
    return ChatInput(
        message=b.message.strip(), conversation_id=b.conversation_id, answer_mode=b.answer_mode, folders=b.folders,
        tags=b.tags, courses=b.courses, current_note=b.current_note.model_dump() if b.current_note else None,
        selected_text=b.selected_text)


def translate(e: Exception) -> HTTPException:
    if isinstance(e, ConversationNotFound):
        return HTTPException(404, {"code": "conversation_not_found", "message": "Conversation not found for this vault."})
    if isinstance(e, InvalidNotePath):
        return HTTPException(422, {"code": "invalid_note_path", "message": "current_note.path must be a vault-relative path."})
    return HTTPException(422, {"code": "invalid_filter", "message": str(e)})


@router.post("")
async def chat(body: ChatBody, request: Request) -> dict[str, Any]:
    """Non-streaming chat. Only retrieved passages (and optional selection/note) are sent to the approved provider."""
    mgr = _mgr(request, body.vault_path)
    try:
        return await request.app.state.chat.answer(mgr, to_input(body))
    except (ConversationNotFound, InvalidNotePath, ValueError) as e:
        raise translate(e)


def sse(event: str, data: Any) -> bytes:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode("utf-8")


@router.post("/stream")
async def chat_stream(body: ChatBody, request: Request) -> StreamingResponse:
    """Streaming chat (Server-Sent Events). Same inputs and rules as POST /chat.

    Events: meta, delta (repeated), fallback (optional), done (final validated answer + citations) or error.
    Errors detected before the first byte are normal HTTP errors; later ones arrive as an `error` event.
    Nothing is saved unless the answer completes.
    """
    mgr = _mgr(request, body.vault_path)
    agen = request.app.state.chat.stream(mgr, to_input(body)).__aiter__()
    try:
        first = await agen.__anext__()
    except (ConversationNotFound, InvalidNotePath, ValueError) as e:
        raise translate(e)

    async def gen():
        try:
            yield sse(first["event"], first["data"])
            async for ev in agen:
                yield sse(ev["event"], ev["data"])
        finally:
            await agen.aclose()

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive"})


@router.get("/history")
async def history(request: Request, vault_path: str = Query(min_length=1, max_length=1024), q: str = Query(default="", max_length=200),
                  limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0)) -> dict[str, Any]:
    mgr = _mgr(request, vault_path)
    items = await asyncio.to_thread(request.app.state.conversations.list, mgr.vault_id, q, limit, offset)
    return {"conversations": items}


@router.get("/history/{conversation_id}")
async def get_conversation(conversation_id: str, request: Request, vault_path: str = Query(min_length=1, max_length=1024)) -> dict[str, Any]:
    mgr = _mgr(request, vault_path)
    store = request.app.state.conversations
    conv = store.get(conversation_id, mgr.vault_id)
    if conv is None:
        raise translate(ConversationNotFound(conversation_id))
    return {"conversation": conv, "messages": store.messages(conversation_id)}


class RenameBody(VaultBody):
    title: str = Field(min_length=1, max_length=200)


@router.patch("/history/{conversation_id}")
async def rename(conversation_id: str, body: RenameBody, request: Request) -> dict[str, Any]:
    mgr = _mgr(request, body.vault_path)
    if not request.app.state.conversations.rename(conversation_id, body.title, mgr.vault_id):
        raise translate(ConversationNotFound(conversation_id))
    return {"conversation": request.app.state.conversations.get(conversation_id, mgr.vault_id)}


@router.delete("/history/{conversation_id}", status_code=204)
async def delete(conversation_id: str, request: Request, vault_path: str = Query(min_length=1, max_length=1024)) -> None:
    mgr = _mgr(request, vault_path)
    if not request.app.state.conversations.delete(conversation_id, mgr.vault_id):
        raise translate(ConversationNotFound(conversation_id))


@router.delete("/history")
async def clear(request: Request, vault_path: str = Query(min_length=1, max_length=1024), confirm: bool = False) -> dict[str, Any]:
    """Delete ALL conversations for this vault. Requires confirm=true."""
    if not confirm:
        raise HTTPException(400, {"code": "confirmation_required", "message": "Pass confirm=true to delete all conversations."})
    mgr = _mgr(request, vault_path)
    return {"deleted": request.app.state.conversations.clear(mgr.vault_id)}
