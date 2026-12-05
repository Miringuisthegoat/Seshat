"""Folder / tag / course restrictions, validated once and compiled to a parameterised SQL fragment."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

MAX_ITEMS = 20
MAX_LEN = 200


def _clean(items: Iterable[str] | None, what: str) -> list[str]:
    out: list[str] = []
    for raw in items or ():
        if not isinstance(raw, str):
            raise ValueError(f"{what} must be text")
        s = raw.strip()
        if not s:
            continue
        if len(s) > MAX_LEN:
            raise ValueError(f"{what} entry is too long")
        out.append(s)
    if len(out) > MAX_ITEMS:
        raise ValueError(f"At most {MAX_ITEMS} {what} entries are allowed")
    return out


def _like(s: str) -> str:
    return s.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@dataclass(frozen=True)
class Filters:
    """Different kinds are ANDed; several values of one kind are ORed.

    folders: vault-relative folder (or single note) paths.
    tags:    Obsidian tags without '#'. 'a' also matches nested 'a/b'.
    courses: a folder name anywhere in the note's path, or the note's frontmatter `course:` value.
    """

    folders: tuple[str, ...] = ()
    tags: tuple[str, ...] = ()
    courses: tuple[str, ...] = ()

    @classmethod
    def make(cls, folders: Iterable[str] | None = None, tags: Iterable[str] | None = None,
             courses: Iterable[str] | None = None) -> "Filters":
        fs: list[str] = []
        for f in _clean(folders, "folder"):
            norm = f.replace("\\", "/")
            if norm.startswith("/"):
                raise ValueError(f"Vault-relative folder required, got: {f!r}")
            norm = norm.strip("/")
            if norm.startswith("./"):
                norm = norm[2:]
            if not norm or ":" in norm or ".." in norm.split("/"):
                raise ValueError(f"Vault-relative folder required, got: {f!r}")
            fs.append(norm)
        ts = [t.lstrip("#").strip().lower() for t in _clean(tags, "tag")]
        return cls(tuple(fs), tuple(t for t in ts if t), tuple(_clean(courses, "course")))

    @property
    def is_empty(self) -> bool:
        return not (self.folders or self.tags or self.courses)


def build_where(f: Filters, alias: str = "c") -> tuple[str, list]:
    """Returns (sql_fragment, params). The fragment has no leading AND; empty string means no restriction."""
    parts: list[str] = []
    params: list = []
    if f.folders:
        ors = []
        for folder in f.folders:
            ors.append(f"({alias}.path = ? OR {alias}.path LIKE ? ESCAPE '\\')")
            params += [folder, _like(folder) + "/%"]
        parts.append("(" + " OR ".join(ors) + ")")
    if f.tags:
        ors = []
        for t in f.tags:
            ors.append(f"EXISTS (SELECT 1 FROM json_each({alias}.tags) j WHERE lower(j.value) = ? OR lower(j.value) LIKE ? ESCAPE '\\')")
            params += [t, _like(t) + "/%"]
        parts.append("(" + " OR ".join(ors) + ")")
    if f.courses:
        ors = []
        for c in f.courses:
            low = c.lower()
            ors.append(
                f"(lower('/' || {alias}.path) LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM files f WHERE f.path = {alias}.path "
                f"AND lower(json_extract(f.frontmatter, '$.course')) = ?))")
            params += ["%/" + _like(low) + "/%", low]
        parts.append("(" + " OR ".join(ors) + ")")
    return " AND ".join(parts), params
