# Phase 4d-1: saving to the vault, with approval

Seshat can now write notes into your vault. It does so through one narrow path, and only after you approve a preview.

## What you get

- **Save deck to vault**: on each deck in the Flashcards tab (download icon), and on the "deck finished" screen.
- **Save review as note**: on the quiz results screen.
- A **preview window** before anything is written: folder, note name, the exact path it will use, a rendered preview and the exact markdown. Nothing is saved until you press **Create note**. Cancel writes nothing.
- Settings → *Saving notes*: folder for saved notes (default `Seshat`), flashcard format, flashcard tag (default `flashcards`).

## Safety rules (all enforced in `src/vault/safeWrite.ts`, with tests)

- **Create-only.** The writer can create a new `.md` file and folders. It has no overwrite, append, rename or delete. If the name is taken (any capitalisation) it uses `Name 2`, `Name 3`, and your note is left byte-for-byte unchanged.
- **Vault-relative paths only.** `..`, `.`, drive letters (`C:`), `~`, hidden folders (`.obsidian`, `.git`, `.trash`), characters Windows rejects, reserved names (`con`, `nul`...) and over-long paths are refused. A path through an existing *note* is refused.
- File names are cleaned (`\ / : * ? " < > | # ^ [ ]` removed) so links keep working.
- Content limit 1 MB. Model text is escaped where it could break the file (front matter values are quoted; `::` inside a card is neutralised in the one-line format).
- Everything written is **model-written text from your notes**, and the note says so at the top.

## Generated notes are not indexed

Every saved note has `seshat_generated: true` in its properties. The engine skips such notes when indexing (status "skipped", reason shown in the index file list), so a flashcard deck never comes back later as if it were a lecture note. Delete that property from a note if you *do* want it searchable; it is indexed on the next sync.

## Note formats

**One line per card** (default): `Front::Back`, grouped under *From your notes* and *General knowledge (not from your notes)*, followed by a *Sources* list of links. Works with the Spaced Repetition plugin if you use it (the `flashcards` tag matches its default).

**Collapsible callouts**: `> [!question]- Front` with the answer, hint and source links inside.

Quiz reviews contain the score, each question with options, your answer, the result, the correct answer, the explanation and source links; unanswered questions are marked. They are labelled as AI-generated practice, not an official exam.

## Files

New: `src/vault/safeWrite.ts`, `src/vault/saveNote.ts`, `src/components/noteExport.ts`, `src/views/NotePreviewModal.ts`; tests `safe-write.test.ts`, `note-export.test.ts`, `save-note.test.ts`.
Changed: `src/main.ts` (`saveDraft`), `src/views/StudyView.ts`, `src/views/SettingsView.ts`, `src/types/index.ts`, `styles.css`, `tests/study-view.test.ts`; engine `app/indexing/manager.py` and `tests/test_indexing.py`.

## Limits

- The preview window is typechecked and built but not exercised in real Obsidian by me; the logic behind it (planning, writing, export, cancel) is tested with an in-memory vault, and the study view with a fake plugin.
- Flashcard notes do not store review history; ratings stay in Seshat's local study data.
- AI-generated revision notes and selected-text actions are 4d-2.
