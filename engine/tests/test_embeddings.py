import shutil
import threading
import time
from collections import namedtuple

import pytest

from app.embeddings.service import EmbeddingService
from app.indexing.registry import ManagerRegistry
from app.models.settings import AppSettings
from app.storage.vector_store import VectorStore


@pytest.fixture
def settings():
    return AppSettings(embeddings_enabled=True, embedding_batch_size=2)


@pytest.fixture
def svc(tmp_path, settings, fake):
    def factory(allow_download):
        fake.downloads_allowed.append(allow_download)
        return fake
    return EmbeddingService(tmp_path / "data", lambda: settings, factory=factory)


@pytest.fixture
def installed(svc):
    svc.start_download()
    svc.join(5)
    assert svc.is_installed()
    return svc


@pytest.fixture
def mgr(vault, tmp_path, settings, installed):
    return ManagerRegistry(tmp_path / "data", lambda: settings, installed).get(str(vault))


def run(m, rebuild=False):
    m.start_sync(rebuild)
    m.join(15)
    return m.status()


def bump(path):
    st = path.stat()
    import os
    os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns + 5 * 10**9))


def test_vector_store_roundtrip_and_injection_guard(tmp_path):
    vs = VectorStore(tmp_path / "lance")
    assert vs.count() == 0 and vs.search([1.0, 0.0, 0.0], 3) == []
    vs.add(["aaaaaaaa", "bbbbbbbb", "cccccccc"], [[1, 0, 0], [0, 1, 0], [0.9, 0.1, 0]])
    top = vs.search([1, 0, 0], 2)
    assert [h["chunk_id"] for h in top] == ["aaaaaaaa", "cccccccc"] and top[0]["score"] == pytest.approx(1.0, abs=1e-3)
    vs.delete(["x' OR 1=1 --"])  # never interpolated
    assert vs.count() == 3
    vs.delete(["aaaaaaaa"])
    assert vs.count() == 2
    vs.reset()
    assert vs.count() == 0
    vs.add(["dddddddd"], [[0, 0, 1]])
    assert vs.count() == 1


def test_nothing_downloads_without_explicit_request(tmp_path, settings, fake):
    svc = EmbeddingService(tmp_path / "data", lambda: settings, factory=lambda allow: fake)
    assert not svc.is_installed() and svc.status()["state"] == "idle"
    with pytest.raises(RuntimeError):
        svc.get_embedder()


def test_download_installs_and_use_never_allows_download(svc, fake):
    svc.start_download()
    svc.join(5)
    st = svc.status()
    assert st["installed"] and st["dim"] == 256 and st["state"] == "idle"
    svc.get_embedder()
    assert fake.downloads_allowed == [True, False]  # only the explicit download may fetch files


def test_download_refused_when_disk_is_low(tmp_path, settings, fake, monkeypatch):
    svc = EmbeddingService(tmp_path / "data", lambda: settings, factory=lambda a: fake)
    Usage = namedtuple("Usage", "total used free")
    monkeypatch.setattr(shutil, "disk_usage", lambda p: Usage(10**12, 10**12 - 10**8, 10**8))
    with pytest.raises(OSError, match="Nothing was downloaded"):
        svc.start_download()
    assert not svc.is_installed() and fake.downloads_allowed == []


def test_download_failure_is_reported_and_redacted(tmp_path, settings):
    def boom(allow):
        raise ConnectionError("offline AIzaSyA1234567890abcdefghijklmnopqrstu")
    svc = EmbeddingService(tmp_path / "data", lambda: settings, factory=boom)
    svc.start_download()
    svc.join(5)
    st = svc.status()
    assert st["state"] == "error" and not st["installed"] and "AIza" not in st["error"]


def test_sync_skips_embedding_when_disabled_or_missing(vault, tmp_path, fake):
    s = AppSettings()  # embeddings_enabled False
    svc = EmbeddingService(tmp_path / "data", lambda: s, factory=lambda a: fake)
    m = ManagerRegistry(tmp_path / "data", lambda: s, svc).get(str(vault))
    st = run(m)
    assert st["embedding"]["skipped"] == "disabled" and st["counts"]["embedded"] == 0
    s.embeddings_enabled = True
    st = run(m)
    assert st["embedding"]["skipped"] == "model_not_installed" and fake.batches == []
    assert st["counts"]["files"] == 3  # indexing itself is unaffected


def test_embeds_all_chunks_in_small_batches_and_unloads(mgr, fake):
    st = run(mgr)
    assert st["last_result"] == "completed"
    assert st["counts"]["embedded"] == st["counts"]["chunks"] == mgr.vectors.count() == 6
    assert fake.batches == [2, 2, 2] and fake.unloaded >= 1
    assert st["embedding"]["pending"] == 0


def test_unchanged_resync_embeds_nothing(mgr, fake):
    run(mgr)
    fake.batches.clear()
    run(mgr)
    assert fake.batches == []


def test_modified_file_replaces_only_its_vectors(mgr, vault, fake):
    run(mgr)
    fake.batches.clear()
    p = vault / "Daystar/SIT 101/Processes.md"
    p.write_text("# Processes\n\n## Deadlock\nCircular wait.\n\n## Starvation\nLong jobs wait forever.\n", encoding="utf-8")
    bump(p)
    st = run(mgr)
    assert sum(fake.batches) == 2  # just the two new chunks
    assert st["counts"]["chunks"] == st["counts"]["embedded"] == mgr.vectors.count() == 7  # old vector removed
    hits = mgr.vectors.search(fake.embed_query("deadlock circular wait"), 1)
    assert mgr.db.chunks_by_ids([hits[0]["chunk_id"]])[hits[0]["chunk_id"]]["heading"] == "Deadlock"


