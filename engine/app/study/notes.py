"""Note intelligence: revision notes, key concepts and related-note suggestions.

Nothing is stored and nothing is written to the vault here. The engine returns validated structured data (every source
re-checked against the vault); the plugin turns it into a preview and writes a NEW note only after the user approves.
"""
from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass, field
from typing import Any, Optional

from pydantic import ValidationError

from app.rag.citations import safe_vault_file
from app.rag.context import ContextBuilder, passage_from_hit
from app.rag.filters import Filters
from app.rag.sanitize import clean_user_text, detect_injection
from app.study import prompts
from app.study.material import PASSAGE_BUDGET, StudySource, _attr, gather
from app.study.models import RawConcepts, RawLinks, RawRevision, RawSection, RawTerm
from app.study.service import StudyError, StudyService
from app.study.structured import generate_structured

KINDS = ("revision", "concepts", "links")
MAX_SECTIONS, MAX_POINTS, MAX_TERMS, MAX_CONCEPTS, MAX_LINKS = 10, 10, 15, 25, 8
LINK_CANDIDATES = 30


@dataclass
class NotesRequest:
    kind: str
    source: StudySource
    mode: Optional[str] = None


def _query_for(note: dict[str, str]) -> str:
    """What to search the rest of the vault for: the note's title, its headings and the start of its text."""
    path = note["path"].replace("\\", "/")
    title = path.rsplit("/", 1)[-1].removesuffix(".md")
    heads = [m.group(1).strip() for m in re.finditer(r"^#{1,4}\s+(.+?)\s*$", note.get("content", ""), re.M)][:8]
    body = re.sub(r"^---\n.*?\n---\n", "", note.get("content", ""), flags=re.S)
    body = re.sub(r"[#>*_`\[\]]", " ", body)
    return " ".join([title, *heads, re.sub(r"\s+", " ", body).strip()[:300]])[:600]


