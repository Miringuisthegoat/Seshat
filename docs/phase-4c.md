# Phase 4c: mock examinations

Engine and plugin. Builds on 4a (generation, grounding, safety) and 4b (the Study tab).

## Using it

**Study tab > Exams** (or the commands *Mock exam on this note* / *Mock exam on selected text*, which open the tab ready to create; exams never auto-start because time, marks and types matter).

1. **Create**: pick the source (open note, topic, folder, course, tag, selection), questions (5-30), time allowed, total marks, difficulty, question types, optional title, Vault-only or Extended. The line under the form says what is sent and to which model.
2. **Intro**: shows the paper size and rules. The clock starts only when you press **Start exam**.
3. **Sit it**: one question at a time with a numbered palette (answered / flagged / current), Previous / Next, Flag for review, a live countdown (turns red under 5 minutes), and "Answered x of n". Answers are autosaved (on navigation and every 20 s), so a closed tab can be resumed from the list with the remaining time.
4. **Submit**: asks first (and tells you how many are unanswered, which score 0). When time hits 00:00 the exam is submitted automatically.
5. **Report**: score and band, time used, by section, by topic, "Where to revise" (links to the notes), and question by question: your answer, marks, feedback, the model answer, the marking scheme with missed points, explanation and source links.

Every paper and report says it is an AI-generated practice paper, not an official examination.

## How marking works

- **Marks are set by the engine, not the model.** Weights per type (MCQ 1, true/false 1, definition 2, short answer 3, application 5) are scaled to your total with largest-remainder rounding; every question gets at least 1 mark (total is raised if needed, with a warning).
- **Marking schemes**: for written questions the model writes 2-6 marking points; the engine splits the question's marks over them (never more points than marks).
- **MCQ / true-false** are marked on your PC. **Written answers** go to the model in batches of 5 for one call each batch; it awards marks per point, the engine sums, clamps each point to its maximum and rounds to half marks. If the model returns only a total, that is clamped to the question's marks. A skipped item gets one retry pass; if still unmarked, grading fails.
- **All-or-nothing**: if marking fails (rate limit, bad output), nothing is graded, your answers stay saved, and you can press Try again. An exam is graded once; its report is stored.
- Bands are generic (70%+ Strong, 50-69% Passing range, below 50% Needs more revision), not your university's grade boundaries.
- Time is judged by the **server-side start time**; the clock cannot be restarted. Submitting more than 30 s late is flagged "over time" in the report but still marked (it is practice).

## Engine API

| Method | Path | Purpose |
|---|---|---|
| POST | `/exam/generate` | Make a paper (no answers, schemes or explanations in the response). |
| POST | `/exam/start` | Start the clock (idempotent). |
| PUT | `/exam/draft` | Autosave answers. |
| POST | `/exam/grade` | Submit and grade; returns the report. |
| GET | `/exam/list`, `/exam/{id}` | List exams; open one (paper + draft, or the report once graded). |
| DELETE | `/exam/{id}` | Delete an exam. |

`/study/progress` now includes `exams` (taken, average, best, weak topics across exams), and "Delete all study data" removes exams too.

## Privacy and safety

Same as 4a: only the chosen material goes to an approved provider; the free-only guard runs before any request; the student's answers are treated as data (they cannot close the grading prompt's tags or inject instructions); answers, schemes and reports are stored locally in `study.db`, outside the vault. Notes are never modified.

## Files

Engine: `app/study/exam.py`, `app/api/exam.py`; changed `app/storage/study_store.py` (exam tables, created automatically in your existing `study.db`), `app/study/prompts.py`, `app/main.py`; tests `tests/test_exam.py`.
Plugin: `src/components/exam.ts` (logic), `src/components/ExamPanel.ts` (UI), changed `StudyView.ts`, `main.ts`, `api/client.ts`, `types/index.ts`, `styles.css`; tests `exam.test.ts`, `exam-view.test.ts`, `dom-polyfill.ts`, `client-study.test.ts`, `study-view.test.ts`.

## Limits

- Not run against the live providers in the build sandbox (mocked). `scripts/smoke_exam.ps1` is the live check.
- Written-answer marking is a model's judgement against a model-written scheme: treat marks as practice feedback, and use the model answer and your notes to check anything surprising.
- A full 30-question paper means several marking calls; on a free tier a rate limit can interrupt grading (nothing is lost, retry after the wait).
- The exam UI is tested in a simulated DOM, not in real Obsidian. No pause, no per-question timers, no export to a note yet (4d).
