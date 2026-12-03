from __future__ import annotations

import secrets
from pathlib import Path

from fastapi import Header, HTTPException, Request


def load_or_create_token(directory: Path) -> str:
    path = directory / "token.txt"
    if path.exists():
        tok = path.read_text(encoding="utf-8").strip()
        if len(tok) >= 32:
            return tok
    tok = secrets.token_urlsafe(32)
    path.write_text(tok, encoding="utf-8")
    return tok


async def require_token(request: Request, authorization: str = Header(default="")) -> None:
    expected: str = request.app.state.token
    scheme, _, supplied = authorization.partition(" ")
    if scheme.lower() != "bearer" or not secrets.compare_digest(supplied, expected):
        raise HTTPException(status_code=401, detail="Missing or invalid token")
