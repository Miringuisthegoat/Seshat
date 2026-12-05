"""ProviderService (fallback) and the /providers endpoints, with mocked transports."""
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.providers.base import ChatMessage, ProviderError

import asyncio

KEY_G = "AIzaSyA1234567890abcdefghijklmnopqrstu"
KEY_D = "sk-abcdefghijklmnop1234"
MSG = [ChatMessage(role="user", content="hello")]


def gem_ok(text="G-ans"):
    return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": text}]}}]})


def ds_ok(text="D-ans"):
    return httpx.Response(200, json={"choices": [{"message": {"content": text}}]})


def setup(tmp_path, fake_keyring, handler, **settings):
    app = create_app(tmp_path)
    for k, v in settings.items():
        setattr(app.state.settings, k, v)
    app.state.providers.set_transport(httpx.MockTransport(handler))

    async def nosleep(_):
        pass

    app.state.providers.provider_kwargs = {"sleep": nosleep}
    fake_keyring.store[("Seshat", "gemini")] = KEY_G
    fake_keyring.store[("Seshat", "deepseek")] = KEY_D
    return app, TestClient(app), {"Authorization": f"Bearer {app.state.token}"}


def test_models_endpoint_marks_pricing_and_leaks_nothing(tmp_path, fake_keyring):
    h = lambda r: httpx.Response(200, json={"models": [{"name": "models/g1", "supportedGenerationMethods": ["generateContent"]}]})
    _, c, auth = setup(tmp_path, fake_keyring, h)
    r = c.get("/providers/models", params={"provider": "gemini"}, headers=auth)
    assert r.status_code == 200 and r.json()["models"][0]["pricing"] == "unknown" and KEY_G not in r.text
    assert c.get("/providers/models", params={"provider": "nope"}, headers=auth).status_code == 404
    assert c.get("/providers/models", params={"provider": "gemini"}).status_code == 401


def test_models_requires_key(tmp_path, fake_keyring):
    _, c, auth = setup(tmp_path, fake_keyring, lambda r: httpx.Response(200, json={}))
    fake_keyring.store.clear()
    r = c.get("/providers/models", params={"provider": "deepseek"}, headers=auth)
    assert r.status_code == 400 and r.json()["error"]["code"] == "no_api_key"


def test_provider_auth_error_is_never_401(tmp_path, fake_keyring):
    _, c, auth = setup(tmp_path, fake_keyring, lambda r: httpx.Response(401, json={"error": {"message": "bad"}}))
    r = c.get("/providers/models", params={"provider": "deepseek"}, headers=auth)
    assert r.status_code == 502 and r.json()["error"]["code"] == "auth_failed"


def test_test_endpoint_connection_only_makes_no_generation_call(tmp_path, fake_keyring):
    paths = []
    h = lambda r: (paths.append(r.url.path), httpx.Response(200, json={"data": [{"id": "m"}]}))[1]
    _, c, auth = setup(tmp_path, fake_keyring, h)
    r = c.post("/providers/test", json={"provider": "deepseek"}, headers=auth)
    assert r.status_code == 200 and r.json()["models_count"] == 1 and "generation" not in r.json()
    assert paths == ["/models"]


def test_test_prompt_blocked_by_free_only_before_any_request(tmp_path, fake_keyring):
    calls = []
    h = lambda r: (calls.append(r.url.path), httpx.Response(200, json={"data": [{"id": "m"}]}))[1]
    _, c, auth = setup(tmp_path, fake_keyring, h)
    r = c.post("/providers/test", json={"provider": "deepseek", "model": "m", "send_test_prompt": True}, headers=auth)
    assert r.status_code == 403 and r.json()["error"]["code"] == "free_only_blocked"
    assert calls == ["/models"]  # no chat/completions request was made


def test_test_prompt_allowed_for_attested_free_gemini(tmp_path, fake_keyring):
    def h(r):
        if r.url.path.endswith("/models"):
            return httpx.Response(200, json={"models": []})
        return gem_ok("OK")

    _, c, auth = setup(tmp_path, fake_keyring, h, gemini_free_tier_key=True)
    r = c.post("/providers/test", json={"provider": "gemini", "model": "g1", "send_test_prompt": True}, headers=auth)
    assert r.status_code == 200 and r.json()["generation"]["text"] == "OK"


