from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from app.security.auth import require_token

router = APIRouter(prefix="/embeddings", dependencies=[Depends(require_token)])


class DownloadBody(BaseModel):
    confirm: bool = False


@router.get("/status")
async def status(request: Request) -> dict[str, Any]:
    return request.app.state.embeddings.status()


@router.post("/download", status_code=202)
async def download(body: DownloadBody, request: Request) -> dict[str, Any]:
    """Downloads the embedding model. Requires explicit confirmation; nothing else ever downloads it."""
    if not body.confirm:
        raise HTTPException(400, {"code": "confirmation_required", "message": "Download must be confirmed by the user"})
    svc = request.app.state.embeddings
    if svc.is_installed():
        return svc.status()
    st = svc.status()
    if not st["library_available"]:
        raise HTTPException(409, {"code": "library_missing", "message": "FastEmbed is not installed in the engine environment"})
    try:
        svc.start_download()
    except RuntimeError:
        raise HTTPException(409, {"code": "download_busy", "message": "A download is already running"})
    except OSError as e:
        raise HTTPException(507, {"code": "insufficient_disk", "message": str(e)})
    return svc.status()
