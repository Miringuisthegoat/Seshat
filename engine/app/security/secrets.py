"""API key storage in Windows Credential Manager (via keyring); env var fallback."""
from __future__ import annotations

import os
from typing import Literal, Optional

import keyring
from keyring.errors import KeyringError, PasswordDeleteError

SERVICE = "Seshat"
ENV_VARS = {"gemini": "SESHAT_GEMINI_API_KEY", "deepseek": "SESHAT_DEEPSEEK_API_KEY"}
KeySource = Literal["keyring", "env", "none"]


def set_key(provider: str, key: str) -> None:
    keyring.set_password(SERVICE, provider, key)


def delete_key(provider: str) -> None:
    try:
        keyring.delete_password(SERVICE, provider)
    except (PasswordDeleteError, KeyringError):
        pass


def get_key(provider: str) -> Optional[str]:
    """Backend-internal only. Never return this value through the API."""
    try:
        val = keyring.get_password(SERVICE, provider)
    except KeyringError:
        val = None
    return val or os.environ.get(ENV_VARS.get(provider, ""), "") or None


def key_source(provider: str) -> KeySource:
    try:
        if keyring.get_password(SERVICE, provider):
            return "keyring"
    except KeyringError:
        pass
    return "env" if os.environ.get(ENV_VARS.get(provider, "")) else "none"
