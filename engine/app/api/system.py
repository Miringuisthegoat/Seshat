from __future__ import annotations

import platform
import shutil
import time

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app import __version__
from app.models.settings import AppSettings
from app.security import secrets as keys
from app.security.auth import require_token

public = APIRouter()
router = APIRouter(dependencies=[Depends(require_token)])

PROVIDERS = [
    # Phase 1a: metadata only. Adapters, models and pricing are verified in Phase 3.
    {"id": "gemini", "label": "Google Gemini", "implemented": False, "pricing": "unverified"},
    {"id": "deepseek", "label": "DeepSeek", "implemented": False, "pricing": "paid_unless_verified"},
]


@public.get("/health")
async def health() -> dict:
    return {"status": "ok", "version": __version__}


@router.get("/status")
async def status(request: Request) -> dict:
    s: AppSettings = request.app.state.settings
    data_dir = request.app.state.data_dir
    free = shutil.disk_usage(data_dir).free
    return {
        "app_name": s.app_name,
        "version": __version__,
        "uptime_seconds": round(time.time() - request.app.state.started, 1),
        "python": platform.python_version(),
        "data_dir": str(data_dir),
        "disk_free_gb": round(free / 1024**3, 1),
        "active_provider": s.active_provider,
        "free_only": s.free_only,
        "indexing": {"enabled": s.indexing_enabled, "state": request.app.state.indexes.active_state()},
        "embeddings": {"enabled": s.embeddings_enabled, "installed": request.app.state.embeddings.is_installed()},
    }


@router.get("/settings")
async def get_settings(request: Request) -> AppSettings:
    return request.app.state.settings


@router.put("/settings")
async def put_settings(new: AppSettings, request: Request) -> AppSettings:
    request.app.state.store.save(new)
    request.app.state.settings = new
    return new


@router.get("/providers")
async def providers(request: Request) -> list[dict]:
    s: AppSettings = request.app.state.settings
    return [
        {**p, "has_key": keys.key_source(p["id"]) != "none",
         "key_source": keys.key_source(p["id"]),
         "allowed_to_receive_content": p["id"] in s.allowed_providers}
        for p in PROVIDERS
    ]


class KeyBody(BaseModel):
    api_key: str = Field(min_length=8, max_length=512)


def _check_provider(provider: str) -> None:
    if provider not in {p["id"] for p in PROVIDERS}:
        raise HTTPException(status_code=404, detail="Unknown provider")


@router.put("/providers/{provider}/key", status_code=204)
async def set_key(provider: str, body: KeyBody) -> None:
    _check_provider(provider)
    keys.set_key(provider, body.api_key.strip())


@router.delete("/providers/{provider}/key", status_code=204)
async def delete_key(provider: str) -> None:
    _check_provider(provider)
    keys.delete_key(provider)
