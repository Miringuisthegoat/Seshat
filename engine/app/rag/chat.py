"""Chat orchestration: retrieve -> build context -> call provider -> validate citations -> persist.

Split into prepare() / finalize() so the streaming endpoint (3d-2) reuses exactly the same steps.
Nothing is persisted unless the model call succeeded, so history never holds an unanswered question.
"""
from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Callable, Optional

from app.indexing.manager import IndexManager
from app.models.settings import AppSettings
from app.providers.base import ChatMessage, Generation, ProviderError, StreamEvent, Usage
from app.providers.service import ProviderService
from app.rag.citations import CitationResolver, safe_vault_file
from app.rag.context import ContextBuilder, ContextPackage
from app.rag.filters import Filters
from app.indexing.pdf import is_pdf
from app.rag.open_pdf import open_pdf_hits
from app.rag.prompts import INSUFFICIENT_MESSAGE
from app.rag.retriever import HybridRetriever, RetrievalResult
from app.rag.sanitize import neutralize
from app.security.redact import redact
from app.storage.conversations import ConversationStore

HISTORY_MESSAGES = 12  # recent messages considered; ContextBuilder trims further by token budget
SHORT_QUESTION_WORDS = 8
CUT_OFF_REASONS = {"MAX_TOKENS", "length"}  # Gemini / DeepSeek finish reasons for a truncated answer
log = logging.getLogger("seshat.chat")


def _empty_error(provider: Optional[str], finish: Optional[str]) -> ProviderError:
    why = f" (finish reason: {finish})" if finish else ""
    return ProviderError("empty_response", f"The model returned no text{why}. Nothing was saved; try again or rephrase.",
                         status=502, provider=provider)


class ConversationNotFound(Exception):
    pass


class InvalidNotePath(Exception):
    pass


@dataclass
class ChatInput:
    message: str
    conversation_id: Optional[str] = None
    answer_mode: Optional[str] = None  # None = use settings
    folders: list[str] = field(default_factory=list)
    tags: list[str] = field(default_factory=list)
    courses: list[str] = field(default_factory=list)
    current_note: Optional[dict[str, str]] = None  # {"path", "content"}
    selected_text: Optional[str] = None


@dataclass
class Prepared:
    inp: ChatInput
    mode: str
    pkg: ContextPackage
    retrieval: RetrievalResult
    history_conversation: Optional[str]
    warnings: list[str]
    scope: dict[str, list[str]]

    def provider_messages(self) -> list[ChatMessage]:
        return [ChatMessage(role="system", content=self.pkg.system)] + [ChatMessage(**m) for m in self.pkg.messages]

    def sent_passages(self) -> list[dict[str, Any]]:
        """What note content is being sent to the provider (paths/headings only)."""
        return [{"sid": p.sid, "path": p.path, "heading": p.heading, "flagged": bool(p.flags)} for p in self.pkg.passages]


def _attr_path(path: str) -> str:
    return neutralize(path).replace("\n", " ")[:200]


