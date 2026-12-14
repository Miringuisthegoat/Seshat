"""Vault file discovery. Read-only; never follows symlinks out of the vault."""
from __future__ import annotations

import hashlib
import os
from dataclasses import dataclass
from pathlib import Path

DEFAULT_EXTENSIONS = (".md", ".pdf")


@dataclass(frozen=True)
class FileInfo:
    path: str  # vault-relative, forward slashes
    size: int
    mtime_ns: int


def _norm(p: str) -> str:
    return p.replace("\\", "/").strip("/").casefold()


def _under(path: str, folder: str) -> bool:
    return path == folder or path.startswith(folder + "/")


def discover(
    root: Path,
    included_folders: list[str] | None = None,
    excluded_folders: list[str] | None = None,
    excluded_files: list[str] | None = None,
    extensions: tuple[str, ...] = DEFAULT_EXTENSIONS,
) -> list[FileInfo]:
    inc = [_norm(f) for f in (included_folders or []) if _norm(f)]
    exc = [_norm(f) for f in (excluded_folders or []) if _norm(f)]
    exf = {_norm(f) for f in (excluded_files or [])}
    root = root.resolve()
    found: list[FileInfo] = []
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        rel_dir = Path(dirpath).relative_to(root).as_posix()
        rel_dir = "" if rel_dir == "." else rel_dir
        dirnames[:] = sorted(
            d for d in dirnames
            if not d.startswith(".") and not any(_under(_norm(f"{rel_dir}/{d}"), e) for e in exc)
        )
        for name in sorted(filenames):
            if not name.lower().endswith(extensions):
                continue
            rel = f"{rel_dir}/{name}" if rel_dir else name
            key = _norm(rel)
            if key in exf or any(_under(key, e) for e in exc):
                continue
            if inc and not any(_under(key, i) for i in inc):
                continue
            full = Path(dirpath) / name
            if full.is_symlink():
                continue
            try:
                st = full.stat()
            except OSError:
                continue
            found.append(FileInfo(rel, st.st_size, st.st_mtime_ns))
    return found


def hash_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()