def test_providers_listing_flags(tmp_path, fake_keyring):
    _, c, auth = setup(tmp_path, fake_keyring, lambda r: gem_ok(), gemini_free_tier_key=True, allowed_providers=["gemini"])
    items = {p["id"]: p for p in c.get("/providers", headers=auth).json()}
    assert items["gemini"]["implemented"] and items["gemini"]["pricing_class"] == "free" and items["gemini"]["allowed_to_receive_content"]
    assert items["deepseek"]["pricing_class"] == "paid" and not items["deepseek"]["allowed_to_receive_content"]
    assert KEY_G not in json.dumps(items)


def test_settings_new_fields_validate(tmp_path, fake_keyring):
    _, c, auth = setup(tmp_path, fake_keyring, lambda r: gem_ok())
    body = c.get("/settings", headers=auth).json()
    assert body["gemini_free_tier_key"] is False and body["fallback_model"] == ""
    assert c.put("/settings", json={**body, "gemini_free_tier_key": True, "fallback_provider": "deepseek", "fallback_model": "m"},
                 headers=auth).status_code == 200


# ----- service: guard + fallback -----
def test_service_blocks_before_network(tmp_path, fake_keyring):
    calls = []
    app, *_ = setup(tmp_path, fake_keyring, lambda r: (calls.append(1), gem_ok())[1], model="g1")
    with pytest.raises(ProviderError) as e:
        asyncio.run(app.state.providers.generate(MSG))
    assert e.value.code == "provider_not_approved" and calls == []


def test_fallback_used_visibly_when_primary_unavailable(tmp_path, fake_keyring):
    def h(r):
        return httpx.Response(503, json={}) if "googleapis" in str(r.url) else ds_ok()

    app, *_ = setup(tmp_path, fake_keyring, h, model="g1", gemini_free_tier_key=True, allowed_providers=["gemini", "deepseek"],
                    fallback_provider="deepseek", fallback_model="d1", free_only=False, paid_requests_approved=True)
    g = asyncio.run(app.state.providers.generate(MSG))
    assert g.provider == "deepseek" and g.text == "D-ans"

    # stream: primary 503 -> explicit fallback event first (the mocked DeepSeek reply is not SSE, so ignore what follows)
    events = []

    async def go():
        try:
            async for e in app.state.providers.stream(MSG):
                events.append(e)
        except Exception:
            pass

    asyncio.run(go())
    assert events and events[0].kind == "fallback" and events[0].info["to"] == "deepseek"


def test_fallback_not_used_if_not_approved(tmp_path, fake_keyring):
    calls = []

    def h(r):
        calls.append(str(r.url))
        return httpx.Response(503, json={})

    app, *_ = setup(tmp_path, fake_keyring, h, model="g1", gemini_free_tier_key=True, allowed_providers=["gemini"],
                    fallback_provider="deepseek", fallback_model="d1")
    with pytest.raises(ProviderError) as e:
        asyncio.run(app.state.providers.generate(MSG))
    assert e.value.code == "provider_unavailable" and not any("deepseek" in c for c in calls)


def test_no_fallback_on_auth_or_billing_errors(tmp_path, fake_keyring):
    calls = []

    def h(r):
        calls.append(str(r.url))
        return httpx.Response(403, json={"error": {"message": "x"}})

    app, *_ = setup(tmp_path, fake_keyring, h, model="g1", gemini_free_tier_key=True, allowed_providers=["gemini", "deepseek"],
                    fallback_provider="deepseek", fallback_model="d1", free_only=False, paid_requests_approved=True)
    with pytest.raises(ProviderError) as e:
        asyncio.run(app.state.providers.generate(MSG))
    assert e.value.code == "auth_failed" and not any("deepseek" in c for c in calls)


def test_stream_never_switches_provider_after_partial_output(tmp_path, fake_keyring):
    def h(r):
        body = 'data: {"candidates":[{"content":{"parts":[{"text":"par"}]}}]}\n\n'
        return httpx.Response(200, content=body.encode())  # stream ends without a finish; no error -> done

    app, *_ = setup(tmp_path, fake_keyring, h, model="g1", gemini_free_tier_key=True, allowed_providers=["gemini"])
    events = []

    async def go():
        async for e in app.state.providers.stream(MSG):
            events.append(e.kind)

    asyncio.run(go())
    assert events == ["delta", "done"]
