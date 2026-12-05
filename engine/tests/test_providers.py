"""Gemini + DeepSeek adapters against mocked HTTP. No network, no real keys."""
import asyncio
import json

import httpx
import pytest

from app.providers.base import ChatMessage, GenParams, ProviderError, iter_sse_data
from app.providers.deepseek import DeepSeekProvider
from app.providers.gemini import GeminiProvider

KEY_G = "AIzaSyA1234567890abcdefghijklmnopqrstu"
KEY_D = "sk-abcdefghijklmnop1234"
MSGS = [ChatMessage(role="system", content="SYS"), ChatMessage(role="user", content="hi"),
        ChatMessage(role="assistant", content="yo"), ChatMessage(role="user", content="q1"),
        ChatMessage(role="user", content="q2")]
P = GenParams(model="test-model", temperature=0.2, max_output_tokens=100)


def run(coro):
    return asyncio.run(coro)


def make(cls, key, handler, **kw):
    sleeps: list[float] = []

    async def sleep(d):
        sleeps.append(d)

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return cls(key, client, sleep=sleep, **kw), sleeps


def sse(*chunks: str) -> httpx.Response:
    body = "".join(f"data: {c}\n\n" for c in chunks)
    return httpx.Response(200, content=body.encode(), headers={"content-type": "text/event-stream"})


async def collect(gen):
    return [e async for e in gen]


# ---------- SSE ----------
def test_sse_parser_handles_comments_multiline_crlf():
    raw = b": keepalive\r\ndata: a\r\n\r\ndata: b1\r\ndata: b2\r\n\r\ndata:c\n\n"

    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, content=raw))) as c:
            r = await c.send(c.build_request("GET", "http://x"), stream=True)
            return [d async for d in iter_sse_data(r)]

    assert run(go()) == ["a", "b1\nb2", "c"]


# ---------- Gemini ----------
def test_gemini_request_shape_and_key_in_header_only():
    seen = {}

    def h(req: httpx.Request):
        seen["url"], seen["headers"], seen["body"] = str(req.url), req.headers, json.loads(req.content)
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [
            {"text": "ans", "thought": False}, {"text": "hidden thoughts", "thought": True}]}, "finishReason": "STOP"}],
            "usageMetadata": {"promptTokenCount": 7, "candidatesTokenCount": 3}})

    p, _ = make(GeminiProvider, KEY_G, h)
    g = run(p.generate(MSGS, P))
    assert g.text == "ans" and g.usage.prompt_tokens == 7 and g.usage.completion_tokens == 3 and g.finish_reason == "STOP"
    assert seen["url"].endswith("/v1beta/models/test-model:generateContent")
    assert KEY_G not in seen["url"] and seen["headers"]["x-goog-api-key"] == KEY_G
    b = seen["body"]
    assert b["systemInstruction"]["parts"][0]["text"] == "SYS"
    assert [c["role"] for c in b["contents"]] == ["user", "model", "user"]  # consecutive user turns merged
    assert b["contents"][2]["parts"][0]["text"] == "q1\n\nq2"
    assert b["generationConfig"] == {"temperature": 0.2, "maxOutputTokens": 100}


def test_gemini_stream():
    def h(req):
        assert req.url.params["alt"] == "sse" and "streamGenerateContent" in req.url.path
        return sse(json.dumps({"candidates": [{"content": {"parts": [{"text": "Hel"}]}}]}),
                   json.dumps({"candidates": [{"content": {"parts": [{"text": "lo"}, {"text": "x", "thought": True}]},
                                               "finishReason": "STOP"}],
                               "usageMetadata": {"promptTokenCount": 5, "candidatesTokenCount": 2}}))

    p, _ = make(GeminiProvider, KEY_G, h)
    ev = run(collect(p.stream(MSGS, P)))
    assert "".join(e.text for e in ev if e.kind == "delta") == "Hello"
    assert [e.kind for e in ev][-2:] == ["usage", "done"] and ev[-1].finish_reason == "STOP"
    assert ev[-2].usage.completion_tokens == 2


def test_gemini_blocked_prompt():
    p, _ = make(GeminiProvider, KEY_G, lambda r: httpx.Response(200, json={"promptFeedback": {"blockReason": "SAFETY"}}))
    with pytest.raises(ProviderError) as e:
        run(p.generate(MSGS, P))
    assert e.value.code == "blocked_by_provider"


