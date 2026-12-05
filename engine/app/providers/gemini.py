"""Google Gemini (AI Studio / Gemini Developer API), REST v1beta.

Verified against current docs: key in the x-goog-api-key header (never the URL), model in the path,
system prompt in systemInstruction, streaming via :streamGenerateContent?alt=sse.
"""
from __future__ import annotations

from typing import AsyncIterator, Optional

from app.providers.base import (ChatMessage, Generation, GenParams, ModelInfo, Provider, ProviderError,
                                StreamEvent, Usage, iter_sse_data, validate_model_id)

BASE_URL = "https://generativelanguage.googleapis.com/v1beta"


class GeminiProvider(Provider):
    id = "gemini"
    label = "Google Gemini"

    def _headers(self) -> dict[str, str]:
        return {"x-goog-api-key": self._key, "Content-Type": "application/json"}

    def _retry_after_from_body(self, body: dict) -> Optional[float]:
        for d in (body.get("error", {}) or {}).get("details", []) or []:
            delay = d.get("retryDelay") if isinstance(d, dict) else None
            if isinstance(delay, str) and delay.endswith("s"):
                try:
                    return float(delay[:-1])
                except ValueError:
                    pass
        return None

    async def list_models(self) -> list[ModelInfo]:
        out: list[ModelInfo] = []
        token: Optional[str] = None
        for _ in range(5):  # page cap
            params: dict = {"pageSize": 200}
            if token:
                params["pageToken"] = token
            resp = await self._request("GET", f"{BASE_URL}/models", params=params)
            data = resp.json()
            for m in data.get("models", []):
                if "generateContent" not in (m.get("supportedGenerationMethods") or []):
                    continue
                mid = str(m.get("name", "")).removeprefix("models/")
                if mid:
                    out.append(ModelInfo(id=mid, label=m.get("displayName") or mid,
                                         input_token_limit=m.get("inputTokenLimit"),
                                         output_token_limit=m.get("outputTokenLimit")))
            token = data.get("nextPageToken")
            if not token:
                break
        return out

    @staticmethod
    def _body(messages: list[ChatMessage], params: GenParams) -> dict:
        system = "\n\n".join(m.content for m in messages if m.role == "system")
        contents: list[dict] = []
        for m in messages:
            if m.role == "system":
                continue
            role = "user" if m.role == "user" else "model"
            if contents and contents[-1]["role"] == role:  # Gemini expects alternating turns
                contents[-1]["parts"][0]["text"] += "\n\n" + m.content
            else:
                contents.append({"role": role, "parts": [{"text": m.content}]})
        body: dict = {"contents": contents,
                      "generationConfig": {"temperature": params.temperature, "maxOutputTokens": params.max_output_tokens}}
        if system:
            body["systemInstruction"] = {"parts": [{"text": system}]}
        return body

    @staticmethod
    def _chunk(data: dict) -> tuple[str, Optional[str], Optional[Usage]]:
        block = (data.get("promptFeedback") or {}).get("blockReason")
        if block:
            raise ProviderError("blocked_by_provider", f"Gemini blocked the prompt ({block}).", status=422, provider="gemini")
        text, finish = "", None
        cands = data.get("candidates") or []
        if cands:
            for part in (cands[0].get("content") or {}).get("parts") or []:
                if part.get("thought"):  # thought summaries are not part of the answer
                    continue
                text += part.get("text", "")
            finish = cands[0].get("finishReason")
        um = data.get("usageMetadata")
        usage = Usage(prompt_tokens=um.get("promptTokenCount"), completion_tokens=um.get("candidatesTokenCount")) if um else None
        return text, finish, usage

    async def generate(self, messages: list[ChatMessage], params: GenParams) -> Generation:
        validate_model_id(params.model)
        resp = await self._request("POST", f"{BASE_URL}/models/{params.model}:generateContent", json=self._body(messages, params))
        text, finish, usage = self._chunk(resp.json())
        return Generation(provider=self.id, model=params.model, text=text, usage=usage or Usage(), finish_reason=finish)

    async def stream(self, messages: list[ChatMessage], params: GenParams) -> AsyncIterator[StreamEvent]:
        validate_model_id(params.model)
        resp = await self._request("POST", f"{BASE_URL}/models/{params.model}:streamGenerateContent",
                                   json=self._body(messages, params), params={"alt": "sse"}, stream=True)
        usage: Optional[Usage] = None
        finish: Optional[str] = None
        try:
            async for payload in iter_sse_data(resp):
                try:
                    import json
                    data = json.loads(payload)
                except ValueError:
                    continue
                text, fin, u = self._chunk(data)
                if text:
                    yield StreamEvent("delta", text=text)
                finish = fin or finish
                usage = u or usage
        finally:
            await resp.aclose()
        if usage:
            yield StreamEvent("usage", usage=usage)
        yield StreamEvent("done", finish_reason=finish)
