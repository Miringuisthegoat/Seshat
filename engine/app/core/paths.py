"""Filesystem locations. Application data lives outside the user's vault."""
from __future__ import annotations

import os
from pathlib import Path


def data_dir() -> Path:
    override = os.environ.get("SESHAT_DATA_DIR")
    if override:
        base = Path(override)
    elif os.environ.get("LOCALAPPDATA"):
        base = Path(os.environ["LOCALAPPDATA"]) / "Seshat"
    else:
        base = Path.home() / ".seshat"
    base.mkdir(parents=True, exist_ok=True)
    return base
