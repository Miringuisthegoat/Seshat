import json
import time

import pytest

from app.embeddings.service import EmbeddingService
from app.indexing.registry import ManagerRegistry
from app.models.settings import AppSettings
from app.rag.filters import Filters, build_where
from app.rag.fusion import rrf
from app.rag.retriever import HybridRetriever, RetrievalUnavailable, keyword_query


# ---------------- fixtures ----------------
@pytest.fixture
def settings():
    return AppSettings(embeddings_enabled=True, embedding_batch_size=4)


@pytest.fixture
def svc(tmp_path, settings, fake):
    s = EmbeddingService(tmp_path / "data", lambda: settings, factory=lambda allow: fake)
    s.start_download()
    s.join(5)
    return s


@pytest.fixture
def mgr(vault, tmp_path, settings, svc):
    m = ManagerRegistry(tmp_path / "data", lambda: settings, svc).get(str(vault))
    m.start_sync()
    m.join(15)
    assert m.db.counts()["embedded"] == m.db.counts()["chunks"] > 0
    return m


@pytest.fixture
def retr(settings, svc):
    return HybridRetriever(lambda: settings, svc)


def paths(res):
    return [(c.path.split("/")[-1], c.heading) for c in res.chunks]


# ---------------- fusion ----------------
def test_rrf_both_channels_beat_single_channel():
    out = rrf({"semantic": ["a", "b", "c"], "keyword": ["x", "b", "y"]})
    assert out[0][0] == "b" and out[0][2] == {"semantic": 2, "keyword": 2}
    assert out[0][1] == pytest.approx(2 / 62)


def test_rrf_deterministic_ties_and_weights_and_empty():
    out = rrf({"semantic": ["a"], "keyword": ["b"]})
    assert [o[0] for o in out] == ["a", "b"]  # equal score: best rank tie, then id
    w = rrf({"semantic": ["a"], "keyword": ["b"]}, weights={"keyword": 2.0})
    assert w[0][0] == "b"
    assert rrf({}) == [] and rrf({"semantic": []}) == []


def test_rrf_ignores_duplicates_within_a_channel():
    out = rrf({"semantic": ["a", "a", "b"]})
    assert dict((o[0], o[2]) for o in out) == {"a": {"semantic": 1}, "b": {"semantic": 2}}


# ---------------- filters ----------------
def test_filters_normalise_and_validate():
    f = Filters.make(["Daystar\\SIT 101/", " "], ["#SIT101", "Memory "], [" SIT 101 "])
    assert f.folders == ("Daystar/SIT 101",) and f.tags == ("sit101", "memory") and f.courses == ("SIT 101",)
    assert Filters.make().is_empty and not f.is_empty
    for bad in (["../x"], ["/abs"], ["C:/x"], ["a/../b"]):
        with pytest.raises(ValueError):
            Filters.make(folders=bad)
    with pytest.raises(ValueError):
        Filters.make(tags=["t"] * 21)
    with pytest.raises(ValueError):
        Filters.make(courses=["x" * 201])


def ids_for(mgr, **kw):
    return {mgr.db.chunks_by_ids([i])[i]["path"] for i in mgr.db.allowed_chunk_ids(build_where(Filters.make(**kw)))}


def test_sql_folder_tag_course_filters(mgr):
    allp = ids_for(mgr)
    assert len(allp) == 3
    assert ids_for(mgr, folders=["Daystar/SIT 101"]) == allp
    assert ids_for(mgr, folders=["Daystar/SIT 101/Processes.md"]) == {"Daystar/SIT 101/Processes.md"}  # single note scope
    assert ids_for(mgr, folders=["Daystar/SIT"]) == set()  # prefix must end at a folder boundary
    assert ids_for(mgr, tags=["SIT101"]) == {"Daystar/SIT 101/Memory Management.md"}
    assert ids_for(mgr, tags=["#memory"]) == {"Daystar/SIT 101/Memory Management.md"}
    assert ids_for(mgr, tags=["exam"]) == {"Daystar/SIT 101/Memory Management.md"}  # inline tag
    assert ids_for(mgr, courses=["sit 101"]) == allp  # folder name in path
    assert ids_for(mgr, courses=["Nope"]) == set()
    assert ids_for(mgr, folders=["Daystar"], tags=["memory"]) == {"Daystar/SIT 101/Memory Management.md"}  # AND across kinds
    assert ids_for(mgr, tags=["memory", "nothing"]) == {"Daystar/SIT 101/Memory Management.md"}  # OR within a kind


