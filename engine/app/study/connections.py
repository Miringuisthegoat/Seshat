"""Cross-note connections (Phase 5d). Everything here is LOCAL: no model call, nothing leaves the computer, nothing is written.

It reads Seshat's own index (never the vault files) and answers four questions:

* overview  - how connected is the vault (links, orphans, hubs)?
* related   - which notes are related to this one but not linked yet, and why?
* mentions  - where does text name another note without linking to it (both directions)?
* gaps      - what looks missing: broken links, stub notes, terms with no note, planner topics with no note.

Every result is a suggestion. Paths come from the index, so none can be invented. The plugin decides what to do with them and
asks the user before it changes any note.
"""
from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Iterable, Optional

from app.indexing.markdown import code_flags, parse_markdown
from app.rag.citations import make_wikilink
from app.rag.filters import Filters

RRF_K = 60
MIN_NAME_CHARS = 4
MAX_NAMES = 5000
STUB_WORDS = 40
GENERIC_NAMES = {
    "introduction", "intro", "summary", "overview", "notes", "note", "index", "home", "untitled", "todo", "to do", "contents",
    "references", "reference", "links", "template", "templates", "readme", "example", "examples", "questions", "answers", "lecture",
    "revision", "review", "exam", "exams", "quiz", "course", "week", "chapter", "topic", "topics", "general", "misc", "other",
}
STOPWORDS = frozenset(
    "the and for that with this from are was were have has had not but you your they their them then than there these those which what when "
    "where who whom why how can could would should will shall may might must also into onto over under about above below after before between "
    "each other such some any all both more most less very just only own same too here out off per via use used using one two three its "
    "his her she him our ours let get got make made like see seen note notes example examples called known given since because while "
    "being been does did done doing else etc eg ie new".split()
)
_TOKEN = re.compile(r"[A-Za-z][A-Za-z0-9'\-]{2,}")
_WORD = re.compile(r"\w+", re.UNICODE)
_BOLD = re.compile(r"(?<!\*)\*\*([^*\n]{3,60}?)\*\*(?!\*)|(?<!_)__([^_\n]{3,60}?)__(?!_)")
_FM = re.compile(r"\A---[ \t]*\n.*?\n(?:---|\.\.\.)[ \t]*(?:\n|\Z)", re.DOTALL)
_MASKS = [
    re.compile(r"!?\[\[[^\[\]]*\]\]"),               # wikilinks and embeds
    re.compile(r"!?\[[^\]\n]*\]\([^)\n]*\)"),         # markdown links and images
    re.compile(r"`[^`\n]*`"),                         # inline code
    re.compile(r"<!--.*?-->", re.DOTALL),             # html comments
    re.compile(r"https?://\S+"),                      # bare urls
    re.compile(r"(?<![\w#&/])#[\w/\-]*[A-Za-z_][\w/\-]*"),  # tags
]