class ChatService:
    def __init__(self, get_settings: Callable[[], AppSettings], retriever: HybridRetriever,
                 store: ConversationStore, providers: ProviderService) -> None:
        self._settings = get_settings
        self.retriever = retriever
        self.store = store
        self.providers = providers

    # ------------------------------------------------------------------
    def prepare(self, mgr: IndexManager, inp: ChatInput) -> Prepared:
        s = self._settings()
        history: list[dict[str, Any]] = []
        if inp.conversation_id:
            if self.store.get(inp.conversation_id, mgr.vault_id) is None:
                raise ConversationNotFound(inp.conversation_id)
            history = self.store.messages(inp.conversation_id, last=HISTORY_MESSAGES)
        mode = inp.answer_mode or s.answer_mode
        filters = Filters.make(inp.folders, inp.tags, inp.courses)  # raises ValueError on bad input
        warnings: list[str] = []

        note: Optional[dict[str, str]] = None
        if inp.current_note:
            if safe_vault_file(mgr.root, inp.current_note.get("path", "")) is None:
                raise InvalidNotePath(inp.current_note.get("path", ""))
            if s.include_current_note:
                note = inp.current_note
            else:
                warnings.append("Current note was not included (turned off in settings).")

        query = inp.message
        prev_user = next((m["content"] for m in reversed(history) if m["role"] == "user"), None)
        if prev_user and len(inp.message.split()) < SHORT_QUESTION_WORDS:
            query = f"{prev_user} {inp.message}"  # short follow-ups ("and segmentation?") retrieve badly alone

        res = self.retriever.retrieve(mgr, query, filters=filters, top_k=s.retrieval_top_k)
        if mgr.db.counts()["chunks"] == 0:
            warnings.append("The vault index is empty. Run indexing in Seshat settings so answers can use your notes.")
        warnings.extend(n for n in res.notes if n)

        pdf_hits, question = [], inp.message
        if note and is_pdf(note.get("path", "")):
            path = note["path"].replace("\\", "/")
            pdf_hits, pdf_warnings = open_pdf_hits(mgr, self.retriever, path, inp.message, max(1, s.retrieval_top_k - 2))
            warnings.extend(pdf_warnings)
            note = None  # never the client's text: passages come from the index
            if pdf_hits:
                question = f"{inp.message}\n(The PDF I have open is: {_attr_path(path)})"

        builder = ContextBuilder(max_passages=s.retrieval_top_k, app_name=s.app_name,
                                 max_per_note=s.retrieval_top_k if pdf_hits else 3)
        pkg = builder.build(
            question, [*pdf_hits, *res.chunks], mode=mode, current_note=note, selected_text=inp.selected_text,  # type: ignore[arg-type]
            history=[{"role": m["role"], "content": m["content"]} for m in history])
        return Prepared(inp, mode, pkg, res, inp.conversation_id, warnings,
                        {"folders": list(filters.folders), "tags": list(filters.tags), "courses": list(filters.courses)})

    def finalize(self, mgr: IndexManager, prep: Prepared, text: str, gen: Optional[Generation]) -> dict[str, Any]:
        """Validate citations, persist the exchange, and build the API response."""
        if prep.pkg.no_evidence:
            clean, citations, related, extra = INSUFFICIENT_MESSAGE, [], [], []
        else:
            r = CitationResolver(mgr.db, mgr.root).resolve(text, prep.pkg)
            clean, citations, related, extra = r.text, r.citations, r.related, r.warnings
        warnings = prep.warnings + prep.pkg.warnings + extra
        if gen and gen.finish_reason in CUT_OFF_REASONS:
            warnings.append("The answer was cut off at the maximum output length. Raise max output tokens in settings or ask for less.")
        sources = [{"sid": c.sid, "n": c.n, "path": c.path, "heading": c.heading, "link": c.link} for c in citations]
        provider = gen.provider if gen else None
        model = gen.model if gen else None
        conv_id = prep.history_conversation or self.store.create(mgr.vault_id, prep.inp.message, prep.scope)
        msg_id = self.store.append_exchange(conv_id, prep.inp.message, clean, provider=provider, model=model,
                                            mode=prep.mode, sources=sources, warnings=warnings)
        return {
            "conversation_id": conv_id, "message_id": msg_id, "answer": clean, "mode": prep.mode,
            "provider": provider, "model": model,
            "usage": gen.usage.model_dump() if gen else None, "finish_reason": gen.finish_reason if gen else None,
            "no_evidence": prep.pkg.no_evidence, "citations": sources,
            "related": [{"path": c.path, "heading": c.heading, "link": c.link} for c in related],
            "warnings": warnings,
            "sent": {"provider": provider, "model": model, "passages": prep.sent_passages(),
                     "selected_text": bool(prep.inp.selected_text), "current_note": bool(prep.pkg.messages and "<current_note" in prep.pkg.messages[-1]["content"])},
            "retrieval": {"mode": prep.retrieval.mode, "passages_sent": len(prep.pkg.passages), "dropped": prep.pkg.dropped},
        }

    async def answer(self, mgr: IndexManager, inp: ChatInput) -> dict[str, Any]:
        prep = await asyncio.to_thread(self.prepare, mgr, inp)
        if prep.pkg.no_evidence:  # vault-only and nothing to ground on: no model call, nothing leaves the PC
            return await asyncio.to_thread(self.finalize, mgr, prep, "", None)
        gen = await self.providers.generate(prep.provider_messages())  # guard + fallback inside
        if not gen.text.strip():
            raise _empty_error(gen.provider, gen.finish_reason)
        return await asyncio.to_thread(self.finalize, mgr, prep, gen.text, gen)

    async def stream(self, mgr: IndexManager, inp: ChatInput) -> AsyncIterator[dict[str, Any]]:
        """Yield SSE-ready events: meta, delta*, [fallback], done | error.

        Anything that can fail before the first byte (validation, guard, auth, rate limit, connection)
        raises BEFORE the first yield, so the API can answer with a normal HTTP error. After that,
        failures become an `error` event. The exchange is saved only after a complete, non-empty answer.
        """
        prep = await asyncio.to_thread(self.prepare, mgr, inp)
        s = self._settings()
        meta: dict[str, Any] = {
            "conversation_id": prep.history_conversation, "mode": prep.mode, "provider": None, "model": None,
            "sent": prep.sent_passages(), "warnings": prep.warnings + prep.pkg.warnings,
            "retrieval": {"mode": prep.retrieval.mode, "passages_sent": len(prep.pkg.passages), "dropped": prep.pkg.dropped},
        }
        if prep.pkg.no_evidence:  # nothing to ground on: no model call, nothing leaves the PC
            result = await asyncio.to_thread(self.finalize, mgr, prep, "", None)
            yield {"event": "meta", "data": meta}
            yield {"event": "delta", "data": {"text": result["answer"]}}
            yield {"event": "done", "data": result}
            return

        pstream = self.providers.stream(prep.provider_messages())
        it = pstream.__aiter__()
        try:
            try:
                first: Optional[StreamEvent] = await it.__anext__()  # guard / key / rate-limit errors surface here
            except StopAsyncIteration:
                first = None
            provider, model = s.active_provider, s.model
            meta["provider"], meta["model"] = provider, model
            yield {"event": "meta", "data": meta}

            parts: list[str] = []
            usage: Optional[Usage] = None
            finish: Optional[str] = None

            async def events() -> AsyncIterator[StreamEvent]:
                if first is not None:
                    yield first
                async for e in it:
                    yield e

            try:
                async for ev in events():
                    if ev.kind == "delta" and ev.text:
                        parts.append(ev.text)
                        yield {"event": "delta", "data": {"text": ev.text}}
                    elif ev.kind == "fallback":
                        provider, model = ev.info.get("to", provider), ev.info.get("model", model)
                        parts.clear()  # fallback only happens before any delta, but never mix two models' text
                        yield {"event": "fallback", "data": dict(ev.info)}
                    elif ev.kind == "usage" and ev.usage:
                        usage = ev.usage
                    elif ev.kind == "done":
                        finish = ev.finish_reason or finish
                text = "".join(parts)
                if not text.strip():
                    raise _empty_error(provider, finish)
                gen = Generation(provider=provider, model=model, text=text, usage=usage or Usage(), finish_reason=finish)
                result = await asyncio.to_thread(self.finalize, mgr, prep, text, gen)
            except ProviderError as e:
                body = {"code": e.code, "message": redact(e.message), "provider": e.provider}
                if e.retry_after is not None:
                    body["retry_after"] = e.retry_after
                yield {"event": "error", "data": body}
                return
            except Exception:  # noqa: BLE001 - never leak internals into the stream
                log.exception("Unhandled error while streaming a chat answer")
                yield {"event": "error", "data": {"code": "internal_error", "message": "Internal engine error", "provider": None}}
                return
            yield {"event": "done", "data": result}
        finally:
            await pstream.aclose()  # closes the provider HTTP stream if the client disconnected early
