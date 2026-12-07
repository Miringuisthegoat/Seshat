import os
import threading
import time

import pytest

from app.indexing.manager import Busy, IndexingDisabled, IndexManager
from app.indexing.registry import ManagerRegistry, VaultError
from app.models.settings import AppSettings


@pytest.fixture
def settings():
    return AppSettings()


@pytest.fixture
def mgr(vault, tmp_path, settings):
    return ManagerRegistry(tmp_path / "data", lambda: settings).get(str(vault))


def run(m, rebuild=False):
    m.start_sync(rebuild)
    m.join(15)
    return m.status()


def count_index_calls(m, monkeypatch):
    calls = []
    orig = IndexManager._index_one

    def wrapper(self, f):
        calls.append(f.path)
        return orig(self, f)

    monkeypatch.setattr(IndexManager, "_index_one", wrapper)
    return calls


def bump_mtime(path, seconds=5):
    st = path.stat()
    os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns + seconds * 10**9))


def test_initial_sync_and_chunk_metadata(mgr, vault):
    st = run(mgr)
    assert st["last_result"] == "completed" and st["state"] == "idle"
    assert st["counts"]["files"] == 3 and st["counts"]["chunks"] >= 6
    cs = mgr.db.chunks_for("Daystar/SIT 101/Memory Management.md")
    paging = next(c for c in cs if c["heading"] == "Paging")
    assert paging["heading_path"] == "Memory Management > Paging"
    assert "SIT101" in paging["tags"] and "exam" in paging["tags"]
    assert len(paging["content_hash"]) == 32 and paging["modified_at"].endswith("+00:00")
    assert mgr.db.links_for("Daystar/SIT 101/Memory Management.md") == ["Virtual Memory"]


def test_unchanged_files_are_not_reprocessed(mgr, monkeypatch):
    run(mgr)
    calls = count_index_calls(mgr, monkeypatch)
    st = run(mgr)
    assert calls == [] and st["plan"]["unchanged"] == 3


def test_only_modified_file_is_reindexed(mgr, vault, monkeypatch):
    run(mgr)
    calls = count_index_calls(mgr, monkeypatch)
    p = vault / "Daystar/SIT 101/Processes.md"
    p.write_text("# Processes\n\n## Deadlock\nCircular wait between processes.\n", encoding="utf-8")
    bump_mtime(p)
    st = run(mgr)
    assert calls == ["Daystar/SIT 101/Processes.md"] and st["plan"]["modified"] == 1
    assert [c["heading"] for c in mgr.db.chunks_for("Daystar/SIT 101/Processes.md")] == ["Deadlock"]
    assert mgr.db.keyword_search("deadlock")[0]["path"].endswith("Processes.md")
    assert mgr.db.keyword_search("quantum") == []  # old content gone from FTS


def test_timestamp_only_change_is_not_reindexed(mgr, vault, monkeypatch):
    run(mgr)
    calls = count_index_calls(mgr, monkeypatch)
    bump_mtime(vault / "Daystar/SIT 101/Processes.md")
    st = run(mgr)
    assert calls == [] and st["plan"]["modified"] == 0
    assert run(mgr)["plan"]["unchanged"] == 3  # mtime was refreshed in the index


def test_rename_keeps_chunks_without_reprocessing(mgr, vault, monkeypatch):
    run(mgr)
    ids = {c["chunk_id"] for c in mgr.db.chunks_for("Daystar/SIT 101/Processes.md")}
    calls = count_index_calls(mgr, monkeypatch)
    new = vault / "Daystar" / "SIT 101" / "Process Scheduling.md"
    (vault / "Daystar/SIT 101/Processes.md").rename(new)
    st = run(mgr)
    assert calls == [] and st["plan"]["renamed"] == 1 and st["plan"]["new"] == 0 and st["plan"]["deleted"] == 0
    moved = mgr.db.chunks_for("Daystar/SIT 101/Process Scheduling.md")
    assert {c["chunk_id"] for c in moved} == ids
    assert mgr.db.chunks_for("Daystar/SIT 101/Processes.md") == []
    assert mgr.db.keyword_search("quantum")[0]["path"].endswith("Process Scheduling.md")