class ConnectionsError(Exception):
    def __init__(self, code: str, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


def _blank(m: "re.Match[str]") -> str:
    return re.sub(r"[^\n]", " ", m.group(0))


def mask_text(text: str) -> str:
    """Same length as `text`, with everything that must never be turned into a link replaced by spaces:
    frontmatter, fenced and inline code, existing links, urls, tags, comments and heading lines."""
    text = text.replace("\r\n", "\n")
    m = _FM.match(text)
    if m:
        text = _blank(m) + text[m.end():]
    lines = text.split("\n")
    flags = code_flags(lines)
    out = [" " * len(ln) if (f or ln.lstrip().startswith("#") and re.match(r"^\s{0,3}#{1,6}\s", ln)) else ln for ln, f in zip(lines, flags)]
    text = "\n".join(out)
    for rx in _MASKS:
        text = rx.sub(_blank, text)
    return text


def snippet_at(text: str, start: int, end: int, width: int = 160) -> str:
    a = text.rfind("\n", 0, start) + 1
    b = text.find("\n", end)
    b = len(text) if b < 0 else b
    line = text[a:b].strip()
    rel = start - a
    if len(line) <= width:
        return line
    lo = max(0, min(rel - width // 2, len(line) - width))
    return ("…" if lo else "") + line[lo:lo + width].strip() + ("…" if lo + width < len(line) else "")


def _parse_json(raw: Any, default: Any) -> Any:
    if isinstance(raw, (dict, list)):
        return raw
    try:
        v = json.loads(raw) if raw else default
    except (TypeError, ValueError):
        return default
    return v if isinstance(v, type(default)) else default


def name_of(path: str) -> str:
    return path.replace("\\", "/").rsplit("/", 1)[-1].removesuffix(".md")


def parent_of(path: str) -> str:
    p = path.replace("\\", "/")
    return p.rsplit("/", 1)[0] if "/" in p else ""


def _aliases(fm: dict[str, Any]) -> list[str]:
    raw = fm.get("aliases", fm.get("alias"))
    items = re.split(r"\s*,\s*", raw) if isinstance(raw, str) else raw if isinstance(raw, list) else []
    return [str(a).strip() for a in items if str(a).strip()]


@dataclass
class Note:
    path: str
    name: str
    title: str
    tags: list[str]
    aliases: list[str]
    course: str
    sections: list[tuple[str, str]]  # (heading, text)
    words: int
    headings: list[str]


def _in_scope(n: Note, f: Filters) -> bool:
    if f.is_empty:
        return True
    low = n.path.lower()
    if f.folders and not any(low == x.lower() or low.startswith(x.lower() + "/") for x in f.folders):
        return False
    if f.tags and not any(t.lower() == x or t.lower().startswith(x + "/") for t in n.tags for x in f.tags):
        return False
    if f.courses and not any(("/" + low).find("/" + c.lower() + "/") >= 0 or n.course.lower() == c.lower() for c in f.courses):
        return False
    return True


class VaultGraph:
    """The vault as a graph. Built from the index each time (milliseconds for a few hundred notes)."""

    def __init__(self, notes: dict[str, Note], raw_links: dict[str, list[str]], scope: set[str]) -> None:
        self.notes, self.scope = notes, scope
        self._by_name: dict[str, list[str]] = {}
        self._by_path: dict[str, str] = {}
        for p in sorted(notes, key=lambda x: (len(x), x)):
            self._by_name.setdefault(notes[p].name.casefold(), []).append(p)
            self._by_path[p.removesuffix(".md").casefold()] = p
        self.out: dict[str, set[str]] = {p: set() for p in notes}
        self.inn: dict[str, set[str]] = {p: set() for p in notes}
        self.unresolved: dict[str, dict[str, Any]] = {}
        self.link_count = 0
        for src, targets in raw_links.items():
            for t in targets:
                self.link_count += 1
                dst = self.resolve(t)
                if dst is None:
                    u = self.unresolved.setdefault(t.casefold(), {"target": t, "from": set()})
                    u["from"].add(src)
                elif dst != src:
                    self.out[src].add(dst)
                    self.inn[dst].add(src)

    def resolve(self, target: str) -> Optional[str]:
        t = target.replace("\\", "/").strip().removesuffix(".md").casefold()
        if not t:
            return None
        if t in self._by_path:
            return self._by_path[t]
        if "/" in t:
            hits = [p for k, p in self._by_path.items() if k.endswith("/" + t)]
            return min(hits, key=lambda x: (len(x), x)) if hits else None
        hits = self._by_name.get(t)
        return hits[0] if hits else None  # shortest path wins, like Obsidian

    def neighbours(self, p: str) -> set[str]:
        return self.out.get(p, set()) | self.inn.get(p, set())

    def degree(self, p: str) -> int:
        return len(self.neighbours(p))


def build_graph(mgr: Any, filters: Filters = Filters()) -> VaultGraph:
    db = mgr.db
    notes: dict[str, Note] = {}
    links: dict[str, list[str]] = {}
    for path, row in db.get_files().items():
        if row.get("status") != "indexed" or not path.lower().endswith(".md"):
            continue
        chunks = db.chunks_for(path)
        fm = _parse_json(row.get("frontmatter"), {})
        tags = _parse_json(chunks[0].get("tags"), []) if chunks else []
        sections: list[tuple[str, str]] = []
        for c in chunks:
            sections.append((c.get("heading") or "", c.get("content") or ""))
        words = sum(len(_WORD.findall(mask_text(t))) for _, t in sections)
        heads = [h for h, _ in sections if h]
        notes[path] = Note(path, name_of(path), (row.get("title") or name_of(path)).strip(), [str(t) for t in tags], _aliases(fm),
                           str(fm.get("course", "") or ""), sections, words, list(dict.fromkeys(heads)))
        links[path] = db.links_for(path)
    scope = {p for p, n in notes.items() if _in_scope(n, filters)}
    return VaultGraph(notes, links, scope)


# ------------------------------------------------------------------------------------------------ overview
def overview(g: VaultGraph, hubs: int = 8, orphans: int = 30) -> dict[str, Any]:
    sc = sorted(g.scope)
    orph = [p for p in sc if not g.neighbours(p)]
    ranked = sorted(sc, key=lambda p: (-len(g.inn[p]), -len(g.out[p]), p))
    folders: dict[str, dict[str, int]] = {}
    for p in sc:
        f = folders.setdefault(parent_of(p) or "(vault root)", {"notes": 0, "words": 0, "stubs": 0, "orphans": 0})
        f["notes"] += 1
        f["words"] += g.notes[p].words
        f["stubs"] += g.notes[p].words < STUB_WORDS
        f["orphans"] += p in orph
    resolved = sum(len(g.out[p]) for p in sc)
    return {
        "stats": {"notes": len(sc), "links": sum(len(g.out[p]) for p in sc), "unresolved_links": sum(len(u["from"] & g.scope) for u in g.unresolved.values()),
                  "orphans": len(orph), "linked_notes": len(sc) - len(orph), "avg_links_per_note": round(resolved / len(sc), 2) if sc else 0.0},
        "hubs": [{"path": p, "title": g.notes[p].title, "link": make_wikilink(p), "linked_from": len(g.inn[p]), "links_to": len(g.out[p])}
                 for p in ranked[:hubs] if g.inn[p] or g.out[p]],
        "orphans": [{"path": p, "title": g.notes[p].title, "link": make_wikilink(p), "words": g.notes[p].words} for p in orph[:orphans]],
        "orphans_truncated": max(0, len(orph) - orphans),
        "folders": sorted(({"folder": k, **v} for k, v in folders.items()), key=lambda r: (r["words"], r["folder"]))[:12],
    }


# ------------------------------------------------------------------------------------------------ related
def _terms(text: str) -> list[str]:
    out = []
    for m in _TOKEN.findall(text.lower()):
        m = m.strip("'-")
        if m.endswith("s") and len(m) > 4 and not m.endswith("ss"):
            m = m[:-1]
        if len(m) >= 3 and m not in STOPWORDS:
            out.append(m)
    return out


class _Tfidf:
    def __init__(self, g: VaultGraph) -> None:
        self.docs: dict[str, dict[str, float]] = {}
        df: dict[str, int] = {}
        counts: dict[str, dict[str, int]] = {}
        for p, n in g.notes.items():
            c: dict[str, int] = {}
            for t in _terms(" ".join([n.title] * 3 + n.headings * 2 + [mask_text(t) for _, t in n.sections])):
                c[t] = c.get(t, 0) + 1
            counts[p] = c
            for t in c:
                df[t] = df.get(t, 0) + 1
        N = max(len(g.notes), 1)
        self.idf = {t: math.log((N + 1) / (d + 1)) + 1.0 for t, d in df.items()}
        self.post: dict[str, list[str]] = {}
        for p, c in counts.items():
            v = {t: (1 + math.log(k)) * self.idf[t] for t, k in c.items()}
            norm = math.sqrt(sum(x * x for x in v.values())) or 1.0
            self.docs[p] = {t: x / norm for t, x in v.items()}
            for t in v:
                self.post.setdefault(t, []).append(p)

    def similar(self, p: str) -> dict[str, tuple[float, list[str]]]:
        q = self.docs.get(p, {})
        acc: dict[str, float] = {}
        contrib: dict[str, dict[str, float]] = {}
        for t, w in q.items():
            if len(self.post.get(t, ())) > max(3, len(self.docs) // 2):
                continue  # too common to say anything
            for d in self.post.get(t, ()):
                if d != p:
                    x = w * self.docs[d][t]
                    acc[d] = acc.get(d, 0.0) + x
                    contrib.setdefault(d, {})[t] = x
        return {d: (s, [t for t, _ in sorted(contrib[d].items(), key=lambda kv: -kv[1])[:4]]) for d, s in acc.items()}


def _rank(scores: dict[str, float]) -> dict[str, int]:
    return {p: i + 1 for i, (p, _) in enumerate(sorted(scores.items(), key=lambda kv: (-kv[1], kv[0])))}


SemanticFn = Callable[[str], dict[str, float]]


def related(g: VaultGraph, path: str, *, limit: int = 8, semantic: Optional[SemanticFn] = None, text_cos_min: float = 0.10) -> dict[str, Any]:
    """Notes related to `path`. Signals: shared vocabulary (TF-IDF cosine), shared rare tags, common link neighbours,
    and (when embeddings are available) semantic similarity. They are merged with reciprocal-rank fusion."""
    if path not in g.notes:
        raise ConnectionsError("note_not_indexed", "That note is not in the index yet. Run indexing first.", 404)
    me = g.notes[path]
    cands = g.scope - {path}
    sims = _Tfidf(g).similar(path)
    text = {p: s for p, (s, _) in sims.items() if p in cands and s >= 0.05}
    terms = {p: t for p, (_, t) in sims.items()}

    n_scope = max(len(g.scope), 1)
    tag_df: dict[str, int] = {}
    for p in g.scope:
        for t in {x.casefold() for x in g.notes[p].tags}:
            tag_df[t] = tag_df.get(t, 0) + 1
    my_tags = {t.casefold(): t for t in me.tags}
    tag_s: dict[str, float] = {}
    tag_why: dict[str, list[str]] = {}
    for p in cands:
        shared = []
        for t in {x.casefold() for x in g.notes[p].tags} & set(my_tags):
            if math.log(n_scope / tag_df.get(t, 1)) >= 0.7 or n_scope <= 4:
                shared.append(t)
        if shared:
            tag_s[p] = sum(math.log(1 + n_scope / tag_df[t]) for t in shared)
            tag_why[p] = [my_tags[t] for t in sorted(shared)]

    nb = g.neighbours(path)
    graph_s: dict[str, float] = {}
    common: dict[str, list[str]] = {}
    for p in cands:
        cn = (g.neighbours(p) & nb) - {path, p}
        if cn:
            graph_s[p] = sum(1.0 / math.log(2 + g.degree(n)) for n in cn)
            common[p] = sorted(cn)

    sem: dict[str, float] = {}
    if semantic:
        sem = {p: s for p, s in semantic(path).items() if p in cands and s > 0}

    rankings = {"text": _rank({p: s for p, s in text.items() if s >= text_cos_min * 0.5}), "tags": _rank(tag_s), "links": _rank(graph_s), "semantic": _rank(sem)}
    fused: dict[str, float] = {}
    for r in rankings.values():
        for p, i in r.items():
            fused[p] = fused.get(p, 0.0) + 1.0 / (RRF_K + i)
    items = []
    for p, f in fused.items():
        evidence = text.get(p, 0) >= text_cos_min or p in tag_s or p in graph_s or p in sem
        if not evidence:
            continue
        sig = [k for k, r in rankings.items() if p in r]
        why: list[str] = []
        if p in text and terms.get(p):
            why.append("Shares terms: " + ", ".join(terms[p][:4]))
        if p in tag_why:
            why.append("Shared tags: " + ", ".join("#" + t for t in tag_why[p]))
        if p in common:
            names = ", ".join(g.notes[x].title for x in common[p][:3])
            why.append("Both connect to: " + names)
        if p in sem:
            why.append("Similar meaning (semantic match)")
        rel = ("mutual" if p in g.out[path] and path in g.out[p] else "links_to" if p in g.out[path] else "linked_from" if path in g.out[p] else "none")
        items.append({"path": p, "title": g.notes[p].title, "link": make_wikilink(p), "relation": rel, "signals": sig,
                      "strength": "strong" if len(sig) >= 3 else "moderate" if len(sig) == 2 else "weak", "reasons": why, "_f": f})
    items.sort(key=lambda x: (-x["_f"], x["path"]))
    suggestions = [i for i in items if i["relation"] in ("none", "linked_from")][:limit]
    linked = [i for i in items if i["relation"] in ("links_to", "mutual")][:limit]
    for group in (suggestions, linked):  # score is relative to the best entry in the same list (1.0 = best)
        top = group[0]["_f"] if group else 1.0
        for it in group:
            it["score"] = round(it["_f"] / top, 2)
    for it in items:
        it.pop("_f", None)
    return {"note_path": path, "title": me.title, "suggestions": suggestions, "linked": linked,
            "semantic_used": bool(semantic and sem), "stats": {"candidates": len(cands), "links_out": len(g.out[path]), "links_in": len(g.inn[path])}}


# ------------------------------------------------------------------------------------------------ mentions
def _name_table(g: VaultGraph, only: Optional[Iterable[str]] = None) -> dict[str, tuple[str, str]]:
    """casefolded name -> (target path, name as written). A name shared by two different notes is dropped (ambiguous)."""
    table: dict[str, tuple[str, str]] = {}
    ambiguous: set[str] = set()
    for p in sorted(g.notes) if only is None else only:
        n = g.notes[p]
        for nm in [n.name, n.title, *n.aliases]:
            nm = nm.strip()
            k = nm.casefold()
            if len(nm) < MIN_NAME_CHARS or k in GENERIC_NAMES or not any(ch.isalpha() for ch in nm):
                continue
            if k in table and table[k][0] != p:
                ambiguous.add(k)
            else:
                table.setdefault(k, (p, nm))
    for k in ambiguous:
        table.pop(k, None)
    if len(table) > MAX_NAMES:
        table = dict(sorted(table.items(), key=lambda kv: -len(kv[0]))[:MAX_NAMES])
    return table


def _regex(names: Iterable[str]) -> Optional["re.Pattern[str]"]:
    ordered = sorted({n for n in names}, key=lambda s: (-len(s), s))
    if not ordered:
        return None
    return re.compile(r"(?<!\w)(?:" + "|".join(re.escape(n) for n in ordered) + r")(?!\w)", re.IGNORECASE)


def _scan(sections: list[tuple[str, str]], rx: "re.Pattern[str]") -> Iterable[tuple[str, str, str]]:
    """Yields (casefolded matched name, matched text, snippet and heading packed) for every match outside code, links and headings."""
    for heading, text in sections:
        masked = mask_text(text)
        for m in rx.finditer(masked):
            yield m.group(0).casefold(), text[m.start():m.end()], (heading + "\x00" + snippet_at(text, m.start(), m.end()))


def sections_of(g: VaultGraph, path: str, content: Optional[str]) -> list[tuple[str, str]]:
    if content is not None:
        return [(s.heading, s.text) for s in parse_markdown(content, name_of(path)).sections]
    return g.notes[path].sections


def mentions(g: VaultGraph, path: str, *, content: Optional[str] = None, direction: str = "both", limit: int = 20) -> dict[str, Any]:
    if path not in g.notes:
        raise ConnectionsError("note_not_indexed", "That note is not in the index yet. Run indexing first.", 404)
    me = g.notes[path]
    out: dict[str, Any] = {"note_path": path, "title": me.title}
    if direction in ("both", "outgoing"):
        table = _name_table(g, [p for p in g.scope if p != path and p not in g.out[path]])
        rx = _regex(k for k in table)
        found: dict[str, dict[str, Any]] = {}
        for key, text, packed in (_scan(sections_of(g, path, content), rx) if rx else ()):
            target, nm = table[key]
            d = found.setdefault(target, {"path": target, "title": g.notes[target].title, "link": make_wikilink(target), "matched": text, "name": nm,
                                          "count": 0, "heading": packed.split("\x00")[0], "snippet": packed.split("\x00", 1)[1]})
            d["count"] += 1
        out["outgoing"] = sorted(found.values(), key=lambda d: (-d["count"], d["path"]))[:limit]
    if direction in ("both", "incoming"):
        own = [me.name, me.title, *me.aliases]
        table = _name_table(g, [path])
        rx = _regex(k for k in table)
        inc: list[dict[str, Any]] = []
        for p in sorted(g.scope):
            if p == path or path in g.out[p] or rx is None:
                continue
            hits = list(_scan(g.notes[p].sections, rx))
            if hits:
                key, text, packed = hits[0]
                inc.append({"path": p, "title": g.notes[p].title, "link": make_wikilink(p), "matched": text, "count": len(hits),
                            "heading": packed.split("\x00")[0], "snippet": packed.split("\x00", 1)[1]})
        out["incoming"] = sorted(inc, key=lambda d: (-d["count"], d["path"]))[:limit]
        out["names"] = [n for n in dict.fromkeys(own) if len(n) >= MIN_NAME_CHARS and n.casefold() not in GENERIC_NAMES]
    return out


# ------------------------------------------------------------------------------------------------ gaps
@dataclass
class TopicRef:
    id: str
    title: str
    course: str = ""
    note_path: str = ""


def _count_notes_with(g: VaultGraph, term: str) -> list[str]:
    rx = re.compile(r"(?<!\w)" + re.escape(term.removesuffix("s") if len(term) > 5 else term) + r"(?:s|es)?(?!\w)", re.IGNORECASE)
    return [p for p in sorted(g.scope) if any(rx.search(mask_text(t)) for _, t in g.notes[p].sections)]


def gaps(g: VaultGraph, *, topics: Optional[list[TopicRef]] = None, keyword_search: Optional[Callable[[str], list[str]]] = None,
         min_notes: int = 2, limit: int = 15) -> dict[str, Any]:
    sc = sorted(g.scope)
    unresolved = sorted(
        ({"target": u["target"], "count": len(u["from"] & g.scope), "from": [{"path": p, "title": g.notes[p].title} for p in sorted(u["from"] & g.scope)[:5]]}
         for u in g.unresolved.values() if u["from"] & g.scope), key=lambda r: (-r["count"], r["target"].casefold()))
    stubs = sorted(({"path": p, "title": g.notes[p].title, "words": g.notes[p].words, "linked_from": len(g.inn[p])} for p in sc if g.notes[p].words < STUB_WORDS),
                   key=lambda r: (r["words"], r["path"]))

    def stem(t: str) -> str:
        t = t.casefold()
        return t[:-1] if len(t) > 5 and t.endswith("s") else t

    have = {stem(k) for k in _name_table(g)} | {stem(g.notes[p].name) for p in g.notes} | {stem(g.notes[p].title) for p in g.notes}
    cand: dict[str, dict[str, Any]] = {}
    for p in sc:
        n = g.notes[p]
        for _, text in n.sections:
            for m in _BOLD.finditer(mask_code_only(text)):
                t = re.sub(r"\s+", " ", (m.group(1) or m.group(2) or "")).strip(" :.,;")
                if 4 <= len(t) <= 50 and len(t.split()) <= 4 and stem(t) not in have and t.casefold() not in GENERIC_NAMES:
                    cand.setdefault(stem(t), {"term": t, "source": "bold", "defined_in": p})
        for h in n.headings:
            h2 = re.sub(r"\s+", " ", h).strip()
            if 4 <= len(h2) <= 50 and len(h2.split()) <= 4 and stem(h2) not in have and h2.casefold() not in GENERIC_NAMES:
                cand.setdefault(stem(h2), {"term": h2, "source": "heading", "defined_in": p})
    terms = []
    for key, c in cand.items():
        where = _count_notes_with(g, c["term"])
        if len(where) >= min_notes:
            terms.append({**c, "defined_in_title": g.notes[c["defined_in"]].title, "notes": len(where), "mentioned_in": [{"path": p, "title": g.notes[p].title} for p in where[:5]]})
    terms.sort(key=lambda r: (-r["notes"], r["term"].casefold()))

    planner: list[dict[str, Any]] = []
    heads = {h.casefold(): p for p in g.notes for h in g.notes[p].headings}
    for t in topics or []:
        if t.note_path and t.note_path in g.notes:
            continue
        k = t.title.strip().casefold()
        if not k or stem(k) in have or k in heads or any(k in h or (len(h) >= 4 and h in k) for h in heads):
            continue
        planner.append({"id": t.id, "title": t.title, "course": t.course, "note_path": t.note_path,
                        "reason": "its note is not in the index" if t.note_path else "no note or heading is titled like this",
                        "possible": [{"path": p, "title": g.notes[p].title} for p in (keyword_search(t.title) if keyword_search else []) if p in g.notes][:2]})
    return {
        "unresolved_links": unresolved[:limit], "unresolved_total": len(unresolved),
        "stubs": stubs[:limit], "stubs_total": len(stubs),
        "undefined_terms": terms[:limit], "undefined_total": len(terms),
        "planner_topics": planner[:limit], "planner_total": len(planner),
        "method": "Heuristics on your indexed notes: broken wikilinks, notes under %d words, bold terms and headings that several notes mention but no note is named after, "
                  "and study-plan topics with no matching note. These are hints, not proof that something is missing." % STUB_WORDS,
    }


def mask_code_only(text: str) -> str:
    """Hides code but keeps bold text (used to read **terms**)."""
    lines = text.split("\n")
    flags = code_flags(lines)
    return re.sub(r"`[^`\n]*`", _blank, "\n".join(" " * len(ln) if f else ln for ln, f in zip(lines, flags)))
