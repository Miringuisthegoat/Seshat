import pytest

from app.storage.conversations import ConversationStore, make_title


@pytest.fixture
def store(tmp_path):
    return ConversationStore(tmp_path)


def ex(store, cid, q="q", a="a"):
    return store.append_exchange(cid, q, a, provider="gemini", model="m", mode="vault_only",
                                 sources=[{"path": "A.md", "link": "[[A]]"}], warnings=["w"])


def test_make_title():
    assert make_title("  hello   world ") == "hello world"
    assert make_title("") == "New conversation"
    assert len(make_title("x" * 200)) == 60 and make_title("x" * 200).endswith("…")


def test_create_exchange_and_read_back(store):
    cid = store.create("v1", "What is paging?", {"folders": ["A"]})
    ex(store, cid, "What is paging?", "Pages [S1].")
    msgs = store.messages(cid)
    assert [m["role"] for m in msgs] == ["user", "assistant"]
    assert msgs[1]["sources"][0]["link"] == "[[A]]" and msgs[1]["warnings"] == ["w"] and msgs[1]["model"] == "m"
    assert store.get(cid)["scope"] == {"folders": ["A"]}
    assert store.messages(cid, last=1)[0]["role"] == "assistant"


def test_vault_isolation(store):
    cid = store.create("v1", "t")
    assert store.get(cid, "v1") and store.get(cid, "v2") is None
    assert not store.rename(cid, "x", "v2") and not store.delete(cid, "v2")
    assert store.list("v2") == []


def test_list_order_search_and_like_escaping(store):
    a = store.create("v", "Alpha")
    b = store.create("v", "Beta")
    ex(store, a, "tell me about 100% of pages", "ok")
    assert [c["id"] for c in store.list("v")] == [a, b]  # a updated last
    assert [c["id"] for c in store.list("v", q="beta")] == [b]
    assert [c["id"] for c in store.list("v", q="100%")] == [a]
    assert store.list("v", q="%") == [store.list("v", q="%")[0]] and len(store.list("v", q="%")) == 1  # literal %
    assert store.list("v", q="_") == []
    assert store.list("v")[0]["message_count"] == 2


def test_rename_delete_cascade_and_clear(store):
    cid = store.create("v", "t")
    ex(store, cid)
    assert store.rename(cid, "New name") and store.get(cid)["title"] == "New name"
    assert store.delete(cid) and store.get(cid) is None and store.messages(cid) == []
    store.create("v", "1"); store.create("v", "2"); store.create("w", "3")
    assert store.clear("v") == 2 and len(store.list("w")) == 1


def test_persists_across_instances(tmp_path):
    s1 = ConversationStore(tmp_path)
    cid = s1.create("v", "t")
    ex(s1, cid)
    s1.close()
    assert len(ConversationStore(tmp_path).messages(cid)) == 2
