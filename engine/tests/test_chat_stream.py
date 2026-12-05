"""POST /chat/stream (SSE) with mocked providers. No network, no real keys."""
import asyncio
import json

import httpx
import pytest

from tests.test_chat_api import KEY_G, env, post  # noqa: F401  (env is a fixture)


def gchunk(text="", finish=None, **extra):
    c = {"candidates": [{"content": {"parts": [{"text": text}]}, **({"finishReason": finish} if finish else {})}]}
    c.update(extra)
    return c


def sse_body(chunks):
    return "".join(f"data: {json.dumps(c)}\n\n" for c in chunks).encode()


class StreamCalls:
    def __init__(self, chunks=None, status=200, ds_text=None, nonstream_text="x"):
        self.chunks, self.status, self.ds_text, self.nonstream_text = chunks, status, ds_text, nonstream_text
        self.bodies: list[str] = []
        self.hosts: list[str] = []

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.bodies.append(req.content.decode())
        self.hosts.append(req.url.host)
        if "deepseek" in req.url.host:
            lines = [{"choices": [{"delta": {"content": t}, "finish_reason": None}]} for t in (self.ds_text or [])]
            lines.append({"choices": [{"delta": {}, "finish_reason": "stop"}]})
            body = "".join(f"data: {json.dumps(x)}\n\n" for x in lines) + "data: [DONE]\n\n"
            return httpx.Response(200, content=body.encode(), headers={"content-type": "text/event-stream"})
        if self.status != 200:
            return httpx.Response(self.status, json={"error": {"message": "boom"}})
        if "streamGenerateContent" in str(req.url):
            return httpx.Response(200, content=sse_body(self.chunks or []), headers={"content-type": "text/event-stream"})
        return httpx.Response(200, json=gchunk(self.nonstream_text, "STOP"))


def parse(text: str) -> list[tuple[str, dict]]:
    out = []
    for block in text.strip().split("\n\n"):
        ev, data = None, None
        for line in block.splitlines():
            if line.startswith("event: "):
                ev = line[7:]
            elif line.startswith("data: "):
                data = json.loads(line[6:])
        if ev:
            out.append((ev, data))
    return out


def stream(c, auth, vp, message="What is paging?", **kw):
    return c.post("/chat/stream", headers=auth, json={"vault_path": vp, "message": message, **kw})


def history(c, auth, vp):
    return c.get("/chat/history", params={"vault_path": vp}, headers=auth).json()["conversations"]


def test_stream_happy_path_events_and_final_validation(env):
    calls = StreamCalls([gchunk("Paging divides "), gchunk("memory into pages [S1]. Fake [S99]."),
                         gchunk("", "STOP", usageMetadata={"promptTokenCount": 10, "candidatesTokenCount": 5})])
    app, c, auth, _, vp = env(calls)
    r = stream(c, auth, vp)
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/event-stream")
    assert r.headers["cache-control"] == "no-cache" and KEY_G not in r.text
    ev = parse(r.text)
    names = [n for n, _ in ev]
    assert names[0] == "meta" and names[-1] == "done" and names.count("delta") == 2 and "error" not in names
    meta, done = ev[0][1], ev[-1][1]
    assert meta["provider"] == "gemini" and meta["model"] == "gem-test" and meta["sent"]
    raw = "".join(d["text"] for n, d in ev if n == "delta")
    assert "[S99]" in raw and "S99" not in done["answer"]  # live text is raw; the final answer is validated
    assert done["citations"] and done["usage"] == {"prompt_tokens": 10, "completion_tokens": 5}
    assert done["provider"] == "gemini" and done["finish_reason"] == "STOP"
    h = c.get(f"/chat/history/{done['conversation_id']}", params={"vault_path": vp}, headers=auth).json()
    assert [m["role"] for m in h["messages"]] == ["user", "assistant"] and h["messages"][1]["content"] == done["answer"]
    assert "Round robin" not in calls.bodies[0]


def test_pre_stream_errors_are_plain_http_errors_and_save_nothing(env):
    app, c, auth, calls, vp = env(StreamCalls([gchunk("x")]), allowed_providers=[])
    r = stream(c, auth, vp)
    assert r.status_code == 403 and r.headers["content-type"].startswith("application/json")
    assert r.json()["error"]["code"] == "provider_not_approved" and calls.bodies == []
    app, c, auth, calls, vp = env(StreamCalls(status=503))
    r = stream(c, auth, vp)
    assert r.status_code == 503 and r.json()["error"]["code"] == "provider_unavailable" and history(c, auth, vp) == []
    assert stream(c, auth, vp, conversation_id="nope").status_code == 404
    assert stream(c, auth, vp, folders=["../x"]).status_code == 422
    assert c.post("/chat/stream", json={"vault_path": vp, "message": "x"}).status_code == 401


