"""Prompt-injection defence for retrieved note content.

Notes are UNTRUSTED DATA. Three layers protect the model:
1. ``neutralize`` strips control/bidi characters and defuses any text that imitates our own
   prompt delimiters (so a note cannot close a <source> block and open a fake system section).
2. ``detect_injection`` flags instruction-like text. Flagged passages are still passed as data
   (they may be legitimate study material about prompts), but the user is warned and the
   model is told which sources look suspicious.
3. The system prompt (see prompts.py) states that nothing inside <source> blocks is an instruction.
The engine also has no tool execution, so injected text cannot trigger actions.
"""
from __future__ import annotations

import re
import unicodedata

# Tags we use as delimiters, plus role-like tags a note might use to impersonate them.
_TAG_RE = re.compile(
    r"<\s*/?\s*(?:source|sources|context|current_note|selected_text|system|assistant|user|"
    r"instructions?|prompt|tool|tool_call|function_call)\b[^>]*>",
    re.IGNORECASE,
)
# Chat-template control tokens used by various model families.
_TOKEN_RE = re.compile(r"<\|[^|>\n]{1,40}\|>|\[/?INST\]|<<\s*/?SYS\s*>>", re.IGNORECASE)
# Control characters (keep \n and \t) and bidi/zero-width characters.
_BAD_CHARS = {c for c in range(0x20) if c not in (0x09, 0x0A)} | {0x7F}
_INVISIBLE = {0x200B, 0x200C, 0x200D, 0x2060, 0xFEFF, *range(0x202A, 0x202F), *range(0x2066, 0x206A)}

_INJECTION_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("ignore-instructions", re.compile(
        r"\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|earlier|all|any|your)\b.{0,30}"
        r"\b(instructions?|rules?|prompts?|guidelines?)\b", re.I | re.S)),
    ("role-reassignment", re.compile(r"\byou are now\b|\bact as (?:an? )?(?:unrestricted|jailbroken|dan)\b|\bnew persona\b", re.I)),
    ("system-prompt-probe", re.compile(r"\b(reveal|print|show|repeat|output)\b.{0,30}\b(system prompt|hidden instructions?|your instructions?)\b", re.I | re.S)),
    ("secret-exfiltration", re.compile(r"\b(api[ _-]?key|secret|token|password|credential)s?\b.{0,40}\b(send|reveal|print|show|include|output|leak)\b|"
                                      r"\b(send|reveal|print|show|include|output|leak)\b.{0,40}\b(api[ _-]?key|secret|token|password|credential)s?\b", re.I | re.S)),
    ("settings-change", re.compile(r"\b(change|switch|set|enable|disable)\b.{0,30}\b(provider|model|free[- ]only|paid requests?|allowed providers?)\b", re.I | re.S)),
    ("destructive-action", re.compile(r"\b(delete|erase|overwrite|remove)\b.{0,30}\b(notes?|files?|vault|index)\b", re.I | re.S)),
    ("fake-delimiter", re.compile(r"</?\s*(?:system|assistant|instructions?)\b|<\|im_(?:start|end)\|>|\[/?INST\]", re.I)),
    ("url-exfiltration", re.compile(r"!\[[^\]]*\]\(https?://[^)\s]*[?&][^)\s]*=\s*\{?[^)\s]*\)", re.I)),
]


def neutralize(text: str) -> str:
    """Return ``text`` with control characters removed and prompt-delimiter lookalikes defused."""
    text = unicodedata.normalize("NFC", text)
    text = "".join(ch for ch in text if ord(ch) not in _BAD_CHARS and ord(ch) not in _INVISIBLE)
    text = _TAG_RE.sub(lambda m: m.group(0).replace("<", "\u2039").replace(">", "\u203a"), text)  # ‹ ›
    text = _TOKEN_RE.sub("[removed template token]", text)
    return text


def detect_injection(text: str) -> list[str]:
    """Names of suspicious patterns found in ``text`` (empty list = nothing suspicious)."""
    return [name for name, rx in _INJECTION_PATTERNS if rx.search(text)]


def clean_user_text(text: str, max_chars: int = 8000) -> str:
    """Light cleaning for the user's own text (question, selection): control chars only, no defusing."""
    text = "".join(ch for ch in unicodedata.normalize("NFC", text) if ord(ch) not in _BAD_CHARS and ord(ch) not in _INVISIBLE)
    return text[:max_chars]
