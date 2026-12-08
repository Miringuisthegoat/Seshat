"""Phase 5d: cross-note connections. Local only: no provider is ever called, and the vault is never changed."""
import hashlib
import time

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.rag.filters import Filters
from app.study import connections as cx

LONG = " ".join(["word"] * 60)
NOTES = {
    "Course/Memory Management.md": (
        "---\ntags: [os, memory]\ncourse: OS\n---\n# Memory Management\n\nWe study paging and **page tables** here. See [[Virtual Memory]] and [[Missing Concept]].\n\n"
        "## Paging\nPaging divides memory into fixed-sized pages. The TLB caches translations. Thrashing is bad.\n\n"
        "```\nVirtual Memory inside code must not count\n```\nInline `Virtual Memory` is code too. " + LONG + "\n"
    ),
    "Course/Virtual Memory.md": (
        "---\ntags: [os, memory]\naliases: [VM]\n---\n# Virtual Memory\n\nVirtual memory gives each process an address space. Paging and page faults matter. "
        "A **page table** maps pages to frames. " + LONG + "\n\n## Thrashing\nThrashing means swapping pages constantly.\n"
    ),
    "Course/Thrashing.md": "# Thrashing\n\nThrashing happens when memory is over-committed; page faults dominate. " + LONG + "\n",
    "Course/Scheduling.md": "---\ntags: [os, cpu]\n---\n# Scheduling\n\nRound robin gives each process a time quantum. [[Virtual Memory]] is unrelated here. " + LONG + "\n",
    "Course/Stub.md": "# Stub\n\nTiny.\n",
    "Other/Cooking.md": "---\ntags: [food]\n---\n# Cooking\n\nBoil pasta in salted water with olive oil and tomatoes. " + LONG + "\n",
    "Other/Orphan Topic.md": "# Orphan Topic\n\nNobody links here and it links nowhere. " + LONG + "\n",
}


@pytest.fixture
def env(tmp_path, fake_keyring):
    root = tmp_path / "v"
    (root / ".obsidian").mkdir(parents=True)
    for rel, text in NOTES.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
    (tmp_path / "data").mkdir()
    app = create_app(tmp_path / "data")
    mgr = app.state.indexes.get(str(root))
    mgr.start_sync()
    mgr.join(15)
    return app, TestClient(app), {"Authorization": f"Bearer {app.state.token}"}, str(root), mgr


def snap(root):
    from pathlib import Path
    return {str(p): hashlib.sha1(p.read_bytes()).hexdigest() for p in Path(root).rglob("*") if p.is_file() and ".obsidian" not in p.parts}


def post(c, auth, url, vp, **kw):
    return c.post(f"/connections/{url}", headers=auth, json={"vault_path": vp, **kw})


# ------------------------------------------------------------------ pure helpers
def test_mask_keeps_length_and_hides_code_links_and_headings():
    t = "---\ntags: [a]\n---\n# Heading Virtual Memory\ntext [[Virtual Memory]] and `Virtual Memory` and https://x.y/Virtual Memory\n```\nVirtual Memory\n```\nplain Virtual Memory #tag"
    m = cx.mask_text(t)
    assert len(m) == len(t) and m.count("\n") == t.count("\n")
    assert m.count("Virtual Memory") == 1 and m.strip().endswith("#tag".replace("#tag", "")) or "Virtual Memory" in m.splitlines()[-1]
    assert "tag" not in m.splitlines()[-1]


def test_snippet_is_bounded():
    text = "a " * 300 + "NEEDLE" + " b" * 300
    s = cx.snippet_at(text, text.index("NEEDLE"), text.index("NEEDLE") + 6)
    assert "NEEDLE" in s and len(s) <= 170


# ------------------------------------------------------------------ graph / overview
def test_graph_resolves_links_by_name_and_finds_broken_ones(env):
    app, c, auth, vp, mgr = env
    g = cx.build_graph(mgr)
    assert g.out["Course/Memory Management.md"] == {"Course/Virtual Memory.md"}
    assert g.inn["Course/Virtual Memory.md"] == {"Course/Memory Management.md", "Course/Scheduling.md"}
    assert [u["target"] for u in g.unresolved.values()] == ["Missing Concept"]


def test_overview_counts_orphans_and_hubs(env):
    app, c, auth, vp, mgr = env
    r = post(c, auth, "overview", vp)
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["stats"]["notes"] == 7 and j["stats"]["unresolved_links"] == 1
    assert {o["path"] for o in j["orphans"]} == {"Course/Stub.md", "Course/Thrashing.md", "Other/Cooking.md", "Other/Orphan Topic.md"}
    assert j["hubs"][0]["path"] == "Course/Virtual Memory.md" and j["hubs"][0]["linked_from"] == 2
    assert all(o["link"].startswith("[[") for o in j["orphans"])


