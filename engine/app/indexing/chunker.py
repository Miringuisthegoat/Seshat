"""Heading-aware chunking. Token counts are estimates (about 4 characters per token)."""
from __future__ import annotations

from dataclasses import dataclass

from app.indexing.markdown import Section, code_flags


@dataclass
class Chunk:
    chunk_index: int
    heading: str
    heading_path: str  # "Parent > Child"
    content: str
    token_estimate: int


def estimate_tokens(text: str) -> int:
    return max(1, (len(text) + 3) // 4)


def _blocks(text: str) -> list[str]:
    """Split on blank lines, keeping fenced code (and therefore its blank lines) intact."""
    lines = text.split("\n")
    out: list[str] = []
    cur: list[str] = []
    for line, is_code in zip(lines, code_flags(lines)):
        if not is_code and not line.strip():
            if cur:
                out.append("\n".join(cur))
                cur = []
        else:
            cur.append(line)
    if cur:
        out.append("\n".join(cur))
    return out


def _wrap(line: str, max_chars: int) -> list[str]:
    parts: list[str] = []
    cur = ""
    for word in line.split(" "):
        while len(word) > max_chars:  # pathological unbroken string
            if cur:
                parts.append(cur)
                cur = ""
            parts.append(word[:max_chars])
            word = word[max_chars:]
        if cur and len(cur) + 1 + len(word) > max_chars:
            parts.append(cur)
            cur = word
        else:
            cur = word if not cur else cur + " " + word
    if cur:
        parts.append(cur)
    return parts


def _split_long(block: str, max_tokens: int) -> list[str]:
    max_chars = max_tokens * 4
    if len(block) <= max_chars:
        return [block]
    parts: list[str] = []
    cur = ""
    for line in block.split("\n"):
        for piece in [line] if len(line) <= max_chars else _wrap(line, max_chars):
            if cur and len(cur) + 1 + len(piece) > max_chars:
                parts.append(cur)
                cur = piece
            else:
                cur = piece if not cur else cur + "\n" + piece
    if cur:
        parts.append(cur)
    return parts


def chunk_sections(sections: list[Section], chunk_tokens: int = 650, overlap_tokens: int = 80) -> list[Chunk]:
    out: list[Chunk] = []

    def emit(sec: Section, blocks: list[str]) -> None:
        content = "\n\n".join(blocks)
        out.append(Chunk(len(out), sec.heading, " > ".join(sec.heading_path), content, estimate_tokens(content)))

    for sec in sections:
        blocks: list[str] = []
        for b in _blocks(sec.text):
            blocks.extend(_split_long(b, chunk_tokens))
        if not blocks:
            continue
        cur: list[str] = []
        cur_t = 0
        for b in blocks:
            bt = estimate_tokens(b)
            if cur and cur_t + bt > chunk_tokens:
                emit(sec, cur)
                carry: list[str] = []
                ct = 0
                for prev in reversed(cur):  # overlap only within one section
                    pt = estimate_tokens(prev)
                    if ct + pt > overlap_tokens:
                        break
                    carry.insert(0, prev)
                    ct += pt
                if ct + bt > chunk_tokens:
                    carry, ct = [], 0
                cur, cur_t = carry, ct
            cur.append(b)
            cur_t += bt
        if cur:
            emit(sec, cur)
    return out
