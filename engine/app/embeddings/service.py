"""Model lifecycle: explicit download, install marker, lazy load, idle unload."""
from __future__ import annotations

import json
import os
import shutil
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional

from app.embeddings.embedder import MODEL_NAME, Embedder, FastEmbedder
from app.models.settings import AppSettings
from app.security.redact import redact

MIN_FREE_GB = 1.0
IDLE_UNLOAD_SECONDS = 300

Factory = Callable[[bool], Embedder]  # (allow_download) -> Embedder


def dir_size_mb(path: Path) -> int:
    """Real disk usage: every file counted once, links (symlinks/junctions) never followed."""
    total = 0
    for dirpath, dirnames, filenames in os.walk(path, followlinks=False):
        dirnames[:] = [d for d in dirnames if not os.path.islink(os.path.join(dirpath, d))]
        for name in filenames:
            p = os.path.join(dirpath, name)
            if not os.path.islink(p):
                try:
                    total += os.path.getsize(p)
                except OSError:
                    pass
    return round(total / 1024**2)


def registry_info() -> dict[str, Any]:
    """Size and dimensions as declared by the installed FastEmbed version (no network)."""
    try:
        from fastembed import TextEmbedding

        for m in TextEmbedding.list_supported_models():
            if m["model"] == MODEL_NAME:
                return {"available": True, "dim": m.get("dim"), "size_mb": round(float(m.get("size_in_GB", 0)) * 1024)}
    except Exception:  # noqa: BLE001
        pass
    return {"available": False, "dim": None, "size_mb": None}


class EmbeddingService:
    def __init__(self, data_dir: Path, get_settings: Callable[[], AppSettings], factory: Optional[Factory] = None) -> None:
        self._root = data_dir / "models"
        self._settings = get_settings
        self._factory = factory
        self._marker = self._root / "embedding-model.json"
        self._embedder: Optional[Embedder] = None
        self._lock = threading.RLock()
        self._thread: Optional[threading.Thread] = None
        self._timer: Optional[threading.Timer] = None
        self._state = "idle"
        self._error: Optional[str] = None

    # ---- state --------------------------------------------------------
    def is_installed(self) -> bool:
        return self._marker.exists()

    def is_ready(self) -> bool:
        return self.is_installed() and self._state != "downloading"

    def status(self) -> dict[str, Any]:
        info = registry_info()
        marker: dict[str, Any] = {}
        if self.is_installed():
            try:
                marker = json.loads(self._marker.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                marker = {}
        self._root.mkdir(parents=True, exist_ok=True)
        return {
            "model": MODEL_NAME,
            "installed": self.is_installed(),
            "state": self._state,
            "error": self._error,
            "dim": marker.get("dim") or info["dim"],
            "declared_size_mb": info["size_mb"],
            "installed_size_mb": dir_size_mb(self._root / "cache") if self.is_installed() else None,
            "library_available": info["available"] or self._factory is not None,
            "enabled": self._settings().embeddings_enabled,
            "disk_free_gb": round(shutil.disk_usage(self._root).free / 1024**3, 1),
            "loaded": self._embedder is not None,
        }

    # ---- download (only ever started by an explicit request) -------------
    def start_download(self) -> None:
        with self._lock:
            if self._state == "downloading":
                raise RuntimeError("busy")
            self._root.mkdir(parents=True, exist_ok=True)
            free_gb = shutil.disk_usage(self._root).free / 1024**3
            if free_gb < MIN_FREE_GB:
                raise OSError(f"Only {free_gb:.1f} GB free; at least {MIN_FREE_GB:.0f} GB is required. Nothing was downloaded.")
            self._state, self._error = "downloading", None
            self._thread = threading.Thread(target=self._download, name="seshat-model-download", daemon=True)
            self._thread.start()

    def join(self, timeout: Optional[float] = None) -> None:
        if self._thread:
            self._thread.join(timeout)

    def _make(self, allow_download: bool) -> Embedder:
        if self._factory:
            return self._factory(allow_download)
        return FastEmbedder(self._root / "cache", self._settings().embedding_threads, allow_download)

    def _download(self) -> None:
        try:
            emb = self._make(True)
            vec = emb.embed_query("Seshat model check")  # forces download + proves it runs
            self._marker.write_text(
                json.dumps({"model": MODEL_NAME, "dim": len(vec), "installed_at": time.strftime("%Y-%m-%dT%H:%M:%S")}),
                encoding="utf-8",
            )
            emb.unload()
            self._state = "idle"
        except Exception as e:  # noqa: BLE001
            msg = redact(str(e))[:300]
            if "Could not load model" in msg:
                msg += " Check your internet connection, then retry."
            self._error = msg
            self._state = "error"

    # ---- use ------------------------------------------------------------
    def get_embedder(self) -> Embedder:
        if not self.is_installed():
            raise RuntimeError("Embedding model is not installed")
        with self._lock:
            if self._embedder is None:
                self._embedder = self._make(False)  # never downloads
            self._touch()
            return self._embedder

    def _touch(self) -> None:
        if self._timer:
            self._timer.cancel()
        self._timer = threading.Timer(IDLE_UNLOAD_SECONDS, self.unload)
        self._timer.daemon = True
        self._timer.start()

    def unload(self) -> None:
        with self._lock:
            if self._timer:
                self._timer.cancel()
                self._timer = None
            if self._embedder is not None:
                self._embedder.unload()
                self._embedder = None
