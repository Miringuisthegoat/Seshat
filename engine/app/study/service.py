"""Quiz and flashcard generation, answer evaluation and progress.

Flow for a quiz: gather material (local) -> one structured model call -> validate and normalise every question
(drop broken ones, shuffle options, verify sources against the vault) -> store with the answers server-side ->
return questions WITHOUT answers. Answers are revealed only after an attempt or an explicit reveal.
Multiple-choice and true/false are graded locally (no model call, nothing leaves the PC).
"""
from __future__ import annotations

import asyncio
import random
import re
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from pydantic import ValidationError

from app.models.settings import AppSettings
from app.providers.service import ProviderService
from app.rag.citations import make_wikilink, safe_vault_file
from app.rag.sanitize import clean_user_text, neutralize
from app.storage.study_store import RATINGS, StudyStore
from app.study import prompts
from app.study.material import InvalidStudyNotePath, Material, StudySource, gather
from app.study.models import (RawCard, RawDeck, RawGrade, RawQuestion, RawQuiz, clean_option, to_bool, verdict_for)
from app.study.structured import generate_structured

LETTERS = "ABCDE"
_ALIASES = {"multiple_choice": "mcq", "multiplechoice": "mcq", "multiple": "mcq", "tf": "true_false", "truefalse": "true_false",
            "true_or_false": "true_false", "short": "short_answer", "shortanswer": "short_answer", "open": "short_answer"}
_NO_SHUFFLE = re.compile(r"\b(all|none|both)\b.{0,12}\b(above|these|options?)\b|\b(a|b|c|d)\s+and\s+(a|b|c|d)\b", re.I)
ANSWER_MAX = 4000


class StudyError(Exception):
    def __init__(self, code: str, message: str, status: int = 422) -> None:
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


@dataclass
class QuizRequest:
    source: StudySource
    n: int = 5
    types: list[str] = field(default_factory=lambda: ["mcq", "true_false", "short_answer"])
    difficulty: str = "mixed"
    mode: Optional[str] = None


@dataclass
class CardsRequest:
    source: StudySource
    n: int = 10
    mode: Optional[str] = None


def _norm_type(t: str) -> str:
    t = re.sub(r"[\s\-]+", "_", t.strip().lower())
    return _ALIASES.get(t, t)


def _diff(d: str) -> str:
    d = d.strip().lower()
    return d if d in ("easy", "medium", "hard") else "medium"


