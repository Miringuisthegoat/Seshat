"""Context builder: turns ranked retrieval hits into a safe, budgeted prompt package.

Independent of any provider and of the retriever's exact classes: hits may be dicts or objects
exposing chunk_id / path / heading / content / score (see ``passage_from_hit``).
"""
from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from typing import Any, Iterable, Optional

from app.indexing.chunker import estimate_tokens
from app.rag.prompts import AnswerMode, build_system_prompt
from app.rag.sanitize import clean_user_text, detect_injection, neutralize

_OLD_MARKERS = re.compile(r"\s*\[S\d+(?:\s*,\s*S\d+)*\]")
_TRUNC_MARK = " …[truncated]"


@dataclass
class Passage:
    chunk_id: str
    path: str
    heading: str
    content: str
    score: float = 0.0
    heading_path: str = ""
    tags: list[str] = field(default_factory=list)
    sid: str = ""  # "S1", "S2"... assigned by the builder
    flags: list[str] = field(default_factory=list)  # injection patterns detected
    truncated: bool = False


@dataclass
class ContextPackage:
    system: str
    messages: list[dict[str, str]]  # chat history + final user message (role/content)
    passages: list[Passage]  # only passages actually sent to the model
    mode: AnswerMode
    token_estimate: int
    dropped: int = 0  # retrieved hits not sent (budget/duplicates/caps/threshold)
    warnings: list[str] = field(default_factory=list)
    flagged_sources: list[str] = field(default_factory=list)  # sids with instruction-like text
    no_evidence: bool = False  # vault-only with nothing to ground on: skip the model call

    def source_map(self) -> dict[str, Passage]:
        return {p.sid: p for p in self.passages}


def _get(hit: Any, *names: str, default: Any = None) -> Any:
    for n in names:
        v = hit.get(n) if isinstance(hit, dict) else getattr(hit, n, None)
        if v is not None:
            return v
    return default


def passage_from_hit(hit: Any) -> Passage:
    tags = _get(hit, "tags", default=[]) or []
    if isinstance(tags, str):
        tags = [t for t in re.split(r"[,\s]+", tags) if t]
    return Passage(
        chunk_id=str(_get(hit, "chunk_id", "id", default="")),
        path=str(_get(hit, "path", "note_path", default="")).replace("\\", "/"),
        heading=str(_get(hit, "heading", default="") or ""),
        heading_path=str(_get(hit, "heading_path", default="") or ""),
        content=str(_get(hit, "content", "text", default="") or ""),
        score=float(_get(hit, "score", "rrf_score", "fused_score", default=0.0) or 0.0),
        tags=list(tags),
    )


def truncate_to_tokens(text: str, max_tokens: int) -> tuple[str, bool]:
    """Cut ``text`` to about ``max_tokens`` at a paragraph/sentence/word boundary."""
    if estimate_tokens(text) <= max_tokens:
        return text, False
    limit = max(0, max_tokens * 4 - len(_TRUNC_MARK))
    cut = text[:limit]
    for sep in ("\n\n", "\n", ". "):
        i = cut.rfind(sep)
        if i >= limit * 0.6:
            cut = cut[: i + (1 if sep == ". " else 0)]
            break
    else:
        i = cut.rfind(" ")
        if i > 0:
            cut = cut[:i]
    return cut.rstrip() + _TRUNC_MARK, True


def _attr(value: str) -> str:
    return neutralize(value).replace('"', "'").replace("\n", " ").replace("<", "\u2039").replace(">", "\u203a")[:200]


