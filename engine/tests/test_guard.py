import pytest

from app.models.settings import AppSettings
from app.providers import guard
from app.providers.base import ProviderError


def S(**kw):
    return AppSettings(**kw)


def code(fn, *a):
    with pytest.raises(ProviderError) as e:
        fn(*a)
    return e.value.code


def test_defaults_send_nothing_anywhere():
    s = S()
    assert code(guard.authorize_content_request, "gemini", "m", s) == "provider_not_approved"
    assert code(guard.authorize_content_request, "deepseek", "m", s) == "provider_not_approved"


def test_gemini_unknown_pricing_blocked_in_free_only():
    s = S(allowed_providers=["gemini"])
    assert guard.classify("gemini", s) == "unknown"
    assert code(guard.authorize_content_request, "gemini", "m", s) == "free_only_blocked"


def test_gemini_attested_free_tier_allowed():
    s = S(allowed_providers=["gemini"], gemini_free_tier_key=True)
    guard.authorize_content_request("gemini", "m", s)


def test_deepseek_always_paid_blocked_in_free_only_even_if_approved():
    s = S(allowed_providers=["deepseek"], paid_requests_approved=True)  # free_only still True
    assert code(guard.authorize_content_request, "deepseek", "m", s) == "free_only_blocked"


def test_paid_needs_both_free_only_off_and_approval():
    s = S(allowed_providers=["deepseek"], free_only=False)
    assert code(guard.authorize_content_request, "deepseek", "m", s) == "paid_not_approved"
    guard.authorize_content_request("deepseek", "m", S(allowed_providers=["deepseek"], free_only=False, paid_requests_approved=True))


def test_gemini_unattested_paid_path_needs_approval_too():
    s = S(allowed_providers=["gemini"], free_only=False)
    assert code(guard.authorize_content_request, "gemini", "m", s) == "paid_not_approved"


def test_empty_model_rejected():
    assert code(guard.check_billing, "gemini", "", S(gemini_free_tier_key=True)) == "model_not_selected"


def test_billing_check_does_not_require_content_approval():
    guard.check_billing("gemini", "m", S(gemini_free_tier_key=True))  # used for the no-content test prompt
