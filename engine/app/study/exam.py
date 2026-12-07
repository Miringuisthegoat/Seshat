"""Mock examinations: generate a paper, run a timed attempt, grade everything at once, produce a report.

Marks are allocated by the engine (never by the model): fixed weights per question type scaled to the paper total.
Multiple-choice and true/false are marked locally. Written answers are marked by the model in small batches against
per-point marking schemes; the engine sums the per-point awards, so the model never does the arithmetic.
Grading is all-or-nothing: if any batch fails, nothing is saved and the submitted answers can be graded again.
"""
from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Optional

from pydantic import BaseModel, Field

from app.rag.sanitize import clean_user_text, neutralize
from app.study import prompts
from app.study.material import StudySource
from app.study.models import RawQuestion, RawQuiz, TEXT_TYPES, to_bool, verdict_for
from app.study.service import ANSWER_MAX, LETTERS, StudyError, StudyService, _norm_type
from app.study.structured import BadModelOutput, generate_structured

DISCLAIMER = "AI-generated practice paper based on your own notes. It is not an official university examination."
WEIGHTS = {"mcq": 1, "true_false": 1, "definition": 2, "short_answer": 3, "application": 5}
SECTIONS = [("Objective questions", ("mcq", "true_false")), ("Short answer questions", ("definition", "short_answer")), ("Application questions", ("application",))]
GRADE_BATCH = 5
OVERTIME_GRACE_SECONDS = 30
BANDS = [(0.7, "Strong"), (0.5, "Passing range"), (0.0, "Needs more revision")]


@dataclass
class ExamRequest:
    source: StudySource
    n: int = 10
    types: list[str] = field(default_factory=lambda: ["mcq", "true_false", "short_answer", "application"])
    difficulty: str = "mixed"
    mode: Optional[str] = None
    duration_minutes: int = 60
    total_marks: int = 50
    title: str = ""


class RawResults(BaseModel):
    results: list[dict[str, Any]] = Field(min_length=1)


def allocate_marks(types: list[str], total: int) -> list[int]:
    """Weighted split of `total` marks, at least 1 each, largest-remainder rounding (always sums to max(total, n))."""
    n = len(types)
    total = max(total, n)
    w = [WEIGHTS.get(t, 2) for t in types]
    rest = total - n
    raw = [rest * x / sum(w) for x in w]
    add = [int(r) for r in raw]
    for i in sorted(range(n), key=lambda i: raw[i] - add[i], reverse=True)[: rest - sum(add)]:
        add[i] += 1
    return [1 + a for a in add]


def build_scheme(qtype: str, points: list[str], marks: int, answer: str) -> list[dict[str, Any]]:
    if qtype not in TEXT_TYPES:
        return [{"point": "Correct answer", "marks": marks}]
    pts = [p.strip() for p in points if p.strip()] or [answer.strip()[:200] or "A correct, complete answer"]
    pts = pts[:marks]  # never more points than marks
    base, rem = divmod(marks, len(pts))
    return [{"point": p, "marks": base + (1 if i < rem else 0)} for i, p in enumerate(pts)]


def half(x: float) -> float:
    return round(x * 2) / 2


def band(p: float) -> str:
    return next(label for lo, label in BANDS if p >= lo)


def _ts(iso: Optional[str]) -> Optional[datetime]:
    return datetime.fromisoformat(iso) if iso else None


