from __future__ import annotations

import time
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app.models.settings import AppSettings
from app.providers import guard
from app.providers.base import ChatMessage, GenParams, ProviderError
from app.providers.service import CLASSES, PROVIDER_META, ProviderService
from app.security import secrets as keys
from app.security.auth import require_token

router = APIRouter(dependencies=[Depends(require_token)])


def _service(request: Request) -> ProviderService:
    return request.app.state.providers


def _check_provider(provider: str) -> None:
    if provider not in CLASSES:
        raise HTTPException(status_code=404, detail="Unknown provider")


@router.get("/providers")
async def providers(request: Request) -> list[dict]:
    s: AppSettings = request.app.state.settings
    return [
        {**p, "pricing_class": guard.classify(p["id"], s), "has_key": keys.key_source(p["id"]) != "none",
         "key_source": keys.key_source(p["id"]), "allowed_to_receive_content": p["id"] in s.allowed_providers}
        for p in PROVIDER_META
    ]


class KeyBody(BaseModel):
    api_key: str = Field(min_length=8, max_length=512)


@router.put("/providers/{provider}/key", status_code=204)
async def set_key(provider: str, body: KeyBody) -> None:
    _check_provider(provider)
    keys.set_key(provider, body.api_key.strip())


@router.delete("/providers/{provider}/key", status_code=204)
async def delete_key(provider: str) -> None:
    _check_provider(provider)
    keys.delete_key(provider)


@router.get("/providers/models")
async def models(provider: str, request: Request) -> dict:
    """Lists models. Sends only the API key to the provider, never note content."""
    _check_provider(provider)
    items = await _service(request).list_models(provider)
    return {"provider": provider, "models": [m.model_dump() for m in items]}


class TestBody(BaseModel):
    provider: str
    model: Optional[str] = Field(default=None, max_length=120)
    send_test_prompt: bool = False  # a tiny generation call; subject to the billing guard


@router.post("/providers/test")
async def test_provider(body: TestBody, request: Request) -> dict:
    _check_provider(body.provider)
    svc = _service(request)
    settings: AppSettings = request.app.state.settings
    t0 = time.perf_counter()
    items = await svc.list_models(body.provider)  # validates the key without spending tokens
    out: dict = {"ok": True, "provider": body.provider, "models_count": len(items),
                 "latency_ms": round((time.perf_counter() - t0) * 1000)}
    if body.send_test_prompt:
        model = body.model or (settings.model if settings.active_provider == body.provider else "")
        guard.check_billing(body.provider, model, settings)  # test prompt carries no note content
        t1 = time.perf_counter()
        gen = await svc.build(body.provider).generate(
            [ChatMessage(role="user", content="Reply with the single word OK.")],
            GenParams(model=model, temperature=0.0, max_output_tokens=16))
        out["generation"] = {"model": model, "text": gen.text.strip()[:40], "usage": gen.usage.model_dump(),
                             "latency_ms": round((time.perf_counter() - t1) * 1000)}
    return out
