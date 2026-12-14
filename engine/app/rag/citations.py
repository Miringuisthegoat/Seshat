"""Citation resolution and validation.

The model cites with ids ([S1]) that map to passages we actually sent. We never trust the
model for paths or headings: links are built from the retrieved passage metadata and then
checked against the index and (optionally) the vault on disk. Unknown ids and stale/missing
notes are removed from the answer text instead of being shown as sources.
"""
from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any, Optional, Protocol

from app.rag.context import ContextPackage, Passage

_MARKER_RE = re.compile(r"\[(S\d+(?:\s*,\s*S\d+)*)\]")
_HEADING_BAD = re.compile(r"[#^|\[\]]")
_PDF_PAGE = re.compile(r"Page (\d+)")


class IndexLike(Protocol):
    def get_files(self) -> dict[str, dict[str, Any]]: ...
    def chunks_for(self, path: str) -> list[dict[str, Any]]: ...


@dataclass
class Citation:
    sid: str
    n: int  # 1-based display number in order of first use
    path: str
    heading: str  # "" when unverified or absent
    link: str  # [[Note#Heading]] (Obsidian wikilink)
    heading_verified: bool
    score: float = 0.0


@dataclass
class CitationResult:
    text: str  # answer with invalid markers removed
    citations: list[Citation] = field(default_factory=list)  # cited AND verified
    related: list[Citation] = field(default_factory=list)  # retrieved but not cited (display separately)
    invalid_markers: list[str] = field(default_factory=list)
    stale_sources: list[str] = field(default_factory=list)  # note no longer in index/vault
    uncited: bool = False
    warnings: list[str] = field(default_factory=list)

    def sources_markdown(self) -> str:
        if not self.citations:
            return ""
        return "**Sources**\n" + "\n".join(f"- {c.link}" for c in self.citations)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def safe_vault_file(vault_root: Path, rel: str) -> Optional[Path]:
    """Resolve a vault-relative path; None if absolute, traversing, or outside the vault."""
    norm = rel.replace("\\", "/")
    parts = PurePosixPath(norm).parts
    if not norm or norm.startswith("/") or ":" in norm or ".." in parts:
        return None
    root = vault_root.resolve()
    full = (root / norm).resolve()
    try:
        full.relative_to(root)
    except ValueError:
        return None
    return full


def make_wikilink(path: str, heading: str = "") -> str:
    target = path.replace("\\", "/")
    if target.lower().endswith(".md"):
        target = target[:-3]
    page = _PDF_PAGE.fullmatch(heading) if target.lower().endswith(".pdf") else None
    if page:  # Obsidian's syntax for a PDF page
        return f"[[{target}#page={page.group(1)}]]"
    clean_heading = re.sub(r"\s+", " ", _HEADING_BAD.sub("", heading)).strip()
    return f"[[{target}#{clean_heading}]]" if clean_heading else f"[[{target}]]"


class CitationResolver:
    def __init__(self, db: Optional[IndexLike] = None, vault_root: Optional[Path] = None) -> None:
        self.db = db
        self.vault_root = vault_root

    def _verify(self, p: Passage, files: Optional[dict[str, dict[str, Any]]], headings: dict[str, set[str]]) -> tuple[bool, bool]:
        """Return (note exists, heading verified)."""
        if files is not None:
            row = files.get(p.path)
            if not row or row.get("status") != "indexed":
                return False, False
        if self.vault_root is not None:
            full = safe_vault_file(self.vault_root, p.path)
            if full is None or not full.is_file():
                return False, False
        if not p.heading:
            return True, False
        if self.db is None:
            return True, False
        if p.path not in headings:
            headings[p.path] = {str(c.get("heading") or "") for c in self.db.chunks_for(p.path)}
        return True, p.heading in headings[p.path]

    def resolve(self, answer: str, package: ContextPackage) -> CitationResult:
        sources = package.source_map()
        files = self.db.get_files() if self.db is not None else None
        headings: dict[str, set[str]] = {}
        verified: dict[str, Optional[Citation]] = {}  # sid -> Citation, None if stale
        stale: list[str] = []

        def check(sid: str) -> Optional[Citation]:
            if sid in verified:
                return verified[sid]
            p = sources[sid]
            exists, h_ok = self._verify(p, files, headings)
            if not exists:
                verified[sid] = None
                stale.append(p.path)
                return None
            heading = p.heading if h_ok else ""
            verified[sid] = Citation(sid=sid, n=0, path=p.path, heading=heading, link=make_wikilink(p.path, heading),
                                     heading_verified=h_ok, score=p.score)
            return verified[sid]

        invalid: list[str] = []
        order: list[str] = []

        def repl(m: re.Match[str]) -> str:
            keep: list[str] = []
            for sid in (s.strip() for s in m.group(1).split(",")):
                if sid not in sources:
                    invalid.append(sid)
                elif check(sid) is None:
                    continue
                else:
                    keep.append(sid)
                    if sid not in order:
                        order.append(sid)
            return "[" + ", ".join(keep) + "]" if keep else ""

        text = _MARKER_RE.sub(repl, answer)
        text = re.sub(r"[ \t]+([.,;:!?])", r"\1", re.sub(r"[ \t]{2,}", " ", text)).strip()

        citations: list[Citation] = []
        for i, sid in enumerate(order, 1):
            c = verified[sid]
            assert c is not None
            c.n = i
            citations.append(c)

        related: list[Citation] = []
        for p in package.passages:
            if p.sid in order:
                continue
            c = check(p.sid)
            if c is not None and not any(r.path == c.path and r.heading == c.heading for r in related + citations):
                related.append(c)

        warnings: list[str] = []
        if invalid:
            warnings.append("Removed citation(s) the model made up: " + ", ".join(sorted(set(invalid))) + ".")
        if stale:
            warnings.append("Some cited notes no longer exist in the vault/index: " + ", ".join(sorted(set(stale))) + ".")
        uncited = bool(package.passages) and not citations
        if uncited:
            warnings.append("This answer cites none of the retrieved notes; check it against your notes.")
        return CitationResult(
            text=text, citations=citations, related=related, invalid_markers=sorted(set(invalid)),
            stale_sources=sorted(set(stale)), uncited=uncited, warnings=warnings,
        )