class ExamService:
    def __init__(self, study: StudyService) -> None:
        self.study = study
        self.store = study.store

    # ------------------------------------------------------------ generate
    async def generate(self, mgr: Any, req: ExamRequest) -> dict[str, Any]:
        st, s = self.study, self.study._settings()
        mode = req.mode or s.answer_mode
        types = [_norm_type(t) for t in req.types] or ["mcq"]
        material = await asyncio.to_thread(st._material, mgr, req.source)
        parsed, gen, warns = await generate_structured(
            st.providers, prompts.exam_system(req.n, types, req.difficulty, mode, list(material.refs), s.app_name, material.flagged),
            prompts.generate_user(material.text, f"Write the exam paper now: {req.n} questions as JSON."), RawQuiz, key="questions",
            max_tokens=min(8192, max(s.max_output_tokens, 700 + 400 * req.n)), temperature=0.4)
        cache: dict[str, set[str]] = {}
        qs: list[dict[str, Any]] = []
        seen: set[str] = set()
        ungrounded = 0
        for raw in parsed.questions:
            q = st._normalise_question(raw, types)
            if q is None or q["prompt"].lower() in seen:
                continue
            seen.add(q["prompt"].lower())
            q["sources"] = await asyncio.to_thread(st._sources_for, mgr, material, list(RawQuestion.model_validate(raw).sources), cache, mode)
            q["grounded"] = bool(q["sources"])
            ungrounded += 0 if q["grounded"] else 1
            qs.append(q)
            if len(qs) == req.n:
                break
        if not qs:
            raise StudyError("bad_model_output", "The model's questions were all unusable. Nothing was saved; try again.", 502)
        # paper order: objective, short answer, application (stable within each)
        order = {t: i for i, (_, ts) in enumerate(SECTIONS) for t in ts}
        qs.sort(key=lambda q: order.get(q["type"], 9))
        total = max(req.total_marks, len(qs))
        marks = allocate_marks([q["type"] for q in qs], total)
        names = {}
        for q in qs:
            sec = order.get(q["type"], 9)
            if sec not in names:
                names[sec] = f"Section {chr(65 + len(names))}: {SECTIONS[sec][0]}"
        for q, m in zip(qs, marks):
            q["marks"], q["section"] = m, names[order.get(q["type"], 9)]
            q["scheme"] = build_scheme(q["type"], q["key_points"], m, q["correct"].get("text", ""))
        warnings = material.warnings + material.notes + warns
        if len(qs) < req.n:
            warnings.append(f"Only {len(qs)} of {req.n} usable questions came back.")
        if total > req.total_marks:
            warnings.append(f"Total marks raised to {total} so every question carries at least 1 mark.")
        if ungrounded:
            warnings.append(f"{ungrounded} question(s) are not linked to a note" + (" (general knowledge)." if mode == "extended" else "; check them against your notes."))
        title = clean_user_text(req.title, 100).strip() or clean_user_text(parsed.title, 100).strip() or "Mock exam"
        params = {"n": req.n, "types": types, "difficulty": req.difficulty, "mode": mode}
        eid, qids = await asyncio.to_thread(self.store.create_exam, mgr.vault_id, title, req.source.describe(), params, gen.provider, gen.model,
                                            sum(marks), req.duration_minutes, qs)
        return {"exam": self._meta(self.store.get_exam(eid)), "questions": [self._public(q, qid, i) for i, (q, qid) in enumerate(zip(qs, qids))],
                "warnings": warnings, "sent": st._sent(material, gen.provider, gen.model), "usage": gen.usage.model_dump()}

    # ------------------------------------------------------------ views
    @staticmethod
    def _status(e: dict[str, Any]) -> str:
        return "graded" if e["submitted_at"] else "in_progress" if e["started_at"] else "ready"

    def _meta(self, e: dict[str, Any]) -> dict[str, Any]:
        remaining = None
        if e["started_at"] and not e["submitted_at"]:
            used = (datetime.now(timezone.utc) - _ts(e["started_at"])).total_seconds()  # type: ignore[operator]
            remaining = max(0, int(e["duration_minutes"] * 60 - used))
        return {"id": e["id"], "title": e["title"], "status": self._status(e), "total_marks": e["total_marks"], "duration_minutes": e["duration_minutes"],
                "created_at": e["created_at"], "started_at": e["started_at"], "remaining_seconds": remaining, "provider": e["provider"],
                "model": e["model"], "mode": e["params"].get("mode"), "disclaimer": DISCLAIMER}

    @staticmethod
    def _public(q: dict[str, Any], qid: str, i: int) -> dict[str, Any]:
        """Paper view: no answers, schemes or explanations."""
        return {"id": qid, "index": i, "section": q["section"], "type": q["type"], "prompt": q["prompt"], "options": q.get("options", []),
                "marks": q["marks"], "topic": q.get("topic", ""), "difficulty": q["difficulty"], "grounded": bool(q.get("grounded", True))}

    def view(self, mgr: Any, exam_id: str) -> dict[str, Any]:
        e = self._load(mgr, exam_id)
        qs = self.store.exam_questions(exam_id)
        out = {"exam": self._meta(e), "questions": [self._public(q, q["id"], i) for i, q in enumerate(qs)]}
        if e["report"]:
            out["report"] = e["report"]
        elif e["started_at"]:
            out["answers"] = e["answers"]  # your saved draft
        return out

    def _load(self, mgr: Any, exam_id: str) -> dict[str, Any]:
        e = self.store.get_exam(exam_id, mgr.vault_id)
        if e is None:
            raise StudyError("exam_not_found", "Exam not found for this vault.", 404)
        return e

    # ------------------------------------------------------------ timed attempt
    def start(self, mgr: Any, exam_id: str) -> dict[str, Any]:
        e = self._load(mgr, exam_id)
        if e["submitted_at"]:
            raise StudyError("already_graded", "This exam has already been submitted and graded.", 409)
        self.store.start_exam(exam_id)  # idempotent: the clock never restarts
        return self.view(mgr, exam_id)

    def _validate_answers(self, qs: list[dict[str, Any]], answers: dict[str, Any]) -> dict[str, Any]:
        by_id = {q["id"]: q for q in qs}
        clean: dict[str, Any] = {}
        for qid, a in answers.items():
            q = by_id.get(qid)
            if q is None:
                raise StudyError("invalid_answer", f"Unknown question id: {qid}")
            if a is None or a == "":
                continue
            if q["type"] == "mcq":
                idx = a if isinstance(a, int) and not isinstance(a, bool) else LETTERS.index(a.strip().upper()) if isinstance(a, str) and a.strip().upper() in LETTERS else None
                if idx is None or not 0 <= idx < len(q["options"]):
                    raise StudyError("invalid_answer", f"Question {q['idx'] + 1}: choose one of the listed options.")
                clean[qid] = idx
            elif q["type"] == "true_false":
                b = to_bool(a)
                if b is None:
                    raise StudyError("invalid_answer", f"Question {q['idx'] + 1}: answer must be true or false.")
                clean[qid] = b
            else:
                clean[qid] = clean_user_text(str(a), ANSWER_MAX).strip()
        return clean

    def save_draft(self, mgr: Any, exam_id: str, answers: dict[str, Any]) -> dict[str, Any]:
        e = self._load(mgr, exam_id)
        if e["submitted_at"]:
            raise StudyError("already_graded", "This exam has already been submitted and graded.", 409)
        if not e["started_at"]:
            raise StudyError("not_started", "Start the exam first.", 409)
        clean = self._validate_answers(self.store.exam_questions(exam_id), answers)
        self.store.save_answers(exam_id, clean)
        return {"saved": len(clean)}

    # ------------------------------------------------------------ grading
    async def grade(self, mgr: Any, exam_id: str, answers: dict[str, Any]) -> dict[str, Any]:
        e = self._load(mgr, exam_id)
        if e["submitted_at"]:
            raise StudyError("already_graded", "This exam has already been graded. Open its report instead.", 409)
        qs = await asyncio.to_thread(self.store.exam_questions, exam_id)
        clean = self._validate_answers(qs, answers)
        await asyncio.to_thread(self.store.save_answers, exam_id, clean)  # keep the answers even if grading fails and must be retried
        submitted = datetime.now(timezone.utc)
        started = _ts(e["started_at"])
        elapsed = int((submitted - started).total_seconds()) if started else None
        results: dict[str, dict[str, Any]] = {}
        pending: list[dict[str, Any]] = []
        for q in qs:
            a = clean.get(q["id"])
            if q["type"] == "mcq":
                ok = a is not None and a == q["correct"]["index"]
                shown = q["options"][a] if a is not None else ""
                results[q["id"]] = {"awarded": float(q["marks"]) if ok else 0.0, "answer": shown, "feedback": "" if a is not None else "No answer.", "missing": []}
            elif q["type"] == "true_false":
                ok = a is not None and a == q["correct"]["value"]
                results[q["id"]] = {"awarded": float(q["marks"]) if ok else 0.0, "answer": "" if a is None else "True" if a else "False",
                                    "feedback": "" if a is not None else "No answer.", "missing": []}
            elif not a:
                results[q["id"]] = {"awarded": 0.0, "answer": "", "feedback": "No answer.", "missing": [p["point"] for p in q["scheme"]]}
            else:
                pending.append(q)
        gen_info: dict[str, Any] = {}
        if pending:
            gen_info = await self._grade_text(pending, clean, results)
        report = self._report(e, qs, results, elapsed)
        if not await asyncio.to_thread(self.store.finish_exam, exam_id, report, report["score"], elapsed):
            raise StudyError("already_graded", "This exam has already been graded.", 409)
        report["grader"] = gen_info
        return report

    async def _grade_text(self, pending: list[dict[str, Any]], answers: dict[str, Any], results: dict[str, dict[str, Any]]) -> dict[str, Any]:
        st = self.study
        todo = list(pending)
        gen_last = None
        for attempt in range(2):  # one retry pass for items the model skipped
            nxt: list[dict[str, Any]] = []
            for i in range(0, len(todo), GRADE_BATCH):
                batch = todo[i:i + GRADE_BATCH]
                ids = {f"Q{q['idx'] + 1}": q for q in batch}
                items = [{"id": k, "question": q["prompt"], "points": [(p["point"], p["marks"]) for p in q["scheme"]],
                          "model_answer": q["correct"]["text"], "answer": neutralize(answers[q["id"]])} for k, q in ids.items()]
                parsed, gen_last, _ = await generate_structured(
                    st.providers, prompts.EXAM_GRADE_SYSTEM, prompts.exam_grade_user(items), RawResults, key="results",
                    max_tokens=min(4096, 600 + 300 * len(batch)), temperature=0.1)
                got = {str(r.get("id", "")).strip(): r for r in parsed.results if isinstance(r, dict)}
                for k, q in ids.items():
                    r = got.get(k)
                    if r is None:
                        nxt.append(q)
                        continue
                    results[q["id"]] = self._text_result(q, r, answers[q["id"]])
            todo = nxt
            if not todo:
                break
        if todo:
            raise BadModelOutput(gen_last.provider if gen_last else None, f"{len(todo)} answer(s) were not marked")
        return {"provider": gen_last.provider, "model": gen_last.model} if gen_last else {}

    @staticmethod
    def _text_result(q: dict[str, Any], r: dict[str, Any], answer: str) -> dict[str, Any]:
        scheme = q["scheme"]
        raw = r.get("awarded")
        if isinstance(raw, list) and len(raw) == len(scheme):
            try:
                pts = [max(0.0, min(float(a), p["marks"])) for a, p in zip(raw, scheme)]
            except (TypeError, ValueError):
                pts = None
        else:
            pts = None
        if pts is None:  # model gave a total instead of per-point marks
            try:
                total = max(0.0, min(float(r.get("marks", 0)), q["marks"]))
            except (TypeError, ValueError):
                total = 0.0
            pts = [total]
        missing = r.get("missing_points") or []
        return {"awarded": min(float(q["marks"]), half(sum(pts))), "answer": answer, "feedback": clean_user_text(str(r.get("feedback", "")), 600).strip(),
                "missing": [clean_user_text(str(m), 300) for m in missing[:8]] if isinstance(missing, list) else []}

    def _report(self, e: dict[str, Any], qs: list[dict[str, Any]], results: dict[str, dict[str, Any]], elapsed: Optional[int]) -> dict[str, Any]:
        score = sum(results[q["id"]]["awarded"] for q in qs)
        total = sum(q["marks"] for q in qs)
        topics: dict[str, list[float]] = {}
        sections: dict[str, list[float]] = {}
        out_q = []
        for i, q in enumerate(qs):
            r = results[q["id"]]
            a = r["awarded"]
            sections.setdefault(q["section"], [0.0, 0.0])
            sections[q["section"]][0] += a
            sections[q["section"]][1] += q["marks"]
            t = (q["topic"] or "General").strip()
            topics.setdefault(t, [0.0, 0.0])
            topics[t][0] += a
            topics[t][1] += q["marks"]
            c = q["correct"]
            correct = f"{LETTERS[c['index']]}. {q['options'][c['index']]}" if q["type"] == "mcq" else ("True" if c["value"] else "False") if q["type"] == "true_false" else c["text"]
            out_q.append({"id": q["id"], "index": i, "section": q["section"], "type": q["type"], "prompt": q["prompt"], "options": q["options"], "marks": q["marks"],
                          "awarded": a, "verdict": verdict_for(a / q["marks"]), "answer": r["answer"], "correct_answer": correct, "marking_scheme": q["scheme"],
                          "feedback": r["feedback"], "missing_points": r["missing"], "explanation": q["explanation"], "topic": q["topic"],
                          "sources": q["sources"], "grounded": q["grounded"]})
        topic_rows = sorted(({"topic": k, "score": half(v[0]), "total": v[1], "percent": round(v[0] / v[1], 3)} for k, v in topics.items()), key=lambda x: (x["percent"], -x["total"]))
        weak = [t for t in topic_rows if t["percent"] < 0.6]
        by_topic_src: dict[str, list[dict[str, str]]] = {}
        for q in qs:
            for src in q["sources"][:1]:
                lst = by_topic_src.setdefault((q["topic"] or "General").strip(), [])
                if all(x["path"] != src["path"] or x["heading"] != src["heading"] for x in lst):
                    lst.append(src)
        pct = score / total if total else 0.0
        limit = e["duration_minutes"] * 60
        return {"exam": {**self._meta(e), "status": "graded", "remaining_seconds": None}, "score": half(score), "total": total, "percent": round(pct, 3), "band": band(pct),
                "elapsed_seconds": elapsed, "overtime": elapsed is not None and elapsed > limit + OVERTIME_GRACE_SECONDS,
                "sections": [{"name": k, "score": half(v[0]), "total": v[1]} for k, v in sections.items()],
                "topics": topic_rows, "weak_topics": weak,
                "revision": [{"topic": t["topic"], "percent": t["percent"], "sources": by_topic_src.get(t["topic"], [])[:3]} for t in weak[:5]],
                "questions": out_q, "disclaimer": DISCLAIMER}