def test_delete_removes_everything(mgr, vault):
    run(mgr)
    (vault / "Daystar/SIT 101/Virtual Memory.md").unlink()
    st = run(mgr)
    assert st["plan"]["deleted"] == 1 and st["counts"]["files"] == 2
    assert mgr.db.keyword_search("thrashing") == []
    assert "Daystar/SIT 101/Virtual Memory.md" not in mgr.db.get_files()


def test_new_file_is_picked_up(mgr, vault):
    run(mgr)
    (vault / "New.md").write_text("# New\n\nZebra crossing facts.\n", encoding="utf-8")
    assert run(mgr)["plan"]["new"] == 1
    assert mgr.db.keyword_search("zebra")[0]["path"] == "New.md"


def test_excluding_a_folder_removes_it_from_the_index(mgr, vault, settings):
    run(mgr)
    settings.excluded_folders = ["Daystar"]
    st = run(mgr)
    assert st["counts"]["files"] == 0 and st["counts"]["chunks"] == 0 and st["plan"]["deleted"] == 3


def test_rebuild_clears_and_reindexes_everything(mgr, monkeypatch):
    run(mgr)
    calls = count_index_calls(mgr, monkeypatch)
    st = run(mgr, rebuild=True)
    assert len(calls) == 3 and st["counts"]["files"] == 3


def test_failed_file_is_recorded_and_retried(mgr, vault, monkeypatch):
    import app.indexing.manager as m
    real = m.chunk_sections
    monkeypatch.setattr(m, "chunk_sections", lambda *a, **k: (_ for _ in ()).throw(ValueError("boom AIzaSyA1234567890abcdefghijklmnopqrstu")))
    st = run(mgr)
    assert st["last_result"] == "completed" and len(st["errors"]) == 3
    assert "AIza" not in str(st["errors"]) and st["counts"]["files"] == 0
    monkeypatch.setattr(m, "chunk_sections", real)
    st = run(mgr)
    assert st["counts"]["files"] == 3 and st["errors"] == []


def test_interrupted_run_is_flagged_and_recovers(vault, tmp_path, settings):
    reg = ManagerRegistry(tmp_path / "data", lambda: settings)
    m1 = reg.get(str(vault))
    m1.db.set_meta("sync_in_progress", "1")  # simulates a process killed mid-run
    m2 = ManagerRegistry(tmp_path / "data", lambda: settings).get(str(vault))
    assert m2.status()["last_result"] == "interrupted"
    assert run(m2)["last_result"] == "completed"


def test_large_file_is_skipped(mgr, vault, monkeypatch):
    import app.indexing.manager as m
    monkeypatch.setattr(m, "MAX_FILE_BYTES", 50)
    (vault / "big.md").write_text("# Big\n\n" + "x " * 100, encoding="utf-8")
    st = run(mgr)
    assert mgr.db.get_files()["big.md"]["status"] == "skipped"
    assert st["last_result"] == "completed"


def _gated(mgr, monkeypatch):
    started, gate = threading.Event(), threading.Event()
    orig = IndexManager._index_one

    def slow(self, f):
        started.set()
        gate.wait(5)
        return orig(self, f)

    monkeypatch.setattr(IndexManager, "_index_one", slow)
    return started, gate


def wait_for(pred, timeout=3):
    end = time.time() + timeout
    while time.time() < end:
        if pred():
            return True
        time.sleep(0.01)
    return False


def test_pause_and_resume(mgr, monkeypatch):
    started, gate = _gated(mgr, monkeypatch)
    mgr.start_sync()
    assert started.wait(3)
    assert mgr.pause()
    gate.set()
    assert wait_for(lambda: mgr.status()["state"] == "paused")
    st = mgr.status()
    assert 0 < st["done"] < st["total"]
    time.sleep(0.2)
    assert mgr.status()["done"] == st["done"]  # really paused
    assert mgr.resume()
    mgr.join(10)
    assert mgr.status()["last_result"] == "completed" and mgr.status()["counts"]["files"] == 3


