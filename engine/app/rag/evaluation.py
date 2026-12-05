"""Retrieval quality metrics. Pure functions, no I/O.

A case is a question plus the note(s) that should be found. Matching is by note path
(case-insensitive, '/' separators); an optional heading makes the match stricter.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Optional, Sequence


@dataclass(frozen=True)
class Expect:
    path: str
    heading: Optional[str] = None


@dataclass
class CaseScore:
    query: str
    first_rank: Optional[int]        # 1-based rank of the first expected hit, None = missed
    found: int                       # how many expected items appear in the ranked list
    expected: int
    returned: int


def _norm(p: str) -> str:
    return p.replace("\\", "/").strip("/").casefold()


def _matches(hit: dict, e: Expect) -> bool:
    if _norm(hit["path"]) != _norm(e.path):
        return False
    return e.heading is None or (hit.get("heading") or "").casefold() == e.heading.casefold()


def score_case(query: str, hits: Sequence[dict], expect: Sequence[Expect]) -> CaseScore:
    first: Optional[int] = None
    found: set[int] = set()
    for rank, h in enumerate(hits, start=1):
        for i, e in enumerate(expect):
            if _matches(h, e):
                found.add(i)
                if first is None:
                    first = rank
    return CaseScore(query, first, len(found), len(expect), len(hits))


@dataclass
class Summary:
    cases: int
    mrr: float
    hit_at: dict[int, float] = field(default_factory=dict)      # share of cases with at least one expected hit in top k
    recall_at: dict[int, float] = field(default_factory=dict)   # mean share of expected items found in top k
    avg_returned: float = 0.0


def summarise(per_k: dict[int, list[CaseScore]], mrr_cases: Sequence[CaseScore]) -> Summary:
    """per_k[k] = case scores computed on the top-k hits; mrr_cases = scores computed on the deepest list."""
    n = len(mrr_cases)
    if n == 0:
        return Summary(0, 0.0)
    mrr = sum(1.0 / c.first_rank for c in mrr_cases if c.first_rank) / n
    hit = {k: sum(1 for c in cs if c.first_rank) / n for k, cs in per_k.items()}
    rec = {k: sum(c.found / c.expected for c in cs if c.expected) / n for k, cs in per_k.items()}
    return Summary(n, round(mrr, 3), {k: round(v, 3) for k, v in hit.items()},
                   {k: round(v, 3) for k, v in rec.items()},
                   round(sum(c.returned for c in mrr_cases) / n, 2))


def evaluate(cases: Sequence[tuple[str, Sequence[dict], Sequence[Expect]]], ks: Sequence[int]) -> tuple[Summary, list[CaseScore]]:
    """cases: (query, ranked hits best-first, expected). Hits must already be limited to max(ks)."""
    per_k = {k: [score_case(q, hits[:k], ex) for q, hits, ex in cases] for k in ks}
    deep = [score_case(q, hits, ex) for q, hits, ex in cases]
    return summarise(per_k, deep), deep