class NotesService:
    def __init__(self, study: StudyService) -> None:
        self.study = study

    async def generate(self, mgr: Any, req: NotesRequest) -> dict[str, Any]:
        if req.kind not in KINDS:
            raise StudyError("invalid_kind", f"kind must be one of: {', '.join(KINDS)}.")
        if req.kind == "links":
            return await self._links(mgr, req)
        st = self.study
        s = st._settings()
        mode = req.mode or s.answer_mode
        material = await asyncio.to_thread(st._material, mgr, req.source)
        system = prompts.notes_system(req.kind, mode, list(material.refs), s.app_name, material.flagged)
        what = "Write the revision notes now as JSON." if req.kind == "revision" else "List the key concepts now as JSON."
        user = prompts.generate_user(material.text, what)
        model, key = (RawRevision, "sections") if req.kind == "revision" else (RawConcepts, "concepts")
        parsed, gen, warns = await generate_structured(st.providers, system, user, model, key=key,
                                                       max_tokens=min(8192, max(s.max_output_tokens, 3000)), temperature=0.3)
        cache: dict[str, set[str]] = {}
        warnings = material.warnings + material.notes + warns
        out: dict[str, Any] = {"kind": req.kind, "mode": mode}
        if req.kind == "revision":
            r: RawRevision = parsed  # type: ignore[assignment]
            sections = await self._sections(mgr, material, r.sections, cache, mode)
            if not sections:
                raise StudyError("bad_model_output", "The model's revision notes were unusable. Nothing was produced; try again.", 502)
            terms = await self._terms(mgr, material, r.key_terms, cache, mode, MAX_TERMS)
            out.update(title=clean_user_text(r.title, 100).strip() or "Revision notes", overview=clean_user_text(r.overview, 1200).strip(),
                       sections=sections, key_terms=terms)
            general = sum(1 for x in sections + terms if not x["grounded"])
        else:
            c: RawConcepts = parsed  # type: ignore[assignment]
            concepts = await self._terms(mgr, material, c.concepts, cache, mode, MAX_CONCEPTS)
            if not concepts:
                raise StudyError("bad_model_output", "The model's list of concepts was unusable. Nothing was produced; try again.", 502)
            out.update(title=clean_user_text(c.title, 100).strip() or "Key concepts", concepts=concepts)
            general = sum(1 for x in concepts if not x["grounded"])
        if general:
            warnings.append(f"{general} item(s) are not linked to a note" + (" (general knowledge)." if mode == "extended" else "; check them against your notes."))
        out.update(provider=gen.provider, model=gen.model, warnings=warnings, sent=st._sent(material, gen.provider, gen.model), usage=gen.usage.model_dump())
        return out

    async def _sections(self, mgr: Any, material: Any, raw: list[Any], cache: dict[str, set[str]], mode: str) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for item in raw:
            try:
                sec = RawSection.model_validate(item)
            except ValidationError:
                continue
            points = [clean_user_text(p, 400).strip() for p in sec.points]
            points = [p for p in points if p][:MAX_POINTS]
            if not points:
                continue
            srcs = await asyncio.to_thread(self.study._sources_for, mgr, material, list(sec.sources), cache, mode)
            out.append({"heading": clean_user_text(sec.heading, 100).strip() or "Notes", "points": points, "sources": srcs, "grounded": bool(srcs)})
            if len(out) == MAX_SECTIONS:
                break
        return out

    async def _terms(self, mgr: Any, material: Any, raw: list[Any], cache: dict[str, set[str]], mode: str, limit: int) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in raw:
            try:
                t = RawTerm.model_validate(item)
            except ValidationError:
                continue
            term = clean_user_text(t.term, 120).strip()
            if not term or term.lower() in seen:
                continue
            seen.add(term.lower())
            srcs = await asyncio.to_thread(self.study._sources_for, mgr, material, list(t.sources), cache, mode)
            out.append({"term": term, "definition": clean_user_text(t.definition, 1200).strip(), "topic": clean_user_text(t.topic, 60).strip(),
                        "sources": srcs, "grounded": bool(srcs)})
            if len(out) == limit:
                break
        return out

    # ------------------------------------------------------------ related notes
    async def _links(self, mgr: Any, req: NotesRequest) -> dict[str, Any]:
        st = self.study
        s = st._settings()
        note = req.source.note
        if not note or not (note.get("content") or "").strip():
            raise StudyError("note_required", "Open a Markdown note to find related notes.")
        path = note["path"].replace("\\", "/")
        if safe_vault_file(mgr.root, path) is None:
            raise StudyError("invalid_note_path", "note path must be a vault-relative path inside the vault.")
        try:
            filters = Filters.make(req.source.folders, req.source.tags, req.source.courses)
        except ValueError as e:
            raise StudyError("invalid_filter", str(e))
        res = await asyncio.to_thread(st.retriever.retrieve, mgr, _query_for(note), filters=filters, top_k=LINK_CANDIDATES)
        hits = [h for h in res.chunks if passage_from_hit(h).path.replace("\\", "/") != path]
        builder = ContextBuilder(token_budget=PASSAGE_BUDGET, max_passages=10, max_per_note=1, app_name=s.app_name)
        passages, _ = builder.select_passages(hits)
        base = {"kind": "links", "mode": "vault_only", "note_path": path}
        if not passages:
            return {**base, "links": [], "provider": None, "model": None, "sent": {"provider": None, "model": None, "passages": [], "tokens_estimate": 0},
                    "warnings": [*res.notes, "No other notes matched. If you expect some, run indexing first."], "usage": {}}
        material = await asyncio.to_thread(gather, mgr, st.retriever, StudySource(note=note), app_name=s.app_name)
        blocks = [material.text]
        for p in passages:
            attrs = f'id="{p.sid}" note="{_attr(p.path)}"' + (f' heading="{_attr(p.heading)}"' if p.heading else "")
            blocks.append(f"<source {attrs}>\n{p.content}\n</source>")
            material.refs[p.sid] = {"path": p.path, "heading": p.heading}
            material.sent.append({"id": p.sid, "path": p.path, "heading": p.heading, "kind": "passage", "flagged": bool(p.flags)})
            if p.flags:
                material.flagged.append(p.sid)
        material.text = "\n\n".join(blocks)
        system = prompts.notes_system("links", "vault_only", list(material.refs), s.app_name, material.flagged)
        user = prompts.generate_user(material.text, "Choose the related notes now as JSON.")
        parsed, gen, warns = await generate_structured(st.providers, system, user, RawLinks, key="links", max_tokens=min(4096, max(s.max_output_tokens, 1200)), temperature=0.2)
        cache: dict[str, set[str]] = {}
        links: list[dict[str, Any]] = []
        for item in parsed.links:
            if not isinstance(item, dict):
                continue
            sid = str(item.get("id", "")).strip()
            if sid == "N1" or sid not in material.refs:
                continue  # unknown ids and the note itself are dropped; the model cannot invent a target
            resolved = await asyncio.to_thread(st._resolve, mgr, material, [sid], cache)
            if not resolved or any(l["path"] == resolved[0]["path"] for l in links):
                continue
            reason = clean_user_text(str(item.get("reason", "")), 220).strip()
            links.append({**resolved[0], "reason": reason})
            if len(links) == MAX_LINKS:
                break
        warnings = material.warnings + material.notes + warns
        if not links:
            warnings.append("The model found no clearly related notes among the candidates.")
        return {**base, "links": links, "provider": gen.provider, "model": gen.model, "warnings": warnings,
                "sent": st._sent(material, gen.provider, gen.model), "usage": gen.usage.model_dump()}