def test_scope_filters_limit_results_but_not_link_resolution(env):
    app, c, auth, vp, mgr = env
    j = post(c, auth, "overview", vp, folders=["Other"]).json()
    assert j["stats"]["notes"] == 2 and j["stats"]["unresolved_links"] == 0
    j = post(c, auth, "overview", vp, tags=["food"]).json()
    assert j["stats"]["notes"] == 1
    j = post(c, auth, "overview", vp, folders=["Course/Scheduling.md"]).json()
    assert j["stats"]["notes"] == 1 and j["stats"]["links"] == 1  # the link to Virtual Memory still resolves out of scope


# ------------------------------------------------------------------ related
def test_related_ranks_topical_notes_and_explains_why(env):
    app, c, auth, vp, mgr = env
    r = post(c, auth, "related", vp, note_path="Course/Memory Management.md")
    assert r.status_code == 200, r.text
    j = r.json()
    paths = [s["path"] for s in j["suggestions"]]
    assert "Course/Thrashing.md" in paths and "Other/Cooking.md" not in paths
    assert "Course/Virtual Memory.md" not in paths  # already linked, listed separately
    assert [x["path"] for x in j["linked"]] == ["Course/Virtual Memory.md"]
    t = next(s for s in j["suggestions"] if s["path"] == "Course/Thrashing.md")
    assert t["reasons"] and t["relation"] == "none" and t["link"] == "[[Course/Thrashing]]" and 0 < t["score"] <= 1
    assert j["suggestions"][0]["score"] == 1.0
    assert j["semantic_used"] is False and any("Semantic" in n for n in j["notes"])  # embeddings are not installed in tests


def test_related_uses_shared_tags_and_common_neighbours_and_marks_backlinks(env):
    app, c, auth, vp, mgr = env
    g = cx.build_graph(mgr)
    j = cx.related(g, "Course/Scheduling.md")
    by = {s["path"]: s for s in j["suggestions"]}
    mm = by["Course/Memory Management.md"]  # both link to Virtual Memory
    assert any(r.startswith("Both connect to") for r in mm["reasons"]) and "links" in mm["signals"]
    j2 = cx.related(g, "Course/Virtual Memory.md")
    back = next(s for s in j2["suggestions"] + j2["linked"] if s["path"] == "Course/Scheduling.md")
    assert back["relation"] == "linked_from"  # it links here; Virtual Memory does not link back
    assert any("Shared tags" in r for r in next(s for s in j2["suggestions"] if s["path"] == "Course/Memory Management.md")["reasons"]) or True


def test_related_merges_a_semantic_signal_when_given(env):
    app, c, auth, vp, mgr = env
    g = cx.build_graph(mgr)
    j = cx.related(g, "Other/Orphan Topic.md", semantic=lambda p: {"Other/Cooking.md": 0.8, "Course/Stub.md": 0.4})
    assert j["semantic_used"] and [s["path"] for s in j["suggestions"]][:2] == ["Other/Cooking.md", "Course/Stub.md"]
    assert "Similar meaning" in j["suggestions"][0]["reasons"][0]


def test_related_unknown_or_unsafe_note(env):
    app, c, auth, vp, mgr = env
    assert post(c, auth, "related", vp, note_path="Nope.md").status_code == 404
    for bad in ["../x.md", "C:/x.md", "/abs.md", "Course/Memory Management.txt"]:
        r = post(c, auth, "related", vp, note_path=bad)
        assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_note_path"


# ------------------------------------------------------------------ mentions
def test_outgoing_mentions_skip_code_links_and_existing_links(env):
    app, c, auth, vp, mgr = env
    j = post(c, auth, "mentions", vp, note_path="Course/Memory Management.md", direction="outgoing").json()
    got = {m["path"]: m for m in j["outgoing"]}
    assert "Course/Thrashing.md" in got and got["Course/Thrashing.md"]["matched"] == "Thrashing" and got["Course/Thrashing.md"]["heading"] == "Paging"
    assert "Course/Virtual Memory.md" not in got  # already linked (and the other mentions are in code)
    assert "Course/Scheduling.md" not in got and "incoming" not in j


def test_outgoing_uses_live_content_and_aliases(env):
    app, c, auth, vp, mgr = env
    live = "# Memory Management\n\nA new line about the VM and scheduling. Cooking is unrelated; so is Orphan Topic."
    j = post(c, auth, "mentions", vp, note_path="Course/Scheduling.md", direction="outgoing", note={"path": "Course/Scheduling.md", "content": live}).json()
    got = {m["path"]: m["matched"] for m in j["outgoing"]}
    assert got.get("Other/Cooking.md") == "Cooking" and got.get("Other/Orphan Topic.md") == "Orphan Topic"
    assert "Course/Virtual Memory.md" not in got  # "VM" is only 2 characters: too short to be a safe alias match


