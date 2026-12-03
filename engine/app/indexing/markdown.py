"""Markdown parsing that keeps structure (headings, tags, links, frontmatter)."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Iterator

import yaml

_FRONTMATTER = re.compile(r"\A---[ \t]*\n(.*?)\n(?:---|\.\.\.)[ \t]*(?:\n|\Z)", re.DOTALL)
_HEADING = re.compile(r"^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$")
_FENCE = re.compile(r"^[ \t]{0,3}(`{3,}|~{3,})")
_INLINE_CODE = re.compile(r"`[^`\n]*`")
_TAG = re.compile(r"(?<![\w#&/])#((?=[\w/\-]*[A-Za-z_])[\w/\-]+)")
_WIKILINK = re.compile(r"!?\[\[([^\[\]|#^]+?)(?:[#^][^\[\]|]*)?(?:\|[^\[\]]*)?\]\]")


@dataclass
class Section:
    heading: str  # "" for text before the first heading
    heading_path: list[str]
    level: int
    text: str


@dataclass
class ParsedNote:
    title: str
    frontmatter: dict[str, Any] = field(default_factory=dict)
    tags: list[str] = field(default_factory=list)
    wikilinks: list[str] = field(default_factory=list)
    sections: list[Section] = field(default_factory=list)


def code_flags(lines: list[str]) -> list[bool]:
    """True for every line that is a fence line or inside a fenced code block."""
    flags: list[bool] = []
    fence: tuple[str, int] | None = None
    for line in lines:
        m = _FENCE.match(line)
        if fence is None:
            if m:
                fence = (m.group(1)[0], len(m.group(1)))
                flags.append(True)
            else:
                flags.append(False)
        else:
            flags.append(True)
            if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= fence[1] and line.strip().strip(fence[0]) == "":
                fence = None
    return flags


def _split_frontmatter(text: str) -> tuple[dict[str, Any], str]:
    m = _FRONTMATTER.match(text)
    if not m:
        return {}, text
    try:
        data = yaml.safe_load(m.group(1))
    except yaml.YAMLError:
        data = None
    return (data if isinstance(data, dict) else {}), text[m.end():]


def _frontmatter_tags(fm: dict[str, Any]) -> Iterator[str]:
    raw = fm.get("tags", fm.get("tag"))
    items: list[Any] = []
    if isinstance(raw, str):
        items = [x for x in re.split(r"[,\s]+", raw) if x]
    elif isinstance(raw, list):
        items = raw
    for item in items:
        tag = str(item).strip().lstrip("#")
        if tag:
            yield tag


def _dedupe(items: list[str]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for i in items:
        key = i.casefold()
        if key not in seen:
            seen.add(key)
            out.append(i)
    return out


def parse_markdown(text: str, fallback_title: str = "") -> ParsedNote:
    text = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    fm, body = _split_frontmatter(text)
    lines = body.split("\n")
    flags = code_flags(lines)

    sections: list[Section] = []
    stack: list[tuple[int, str]] = []
    heading, level, path = "", 0, []
    buf: list[str] = []

    def flush() -> None:
        content = "\n".join(buf).strip("\n")
        if content.strip():
            sections.append(Section(heading, list(path), level, content))

    for line, is_code in zip(lines, flags):
        m = None if is_code else _HEADING.match(line)
        if m:
            flush()
            lvl, title = len(m.group(1)), m.group(2).strip()
            while stack and stack[-1][0] >= lvl:
                stack.pop()
            stack.append((lvl, title))
            heading, level, path = title, lvl, [h for _, h in stack]
            buf = []
        else:
            buf.append(line)
    flush()

    prose = "\n".join(_INLINE_CODE.sub("", ln) for ln, c in zip(lines, flags) if not c)
    tags = _dedupe(list(_frontmatter_tags(fm)) + _TAG.findall(prose))
    links = _dedupe([t.strip().removesuffix(".md") for t in _WIKILINK.findall(prose) if t.strip()])

    title = next((s.heading for s in sections if s.level == 1), "") or next(
        (h for lvl, h in ([] if not stack else [stack[0]]) if lvl == 1), ""
    )
    return ParsedNote(title=title or fallback_title, frontmatter=fm, tags=tags, wikilinks=links, sections=sections)
