import pytest

from app.rag.citations import CitationResolver, make_wikilink, safe_vault_file
from app.rag.context import ContextBuilder


class FakeDB:
    def __init__(self, files, chunks):
        self._files, self._chunks = files, chunks

    def get_files(self):
        return {p: {"path": p, "status": s} for p, s in self._files.items()}

    def chunks_for(self, path):
        return [{"heading": h} for h in self._chunks.get(path, [])]


def pkg(*specs):
    hits = [{"chunk_id": f"c{i}", "path": p, "heading": h, "content": f"content {i} {p} {h}", "score": 1 - i / 10}
            for i, (p, h) in enumerate(specs)]
    return ContextBuilder(max_per_note=5).build("q", hits)


DB = FakeDB({"Daystar/SIT 101/Memory Management.md": "indexed", "Daystar/SIT 101/Virtual Memory.md": "indexed"},
            {"Daystar/SIT 101/Memory Management.md": ["Paging", "Segmentation"], "Daystar/SIT 101/Virtual Memory.md": ["Page faults"]})
SPECS = [("Daystar/SIT 101/Memory Management.md", "Paging"), ("Daystar/SIT 101/Virtual Memory.md", "Page faults")]


def test_valid_citations_become_wikilinks_in_order_of_use():
    r = CitationResolver(DB).resolve("Virtual memory swaps pages [S2]. Paging splits memory [S1].", pkg(*SPECS))
    assert [c.sid for c in r.citations] == ["S2", "S1"] and [c.n for c in r.citations] == [1, 2]
    assert r.citations[0].link == "[[Daystar/SIT 101/Virtual Memory#Page faults]]"
    assert r.sources_markdown().startswith("**Sources**\n- [[Daystar/SIT 101/Virtual Memory#Page faults]]")
    assert r.warnings == [] and not r.uncited


def test_invented_ids_are_removed_and_reported():
    r = CitationResolver(DB).resolve("Claim [S7]. Other [S1, S9].", pkg(*SPECS))
    assert "S7" not in r.text and "S9" not in r.text and "[S1]" in r.text
    assert r.invalid_markers == ["S7", "S9"] and any("made up" in w for w in r.warnings)


def test_unverified_heading_falls_back_to_note_link():
    r = CitationResolver(FakeDB({"A.md": "indexed"}, {"A.md": ["Other"]})).resolve("x [S1]", pkg(("A.md", "Missing heading")))
    assert r.citations[0].link == "[[A]]" and r.citations[0].heading_verified is False


def test_deleted_or_unindexed_note_is_not_cited():
    db = FakeDB({"A.md": "error"}, {})
    r = CitationResolver(db).resolve("x [S1] y", pkg(("A.md", "H")))
    assert r.citations == [] and r.stale_sources == ["A.md"] and "[S1]" not in r.text
    assert CitationResolver(FakeDB({}, {})).resolve("x [S1]", pkg(("Gone.md", "H"))).stale_sources == ["Gone.md"]


def test_disk_check_with_vault_root(tmp_path):
    (tmp_path / "A.md").write_text("# H", encoding="utf-8")
    db = FakeDB({"A.md": "indexed", "B.md": "indexed"}, {"A.md": ["H"], "B.md": ["H"]})
    r = CitationResolver(db, tmp_path).resolve("a [S1] b [S2]", pkg(("A.md", "H"), ("B.md", "H")))
    assert [c.path for c in r.citations] == ["A.md"] and r.stale_sources == ["B.md"]


def test_uncited_answer_warns_and_lists_related_separately():
    r = CitationResolver(DB).resolve("Some answer with no markers.", pkg(*SPECS))
    assert r.uncited and r.citations == [] and len(r.related) == 2 and any("cites none" in w for w in r.warnings)


def test_no_passages_no_uncited_warning():
    r = CitationResolver(DB).resolve("General answer.", ContextBuilder().build("q", [], mode="extended"))
    assert not r.uncited and r.warnings == []


def test_marker_cleanup_whitespace():
    r = CitationResolver(DB).resolve("Hello [S9] world .", pkg(*SPECS))
    assert r.text == "Hello world."


def test_wikilink_sanitises_heading():
    assert make_wikilink("a/b.md", "C# [x] | y^z") == "[[a/b#C x yz]]"
    assert make_wikilink("a/b.md") == "[[a/b]]" and make_wikilink("a/doc.pdf") == "[[a/doc.pdf]]"


@pytest.mark.parametrize("rel", ["../x.md", "/abs.md", "C:/x.md", "a/../../x.md", ""])
def test_safe_vault_file_rejects_traversal(tmp_path, rel):
    assert safe_vault_file(tmp_path, rel) is None


def test_safe_vault_file_accepts_inside(tmp_path):
    assert safe_vault_file(tmp_path, "sub/a.md") == (tmp_path / "sub" / "a.md").resolve()
