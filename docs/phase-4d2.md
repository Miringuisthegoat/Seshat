# Phase 4d-2: notes intelligence and selected-text actions

Builds on 4d-1 (the approval-gated writer). Engine and plugin.

## Study tab > Notes

Pick what to make, then **Create preview**. Nothing is written to your vault by this step.

| Make | What you get | Source |
|---|---|---|
| Revision notes | Overview, 3-8 sections of concise points, key terms | open note, topic, folder, course, tag, selection |
| Key concepts | A glossary of 8-25 terms with plain definitions | same |
| Related notes | Other notes in your vault that relate to the open note, each with a one-line reason | the open note only |

The preview shows what was sent (provider, model, number of passages), any warnings, and the rendered note. Then:

- **Save to vault...** opens the 4d-1 preview window (folder, name, exact markdown). Seshat creates a new note only after you press Create; existing notes are never changed.
- **Copy markdown** puts the exact text on the clipboard.

Commands: *Revision notes from this note*, *Key concepts from this note*, *Find related notes for this note*. They open the tab ready to create; nothing is sent until you press the button.

## Selected-text actions

Command Palette and right-click menu (select text first): **Give an example**, **Simplify selection**, **Compare with another concept** (this one searches the whole vault whatever the sidebar scope says, and uses your selection as the starting point). Existing: Explain selection, Quiz me on selection, Flashcards from selection. The selection is temporary context for one question; it is never indexed or stored. Answers appear in the chat sidebar with citations.

## Safety and honesty

- Same grounding as 4a: in Vault-only mode every item must come from the material; sources are re-checked against the vault, unknown ids are dropped, and a model can never invent a link target. In Extended mode an item with no verified source is labelled *General knowledge, not from your notes*.
- **Related notes**: candidates come from local retrieval (one passage per note, the current note excluded); the model only chooses among them, so every suggested link is a real note. If retrieval finds nothing, no model call is made. The reasons are the model's opinion.
- Instruction-like text in notes is treated as data and flagged; only the chosen material (never the whole vault) goes to an approved provider; the free-only guard runs before any request.
- Saved notes carry `seshat_generated: true` and are not indexed (4d-1), so they never come back as lecture notes.

## Engine API

`POST /notes/generate` with the usual source fields plus `kind` = `revision` | `concepts` | `links`. Returns structured data (sections, terms or links with `path`, `heading`, `link`, `reason`) plus `warnings`, `sent` and `usage`. It stores nothing and writes nothing.

## Files

Engine: `app/study/notes.py`, `app/api/notes.py`; changed `app/study/prompts.py`, `app/study/models.py`, `app/main.py`; tests `tests/test_notes.py`.
Plugin: `src/components/NotesPanel.ts`; changed `StudyView.ts` (Notes tab), `main.ts` (commands, menu), `ChatView.ts` (`vaultWide`), `components/chat.ts` (`selectionPrompt`), `components/noteExport.ts`, `vault/saveNote.ts`, `api/client.ts`, `types/index.ts`, `styles.css`; tests `notes-view.test.ts`, additions to `note-export`, `chat`, `client-study`, `study-view`.

## Limits

- Not run against live providers (mocked); try one note first and read the result against your lecture notes.
- Related-note suggestions are shown and saved as a *new* note; Seshat does not insert links into your existing notes (that would edit them).
- Not built: coverage-gap analysis, importing a note's key definitions into flashcards in one step. The UI and the selected-text prompt wiring are tested in a simulated DOM, not in real Obsidian.