def test_course_matches_frontmatter_and_nested_tags(vault, tmp_path, settings, svc):
    (vault / "Loose.md").write_text("---\ncourse: ICS 200\ntags: [course/ics200]\n---\n# Loose\nSome text about sorting.\n", encoding="utf-8")
    m = ManagerRegistry(tmp_path / "data", lambda: settings, svc).get(str(vault))
    m.start_sync()
    m.join(15)
    assert ids_for(m, courses=["ics 200"]) == {"Loose.md"}  # frontmatter, not path
    assert ids_for(m, tags=["course"]) == {"Loose.md"}      # parent tag matches nested tag


def test_like_wildcards_in_filters_are_literal(mgr):
    assert ids_for(mgr, folders=["Daystar/%"]) == set()
    assert ids_for(mgr, folders=["Daystar/SIT_101"]) == set()
    assert ids_for(mgr, courses=["%"]) == set()


def test_filter_sql_injection_is_inert(mgr):
    assert ids_for(mgr, tags=["x') OR 1=1 --"]) == set()
    assert ids_for(mgr, folders=["a' OR '1'='1"]) == set()
    assert mgr.db.counts()["chunks"] > 0


# ---------------- keyword query ----------------
def test_keyword_query_drops_stopwords():
    assert keyword_query("What is paging in memory?") == "paging memory"
    assert keyword_query("explain the page fault") == "page fault"
    assert keyword_query("what is it") == ""
    assert keyword_query("what is it", fallback_all=True) == "what is it"
    assert keyword_query("paging paging") == "paging"


# ---------------- retriever ----------------
def test_hybrid_finds_relevant_chunk_and_reports_channels(mgr, retr):
    r = retr.retrieve(mgr, "what is a page fault", top_k=3)
    assert r.mode == "hybrid" and not r.notes
    assert r.chunks[0].heading == "Page faults" and r.chunks[0].channels == ["keyword", "semantic"]
    top = r.chunks[0]
    assert top.semantic_score is not None and top.semantic_rank == 1 and top.keyword_rank == 1
    assert top.content.startswith("A page fault") or "page fault" in top.content.lower()
    assert top.path == "Daystar/SIT 101/Virtual Memory.md" and top.tags == []


def test_top_k_limits_results(mgr, retr):
    assert len(retr.retrieve(mgr, "memory pages processes", top_k=2).chunks) == 2


def test_filters_apply_to_both_channels(mgr, retr):
    r = retr.retrieve(mgr, "memory pages", filters=Filters.make(tags=["memory"]), top_k=10)
    assert r.chunks and {c.path for c in r.chunks} == {"Daystar/SIT 101/Memory Management.md"}
    r = retr.retrieve(mgr, "memory pages", filters=Filters.make(folders=["Other"]), top_k=10)
    assert r.chunks == []


def test_keyword_only_when_embeddings_disabled_and_says_why(mgr, settings, retr):
    settings.embeddings_enabled = False
    r = retr.retrieve(mgr, "paging pages", top_k=3)
    assert r.mode == "keyword_only" and "turned off" in r.notes[0]
    assert r.chunks and all(c.channels == ["keyword"] for c in r.chunks)


def test_keyword_only_when_model_not_installed(vault, tmp_path, settings, fake):
    svc = EmbeddingService(tmp_path / "data", lambda: settings, factory=lambda a: fake)  # never downloaded
    m = ManagerRegistry(tmp_path / "data", lambda: settings, svc).get(str(vault))
    m.start_sync()
    m.join(15)
    r = HybridRetriever(lambda: settings, svc).retrieve(m, "thrashing swapping")
    assert r.mode == "keyword_only" and "not installed" in r.notes[0] and r.chunks[0].heading == "Thrashing"


