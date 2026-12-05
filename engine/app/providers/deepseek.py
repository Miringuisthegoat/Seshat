"""DeepSeek official API (OpenAI-compatible chat completions). Billed per token: always classed as paid.

Model ids are never hardcoded: DeepSeek renames them (see /models). reasoning_content (thinking) is
dropped; only the final answer is returned.
"""
from __future__ import annotations

import json
from typing import AsyncIterator

from app.providers.base import (ChatMessage, Generation, GenParams, ModelInfo, Provider, ProviderError,
                                StreamEvent, Usage, iter_sse_data, validate_model_id)

BASE_URL = "https://api.deepseek.com"


class DeepSeekProvider(Provider):
    id = "deepseek"
    label = "DeepSeek"

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self._key}", "Content-Type": "application/json"}

    async def list_models(self) -> list[ModelInfo]:
        resp = await self._request("GET", f"{BASE_URL}/models")
        return [ModelInfo(id=m["id"], label=m["id"]) for m in resp.json().get("data", []) if m.get("id")]

    @staticmethod
    def _body(messages: list[ChatMessage], params: GenParams, stream: bool) -> dict:
        body: dict = {"model": params.model, "messages": [m.model_dump() for m in messages],
                      "temperature": params.temperature, "max_tokens": params.max_output_tokens, "stream": stream}
        if stream:
            body["stream_options"] = {"include_usage": True}
        return body

    @staticmethod
    def _usage(u: dict | None) -> Usage | None:
        return Usage(prompt_tokens=u.get("prompt_tokens"), completion_tokens=u.get("completion_tokens")) if u else None

    async def generate(self, messages: list[ChatMessage], params: GenParams) -> Generation:
        validate_model_id(params.model)
        resp = await self._request("POST", f"{BASE_URL}/chat/completions", json=self._body(messages, params, False))
        data = resp.json()
        choice = (data.get("choices") or [{}])[0]
        return Generation(provider=self.id, model=params.model, text=(choice.get("message") or {}).get("content") or "",
                          usage=self._usage(data.get("usage")) or Usage(), finish_reason=choice.get("finish_reason"))

    async def stream(self, messages: list[ChatMessage], params: GenParams) -> AsyncIterator[StreamEvent]:
        validate_model_id(params.model)
        resp = await self._request("POST", f"{BASE_URL}/chat/completions", json=self._body(messages, params, True), stream=True)
        usage = None
        finish = None
        try:
            async for payload in iter_sse_data(resp):
                if payload.strip() == "[DONE]":
                    break
                try:
                    data = json.loads(payload)
                except ValueError:
                    continue
                if data.get("error"):
                    raise ProviderError("provider_error", f"DeepSeek stream error: {data['error'].get('message', '')}", provider=self.id)
                usage = self._usage(data.get("usage")) or usage
                for ch in data.get("choices") or []:
                    text = (ch.get("delta") or {}).get("content")
                    if text:
                        yield StreamEvent("delta", text=text)
                    finish = ch.get("finish_reason") or finish
        finally:
            await resp.aclose()
        if usage:
            yield StreamEvent("usage", usage=usage)
        yield StreamEvent("done", finish_reason=finish)