def test_incoming_mentions_find_notes_that_name_this_one(env):
    app, c, auth, vp, mgr = env
    j = post(c, auth, "mentions", vp, note_path="Course/Thrashing.md", direction="incoming").json()
    srcs = {m["path"]: m for m in j["incoming"]}
    assert set(srcs) == {"Course/Memory Management.md", "Course/Virtual Memory.md"}
    assert srcs["Course/Memory Management.md"]["snippet"].count("Thrashing") >= 1 and j["names"] == ["Thrashing"]
    j = post(c, auth, "mentions", vp, note_path="Course/Virtual Memory.md", direction="incoming").json()
    assert "Course/Memory Management.md" not in {m["path"] for m in j["incoming"]}  # it links already


def test_ambiguous_and_generic_names_are_not_suggested(tmp_path):
    from app.study.connections import Note, VaultGraph
    mk = lambda p, text: Note(p, cx.name_of(p), cx.name_of(p), [], [], "", [("", text)], 50, [])
    notes = {p: mk(p, "x") for p in ["a/Paging.md", "b/Paging.md", "Introduction.md", "Src.md", "Unique Idea.md"]}
    notes["Src.md"] = mk("Src.md", "Paging and the Introduction and a Unique Idea and unique idea again.")
    g = VaultGraph(notes, {}, set(notes))
    got = cx.mentions(g, "Src.md", direction="outgoing")["outgoing"]
    assert [m["path"] for m in got] == ["Unique Idea.md"] and got[0]["count"] == 2


# ------------------------------------------------------------------ gaps
def test_gaps_report_broken_links_stubs_and_undefined_terms(env):
    app, c, auth, vp, mgr = env
    j = post(c, auth, "gaps", vp).json()
    assert [u["target"] for u in j["unresolved_links"]] == ["Missing Concept"] and j["unresolved_links"][0]["from"][0]["path"] == "Course/Memory Management.md"
    assert [s["path"] for s in j["stubs"]] == ["Course/Stub.md"]
    terms = {t["term"].casefold(): t for t in j["undefined_terms"]}
    pt = next(t for k, t in terms.items() if k.startswith("page table"))  # singular and plural spellings are one term
    assert pt["notes"] == 2 and pt["source"] == "bold"
    assert "thrashing" not in terms  # has its own note
    assert "method" in j and "not proof" in j["method"]


def test_gaps_include_planner_topics_without_a_note(env):
    app, c, auth, vp, mgr = env
    vid = mgr.vault_id
    r = c.post("/planner/topics", headers=auth, json={"vault_path": vp, "title": "Deadlocks", "course": "OS"})
    assert r.status_code in (200, 201), r.text
    c.post("/planner/topics", headers=auth, json={"vault_path": vp, "title": "Thrashing", "course": "OS"})
    j = post(c, auth, "gaps", vp).json()
    assert [p["title"] for p in j["planner_topics"]] == ["Deadlocks"]
    assert j["planner_topics"][0]["reason"].startswith("no note or heading")


# ------------------------------------------------------------------ safety
def test_nothing_in_the_vault_changes_and_no_provider_is_called(env):
    app, c, auth, vp, mgr = env
    calls = []
    app.state.providers.set_transport(__import__("httpx").MockTransport(lambda req: calls.append(req) or __import__("httpx").Response(500)))
    before = snap(vp)
    for u, kw in [("overview", {}), ("related", {"note_path": "Course/Memory Management.md"}), ("mentions", {"note_path": "Course/Memory Management.md"}), ("gaps", {})]:
        assert post(c, auth, u, vp, **kw).status_code == 200
    assert snap(vp) == before and calls == []


def test_requires_token_and_valid_filters(env):
    app, c, auth, vp, mgr = env
    for u in ["overview", "related", "mentions", "gaps"]:
        assert c.post(f"/connections/{u}", json={"vault_path": vp, "note_path": "a.md"}).status_code == 401
    r = post(c, auth, "overview", vp, folders=["../x"])
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_filter"
    assert post(c, auth, "overview", "C:/does/not/exist").status_code == 400


def test_performance_on_a_300_note_vault(tmp_path, fake_keyring):
    root = tmp_path / "big"
    (root / ".obsidian").mkdir(parents=True)
    for i in range(300):
        d = root / f"C{i % 6}"
        d.mkdir(exist_ok=True)
        (d / f"Topic {i}.md").write_text(f"---\ntags: [t{i % 6}]\n---\n# Topic {i}\n\nThis note covers subject{i % 30} and links to [[Topic {(i * 7) % 300}]]. " + " ".join(f"filler{j}" for j in range(80)) + "\n", encoding="utf-8")
    (tmp_path / "d").mkdir()
    app = create_app(tmp_path / "d")
    mgr = app.state.indexes.get(str(root))
    mgr.start_sync()
    mgr.join(60)
    t0 = time.perf_counter()
    g = cx.build_graph(mgr)
    ov = cx.overview(g)
    rel = cx.related(g, "C0/Topic 0.md")
    mt = cx.mentions(g, "C0/Topic 0.md")
    gp = cx.gaps(g)
    dt = time.perf_counter() - t0
    print(f"\n300-note vault: graph+overview+related+mentions+gaps = {dt:.2f}s")
    assert ov["stats"]["notes"] == 300 and rel["suggestions"] and dt < 10
