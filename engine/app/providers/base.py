"""Provider abstraction: one interface for generation, streaming, model listing, errors and retries."""
from __future__ import annotations

import asyncio
import re
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import AsyncIterator, Awaitable, Callable, Literal, Optional

import httpx
from pydantic import BaseModel, Field

from app.security.redact import redact

Role = Literal["system", "user", "assistant"]
Pricing = Literal["free", "paid", "unknown"]

_MODEL_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._\-]{0,119}$")


class ChatMessage(BaseModel):
    role: Role
    content: str


class GenParams(BaseModel):
    model: str = Field(min_length=1, max_length=120)
    temperature: float = Field(default=0.3, ge=0.0, le=2.0)
    max_output_tokens: int = Field(default=2048, ge=1, le=65536)


class Usage(BaseModel):
    prompt_tokens: Optional[int] = None
    completion_tokens: Optional[int] = None


class ModelInfo(BaseModel):
    id: str
    label: str
    input_token_limit: Optional[int] = None
    output_token_limit: Optional[int] = None
    pricing: Pricing = "unknown"


class Generation(BaseModel):
    provider: str
    model: str
    text: str
    usage: Usage = Field(default_factory=Usage)
    finish_reason: Optional[str] = None


@dataclass
class StreamEvent:
    kind: Literal["delta", "usage", "done", "fallback"]
    text: str = ""
    usage: Optional[Usage] = None
    finish_reason: Optional[str] = None
    info: dict = field(default_factory=dict)


class ProviderError(Exception):
    """Structured provider/guard error. The message never contains credentials."""

    def __init__(self, code: str, message: str, *, status: int = 502, retryable: bool = False,
                 retry_after: Optional[float] = None, provider: Optional[str] = None) -> None:
        self.code = code
        self.message = redact(message)
        self.status = status
        self.retryable = retryable
        self.retry_after = retry_after
        self.provider = provider
        super().__init__(self.message)


def validate_model_id(model: str) -> str:
    if not _MODEL_ID.match(model or ""):
        raise ProviderError("invalid_model", "Invalid model identifier.", status=400)
    return model


async def iter_sse_data(resp: httpx.Response) -> AsyncIterator[str]:
    """Yield the data payload of each Server-Sent Event."""
    buf: list[str] = []
    async for line in resp.aiter_lines():
        if line == "":
            if buf:
                yield "\n".join(buf)
                buf = []
        elif line.startswith(":"):
            continue
        elif line.startswith("data:"):
            buf.append(line[5:][1:] if line[5:].startswith(" ") else line[5:])
    if buf:
        yield "\n".join(buf)


Sleep = Callable[[float], Awaitable[None]]


class Provider(ABC):
    id: str = ""
    label: str = ""

    def __init__(self, api_key: str, client: httpx.AsyncClient, *, sleep: Sleep = asyncio.sleep,
                 max_attempts: int = 3, base_delay: float = 1.0, max_wait: float = 15.0) -> None:
        self._key = api_key
        self._client = client
        self._sleep = sleep
        self.max_attempts = max_attempts
        self.base_delay = base_delay
        self.max_wait = max_wait

    # ----- to implement -----
    @abstractmethod
    def _headers(self) -> dict[str, str]: ...

    @abstractmethod
    async def list_models(self) -> list[ModelInfo]: ...

    @abstractmethod
    async def generate(self, messages: list[ChatMessage], params: GenParams) -> Generation: ...

    @abstractmethod
    def stream(self, messages: list[ChatMessage], params: GenParams) -> AsyncIterator[StreamEvent]: ...

    def _retry_after_from_body(self, body: dict) -> Optional[float]:
        return None

    # ----- shared HTTP with bounded retries -----
    def _map_error(self, status: int, body: bytes, headers: httpx.Headers) -> ProviderError:
        message = ""
        parsed: dict = {}
        try:
            import json
            parsed = json.loads(body.decode("utf-8", "replace"))
            err = parsed.get("error", parsed) if isinstance(parsed, dict) else {}
            message = str(err.get("message", "")) if isinstance(err, dict) else str(err)
        except Exception:
            parsed = {}
        message = (message or f"HTTP {status}")[:300]
        retry_after: Optional[float] = None
        raw = headers.get("retry-after")
        if raw:
            try:
                retry_after = float(raw)
            except ValueError:
                retry_after = None
        if retry_after is None and isinstance(parsed, dict):
            retry_after = self._retry_after_from_body(parsed)
        p = self.id
        low = message.lower()
        if status in (401, 403) or (status == 400 and "api key not valid" in low):
            return ProviderError("auth_failed", f"{self.label} rejected the API key or access was denied.", status=502, provider=p)
        if status == 402:
            return ProviderError("insufficient_balance", f"{self.label} reports insufficient balance.", status=402, provider=p)
        if status == 404:
            return ProviderError("model_not_found", f"{self.label}: model or endpoint not found. {message}", status=404, provider=p)
        if status == 429:
            return ProviderError("rate_limited", f"{self.label} rate limit or quota reached. {message}", status=429,
                                 retryable=True, retry_after=retry_after, provider=p)
        if status in (500, 502, 503, 504):
            return ProviderError("provider_unavailable", f"{self.label} is temporarily unavailable (HTTP {status}).",
                                 status=503, retryable=True, retry_after=retry_after, provider=p)
        if status in (413, 422, 400):
            return ProviderError("invalid_request", f"{self.label} rejected the request: {message}", status=400, provider=p)
        return ProviderError("provider_error", f"{self.label} returned HTTP {status}.", provider=p)

    async def _request(self, method: str, url: str, *, json: Optional[dict] = None,
                       params: Optional[dict] = None, stream: bool = False) -> httpx.Response:
        attempt = 0
        while True:
            attempt += 1
            try:
                req = self._client.build_request(method, url, json=json, params=params, headers=self._headers())
                resp = await self._client.send(req, stream=stream)
            except httpx.TimeoutException:
                err = ProviderError("timeout", f"{self.label} did not respond in time.", status=504, retryable=True, provider=self.id)
            except httpx.HTTPError as e:
                err = ProviderError("network_error", f"Could not reach {self.label}: {type(e).__name__}", status=502,
                                    retryable=True, provider=self.id)
            else:
                if resp.status_code < 400:
                    return resp
                body = await resp.aread()
                await resp.aclose()
                err = self._map_error(resp.status_code, body, resp.headers)
            if not err.retryable or attempt >= self.max_attempts:
                raise err
            delay = err.retry_after if err.retry_after is not None else min(self.base_delay * 2 ** (attempt - 1), 8.0)
            if delay > self.max_wait:  # e.g. daily quota: waiting is pointless
                raise err
            await self._sleep(delay)
