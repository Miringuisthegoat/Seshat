from __future__ import annotations

import hashlib
import threading
from pathlib import Path
from typing import Callable, Optional

from app.indexing.manager import ACTIVE_STATES, IndexManager
from app.embeddings.service import EmbeddingService
from app.models.settings import AppSettings
from app.storage.index_db import IndexDB
from app.storage.vector_store import VectorStore


class VaultError(Exception):
    pass


class ManagerRegistry:
    """One index (and one SQLite file) per vault, stored outside the vault."""

    def __init__(self, data_dir: Path, get_settings: Callable[[], AppSettings], embeddings: Optional[EmbeddingService] = None) -> None:
        self._dir = data_dir / "vaults"
        self._get = get_settings
        self._embeddings = embeddings
        self._managers: dict[str, IndexManager] = {}
        self._lock = threading.Lock()

    def get(self, vault_path: str) -> IndexManager:
        try:
            root = Path(vault_path).expanduser().resolve(strict=True)
        except (OSError, RuntimeError):
            raise VaultError("Vault folder not found")
        if not root.is_dir() or not (root / ".obsidian").is_dir():
            raise VaultError("Not an Obsidian vault (no .obsidian folder found)")
        vid = hashlib.sha1(str(root).casefold().encode("utf-8")).hexdigest()[:12]
        with self._lock:
            mgr = self._managers.get(vid)
            if mgr is None:
                mgr = IndexManager(
                    root, vid, IndexDB(self._dir / vid / "index.db"), self._get,
                    VectorStore(self._dir / vid / "lance"), self._embeddings,
                )
                self._managers[vid] = mgr
            return mgr

    def active_state(self) -> str:
        with self._lock:
            for m in self._managers.values():
                if m._state in ACTIVE_STATES:
                    return m._state
        return "idle"