def test_semantic_mode_unavailable_raises(mgr, settings, retr):
    settings.embeddings_enabled = False
    with pytest.raises(RetrievalUnavailable):
        retr.retrieve(mgr, "x", mode="semantic")


def test_explicit_modes(mgr, retr):
    k = retr.retrieve(mgr, "thrashing", mode="keyword")
    assert k.mode == "keyword_only" and not k.notes and k.chunks[0].heading == "Thrashing"
    s = retr.retrieve(mgr, "thrashing swapping", mode="semantic")
    assert s.mode == "semantic_only" and all(c.channels == ["semantic"] for c in s.chunks)


def test_semantic_failure_degrades_to_keyword_with_note(mgr, svc, retr, fake):
    def boom(_):
        raise RuntimeError("onnx exploded sk-abcdefghijklmnop1234")
    fake.embed_query = boom
    r = retr.retrieve(mgr, "thrashing")
    assert r.mode == "keyword_only" and "Semantic search failed" in r.notes[0] and "sk-abcdef" not in r.notes[0]
    assert r.chunks[0].heading == "Thrashing"
    with pytest.raises(RetrievalUnavailable):
        retr.retrieve(mgr, "thrashing", mode="semantic")


def test_threshold_removes_weak_semantic_hits_only(mgr, retr):
    loose = retr.retrieve(mgr, "page fault", mode="semantic", top_k=10, threshold=0.0)
    strict = retr.retrieve(mgr, "page fault", mode="semantic", top_k=10, threshold=0.5)
    assert len(strict.chunks) < len(loose.chunks) and strict.chunks[0].heading == "Page faults"
    assert all(c.semantic_score >= 0.5 for c in strict.chunks)
    assert strict.candidates["semantic_before_threshold"] == len(loose.chunks)
    hy = retr.retrieve(mgr, "round robin quantum", top_k=10, threshold=0.99)  # semantic drops everything; keyword still answers
    assert hy.candidates["semantic"] == 0 and hy.chunks and hy.chunks[0].heading == "Scheduling"
    assert all(c.channels == ["keyword"] for c in hy.chunks)


def test_partial_embedding_noted_and_unembedded_chunk_still_found_by_keywords(mgr, retr):
    cid = next(c["chunk_id"] for c in mgr.db.chunks_for("Daystar/SIT 101/Virtual Memory.md") if c["heading"] == "Thrashing")
    mgr.vectors.delete([cid])
    with mgr.db.tx() as c:
        c.execute("UPDATE chunks SET embedded=0 WHERE chunk_id=?", (cid,))
    r = retr.retrieve(mgr, "thrashing swapping")
    assert any("Semantic index covers 5 of 6" in n for n in r.notes)
    hit = next(c for c in r.chunks if c.heading == "Thrashing")  # position can tie with a weak semantic hit
    assert hit.channels == ["keyword"] and hit.keyword_rank == 1 and hit.semantic_rank is None


def test_stale_vectors_of_deleted_chunks_never_surface(mgr, retr):
    with mgr.db.tx() as c:  # chunk rows gone, vectors still in LanceDB (cleanup pending)
        c.execute("DELETE FROM chunks WHERE path='Daystar/SIT 101/Virtual Memory.md'")
    assert mgr.vectors.count() == 6
    r = retr.retrieve(mgr, "page fault thrashing", mode="semantic", top_k=10)
    assert r.chunks and all(c.path != "Daystar/SIT 101/Virtual Memory.md" for c in r.chunks)
    assert r.candidates["semantic"] == 4  # stale hits do not occupy ranks


