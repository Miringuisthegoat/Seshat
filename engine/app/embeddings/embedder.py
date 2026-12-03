"""CPU embeddings via FastEmbed (ONNX). No PyTorch. Models load lazily."""
from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any, Protocol

MODEL_NAME = "BAAI/bge-small-en-v1.5"


class Embedder(Protocol):
    dim: int

    def embed_passages(self, texts: list[str]) -> list[list[float]]: ...
    def embed_query(self, text: str) -> list[float]: ...
    def unload(self) -> None: ...


class FastEmbedder:
    def __init__(self, cache_dir: Path, threads: int = 2, allow_download: bool = False, model_name: str = MODEL_NAME) -> None:
        self._cache = cache_dir
        self._threads = threads
        self._allow_download = allow_download
        self._name = model_name
        self._model: Any = None
        self._lock = threading.Lock()
        self.dim = 0

    def _load(self) -> Any:
        if self._model is None:
            os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")
            os.environ.setdefault("HF_HUB_ETAG_TIMEOUT", "15")  # fail in seconds, not minutes, when offline
            os.environ.setdefault("HF_HUB_DOWNLOAD_TIMEOUT", "60")
            from fastembed import TextEmbedding

            kwargs: dict[str, Any] = {} if self._allow_download else {"local_files_only": True}
            self._cache.mkdir(parents=True, exist_ok=True)
            self._model = TextEmbedding(model_name=self._name, cache_dir=str(self._cache), threads=self._threads, **kwargs)
            self.dim = int(self._model.embedding_size)
        return self._model

    def embed_passages(self, texts: list[str]) -> list[list[float]]:
        with self._lock:
            return [v.tolist() for v in self._load().passage_embed(texts)]

    def embed_query(self, text: str) -> list[float]:
        with self._lock:
            return next(iter(self._load().query_embed(text))).tolist()

    def unload(self) -> None:
        with self._lock:
            self._model = None