class StudyService:
    def __init__(self, get_settings: Callable[[], AppSettings], retriever: Any, store: StudyStore, providers: ProviderService,
                 rng: Optional[random.Random] = None) -> None:
        self._settings = get_settings
        self.retriever, self.store, self.providers = retriever, store, providers
        self.rng = rng or random.Random()

    # ------------------------------------------------------------ helpers
    def _resolve(self, mgr: Any, material: Material, ids: list[str], cache: dict[str, set[str]]) -> list[dict[str, str]]:
        """Source references the model named, re-checked against the vault. Unknown ids and missing notes are dropped."""
        out: list[dict[str, str]] = []
        for sid in ids:
            ref = material.refs.get(sid)
            if not ref or not ref["path"]:
                continue
            full = safe_vault_file(mgr.root, ref["path"])
            if full is None or not full.is_file():
                continue
            heading = ref["heading"]
            if heading:
                if ref["path"] not in cache:
                    cache[ref["path"]] = {str(c.get("heading") or "") for c in mgr.db.chunks_for(ref["path"])}
                if heading not in cache[ref["path"]]:
                    heading = ""
            item = {"id": sid, "path": ref["path"], "heading": heading, "link": make_wikilink(ref["path"], heading)}
            if not any(o["path"] == item["path"] and o["heading"] == item["heading"] for o in out):
                out.append(item)
        return out

    def _sources_for(self, mgr: Any, material: Material, raw_ids: list[str], cache: dict[str, set[str]],
                     mode: str = "vault_only") -> list[dict[str, str]]:
        ids = [s.strip() for s in raw_ids if s.strip() in material.refs]
        if not ids and len(material.refs) == 1 and mode == "vault_only":
            ids = list(material.refs)  # single-note quiz in vault-only mode: everything comes from that note
        # In extended mode an item without a valid source id stays unlinked, so general knowledge is never labelled as the user's notes.
        return self._resolve(mgr, material, ids, cache)

    def _material(self, mgr: Any, src: StudySource) -> Material:
        s = self._settings()
        try:
            m = gather(mgr, self.retriever, src, app_name=s.app_name, rng=self.rng)
        except InvalidStudyNotePath:
            raise StudyError("invalid_note_path", "note path must be a vault-relative path inside the vault.")
        except ValueError as e:
            raise StudyError("invalid_filter", str(e))
        if m.empty:
            raise StudyError("nothing_to_study", "No notes matched. Open a note, select text, enter a topic, or choose a folder, tag or course "
                                                 "that has indexed notes (run indexing first).")
        return m

    @staticmethod
    def _sent(material: Material, provider: str, model: str) -> dict[str, Any]:
        return {"provider": provider, "model": model, "passages": material.sent, "tokens_estimate": material.tokens}

    # -------------------------------------------------------------- quiz
    def _normalise_question(self, raw: dict[str, Any], types: list[str]) -> Optional[dict[str, Any]]:
        try:
            q = RawQuestion.model_validate(raw)
        except ValidationError:
            return None
        t = _norm_type(q.type)
        if t not in types:
            return None
        base = {"type": t, "prompt": clean_user_text(q.prompt, 2000).strip(), "explanation": clean_user_text(q.explanation, 1500).strip(),
                "topic": clean_user_text(q.topic, 60).strip(), "difficulty": _diff(q.difficulty), "key_points": []}
        if t == "mcq":
            opts: list[str] = []
            for o in q.options:
                c = clean_option(o)
                if c and c.lower() not in [x.lower() for x in opts]:
                    opts.append(c[:400])
            if not 3 <= len(opts) <= 5:
                return None
            a, idx = q.answer, None
            if isinstance(a, str) and re.fullmatch(r"\(?[A-Ea-e]\)?[.)]?", a.strip()):
                idx = LETTERS.index(a.strip().strip("().").upper())
            elif isinstance(a, str):
                idx = next((i for i, o in enumerate(opts) if o.lower() == clean_option(a).lower()), None)
            elif isinstance(a, int) and not isinstance(a, bool) and 0 <= a < len(opts):
                idx = a
            if idx is None or idx >= len(opts):
                return None
            if not any(_NO_SHUFFLE.search(o) for o in opts):
                perm = list(range(len(opts)))
                self.rng.shuffle(perm)
                opts, idx = [opts[i] for i in perm], perm.index(idx)
            return {**base, "options": opts, "correct": {"index": idx}}
        if t == "true_false":
            b = to_bool(q.answer)
            if b is None:
                return None
            return {**base, "options": ["True", "False"], "correct": {"value": b}}
        ans = str(q.answer).strip() if q.answer not in (None, "") else "; ".join(q.key_points)
        if not ans:
            return None
        return {**base, "options": [], "correct": {"text": clean_user_text(ans, 2000)},
                "key_points": [clean_user_text(k, 300) for k in q.key_points[:6]]}

    async def generate_quiz(self, mgr: Any, req: QuizRequest) -> dict[str, Any]:
        s = self._settings()
        mode = req.mode or s.answer_mode
        types = [_norm_type(t) for t in req.types] or ["mcq"]
        material = await asyncio.to_thread(self._material, mgr, req.source)
        system = prompts.quiz_system(req.n, types, req.difficulty, mode, list(material.refs), s.app_name, material.flagged)
        user = prompts.generate_user(material.text, f"Write the quiz now: {req.n} questions as JSON.")
        parsed, gen, warns = await generate_structured(self.providers, system, user, RawQuiz, key="questions",
                                                       max_tokens=min(8192, max(s.max_output_tokens, 600 + 350 * req.n)), temperature=0.4)
        cache: dict[str, set[str]] = {}
        questions: list[dict[str, Any]] = []
        seen: set[str] = set()
        ungrounded = 0
        for raw in parsed.questions:
            q = self._normalise_question(raw, types)
            if q is None or q["prompt"].lower() in seen:
                continue
            seen.add(q["prompt"].lower())
            q["sources"] = await asyncio.to_thread(self._sources_for, mgr, material, list(RawQuestion.model_validate(raw).sources), cache, mode)
            q["grounded"] = bool(q["sources"])
            ungrounded += 0 if q["grounded"] else 1
            questions.append(q)
            if len(questions) == req.n:
                break
        if not questions:
            raise StudyError("bad_model_output", "The model's questions were all unusable. Nothing was saved; try again.", 502)
        warnings = material.warnings + material.notes + warns
        if len(questions) < req.n:
            warnings.append(f"Only {len(questions)} of {req.n} usable questions came back.")
        if ungrounded:
            warnings.append(f"{ungrounded} question(s) are not linked to a note" + (" (general knowledge)." if mode == "extended" else
                            "; check them against your notes."))
        title = clean_user_text(parsed.title, 100).strip() or "Quiz"
        params = {"n": req.n, "types": types, "difficulty": req.difficulty, "mode": mode}
        sid, qids = await asyncio.to_thread(self.store.create_session, mgr.vault_id, title, req.source.describe(), params,
                                            gen.provider, gen.model, questions)
        return {"session_id": sid, "title": title, "mode": mode, "provider": gen.provider, "model": gen.model,
                "questions": [self._public(q, qid, i) for i, (q, qid) in enumerate(zip(questions, qids))],
                "warnings": warnings, "sent": self._sent(material, gen.provider, gen.model), "usage": gen.usage.model_dump()}

    @staticmethod
    def _public(q: dict[str, Any], qid: str, i: int) -> dict[str, Any]:
        return {"id": qid, "index": i, "type": q["type"], "prompt": q["prompt"], "options": q.get("options", []),
                "difficulty": q["difficulty"], "topic": q.get("topic", ""), "grounded": bool(q.get("grounded", True))}

    @staticmethod
    def _correct_display(q: dict[str, Any]) -> str:
        c = q["correct"]
        if q["type"] == "mcq":
            return f"{LETTERS[c['index']]}. {q['options'][c['index']]}"
        if q["type"] == "true_false":
            return "True" if c["value"] else "False"
        return c["text"]

    def _revealed(self, q: dict[str, Any]) -> dict[str, Any]:
        return {"correct_answer": self._correct_display(q), "explanation": q["explanation"], "key_points": q["key_points"],
                "sources": q["sources"], "grounded": q["grounded"]}

    def _load(self, mgr: Any, session_id: str, question_id: str) -> dict[str, Any]:
        if self.store.get_session(session_id, mgr.vault_id) is None:
            raise StudyError("session_not_found", "Quiz not found for this vault.", 404)
        q = self.store.get_question(session_id, question_id)
        if q is None:
            raise StudyError("question_not_found", "Question not found in this quiz.", 404)
        if question_id in self.store.attempts(session_id):
            raise StudyError("already_answered", "This question already has an answer. Each question can be answered once per quiz.", 409)
        return q

    def _progress(self, session_id: str) -> dict[str, Any]:
        att = self.store.attempts(session_id)
        return {"answered": len(att), "total": len(self.store.questions(session_id)), "points": round(sum(a["score"] for a in att.values()), 2)}

    async def answer(self, mgr: Any, session_id: str, question_id: str, answer: Any) -> dict[str, Any]:
        q = await asyncio.to_thread(self._load, mgr, session_id, question_id)
        t = q["type"]
        missing: list[str] = []
        shown = ""
        if t == "mcq":
            idx = None
            if isinstance(answer, int) and not isinstance(answer, bool):
                idx = answer
            elif isinstance(answer, str) and answer.strip().upper() in LETTERS:
                idx = LETTERS.index(answer.strip().upper())
            if idx is None or not 0 <= idx < len(q["options"]):
                raise StudyError("invalid_answer", "Choose one of the listed options (index or letter).")
            score, shown = (1.0 if idx == q["correct"]["index"] else 0.0), q["options"][idx]
            feedback = "Correct." if score else "Not quite."
        elif t == "true_false":
            b = to_bool(answer)
            if b is None:
                raise StudyError("invalid_answer", "Answer must be true or false.")
            score, shown = (1.0 if b == q["correct"]["value"] else 0.0), "True" if b else "False"
            feedback = "Correct." if score else "Not quite."
        else:
            text = clean_user_text(str(answer if answer is not None else ""), ANSWER_MAX).strip()
            shown = text
            if not text:
                score, feedback = 0.0, "No answer was submitted."
            else:
                parsed, gen, _ = await generate_structured(
                    self.providers, prompts.GRADE_SYSTEM,
                    prompts.grade_user(q["prompt"], q["correct"]["text"], q["key_points"], neutralize(text)), RawGrade, key="score",
                    max_tokens=700, temperature=0.1)
                score, feedback, missing = parsed.score, clean_user_text(parsed.feedback, 600).strip(), parsed.missing_points[:6]
        verdict = verdict_for(score)
        ok = await asyncio.to_thread(self.store.record_attempt, session_id, question_id, mgr.vault_id, shown, verdict, score, feedback, False)
        if not ok:
            raise StudyError("already_answered", "This question already has an answer.", 409)
        return {"question_id": question_id, "verdict": verdict, "score": score, "feedback": feedback, "missing_points": missing,
                **self._revealed(q), "progress": self._progress(session_id)}

    async def reveal(self, mgr: Any, session_id: str, question_id: str, self_mark: Optional[str]) -> dict[str, Any]:
        """Give up / show the answer. Counts as incorrect unless the user says they knew it (self_mark='correct')."""
        q = await asyncio.to_thread(self._load, mgr, session_id, question_id)
        score = 1.0 if self_mark == "correct" else 0.0
        verdict = "correct" if score else "incorrect"
        ok = await asyncio.to_thread(self.store.record_attempt, session_id, question_id, mgr.vault_id, "", verdict, score,
                                     "Answer revealed" + (" (marked as known)." if score else "."), True)
        if not ok:
            raise StudyError("already_answered", "This question already has an answer.", 409)
        return {"question_id": question_id, "verdict": verdict, "score": score, "revealed": True, **self._revealed(q),
                "progress": self._progress(session_id)}

    def session_view(self, mgr: Any, session_id: str) -> dict[str, Any]:
        sess = self.store.get_session(session_id, mgr.vault_id)
        if sess is None:
            raise StudyError("session_not_found", "Quiz not found for this vault.", 404)
        att = self.store.attempts(session_id)
        out = []
        for i, q in enumerate(self.store.questions(session_id)):
            item = self._public(q, q["id"], i)
            a = att.get(q["id"])
            if a:
                item["attempt"] = {"verdict": a["verdict"], "score": a["score"], "feedback": a["feedback"], "revealed": a["revealed"],
                                   "answer": a["answer"]}
                item.update(self._revealed(q))
            out.append(item)
        return {"session": {k: sess[k] for k in ("id", "title", "created_at", "provider", "model", "source", "params")},
                "questions": out, "progress": self._progress(session_id)}

    # --------------------------------------------------------- flashcards
    async def generate_cards(self, mgr: Any, req: CardsRequest) -> dict[str, Any]:
        s = self._settings()
        mode = req.mode or s.answer_mode
        material = await asyncio.to_thread(self._material, mgr, req.source)
        system = prompts.cards_system(req.n, mode, list(material.refs), s.app_name, material.flagged)
        user = prompts.generate_user(material.text, f"Write the flashcards now: {req.n} cards as JSON.")
        parsed, gen, warns = await generate_structured(self.providers, system, user, RawDeck, key="cards",
                                                       max_tokens=min(8192, max(s.max_output_tokens, 400 + 140 * req.n)), temperature=0.4)
        cache: dict[str, set[str]] = {}
        cards: list[dict[str, Any]] = []
        seen: set[str] = set()
        ungrounded = 0
        for raw in parsed.cards:
            try:
                c = RawCard.model_validate(raw)
            except ValidationError:
                continue
            front = clean_user_text(c.front, 1000).strip()
            if front.lower() in seen:
                continue
            seen.add(front.lower())
            srcs = await asyncio.to_thread(self._sources_for, mgr, material, list(c.sources), cache, mode)
            ungrounded += 0 if srcs else 1
            cards.append({"front": front, "back": clean_user_text(c.back, 3000).strip(), "hint": clean_user_text(c.hint, 300).strip(),
                          "topic": clean_user_text(c.topic, 60).strip(), "sources": srcs, "grounded": bool(srcs)})
            if len(cards) == req.n:
                break
        if not cards:
            raise StudyError("bad_model_output", "The model's flashcards were all unusable. Nothing was saved; try again.", 502)
        warnings = material.warnings + material.notes + warns
        if len(cards) < req.n:
            warnings.append(f"Only {len(cards)} of {req.n} usable cards came back.")
        if ungrounded:
            warnings.append(f"{ungrounded} card(s) are not linked to a note" + (" (general knowledge)." if mode == "extended" else
                            "; check them against your notes."))
        title = clean_user_text(parsed.title, 100).strip() or "Flashcards"
        did, ids = await asyncio.to_thread(self.store.create_deck, mgr.vault_id, title, req.source.describe(), gen.provider, gen.model, cards)
        return {"deck_id": did, "title": title, "mode": mode, "provider": gen.provider, "model": gen.model,
                "cards": [{"id": cid, "index": i, **c} for i, (c, cid) in enumerate(zip(cards, ids))],
                "warnings": warnings, "sent": self._sent(material, gen.provider, gen.model), "usage": gen.usage.model_dump()}

    def review(self, mgr: Any, card_id: str, rating: str) -> dict[str, Any]:
        if rating not in RATINGS:
            raise StudyError("invalid_rating", f"rating must be one of: {', '.join(RATINGS)}.")
        if self.store.card_in_vault(card_id, mgr.vault_id) is None:
            raise StudyError("card_not_found", "Flashcard not found for this vault.", 404)
        self.store.record_review(card_id, mgr.vault_id, rating)
        return {"card_id": card_id, "rating": rating}
