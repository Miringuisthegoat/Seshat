from __future__ import annotations

import logging
import re

_PATTERNS = [
    re.compile(r"AIza[0-9A-Za-z_\-]{20,}"),          # Google API keys
    re.compile(r"sk-[0-9A-Za-z_\-]{16,}"),            # DeepSeek/OpenAI-style keys
    re.compile(r"(?i)(bearer\s+)[0-9A-Za-z_\-\.]{16,}"),
    re.compile(r"(?i)(api[_-]?key[\"'=:\s]+)[0-9A-Za-z_\-\.]{12,}"),
]


def redact(text: str) -> str:
    for pat in _PATTERNS:
        text = pat.sub(lambda m: (m.group(1) if m.groups() else "") + "[REDACTED]", text)
    return text


class RedactingFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.msg = redact(str(record.getMessage()))
        record.args = ()
        return True