def test_deleted_file_removes_vectors(mgr, vault):
    run(mgr)
    (vault / "Daystar/SIT 101/Virtual Memory.md").unlink()
    st = run(mgr)
    assert mgr.vectors.count() == st["counts"]["chunks"] == 4


def test_rename_keeps_vectors_without_reembedding(mgr, vault, fake):
    run(mgr)
    fake.batches.clear()
    (vault / "Daystar/SIT 101/Processes.md").rename(vault / "Daystar/SIT 101/Scheduling Notes.md")
    run(mgr)
    assert fake.batches == [] and mgr.vectors.count() == 6
    hit = mgr.vectors.search(fake.embed_query("round robin quantum"), 1)[0]
    assert mgr.db.chunks_by_ids([hit["chunk_id"]])[hit["chunk_id"]]["path"].endswith("Scheduling Notes.md")


def test_rebuild_resets_and_reembeds(mgr, fake):
    run(mgr)
    fake.batches.clear()
    st = run(mgr, rebuild=True)
    assert sum(fake.batches) == 6 and mgr.vectors.count() == st["counts"]["embedded"] == 6


def test_semantic_ranking_with_fake_model(mgr, fake):
    run(mgr)
    hit = mgr.vectors.search(fake.embed_query("what is a page fault"), 1)[0]
    assert mgr.db.chunks_by_ids([hit["chunk_id"]])[hit["chunk_id"]]["heading"] == "Page faults"


def test_cancel_during_embedding_then_resume_later(mgr, fake):
    fake.gate = threading.Event()
    mgr.start_sync()
    assert fake.started.wait(3)
    assert mgr.pause()
    fake.gate.set()
    for _ in range(300):
        if mgr.status()["state"] == "paused":
            break
        time.sleep(0.01)
    assert mgr.status()["state"] == "paused"
    assert mgr.cancel()
    mgr.join(10)
    st = mgr.status()
    assert st["last_result"] == "cancelled" and 0 < st["counts"]["embedded"] < st["counts"]["chunks"]
    assert mgr.vectors.count() == st["counts"]["embedded"]
    st = run(mgr)
    assert st["counts"]["embedded"] == st["counts"]["chunks"] == mgr.vectors.count() == 6


def test_mark_embedded_ignores_vanished_chunks(mgr):
    run(mgr)
    assert mgr.db.mark_embedded(["does-not-exist"]) == set()


def test_notes_untouched_by_embedding(mgr, vault):
    before = {p: p.read_bytes() for p in vault.rglob("*.md")}
    run(mgr)
    assert before == {p: p.read_bytes() for p in vault.rglob("*.md")}


# ---- API -------------------------------------------------------------------
def test_api_download_needs_confirmation_and_never_runs_real_model(client, auth, app, fake):
    app.state.embeddings._factory = lambda allow: fake
    assert client.get("/embeddings/status", headers=auth).json()["installed"] is False
    r = client.post("/embeddings/download", json={}, headers=auth)
    assert r.status_code == 400 and r.json()["error"]["code"] == "confirmation_required"
    assert fake.downloads_allowed == []
    assert client.post("/embeddings/download", json={"confirm": True}, headers=auth).status_code == 202
    app.state.embeddings.join(5)
    assert client.get("/embeddings/status", headers=auth).json()["installed"] is True
    assert client.get("/embeddings/status").status_code == 401


def test_api_semantic_search(client, auth, app, vault, fake):
    vault_body = {"vault_path": str(vault)}
    r = client.post("/index/semantic-search", json={**vault_body, "query": "page fault"}, headers=auth)
    assert r.status_code == 409 and r.json()["error"]["code"] == "embeddings_not_ready"
    app.state.embeddings._factory = lambda allow: fake
    client.post("/embeddings/download", json={"confirm": True}, headers=auth)
    app.state.embeddings.join(5)
    s = client.get("/settings", headers=auth).json()
    client.put("/settings", json={**s, "embeddings_enabled": True}, headers=auth)
    client.post("/index/sync", json=vault_body, headers=auth)
    for _ in range(300):
        st = client.get("/index/status", params=vault_body, headers=auth).json()
        if st["state"] == "idle" and st["last_result"]:
            break
        time.sleep(0.02)
    assert st["counts"]["embedded"] == 6
    res = client.post("/index/semantic-search", json={**vault_body, "query": "page fault", "k": 3}, headers=auth).json()["results"]
    assert res[0]["heading"] == "Page faults" and res[0]["path"].endswith("Virtual Memory.md")


def test_installed_size_counts_each_file_once(tmp_path, settings, fake):
    import os
    from app.embeddings.service import dir_size_mb
    cache = tmp_path / "data" / "models" / "cache"
    (cache / "blobs").mkdir(parents=True)
    (cache / "snapshots").mkdir()
    big = cache / "blobs" / "model"
    big.write_bytes(b"x" * (5 * 1024 * 1024))
    try:
        os.symlink(big, cache / "snapshots" / "model.onnx")
        os.symlink(big, cache / "snapshots" / "model2.onnx")
    except (OSError, NotImplementedError):
        pytest.skip("symlinks unavailable")
    assert dir_size_mb(cache) == 5  # not 15
    svc = EmbeddingService(tmp_path / "data", lambda: settings, factory=lambda a: fake)
    svc.start_download()
    svc.join(5)
    assert svc.status()["installed_size_mb"] == 5
