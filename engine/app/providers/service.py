"""Builds providers, applies the guard, and handles explicit, visible fallback."""
from __future__ import annotations

from typing import AsyncIterator, Callable, Optional

import httpx

from app.models.settings import AppSettings
from app.providers import guard
from app.providers.base import (ChatMessage, Generation, GenParams, ModelInfo, Provider, ProviderError, StreamEvent)
from app.providers.deepseek import DeepSeekProvider
from app.providers.gemini import GeminiProvider
from app.security import secrets as keys

CLASSES: dict[str, type[Provider]] = {"gemini": GeminiProvider, "deepseek": DeepSeekProvider}
PROVIDER_META = [
    {"id": "gemini", "label": "Google Gemini", "implemented": True, "pricing": "free_tier_if_key_is_free_project"},
    {"id": "deepseek", "label": "DeepSeek", "implemented": True, "pricing": "paid"},
]
FALLBACK_CODES = {"provider_unavailable", "rate_limited", "timeout", "network_error"}
TIMEOUT = httpx.Timeout(connect=10.0, read=60.0, write=30.0, pool=10.0)


class ProviderService:
    def __init__(self, get_settings: Callable[[], AppSettings], transport: Optional[httpx.AsyncBaseTransport] = None) -> None:
        self._get_settings = get_settings
        self._transport = transport
        self._client: Optional[httpx.AsyncClient] = None
        self.provider_kwargs: dict = {}  # tests inject sleep/backoff here

    @property
    def client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=TIMEOUT, transport=self._transport, follow_redirects=False)
        return self._client

    def set_transport(self, transport: Optional[httpx.AsyncBaseTransport]) -> None:
        self._transport = transport
        self._client = None

    async def aclose(self) -> None:
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    def build(self, provider_id: str) -> Provider:
        cls = CLASSES.get(provider_id)
        if cls is None:
            raise ProviderError("unknown_provider", f"Unknown provider: {provider_id}", status=404)
        key = keys.get_key(provider_id)
        if not key:
            raise ProviderError("no_api_key", f"No API key set for {provider_id}.", status=400, provider=provider_id)
        return cls(key, self.client, **self.provider_kwargs)

    async def list_models(self, provider_id: str) -> list[ModelInfo]:
        settings = self._get_settings()
        models = await self.build(provider_id).list_models()
        pricing = guard.classify(provider_id, settings)
        return [m.model_copy(update={"pricing": pricing}) for m in models]

    def _params(self, settings: AppSettings, model: str, max_output_tokens: Optional[int] = None,
                temperature: Optional[float] = None) -> GenParams:
        return GenParams(model=model, temperature=settings.temperature if temperature is None else temperature,
                         max_output_tokens=max_output_tokens or settings.max_output_tokens)

    def _targets(self, settings: AppSettings) -> list[tuple[str, str]]:
        t = [(settings.active_provider, settings.model)]
        if settings.fallback_provider and settings.fallback_model:
            t.append((settings.fallback_provider, settings.fallback_model))
        return t

    async def _attempt(self, pid: str, model: str, messages: list[ChatMessage], settings: AppSettings, check_content: bool,
                       max_output_tokens: Optional[int] = None, temperature: Optional[float] = None) -> Generation:
        self._authorize(pid, model, settings, check_content)
        return await self.build(pid).generate(messages, self._params(settings, model, max_output_tokens, temperature))

    async def generate(self, messages: list[ChatMessage], *, check_content: bool = True,
                       max_output_tokens: Optional[int] = None, temperature: Optional[float] = None) -> Generation:
        """Per-call max_output_tokens / temperature override the saved settings (used by study tools for structured output)."""
        settings = self._get_settings()
        targets = self._targets(settings)
        try:
            return await self._attempt(*targets[0], messages, settings, check_content, max_output_tokens, temperature)
        except ProviderError as first:
            if first.code not in FALLBACK_CODES or len(targets) == 1:
                raise
            try:  # the fallback must itself be approved and allowed; otherwise report the original error
                self._authorize(*targets[1], settings, check_content)
                self.build(targets[1][0])
            except ProviderError:
                raise first
            return await self._attempt(*targets[1], messages, settings, check_content, max_output_tokens, temperature)

    async def stream(self, messages: list[ChatMessage], *, check_content: bool = True) -> AsyncIterator[StreamEvent]:
        settings = self._get_settings()
        targets = self._targets(settings)
        first_error: Optional[ProviderError] = None
        for i, (pid, model) in enumerate(targets):
            emitted = False
            try:
                self._authorize(pid, model, settings, check_content)
                async for ev in self.build(pid).stream(messages, self._params(settings, model)):
                    emitted = emitted or ev.kind == "delta"
                    yield ev
                return
            except ProviderError as e:
                if emitted:
                    raise  # never restart a partly delivered answer on another provider
                if i == 0:
                    if e.code not in FALLBACK_CODES or len(targets) == 1:
                        raise
                    first_error = e
                    try:  # fallback must itself be approved and allowed; otherwise report the original error
                        self._authorize(targets[1][0], targets[1][1], settings, check_content)
                        self.build(targets[1][0])
                    except ProviderError:
                        raise first_error
                    yield StreamEvent("fallback", info={"from": pid, "to": targets[1][0], "model": targets[1][1], "reason": e.code})
                    continue
                raise

    @staticmethod
    def _authorize(pid: str, model: str, settings: AppSettings, check_content: bool) -> None:
        if check_content:
            guard.authorize_content_request(pid, model, settings)
        else:
            guard.check_billing(pid, model, settings)
