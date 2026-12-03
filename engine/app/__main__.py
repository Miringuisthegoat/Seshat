from __future__ import annotations

import os

import uvicorn

from app.core.paths import data_dir
from app.main import create_app
from app.storage.settings_store import SettingsStore


def main() -> None:
    d = data_dir()
    port = int(os.environ.get("SESHAT_PORT") or SettingsStore(d).load().port)
    (d / "engine.pid").write_text(str(os.getpid()), encoding="utf-8")
    try:
        # Bind to loopback only. Never 0.0.0.0.
        uvicorn.run(create_app(d), host="127.0.0.1", port=port, log_level="info")
    finally:
        (d / "engine.pid").unlink(missing_ok=True)


if __name__ == "__main__":
    main()