class ContextBuilder:
    def __init__(
        self,
        *,
        token_budget: int = 3500,
        max_passages: int = 8,
        max_per_note: int = 3,
        min_score: Optional[float] = None,
        selected_max_tokens: int = 1500,
        note_max_tokens: int = 1200,
        history_token_budget: int = 1500,
        min_truncate_tokens: int = 150,
        app_name: str = "Seshat",
    ) -> None:
        self.token_budget = token_budget
        self.max_passages = max_passages
        self.max_per_note = max_per_note
        self.min_score = min_score
        self.selected_max_tokens = selected_max_tokens
        self.note_max_tokens = note_max_tokens
        self.history_token_budget = history_token_budget
        self.min_truncate_tokens = min_truncate_tokens
        self.app_name = app_name

    # ------------------------------------------------------------------
    def select_passages(self, hits: Iterable[Any]) -> tuple[list[Passage], int]:
        """Dedupe, cap per note, apply threshold and token budget. Keeps the retriever's ranking."""
        chosen: list[Passage] = []
        seen_ids: set[str] = set()
        seen_hash: set[str] = set()
        per_note: dict[str, int] = {}
        used = 0
        total = 0
        truncated_one = False
        for hit in hits:
            total += 1
            p = passage_from_hit(hit)
            if not p.path or not p.content.strip():
                continue
            if self.min_score is not None and p.score < self.min_score:
                continue
            h = hashlib.sha1(re.sub(r"\s+", " ", p.content).strip().lower().encode("utf-8")).hexdigest()
            if (p.chunk_id and p.chunk_id in seen_ids) or h in seen_hash:
                continue
            if per_note.get(p.path, 0) >= self.max_per_note or len(chosen) >= self.max_passages:
                continue
            p.content = neutralize(p.content)
            p.flags = detect_injection(p.content)
            tokens = estimate_tokens(p.content)
            remaining = self.token_budget - used
            if tokens > remaining:
                if truncated_one or remaining < self.min_truncate_tokens:
                    continue
                p.content, p.truncated = truncate_to_tokens(p.content, remaining)
                tokens = estimate_tokens(p.content)
                truncated_one = True
            seen_ids.add(p.chunk_id)
            seen_hash.add(h)
            per_note[p.path] = per_note.get(p.path, 0) + 1
            used += tokens
            chosen.append(p)
        for i, p in enumerate(chosen, 1):
            p.sid = f"S{i}"
        return chosen, total - len(chosen)

    def _history(self, history: Optional[list[dict[str, str]]]) -> list[dict[str, str]]:
        out: list[dict[str, str]] = []
        used = 0
        for m in reversed(history or []):
            role = m.get("role")
            if role not in ("user", "assistant"):
                continue
            text = clean_user_text(m.get("content", ""), 4000)
            if role == "assistant":
                text = _OLD_MARKERS.sub("", neutralize(text))  # old [S#] ids no longer map to anything
            if not text.strip():
                continue
            t = estimate_tokens(text)
            if used + t > self.history_token_budget:
                break
            used += t
            out.append({"role": role, "content": text})
        out.reverse()
        while out and out[0]["role"] != "user":  # providers expect a user turn first
            out.pop(0)
        return out

    # ------------------------------------------------------------------
    def build(
        self,
        question: str,
        hits: Iterable[Any],
        *,
        mode: AnswerMode = "vault_only",
        current_note: Optional[dict[str, str]] = None,  # {"path": ..., "content": ...}
        selected_text: Optional[str] = None,
        history: Optional[list[dict[str, str]]] = None,
    ) -> ContextPackage:
        question = clean_user_text(question, 4000).strip()
        passages, dropped = self.select_passages(hits)
        warnings: list[str] = []
        blocks: list[str] = []

        for p in passages:
            attrs = f'id="{p.sid}" note="{_attr(p.path)}"'
            if p.heading:
                attrs += f' heading="{_attr(p.heading)}"'
            blocks.append(f"<source {attrs}>\n{p.content}\n</source>")

        have_selection = bool(selected_text and selected_text.strip())
        if have_selection:
            sel, cut = truncate_to_tokens(neutralize(clean_user_text(selected_text or "", 20000)), self.selected_max_tokens)
            if cut:
                warnings.append("Selected text was truncated to fit the context budget.")
            blocks.append(f"<selected_text>\n{sel}\n</selected_text>")

        have_note = bool(current_note and (current_note.get("content") or "").strip())
        if have_note and current_note is not None:
            body, cut = truncate_to_tokens(neutralize(current_note["content"]), self.note_max_tokens)
            if cut:
                warnings.append("Current note was truncated to fit the context budget.")
            blocks.append(f'<current_note note="{_attr(current_note.get("path", ""))}">\n{body}\n</current_note>')

        flagged = [p.sid for p in passages if p.flags]
        if flagged:
            warnings.append("Instruction-like text found in " + ", ".join(flagged) + "; treated as data only.")
        if dropped and not passages:
            warnings.append("Retrieved passages were all filtered out (threshold, duplicates or budget).")

        no_evidence = mode == "vault_only" and not passages and not have_selection and not have_note
        system = build_system_prompt(
            mode, self.app_name, has_sources=bool(passages),
            flagged=[f"{p.sid} ({', '.join(p.flags)})" for p in passages if p.flags],
        )
        user_content = ("\n\n".join(blocks) + "\n\n" if blocks else "") + f"Question: {question}"
        messages = self._history(history) + [{"role": "user", "content": user_content}]
        tokens = estimate_tokens(system) + sum(estimate_tokens(m["content"]) for m in messages)
        return ContextPackage(
            system=system, messages=messages, passages=passages, mode=mode, token_estimate=tokens,
            dropped=dropped, warnings=warnings, flagged_sources=flagged, no_evidence=no_evidence,
        )