def test_cancel_while_paused_keeps_finished_work(mgr, monkeypatch):
    started, gate = _gated(mgr, monkeypatch)
    mgr.start_sync()
    assert started.wait(3)
    mgr.pause()
    gate.set()
    assert wait_for(lambda: mgr.status()["state"] == "paused")
    assert mgr.cancel()
    mgr.join(10)
    st = mgr.status()
    assert st["last_result"] == "cancelled" and st["state"] == "idle" and 0 < st["counts"]["files"] < 3
    assert run(mgr)["counts"]["files"] == 3  # next sync finishes the job


def test_busy_disabled_and_idle_controls(mgr, settings, monkeypatch):
    assert not mgr.pause() and not mgr.resume() and not mgr.cancel()
    started, gate = _gated(mgr, monkeypatch)
    mgr.start_sync()
    started.wait(3)
    with pytest.raises(Busy):
        mgr.start_sync()
    gate.set()
    mgr.join(10)
    settings.indexing_enabled = False
    with pytest.raises(IndexingDisabled):
        mgr.start_sync()


def test_keyword_search_ranking_and_safety(mgr):
    run(mgr)
    top = mgr.db.keyword_search("page fault")[0]
    assert top["heading"] == "Page faults" and top["path"].endswith("Virtual Memory.md")
    assert mgr.db.keyword_search("round robin quantum")[0]["heading"] == "Scheduling"
    assert mgr.db.keyword_search("paging")[0]["heading"] in ("Paging", "Page faults")  # stemming
    assert mgr.db.keyword_search('") OR (x NEAR AND * "') is not None  # no FTS syntax errors
    assert mgr.db.keyword_search("   ") == []


def test_vaults_are_isolated(vault, tmp_path, settings):
    other = tmp_path / "other"
    (other / ".obsidian").mkdir(parents=True)
    (other / "Solo.md").write_text("# Solo\n\nOnly here.\n", encoding="utf-8")
    reg = ManagerRegistry(tmp_path / "data", lambda: settings)
    a, b = reg.get(str(vault)), reg.get(str(other))
    run(a), run(b)
    assert a.vault_id != b.vault_id
    assert a.db.counts()["files"] == 3 and b.db.counts()["files"] == 1
    assert b.db.keyword_search("thrashing") == []


def test_vault_validation(tmp_path, settings):
    reg = ManagerRegistry(tmp_path / "data", lambda: settings)
    plain = tmp_path / "plain"
    plain.mkdir()
    for bad in (str(plain), str(tmp_path / "missing"), str(tmp_path / ".." / "nothing-here")):
        with pytest.raises(VaultError):
            reg.get(bad)


def test_notes_are_never_modified(mgr, vault):
    before = {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in vault.rglob("*.md")}
    run(mgr), run(mgr, rebuild=True)
    assert before == {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in vault.rglob("*.md")}
    assert not list(vault.rglob("*.db"))  # index lives outside the vault


def test_notes_generated_by_seshat_are_not_indexed(mgr, vault):
    gen = vault / "Seshat" / "Paging cards.md"
    gen.parent.mkdir(parents=True, exist_ok=True)
    gen.write_text('---\nseshat_generated: true\ntags: [flashcards]\n---\n\n# Cards\n\nPaging splits memory into frames.\n', encoding="utf-8")
    (vault / "Seshat" / "Mine.md").write_text('---\nseshat_generated: false\n---\n\nPaging in my own words.\n', encoding="utf-8")
    run(mgr)
    paths = {h["path"] for h in mgr.db.keyword_search("paging")}
    assert "Seshat/Paging cards.md" not in paths and "Seshat/Mine.md" in paths
    row = mgr.db.get_files()["Seshat/Paging cards.md"]
    assert row["status"] == "skipped" and "Seshat" in row["error"]
    assert mgr.db.get_files()["Seshat/Mine.md"]["status"] == "indexed"
    # editing the file to drop the property indexes it on the next sync
    gen.write_text("# Cards\n\nPaging splits memory into frames.\n", encoding="utf-8")
    bump_mtime(gen)
    run(mgr)
    assert mgr.db.get_files()["Seshat/Paging cards.md"]["status"] == "indexed"
