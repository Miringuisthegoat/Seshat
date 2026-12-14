import pytest

pymupdf = pytest.importorskip("pymupdf")

from app.indexing.manager import IndexManager  # noqa: E402
from app.models.settings import AppSettings  # noqa: E402
from app.rag.citations import make_wikilink  # noqa: E402
from app.rag.open_pdf import open_pdf_hits  # noqa: E402
from app.rag.retriever import HybridRetriever  # noqa: E402
from app.storage.index_db import IndexDB  # noqa: E402

PATH = "Year 1/DAYSTAR-STRUCTURED PROG.pdf"
PAGES = [
    "A header file has the extension .h and holds function declarations.",
    "A keyword is a reserved word in C such as auto, else or switch.",
    "A function is a group of statements enclosed within curly braces.",
    "A statement is terminated using a semicolon.",
]


def make_pdf(path, pages, **save):
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
    for text in pages:
        page = doc.new_page()
        if text:
            page.insert_text((72, 72), text)
    doc.save(path, **save)
    doc.close()


@pytest.fixture
def root(tmp_path):
    r = tmp_path / "vault"
    (r / ".obsidian").mkdir(parents=True)
    make_pdf(r / PATH, PAGES)
    return r


@pytest.fixture
def mgr(root, tmp_path):
    settings = AppSettings(embeddings_enabled=False)
    m = IndexManager(root, "v", IndexDB(tmp_path / "i.db"), lambda: settings)
    sync(m)
    return m


def sync(m):
    m.start_sync()
    m.join(20)


def retriever(mgr):
    return HybridRetriever(lambda: AppSettings(embeddings_enabled=False), None)


def test_pages_are_indexed_with_page_headings_and_file_untouched(mgr, root):
    before = (root / PATH).read_bytes()
    chunks = mgr.db.chunks_for(PATH)
    assert [c["heading"] for c in chunks] == ["Page 1", "Page 2", "Page 3", "Page 4"]
    assert "reserved word" in chunks[1]["content"]
    assert mgr.db.keyword_search("semicolon")[0]["heading"] == "Page 4"
    assert (root / PATH).read_bytes() == before


def test_modified_and_deleted_pdfs(mgr, root):
    make_pdf(root / PATH, ["Recursion is a function calling itself."])
    sync(mgr)
    assert [c["heading"] for c in mgr.db.chunks_for(PATH)] == ["Page 1"]
    (root / PATH).unlink()
    sync(mgr)
    assert mgr.db.chunks_for(PATH) == []


@pytest.mark.parametrize("name,why", [("scan.pdf", "No selectable text"), ("locked.pdf", "Password"), ("bad.pdf", "readable")])
def test_unreadable_pdfs_are_skipped_with_a_reason(mgr, root, name, why):
    if name == "scan.pdf":
        make_pdf(root / name, ["", ""])
    elif name == "locked.pdf":
        make_pdf(root / name, ["secret"], encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="x", owner_pw="y")
    else:
        (root / name).write_bytes(b"this is not a pdf")
    sync(mgr)
    row = mgr.db.get_files()[name]
    assert row["status"] == "skipped" and why in row["error"]
    assert mgr.status()["last_result"] == "completed"


def test_cancel_inside_a_pdf_stops_the_run(root, tmp_path, monkeypatch):
    import app.indexing.manager as m

    settings = AppSettings(embeddings_enabled=False)
    mgr = IndexManager(root, "v2", IndexDB(tmp_path / "c.db"), lambda: settings)
    real = m.parse_pdf

    def cancel_first(path, title, should_continue):
        mgr.cancel()
        return real(path, title, should_continue)

    monkeypatch.setattr(m, "parse_pdf", cancel_first)
    sync(mgr)
    assert mgr.status()["last_result"] == "cancelled" and PATH not in mgr.db.get_files()


def test_page_link():
    assert make_wikilink("a/b.pdf", "Page 4") == "[[a/b.pdf#page=4]]"
    assert make_wikilink("a/b.md", "Page 4") == "[[a/b#Page 4]]"


def test_open_pdf_named_pages_overview_and_unindexed(mgr):
    r = retriever(mgr)
    hits, warnings = open_pdf_hits(mgr, r, PATH, "what is on page 3?", 4)
    assert [h["heading"] for h in hits] == ["Page 3"] and not warnings
    hits, warnings = open_pdf_hits(mgr, r, PATH, "summarise this", 2)
    assert [h["heading"] for h in hits] == ["Page 1", "Page 3"] and warnings
    hits, warnings = open_pdf_hits(mgr, r, "nope.pdf", "hi", 4)
    assert hits == [] and "not indexed" in warnings[0]


def test_chat_uses_open_pdf_and_ignores_client_text(mgr, tmp_path):
    from app.rag.chat import ChatInput, ChatService
    from app.storage.conversations import ConversationStore

    svc = ChatService(lambda: AppSettings(embeddings_enabled=False), retriever(mgr),
                      ConversationStore(tmp_path / "chat.db"), None)
    prep = svc.prepare(mgr, ChatInput(message="explain page 2", current_note={"path": PATH, "content": "FORGED"}))
    sent = prep.pkg.messages[-1]["content"]
    assert "reserved word" in sent and "FORGED" not in sent and "<current_note" not in sent
    assert "DAYSTAR-STRUCTURED PROG.pdf" in sent and not prep.pkg.no_evidence
    assert prep.sent_passages()[0]["heading"] == "Page 2"


def test_open_pdf_topic_question_puts_the_matching_page_first(mgr):
    hits, _ = open_pdf_hits(mgr, retriever(mgr), PATH, "semicolon", 3)
    first = hits[0]
    assert (first["heading"] if isinstance(first, dict) else first.heading) == "Page 4" and len(hits) == 3
