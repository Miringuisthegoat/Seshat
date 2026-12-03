import time


def vp(vault):
    return {"vault_path": str(vault)}


def wait_idle(client, auth, vault):
    for _ in range(300):
        st = client.get("/index/status", params=vp(vault), headers=auth).json()
        if st["state"] == "idle" and st["last_result"]:
            return st
        time.sleep(0.02)
    raise AssertionError("indexing did not finish")


def test_requires_token(client, vault):
    assert client.post("/index/sync", json=vp(vault)).status_code == 401
    assert client.get("/index/status", params=vp(vault)).status_code == 401


def test_invalid_vault_rejected(client, auth, tmp_path):
    (tmp_path / "plain").mkdir()
    for path in (str(tmp_path / "plain"), str(tmp_path / "nope"), "../.."):
        r = client.post("/index/scan", json={"vault_path": path}, headers=auth)
        assert r.status_code == 400 and r.json()["error"]["code"] == "invalid_vault"
    assert client.post("/index/scan", json={"vault_path": ""}, headers=auth).status_code == 422


def test_scan_sync_status_files_and_search(client, auth, vault):
    scan = client.post("/index/scan", json=vp(vault), headers=auth).json()
    assert scan["new"] == 3 and len(scan["samples"]["new"]) == 3
    r = client.post("/index/sync", json=vp(vault), headers=auth)
    assert r.status_code == 202
    st = wait_idle(client, auth, vault)
    assert st["last_result"] == "completed" and st["counts"]["files"] == 3
    files = client.get("/index/files", params=vp(vault), headers=auth).json()
    assert [f["status"] for f in files] == ["indexed"] * 3
    res = client.post("/index/keyword-search", json={**vp(vault), "query": "thrashing", "k": 3}, headers=auth).json()
    assert res["results"][0]["path"] == "Daystar/SIT 101/Virtual Memory.md"
    assert client.post("/index/scan", json=vp(vault), headers=auth).json()["unchanged"] == 3


def test_controls_when_idle_and_status_in_engine_status(client, auth, vault):
    for action in ("pause", "resume", "cancel"):
        r = client.post(f"/index/{action}", json=vp(vault), headers=auth)
        assert r.status_code == 409 and r.json()["error"]["code"] == "index_not_running"
    assert client.get("/status", headers=auth).json()["indexing"]["state"] == "idle"


def test_indexing_disabled_setting_blocks_sync(client, auth, vault):
    s = client.get("/settings", headers=auth).json()
    client.put("/settings", json={**s, "indexing_enabled": False}, headers=auth)
    r = client.post("/index/sync", json=vp(vault), headers=auth)
    assert r.status_code == 409 and r.json()["error"]["code"] == "indexing_disabled"


def test_rebuild_endpoint(client, auth, vault):
    client.post("/index/sync", json=vp(vault), headers=auth)
    wait_idle(client, auth, vault)
    assert client.post("/index/rebuild", json=vp(vault), headers=auth).status_code == 202
    assert wait_idle(client, auth, vault)["counts"]["files"] == 3
