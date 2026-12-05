import pytest

from app.rag.evaluation import Expect, evaluate, score_case


def H(path, heading=""):
    return {"path": path, "heading": heading}


def test_score_case_ranks_and_found_counts():
    hits = [H("A.md"), H("B.md", "X"), H("C.md")]
    s = score_case("q", hits, [Expect("c.md"), Expect("B.md", "x")])
    assert s.first_rank == 2 and s.found == 2 and s.expected == 2 and s.returned == 3
    assert score_case("q", hits, [Expect("Z.md")]).first_rank is None
    assert score_case("q", hits, [Expect("B.md", "Other")]).first_rank is None  # heading must match when given
    assert score_case("q", hits, [Expect("a\\A.md".replace("a\\", ""))]).first_rank == 1  # separator/case tolerant
    assert score_case("q", [], [Expect("A.md")]).first_rank is None


def test_metrics():
    cases = [
        ("q1", [H("A.md"), H("B.md"), H("C.md")], [Expect("A.md")]),          # rank 1
        ("q2", [H("A.md"), H("B.md"), H("C.md")], [Expect("C.md")]),          # rank 3
        ("q3", [H("A.md"), H("B.md"), H("C.md")], [Expect("Z.md")]),          # miss
        ("q4", [H("A.md"), H("B.md"), H("C.md")], [Expect("A.md"), Expect("Z.md")]),  # half
    ]
    summary, deep = evaluate(cases, [1, 3])
    assert summary.cases == 4
    assert summary.mrr == pytest.approx((1 + 1 / 3 + 0 + 1) / 4, abs=1e-3)
    assert summary.hit_at == {1: 0.5, 3: 0.75}
    assert summary.recall_at == {1: 0.375, 3: 0.625}
    assert [c.first_rank for c in deep] == [1, 3, None, 1]


def test_k_truncates_ranked_list():
    summary, _ = evaluate([("q", [H("A.md"), H("B.md")], [Expect("B.md")])], [1, 2])
    assert summary.hit_at == {1: 0.0, 2: 1.0}


def test_empty():
    summary, deep = evaluate([], [1])
    assert summary.cases == 0 and summary.mrr == 0.0 and deep == []
