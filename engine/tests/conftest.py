import keyring
import pytest
from fastapi.testclient import TestClient
from keyring.backend import KeyringBackend

from app.main import create_app


class MemoryKeyring(KeyringBackend):
    priority = 1

    def __init__(self):
        self.store = {}

    def get_password(self, s, u):
        return self.store.get((s, u))

    def set_password(self, s, u, p):
        self.store[(s, u)] = p

    def delete_password(self, s, u):
        from keyring.errors import PasswordDeleteError
        if (s, u) not in self.store:
            raise PasswordDeleteError("missing")
        del self.store[(s, u)]


@pytest.fixture(autouse=True)
def fake_keyring(monkeypatch):
    kr = MemoryKeyring()
    keyring.set_keyring(kr)
    for v in ("SESHAT_GEMINI_API_KEY", "SESHAT_DEEPSEEK_API_KEY"):
        monkeypatch.delenv(v, raising=False)
    return kr


@pytest.fixture
def app(tmp_path):
    return create_app(tmp_path)


@pytest.fixture
def client(app):
    return TestClient(app)


@pytest.fixture
def auth(app):
    return {"Authorization": f"Bearer {app.state.token}"}


NOTES = {
    "Daystar/SIT 101/Memory Management.md": (
        "---\ntags: [SIT101, Memory]\ncourse: SIT 101\n---\n# Memory Management\n\nIntro with [[Virtual Memory]] and #exam.\n\n"
        "## Paging\nPaging divides memory into fixed-sized blocks called pages.\n\n## Segmentation\nSegments vary in size.\n"
    ),
    "Daystar/SIT 101/Virtual Memory.md": (
        "# Virtual Memory\n\n## Page faults\nA page fault occurs when a process accesses a page not in RAM.\n\n"
        "## Thrashing\nThrashing means the system spends more time swapping pages than executing processes.\n"
    ),
    "Daystar/SIT 101/Processes.md": (
        "# Processes\n\n## Scheduling\nRound robin gives each process a fixed time quantum.\n"
    ),
}


@pytest.fixture
def vault(tmp_path):
    root = tmp_path / "myvault"
    (root / ".obsidian").mkdir(parents=True)
    for rel, text in NOTES.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
    return root


import re
import threading
import zlib


class FakeEmbedder:
    """Deterministic bag-of-words hashing embedder. Never touches the network or ONNX."""

    dim = 256

    def __init__(self):
        self.batches: list[int] = []
        self.unloaded = 0
        self.started = threading.Event()
        self.gate: threading.Event | None = None
        self.downloads_allowed: list[bool] = []

    def _vec(self, text: str) -> list[float]:
        v = [0.0] * self.dim
        for tok in re.findall(r"\w+", text.lower()):
            v[zlib.crc32(tok.rstrip("s").encode()) % self.dim] += 1.0
        norm = sum(x * x for x in v) ** 0.5 or 1.0
        return [x / norm for x in v]

    def embed_passages(self, texts):
        self.started.set()
        if self.gate is not None:
            self.gate.wait(5)
        self.batches.append(len(texts))
        return [self._vec(t) for t in texts]

    def embed_query(self, text):
        return self._vec(text)

    def unload(self):
        self.unloaded += 1


@pytest.fixture
def fake():
    return FakeEmbedder()
