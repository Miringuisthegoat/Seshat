from __future__ import annotations

import json
import os
from pathlib import Path

from app.models.settings import AppSettings


class SettingsStore:
    def __init__(self, directory: Path) -> None:
        self._path = directory / "settings.json"

    def load(self) -> AppSettings:
        if not self._path.exists():
            return AppSettings()
        try:
            return AppSettings.model_validate_json(self._path.read_text(encoding="utf-8"))
        except Exception:
            # Corrupt file: keep a copy, fall back to defaults rather than crash.
            os.replace(self._path, self._path.with_suffix(".json.bad"))
            return AppSettings()

    def save(self, settings: AppSettings) -> None:
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps(settings.model_dump(), indent=2), encoding="utf-8")
        os.replace(tmp, self._path)  # atomic
