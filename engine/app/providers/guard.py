"""Free-usage and privacy guard. Runs before ANY request that could cost money or carry note content.

Rules:
- Content only goes to providers the user explicitly approved (allowed_providers).
- Unknown pricing is treated as potentially paid.
- DeepSeek's official API is paid. Gemini is free only if the user states their key belongs to a
  free-tier project (no billing account); Gemini does not expose per-model pricing through its API.
- free_only blocks everything not verified free; turning it off still needs paid_requests_approved.
"""
from __future__ import annotations

from app.models.settings import AppSettings
from app.providers.base import Pricing, ProviderError


def classify(provider: str, settings: AppSettings) -> Pricing:
    if provider == "gemini":
        return "free" if settings.gemini_free_tier_key else "unknown"
    if provider == "deepseek":
        return "paid"
    return "unknown"


def check_billing(provider: str, model: str, settings: AppSettings) -> None:
    if not model:
        raise ProviderError("model_not_selected", "No model selected. Choose a model in Seshat settings.", status=400, provider=provider)
    pricing = classify(provider, settings)
    if pricing == "free":
        return
    label = "paid" if pricing == "paid" else "not verified as free"
    if settings.free_only:
        raise ProviderError(
            "free_only_blocked",
            f"Blocked: {provider} / {model} is {label} and free-only mode is on. No request was sent.",
            status=403, provider=provider)
    if not settings.paid_requests_approved:
        raise ProviderError(
            "paid_not_approved",
            f"Blocked: {provider} / {model} is {label} and paid requests are not approved. No request was sent.",
            status=403, provider=provider)


def check_content_approved(provider: str, settings: AppSettings) -> None:
    if provider not in settings.allowed_providers:
        raise ProviderError(
            "provider_not_approved",
            f"{provider} is not approved to receive note content. Approve it in Seshat settings first.",
            status=403, provider=provider)


def authorize_content_request(provider: str, model: str, settings: AppSettings) -> None:
    check_content_approved(provider, settings)
    check_billing(provider, model, settings)
