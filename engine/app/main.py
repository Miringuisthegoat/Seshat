from __future__ import annotations

import logging
import time
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse

from app import __version__
from app.api import chat as chat_api
from app.api import connections as connections_api
from app.api import embeddings as embeddings_api
from app.api import index as index_api
from app.api import providers as providers_api
from app.api import retrieval as retrieval_api
from app.api import exam as exam_api
from app.api import notes as notes_api
from app.api import study as study_api
from app.api import planner as planner_api
from app.api import srs as srs_api
from app.api import system
from app.core.paths import data_dir as default_data_dir
from app.embeddings.service import EmbeddingService
from app.indexing.registry import ManagerRegistry
from app.providers.base import ProviderError
from app.rag.chat import ChatService
from app.rag.retriever import HybridRetriever
from app.providers.service import ProviderService
from app.security.auth import load_or_create_token
from app.security.redact import RedactingFilter, redact
from app.storage.conversations import ConversationStore
from app.storage.settings_store import SettingsStore
from app.storage.study_store import StudyStore
from app.study.exam import ExamService
from app.study.notes import NotesService
from app.study.service import StudyService

# Obsidian desktop origin plus local dev origins. No wildcard.
ALLOWED_ORIGINS = ["app://obsidian.md", "capacitor://localhost", "http://localhost", "http://127.0.0.1"]
ALLOWED_HOSTS = ["127.0.0.1", "localhost", "testserver"]


def _err(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": redact(message)}})


def create_app(directory: Optional[Path] = None) -> FastAPI:
    directory = directory or default_data_dir()
    logging.getLogger().addFilter(RedactingFilter())

    app = FastAPI(title="Seshat Engine", version=__version__, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.data_dir = directory
    app.state.store = SettingsStore(directory)
    app.state.settings = app.state.store.load()
    app.state.token = load_or_create_token(directory)
    app.state.started = time.time()
    app.state.embeddings = EmbeddingService(directory, lambda: app.state.settings)
    app.state.indexes = ManagerRegistry(directory, lambda: app.state.settings, app.state.embeddings)
    app.state.providers = ProviderService(lambda: app.state.settings)
    app.state.retriever = HybridRetriever(lambda: app.state.settings, app.state.embeddings)
    app.state.conversations = ConversationStore(directory)
    app.state.chat = ChatService(lambda: app.state.settings, app.state.retriever, app.state.conversations, app.state.providers)
    app.state.study_store = StudyStore(directory)
    app.state.study = StudyService(lambda: app.state.settings, app.state.retriever, app.state.study_store, app.state.providers)
    app.state.exam = ExamService(app.state.study)
    app.state.notes = NotesService(app.state.study)

    app.add_middleware(
        CORSMiddleware, allow_origins=ALLOWED_ORIGINS, allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
    )
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=ALLOWED_HOSTS)

    @app.exception_handler(HTTPException)
    async def _http(_: Request, exc: HTTPException) -> JSONResponse:
        d = exc.detail
        if isinstance(d, dict):
            return _err(exc.status_code, str(d.get("code", f"http_{exc.status_code}")), str(d.get("message", "")))
        return _err(exc.status_code, f"http_{exc.status_code}", str(d))

    @app.exception_handler(ProviderError)
    async def _prov(_: Request, exc: ProviderError) -> JSONResponse:
        # Never 401: the plugin treats 401 as an engine-token problem.
        status = 502 if exc.status == 401 else exc.status
        body: dict = {"error": {"code": exc.code, "message": redact(exc.message), "provider": exc.provider}}
        headers = {}
        if exc.retry_after is not None:
            body["error"]["retry_after"] = exc.retry_after
            headers["Retry-After"] = str(int(exc.retry_after))
        return JSONResponse(status_code=status, content=body, headers=headers)

    @app.exception_handler(RequestValidationError)
    async def _val(_: Request, exc: RequestValidationError) -> JSONResponse:
        first = exc.errors()[0] if exc.errors() else {}
        loc = ".".join(str(x) for x in first.get("loc", [])[1:])
        return _err(422, "validation_error", f"{loc}: {first.get('msg', 'invalid request')}")

    @app.exception_handler(Exception)
    async def _any(_: Request, exc: Exception) -> JSONResponse:
        logging.getLogger("seshat").exception("Unhandled error")
        return _err(500, "internal_error", "Internal engine error")

    app.include_router(system.public)
    app.include_router(system.router)
    app.include_router(providers_api.router)
    app.include_router(retrieval_api.router)
    app.include_router(chat_api.router)
    app.include_router(study_api.quiz_router)
    app.include_router(study_api.cards_router)
    app.include_router(study_api.study_router)
    app.include_router(srs_api.srs_router)
    app.include_router(srs_api.analytics_router)
    app.include_router(planner_api.router)
    app.include_router(exam_api.router)
    app.include_router(notes_api.router)
    app.include_router(connections_api.router)
    app.include_router(index_api.router)
    app.include_router(embeddings_api.router)
    return app
