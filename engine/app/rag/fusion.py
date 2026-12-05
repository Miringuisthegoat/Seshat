"""Reciprocal Rank Fusion.

Chosen because keyword (BM25) scores and cosine similarities live on unrelated scales, so adding or
normalising raw scores is fragile; ranks are comparable. score(d) = sum over channels of w / (k + rank),
rank starting at 1. k=60 is the value from the original RRF paper (Cormack et al., 2009).
"""
from __future__ import annotations

from typing import Mapping, Optional, Sequence

RRF_K = 60


def rrf(rankings: Mapping[str, Sequence[str]], k: int = RRF_K,
        weights: Optional[Mapping[str, float]] = None) -> list[tuple[str, float, dict[str, int]]]:
    """Returns [(id, fused_score, {channel: rank})] best first. Deterministic: ties break on best rank, then id."""
    scores: dict[str, float] = {}
    ranks: dict[str, dict[str, int]] = {}
    for channel, ids in rankings.items():
        w = 1.0 if weights is None else weights.get(channel, 1.0)
        seen: set[str] = set()
        pos = 0
        for cid in ids:
            if cid in seen:  # a channel contributes each document once
                continue
            seen.add(cid)
            pos += 1
            scores[cid] = scores.get(cid, 0.0) + w / (k + pos)
            ranks.setdefault(cid, {})[channel] = pos
    return sorted(((cid, s, ranks[cid]) for cid, s in scores.items()),
                  key=lambda t: (-t[1], min(t[2].values()), t[0]))
