# Phase 6c: choose the exact notes to be tested on

"Study from" now has **Specific notes I choose**. It appears on the Quiz, Flashcards, Exams and Notes tabs.

- **Choose notes…** opens a searchable list of every Markdown and PDF file in the vault. Tick up to 20, press **Use these notes**.
  Cancel or Esc keeps your previous choice. Chosen notes show as chips; the × removes one.
- Questions are drawn from a spread across the chosen notes (round robin), so every chosen note is represented.
- Only passages from those notes leave the computer, never the notes' full text and never the vault.
- The choice is remembered while the Study tab is open; picks whose file was renamed or deleted are dropped when you reopen the picker.

## How it works
The engine already restricted study material by vault-relative path, and an exact note path counts as a path, so no engine
change was needed. The plugin sends the chosen paths in `folders`. Tests in `engine/tests/test_study_picked_notes.py` pin this.

## Limits
- At most 20 notes per request (the engine's filter limit). For more, study a folder, course or tag.
- Only **indexed** notes can be used. A note that is excluded in settings, or not yet synced, produces "No notes matched"
  and no model call is made. Run "Sync index now" and try again.
- Not tested inside real Obsidian; tested with mocked views.
