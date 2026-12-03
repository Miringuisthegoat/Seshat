from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

ProviderName = Literal["gemini", "deepseek"]


class AppSettings(BaseModel):
    """Non-secret settings. API keys are NEVER stored here."""

    app_name: str = Field(default="Seshat", min_length=1, max_length=40)
    port: int = Field(default=8765, ge=1024, le=65535)  # applied on next engine start

    active_provider: ProviderName = "gemini"
    model: str = Field(default="", max_length=120)  # empty = choose in UI; no hardcoded ids
    temperature: float = Field(default=0.3, ge=0.0, le=2.0)
    max_output_tokens: int = Field(default=2048, ge=64, le=65536)
    streaming: bool = True
    fallback_provider: Optional[ProviderName] = None
    # Providers explicitly approved to receive note content.
    allowed_providers: list[ProviderName] = Field(default_factory=list)

    # Billing protection: free-only by default; paid needs explicit consent.
    free_only: bool = True
    paid_requests_approved: bool = False

    answer_mode: Literal["vault_only", "extended"] = "vault_only"
    include_current_note: bool = True

    indexing_enabled: bool = True
    included_folders: list[str] = Field(default_factory=list)
    excluded_folders: list[str] = Field(default_factory=list)
    excluded_files: list[str] = Field(default_factory=list)
    chunk_tokens: int = Field(default=650, ge=200, le=1200)
    chunk_overlap: int = Field(default=80, ge=0, le=300)

    # Local semantic search. Off until the user has downloaded the model and turned it on.
    embeddings_enabled: bool = False
    embedding_batch_size: int = Field(default=16, ge=1, le=64)
    embedding_threads: int = Field(default=2, ge=1, le=8)

    @field_validator("included_folders", "excluded_folders", "excluded_files")
    @classmethod
    def _no_traversal(cls, v: list[str]) -> list[str]:
        for p in v:
            norm = p.replace("\\", "/")
            if norm.startswith("/") or ":" in norm or ".." in norm.split("/"):
                raise ValueError(f"Vault-relative path required, got: {p!r}")
        return v

    @model_validator(mode="after")
    def _check(self) -> "AppSettings":
        if self.fallback_provider and self.fallback_provider == self.active_provider:
            raise ValueError("fallback_provider must differ from active_provider")
        if self.chunk_overlap >= self.chunk_tokens:
            raise ValueError("chunk_overlap must be smaller than chunk_tokens")
        return self