def test_no_evidence_streams_fixed_message_without_model_call(env):
    app, c, auth, calls, vp = env(StreamCalls([gchunk("never")]))
    ev = parse(stream(c, auth, vp, "chromodynamics gluons").text)
    assert [n for n, _ in ev] == ["meta", "delta", "done"] and calls.bodies == []
    assert ev[-1][1]["no_evidence"] and ev[-1][1]["provider"] is None and "couldn't find enough" in ev[1][1]["text"]
    assert len(history(c, auth, vp)) == 1


def test_mid_stream_error_becomes_error_event_and_nothing_saved(env):
    chunks = [gchunk("Partial answer "), {"promptFeedback": {"blockReason": "SAFETY"}}]
    app, c, auth, calls, vp = env(StreamCalls(chunks))
    ev = parse(stream(c, auth, vp).text)
    names = [n for n, _ in ev]
    assert names[0] == "meta" and "delta" in names and names[-1] == "error" and "done" not in names
    assert ev[-1][1]["code"] == "blocked_by_provider"
    assert history(c, auth, vp) == []


def test_empty_answer_is_an_error_not_a_saved_message(env):
    app, c, auth, calls, vp = env(StreamCalls([gchunk("", "SAFETY")]))
    ev = parse(stream(c, auth, vp).text)
    assert ev[-1][0] == "error" and ev[-1][1]["code"] == "empty_response" and history(c, auth, vp) == []
    app, c, auth, calls, vp = env(StreamCalls(nonstream_text="   "))
    r = post(c, auth, vp)
    assert r.status_code == 502 and r.json()["error"]["code"] == "empty_response" and history(c, auth, vp) == []


def test_cut_off_answer_gets_a_warning(env):
    app, c, auth, calls, vp = env(StreamCalls([gchunk("Pages [S1]", "MAX_TOKENS")]))
    done = parse(stream(c, auth, vp).text)[-1][1]
    assert any("cut off" in w for w in done["warnings"])


def test_visible_fallback_event_and_provider_reported(env):
    calls = StreamCalls(status=503, ds_text=["Pages ", "[S1]."])
    app, c, auth, _, vp = env(calls, fallback_provider="deepseek", fallback_model="ds-test", free_only=False,
                              paid_requests_approved=True, allowed_providers=["gemini", "deepseek"])
    from app.security import secrets as keys
    keys.set_key("deepseek", "sk-abcdefghijklmnop1234")
    ev = parse(stream(c, auth, vp).text)
    names = [n for n, _ in ev]
    assert names[0] == "meta" and "fallback" in names and names[-1] == "done"
    fb = dict(ev)["fallback"]
    assert fb["from"] == "gemini" and fb["to"] == "deepseek" and fb["reason"] == "provider_unavailable"
    done = ev[-1][1]
    assert done["provider"] == "deepseek" and done["model"] == "ds-test" and done["citations"]


def test_fallback_to_unapproved_provider_reports_original_error(env):
    app, c, auth, calls, vp = env(StreamCalls(status=503), fallback_provider="deepseek", fallback_model="ds-test")
    r = stream(c, auth, vp)
    assert r.status_code == 503 and "deepseek.com" not in " ".join(calls.hosts)


def test_client_disconnect_saves_nothing_and_closes_cleanly(env, vault):
    calls = StreamCalls([gchunk("Paging "), gchunk("divides memory [S1].", "STOP")])
    app, c, auth, _, vp = env(calls)
    mgr = app.state.indexes.get(vp)
    from app.rag.chat import ChatInput

    async def run():
        agen = app.state.chat.stream(mgr, ChatInput(message="What is paging?"))
        got = []
        async for ev in agen:
            got.append(ev["event"])
            if ev["event"] == "delta":
                break
        await agen.aclose()  # what Starlette does when the client goes away
        return got

    assert asyncio.run(run())[-1] == "delta"
    assert history(c, auth, vp) == []


def test_cors_preflight_for_stream_allows_obsidian_only(env):
    app, c, auth, calls, vp = env()
    hdr = {"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type"}
    ok = c.options("/chat/stream", headers={"Origin": "app://obsidian.md", **hdr})
    assert ok.status_code == 200 and ok.headers.get("access-control-allow-origin") == "app://obsidian.md"
    bad = c.options("/chat/stream", headers={"Origin": "https://evil.example", **hdr})
    assert bad.headers.get("access-control-allow-origin") is None
    patch = c.options("/chat/history/x", headers={"Origin": "app://obsidian.md", "Access-Control-Request-Method": "PATCH"})
    assert "PATCH" in patch.headers.get("access-control-allow-methods", "")