def test_rrf_promotes_chunk_found_by_both_channels(mgr, retr, monkeypatch):
    """Rank 2 in both channels must beat rank 1 in only one."""
    by_head = {r["heading"]: cid for cid in [c["chunk_id"] for p in ("Daystar/SIT 101/Virtual Memory.md", "Daystar/SIT 101/Memory Management.md")
                                             for c in mgr.db.chunks_for(p)] for r in [mgr.db.chunks_by_ids([cid])[cid]]}
    sem = [by_head["Segmentation"], by_head["Paging"]]
    kw_rows = [{"chunk_id": by_head["Thrashing"]}, {"chunk_id": by_head["Paging"]}]
    monkeypatch.setattr(mgr.vectors, "search", lambda v, n: [{"chunk_id": i, "score": 0.9 - j / 10} for j, i in enumerate(sem)])
    monkeypatch.setattr(mgr.db, "keyword_search", lambda q, k, w=None: kw_rows)
    r = retr.retrieve(mgr, "anything meaningful", top_k=3)
    assert r.chunks[0].heading == "Paging" and r.chunks[0].channels == ["keyword", "semantic"]
    assert {c.heading for c in r.chunks} == {"Paging", "Segmentation", "Thrashing"}


# ---------------- API ----------------
def wait_idle(client, auth, body):
    for _ in range(300):
        st = client.get("/index/status", params=body, headers=auth).json()
        if st["state"] == "idle" and st["last_result"]:
            return st
        time.sleep(0.02)
    raise AssertionError("index did not finish")


def test_api_search_keyword_fallback_then_hybrid(client, auth, app, vault, fake):
    body = {"vault_path": str(vault)}
    client.post("/index/sync", json=body, headers=auth)
    wait_idle(client, auth, body)
    r = client.post("/retrieval/search", json={**body, "query": "what is thrashing"}, headers=auth)
    assert r.status_code == 200
    j = r.json()
    assert j["mode"] == "keyword_only" and j["notes"] and j["results"][0]["heading"] == "Thrashing"
    assert client.post("/retrieval/search", json={**body, "query": "x", "mode": "semantic"}, headers=auth).json()["error"]["code"] == "semantic_unavailable"

    app.state.embeddings._factory = lambda allow: fake
    client.post("/embeddings/download", json={"confirm": True}, headers=auth)
    app.state.embeddings.join(5)
    s = client.get("/settings", headers=auth).json()
    client.put("/settings", json={**s, "embeddings_enabled": True}, headers=auth)
    client.post("/index/sync", json=body, headers=auth)
    for _ in range(300):
        st = client.get("/index/status", params=body, headers=auth).json()
        if st["counts"]["embedded"] == st["counts"]["chunks"] > 0 and st["state"] == "idle":
            break
        time.sleep(0.02)
    j = client.post("/retrieval/search", json={**body, "query": "page fault", "top_k": 2}, headers=auth).json()
    assert j["mode"] == "hybrid" and len(j["results"]) == 2 and j["results"][0]["heading"] == "Page faults"
    first = j["results"][0]
    assert set(first) >= {"chunk_id", "path", "heading", "preview", "score", "channels", "semantic_score", "semantic_rank", "keyword_rank"}
    j = client.post("/retrieval/search", json={**body, "query": "page", "tags": ["memory"], "courses": ["SIT 101"]}, headers=auth).json()
    assert {x["path"] for x in j["results"]} == {"Daystar/SIT 101/Memory Management.md"}


def test_api_search_validation_and_auth(client, auth, vault):
    body = {"vault_path": str(vault), "query": "x"}
    assert client.post("/retrieval/search", json=body).status_code == 401
    assert client.post("/retrieval/search", json={**body, "folders": ["../etc"]}, headers=auth).json()["error"]["code"] == "invalid_filter"
    assert client.post("/retrieval/search", json={**body, "top_k": 0}, headers=auth).status_code == 422
    assert client.post("/retrieval/search", json={**body, "threshold": 2}, headers=auth).status_code == 422
    assert client.post("/retrieval/search", json={**body, "query": ""}, headers=auth).status_code == 422
    assert client.post("/retrieval/search", json={**body, "vault_path": "/does/not/exist"}, headers=auth).json()["error"]["code"] == "invalid_vault"


def test_api_search_is_read_only_and_leaves_vault_untouched(client, auth, vault):
    import hashlib
    snap = lambda: {str(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in vault.rglob("*.md")}
    before = snap()
    body = {"vault_path": str(vault)}
    client.post("/index/sync", json=body, headers=auth)
    wait_idle(client, auth, body)
    client.post("/retrieval/search", json={**body, "query": "paging"}, headers=auth)
    assert snap() == before
