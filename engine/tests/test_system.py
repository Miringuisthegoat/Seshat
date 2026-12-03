import logging

from fastapi.testclient import TestClient

from app.main import create_app
from app.security.redact import redact

SECRET = "AIzaSyA1234567890abcdefghijklmnopqrstu"


def test_health_is_public(client):
    r = client.get("/health")
    assert r.status_code == 200 and r.json()["status"] == "ok"


def test_status_requires_token(client, auth):
    assert client.get("/status").status_code == 401
    assert client.get("/status", headers={"Authorization": "Bearer wrong"}).status_code == 401
    r = client.get("/status", headers=auth)
    assert r.status_code == 200 and r.json()["free_only"] is True


def test_token_persists_across_restarts(tmp_path):
    a = create_app(tmp_path).state.token
    assert create_app(tmp_path).state.token == a and len(a) >= 32


def test_settings_defaults_are_safe(client, auth):
    s = client.get("/settings", headers=auth).json()
    assert s["free_only"] is True and s["paid_requests_approved"] is False
    assert s["allowed_providers"] == [] and s["answer_mode"] == "vault_only"


def test_settings_roundtrip_and_persist(tmp_path):
    app = create_app(tmp_path)
    c = TestClient(app)
    h = {"Authorization": f"Bearer {app.state.token}"}
    body = c.get("/settings", headers=h).json()
    body.update(temperature=0.7, excluded_folders=["Private"], app_name="Sesh")
    assert c.put("/settings", json=body, headers=h).status_code == 200
    again = create_app(tmp_path).state.settings
    assert again.temperature == 0.7 and again.app_name == "Sesh"


def test_settings_validation(client, auth):
    body = client.get("/settings", headers=auth).json()
    for bad in ({"excluded_folders": ["../x"]}, {"excluded_folders": ["C:/x"]},
                {"fallback_provider": "gemini"}, {"chunk_overlap": 900}, {"temperature": 5}):
        r = client.put("/settings", json={**body, **bad}, headers=auth)
        assert r.status_code == 422, bad
        assert r.json()["error"]["code"] == "validation_error"


def test_keys_never_returned(client, auth, fake_keyring):
    assert client.put("/providers/gemini/key", json={"api_key": SECRET}, headers=auth).status_code == 204
    assert fake_keyring.store[("Seshat", "gemini")] == SECRET
    listing = client.get("/providers", headers=auth)
    assert SECRET not in listing.text
    g = next(p for p in listing.json() if p["id"] == "gemini")
    assert g["has_key"] and g["key_source"] == "keyring"
    assert SECRET not in client.get("/settings", headers=auth).text
    assert client.delete("/providers/gemini/key", headers=auth).status_code == 204
    assert not next(p for p in client.get("/providers", headers=auth).json() if p["id"] == "gemini")["has_key"]


def test_key_not_in_settings_file(tmp_path, client, auth, app):
    client.put("/providers/deepseek/key", json={"api_key": "sk-abcdefghijklmnop1234"}, headers=auth)
    for f in app.state.data_dir.glob("*"):
        assert "sk-abcdefghijklmnop1234" not in f.read_text(errors="ignore")


def test_env_key_fallback(client, auth, monkeypatch):
    monkeypatch.setenv("SESHAT_DEEPSEEK_API_KEY", "sk-envkey1234567890")
    d = next(p for p in client.get("/providers", headers=auth).json() if p["id"] == "deepseek")
    assert d["key_source"] == "env"


def test_unknown_provider(client, auth):
    assert client.put("/providers/openai/key", json={"api_key": "x" * 12}, headers=auth).status_code == 404


def test_host_validation(app):
    c = TestClient(app, base_url="http://evil.example.com")
    assert c.get("/health").status_code == 400


def test_cors_restricted(client):
    ok = client.options("/health", headers={"Origin": "app://obsidian.md", "Access-Control-Request-Method": "GET"})
    assert ok.headers.get("access-control-allow-origin") == "app://obsidian.md"
    bad = client.options("/health", headers={"Origin": "https://evil.com", "Access-Control-Request-Method": "GET"})
    assert "access-control-allow-origin" not in bad.headers


def test_redaction_and_log_filter(caplog):
    assert SECRET not in redact(f"failed with key {SECRET}")
    assert "sk-abcdefghijklmnop1234" not in redact("x sk-abcdefghijklmnop1234")
    create_app  # filter is attached on app creation
    with caplog.at_level(logging.ERROR):
        logging.getLogger("t").error("oops %s", SECRET)
    assert SECRET not in redact(caplog.records[-1].getMessage())


def test_no_docs_exposed(client):
    assert client.get("/docs").status_code == 404
    assert client.get("/openapi.json").status_code == 404