def test_gemini_list_models_filters_and_paginates():
    pages = iter([
        {"models": [{"name": "models/a-1", "displayName": "A", "inputTokenLimit": 100, "outputTokenLimit": 10,
                     "supportedGenerationMethods": ["generateContent"]},
                    {"name": "models/embed", "supportedGenerationMethods": ["embedContent"]}], "nextPageToken": "t2"},
        {"models": [{"name": "models/b-2", "supportedGenerationMethods": ["generateContent", "countTokens"]}]},
    ])
    p, _ = make(GeminiProvider, KEY_G, lambda r: httpx.Response(200, json=next(pages)))
    ms = run(p.list_models())
    assert [m.id for m in ms] == ["a-1", "b-2"] and ms[0].label == "A" and ms[0].input_token_limit == 100


@pytest.mark.parametrize("status,body,code,retryable", [
    (400, {"error": {"message": "API key not valid. Please pass a valid API key."}}, "auth_failed", False),
    (400, {"error": {"message": "bad field"}}, "invalid_request", False),
    (403, {"error": {"message": "denied"}}, "auth_failed", False),
    (404, {"error": {"message": "model not found"}}, "model_not_found", False),
])
def test_gemini_no_retry_errors(status, body, code, retryable):
    calls = []
    p, sleeps = make(GeminiProvider, KEY_G, lambda r: (calls.append(1), httpx.Response(status, json=body))[1])
    with pytest.raises(ProviderError) as e:
        run(p.generate(MSGS, P))
    assert e.value.code == code and e.value.retryable is retryable and len(calls) == 1 and sleeps == []


def test_retry_then_success_on_503():
    calls = []

    def h(r):
        calls.append(1)
        if len(calls) < 3:
            return httpx.Response(503, json={"error": {"message": "overloaded"}})
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "ok"}]}}]})

    p, sleeps = make(GeminiProvider, KEY_G, h)
    assert run(p.generate(MSGS, P)).text == "ok" and len(calls) == 3 and sleeps == [1.0, 2.0]


def test_retries_are_bounded():
    calls = []
    p, _ = make(GeminiProvider, KEY_G, lambda r: (calls.append(1), httpx.Response(500, json={}))[1])
    with pytest.raises(ProviderError) as e:
        run(p.generate(MSGS, P))
    assert e.value.code == "provider_unavailable" and len(calls) == 3


def test_gemini_429_retry_delay_from_body_and_long_wait_not_retried():
    short = {"error": {"message": "slow down", "details": [{"retryDelay": "2s"}]}}
    calls = []

    def h(r):
        calls.append(1)
        if len(calls) == 1:
            return httpx.Response(429, json=short)
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "ok"}]}}]})

    p, sleeps = make(GeminiProvider, KEY_G, h)
    assert run(p.generate(MSGS, P)).text == "ok" and sleeps == [2.0]

    long = {"error": {"message": "quota", "details": [{"retryDelay": "3600s"}]}}
    calls.clear()
    p2, sleeps2 = make(GeminiProvider, KEY_G, lambda r: (calls.append(1), httpx.Response(429, json=long))[1])
    with pytest.raises(ProviderError) as e:
        run(p2.generate(MSGS, P))
    assert e.value.code == "rate_limited" and e.value.retry_after == 3600 and len(calls) == 1 and sleeps2 == []


def test_retry_after_header_honoured():
    calls = []

    def h(r):
        calls.append(1)
        return httpx.Response(429, headers={"retry-after": "4"}, json={}) if len(calls) == 1 else \
            httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "ok"}]}}]})

    p, sleeps = make(GeminiProvider, KEY_G, h)
    run(p.generate(MSGS, P))
    assert sleeps == [4.0]


def test_timeout_and_network_errors_mapped_and_retried():
    calls = []

    def h(r):
        calls.append(1)
        raise httpx.ReadTimeout("slow", request=r)

    p, _ = make(GeminiProvider, KEY_G, h)
    with pytest.raises(ProviderError) as e:
        run(p.generate(MSGS, P))
    assert e.value.code == "timeout" and len(calls) == 3


