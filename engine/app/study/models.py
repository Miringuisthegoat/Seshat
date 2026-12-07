"""Schemas for what the model returns (lenient on input) and normalisation helpers."""
from __future__ import annotations

import re
from typing import Any, Literal, Optional, Union

from pydantic import BaseModel, Field, field_validator

QuestionType = Literal["mcq", "true_false", "short_answer", "definition", "application"]
Difficulty = Literal["easy", "medium", "hard", "mixed"]
TEXT_TYPES = ("short_answer", "definition", "application")
_PREFIX = re.compile(r"^\s*(?:\(?[A-Ea-e][\).:]|\d+[\).:])\s+")


def _strs(v: Any) -> list[str]:
    if v is None:
        return []
    if isinstance(v, str):
        return [v]
    return [str(x) for x in v if str(x).strip()]


class RawQuestion(BaseModel):
    type: str
    prompt: str = Field(min_length=3, max_length=2000)
    options: list[str] = Field(default_factory=list)
    answer: Union[str, bool, int, float, None] = None
    explanation: str = ""
    key_points: list[str] = Field(default_factory=list)
    topic: str = ""
    difficulty: str = "medium"
    sources: list[str] = Field(default_factory=list)

    @field_validator("options", "key_points", "sources", mode="before")
    @classmethod
    def _lists(cls, v: Any) -> list[str]:
        return _strs(v)


class RawQuiz(BaseModel):
    title: str = ""
    questions: list[dict[str, Any]] = Field(min_length=1)  # validated one by one so a single bad item cannot sink the rest


class RawCard(BaseModel):
    front: str = Field(min_length=2, max_length=1000)
    back: str = Field(min_length=1, max_length=3000)
    hint: str = ""
    topic: str = ""
    sources: list[str] = Field(default_factory=list)

    @field_validator("sources", mode="before")
    @classmethod
    def _lists(cls, v: Any) -> list[str]:
        return _strs(v)


class RawDeck(BaseModel):
    title: str = ""
    cards: list[dict[str, Any]] = Field(min_length=1)


class RawGrade(BaseModel):
    score: float = Field(ge=0.0, le=1.0)
    feedback: str = ""
    missing_points: list[str] = Field(default_factory=list)

    @field_validator("missing_points", mode="before")
    @classmethod
    def _lists(cls, v: Any) -> list[str]:
        return _strs(v)

    @field_validator("score", mode="before")
    @classmethod
    def _score(cls, v: Any) -> float:
        x = float(v)
        return x / 100 if x > 1.0 and x <= 100 else x  # tolerate 0-100


def clean_option(text: str) -> str:
    return _PREFIX.sub("", text).strip()


def to_bool(v: Any) -> Optional[bool]:
    if isinstance(v, bool):
        return v
    if isinstance(v, str) and v.strip().lower() in ("true", "false"):
        return v.strip().lower() == "true"
    return None


def verdict_for(score: float) -> str:
    return "correct" if score >= 0.85 else "partial" if score >= 0.4 else "incorrect"


class RawRevision(BaseModel):
    title: str = ""
    overview: str = ""
    sections: list[Any] = Field(min_length=1)  # items validated one by one, so one bad item cannot lose the title or the rest
    key_terms: list[Any] = Field(default_factory=list)


class RawSection(BaseModel):
    heading: str = Field(default="", max_length=300)
    points: list[str] = Field(default_factory=list)
    sources: list[str] = Field(default_factory=list)

    @field_validator("points", "sources", mode="before")
    @classmethod
    def _lists(cls, v: Any) -> list[str]:
        return _strs(v)


class RawTerm(BaseModel):
    term: str = Field(min_length=1, max_length=200)
    definition: str = Field(min_length=1, max_length=1500)
    topic: str = ""
    sources: list[str] = Field(default_factory=list)

    @field_validator("sources", mode="before")
    @classmethod
    def _lists(cls, v: Any) -> list[str]:
        return _strs(v)


class RawConcepts(BaseModel):
    title: str = ""
    concepts: list[Any] = Field(min_length=1)


class RawLinks(BaseModel):
    links: list[Any] = Field(default_factory=list)  # an empty list is a valid answer: nothing related
