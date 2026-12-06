"""Structured (JSON) output from a language model, with tolerant parsing, salvage and one bounded repair.

Models wrap JSON in fences, add chatter, or get cut off at the token limit. We (1) extract the first JSON
object, (2) if the reply was truncated recover every COMPLETE item of the main array, (3) otherwise ask once
for a corrected reply. Never loops.
"""
from __future__ import annotations

import json
import re
from typing import Any, Optional, TypeVar

from pydantic import BaseModel, ValidationError

from app.providers.base import ChatMessage, Generation, ProviderError
from app.providers.service import ProviderService

T = TypeVar("T", bound=BaseModel)
_FENCE = re.compile(r"^\s*```(?:json)?\s*|\s*```\s*$", re.I)


class BadModelOutput(ProviderError):
    def __init__(self, provider: Optional[str], detail: str = "") -> None:
        super().__init__("bad_model_output", "The model did not return usable structured output. Nothing was saved; try again "
                         "(a different model or fewer items often helps)." + (f" [{detail[:120]}]" if detail else ""),
                         status=502, provider=provider)


def extract_json(text: str) -> Any:
    """Parse the first JSON object/array in ``text`` (fences and surrounding prose tolerated)."""
    t = _FENCE.sub("", text.strip())
    dec = json.JSONDecoder()
    for m in re.finditer(r"[\{\[]", t):
        try:
            obj, _ = dec.raw_decode(t, m.start())
            return obj
        except ValueError:
            continue
    raise ValueError("no JSON found")


def recover_items(text: str, key: str) -> list[Any]:
    """Complete objects from the array under ``key`` in a possibly truncated reply."""
    m = re.search(r'"%s"\s*:\s*\[' % re.escape(key), text)
    if not m:
        return []
    dec, i, out = json.JSONDecoder(), m.end(), []
    while i < len(text):
        while i < len(text) and text[i] in " \t\r\n,":
            i += 1
        if i >= len(text) or text[i] != "{":
            break
        try:
            obj, i = dec.raw_decode(text, i)
        except ValueError:
            break
        out.append(obj)
    return out


def _validate(model: type[T], data: Any, key: str) -> T:
    if isinstance(data, list):
        data = {key: data}
    return model.model_validate(data)


async def generate_structured(providers: ProviderService, system: str, user: str, model: type[T], *, key: str,
                              max_tokens: int, temperature: float = 0.3) -> tuple[T, Generation, list[str]]:
    """Returns (parsed, generation, warnings). Raises BadModelOutput when nothing usable comes back."""
    msgs = [ChatMessage(role="system", content=system), ChatMessage(role="user", content=user)]
    gen = await providers.generate(msgs, max_output_tokens=max_tokens, temperature=temperature)
    warnings: list[str] = []
    err = ""
    for attempt in (0, 1):
        try:
            return _validate(model, extract_json(gen.text), key), gen, warnings
        except (ValueError, ValidationError) as e:
            err = str(e).splitlines()[0] if str(e) else type(e).__name__
        items = recover_items(gen.text, key)
        if items:
            try:
                parsed = _validate(model, {key: items}, key)
                warnings.append("The model's reply was cut off or malformed; recovered the complete items only.")
                return parsed, gen, warnings
            except ValidationError as e:
                err = str(e).splitlines()[0]
        if attempt == 1 or not gen.text.strip():
            break
        gen = await providers.generate(msgs + [
            ChatMessage(role="assistant", content=gen.text[:6000]),
            ChatMessage(role="user", content=f"That was not valid JSON for the requested schema ({err[:150]}). "
                                              "Reply again with ONLY the complete, corrected JSON object.")],
            max_output_tokens=max_tokens, temperature=0.1)
    raise BadModelOutput(gen.provider, err)