def test_errors_never_leak_key():
    p, _ = make(GeminiProvider, KEY_G, lambda r: httpx.Response(404, json={"error": {"message": f"bad key {KEY_G}"}}))
    with pytest.raises(ProviderError) as e:
        run(p.generate(MSGS, P))
    assert KEY_G not in e.value.message and KEY_G not in str(e.value)


@pytest.mark.parametrize("model", ["../x", "a/b", "a b", "", "m?key=1", "a" * 130])
def test_model_id_validated(model):
    p, _ = make(GeminiProvider, KEY_G, lambda r: httpx.Response(200, json={}))
    with pytest.raises(ProviderError) as e:
        run(p.generate(MSGS, GenParams.model_construct(model=model, temperature=0.1, max_output_tokens=10)))
    assert e.value.code == "invalid_model"


def test_stream_error_before_first_byte_is_raised():
    p, _ = make(GeminiProvider, KEY_G, lambda r: httpx.Response(403, json={"error": {"message": "no"}}))
    with pytest.raises(ProviderError) as e:
        run(collect(p.stream(MSGS, P)))
    assert e.value.code == "auth_failed"


# ---------- DeepSeek ----------
def test_deepseek_generate_shape():
    seen = {}

    def h(req):
        seen["url"], seen["auth"], seen["body"] = str(req.url), req.headers["authorization"], json.loads(req.content)
        return httpx.Response(200, json={"choices": [{"message": {"content": "ans", "reasoning_content": "secret cot"},
                                                      "finish_reason": "stop"}],
                                         "usage": {"prompt_tokens": 9, "completion_tokens": 4}})

    p, _ = make(DeepSeekProvider, KEY_D, h)
    g = run(p.generate(MSGS, P))
    assert g.text == "ans" and "secret" not in g.text and g.usage.prompt_tokens == 9
    assert seen["url"] == "https://api.deepseek.com/chat/completions" and seen["auth"] == f"Bearer {KEY_D}"
    assert seen["body"]["model"] == "test-model" and seen["body"]["max_tokens"] == 100 and seen["body"]["stream"] is False
    assert seen["body"]["messages"][0] == {"role": "system", "content": "SYS"}


def test_deepseek_stream_skips_reasoning_and_reads_usage():
    def h(req):
        assert json.loads(req.content)["stream_options"] == {"include_usage": True}
        return sse(json.dumps({"choices": [{"delta": {"reasoning_content": "thinking"}}]}),
                   json.dumps({"choices": [{"delta": {"content": "Hi"}}]}),
                   json.dumps({"choices": [{"delta": {"content": " there"}, "finish_reason": "stop"}]}),
                   json.dumps({"choices": [], "usage": {"prompt_tokens": 3, "completion_tokens": 2}}),
                   "[DONE]")

    p, _ = make(DeepSeekProvider, KEY_D, h)
    ev = run(collect(p.stream(MSGS, P)))
    assert "".join(e.text for e in ev if e.kind == "delta") == "Hi there"
    assert ev[-1].kind == "done" and ev[-1].finish_reason == "stop" and ev[-2].usage.prompt_tokens == 3


def test_deepseek_errors():
    for status, code in [(401, "auth_failed"), (402, "insufficient_balance"), (422, "invalid_request"), (404, "model_not_found")]:
        p, _ = make(DeepSeekProvider, KEY_D, lambda r, s=status: httpx.Response(s, json={"error": {"message": "x"}}))
        with pytest.raises(ProviderError) as e:
            run(p.generate(MSGS, P))
        assert e.value.code == code and not e.value.retryable


def test_deepseek_429_retries_then_raises():
    calls = []
    p, _ = make(DeepSeekProvider, KEY_D, lambda r: (calls.append(1), httpx.Response(429, json={}))[1])
    with pytest.raises(ProviderError) as e:
        run(p.generate(MSGS, P))
    assert e.value.code == "rate_limited" and len(calls) == 3


def test_deepseek_list_models():
    p, _ = make(DeepSeekProvider, KEY_D, lambda r: httpx.Response(200, json={"data": [{"id": "m1"}, {"id": "m2"}]}))
    assert [m.id for m in run(p.list_models())] == ["m1", "m2"]
