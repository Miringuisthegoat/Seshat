from __future__ import annotations

import platform
import shutil
import time

from fastapi import APIRouter, Depends, Request

from app import __version__
from app.models.settings import AppSettings
from app.security.auth import require_token

public = APIRouter()
router = APIRouter(dependencies=[Depends(require_token)])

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
