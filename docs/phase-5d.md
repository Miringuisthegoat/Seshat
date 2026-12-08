# Phase 5d: cross-note connections

Finds how your notes relate, which links are missing and what looks absent. **Everything is computed locally from Seshat's own index. No AI provider is called, nothing leaves your computer, and no note is changed without a preview and your approval.**

## What you get (Study view, new **Connect** tab; command "Connections for this note")

**This note**
- *Related notes you could link*: ranked, each with the reasons (shared terms, shared tags, common neighbours, semantic match when embeddings are on) and a strength label (Strong / Likely / Possible = how many independent signals agree). Notes that link to this one but are not linked back are flagged.
- *Unlinked mentions in this note*: other notes' names (or aliases) used in plain text without a link.
- *Notes that mention this one without linking*.
- Buttons: **Add link…**, **Add all…**, **Link it**, **Link there…**. Each opens a window with the exact changed lines; nothing is written until you press **Apply**.

**Vault**
- Link counts, most linked notes, notes with no links.
- Possible gaps: links to notes that do not exist, terms (bold text or headings) that several notes use but no note covers, very short notes (< 40 words), study-plan topics with no note. **Create note…** opens the normal create-only save preview.

## Engine endpoints (token required, all POST, all read-only)
`/connections/overview`, `/connections/related`, `/connections/mentions`, `/connections/gaps`. Body: `vault_path` plus optional `folders`, `tags`, `courses` (scope; links still resolve across the whole vault) and, for related/mentions, `note_path` and optionally the open note's live text (`note`).

## How related notes are scored
TF-IDF cosine over each note's text (title and headings weighted up, very common words ignored), IDF-weighted shared tags (tags on most notes are ignored), common link neighbours (Adamic-Adar), and, when the embedding model is installed, chunk-level semantic similarity. The signals are merged with reciprocal-rank fusion (k = 60). `score` is relative to the best entry in the same list; it is not a probability.

## Safety of the only editing path (`src/vault/linkEdit.ts`)
1. It can only add links: wrap one mention in `[[ ]]`, or add bullets under a `## Related` heading. It never touches code blocks, frontmatter, headings, tags, existing links or URLs when choosing the text.
2. **Additive check**: the new text must still contain all of the old text. A change that would delete or reword anything is refused.
3. **Unchanged check**: the write uses `vault.process()` and is refused if the note is not exactly what you previewed (you typed in it, sync changed it).
4. Vault-relative `.md` paths only; no `..`, drive letters or hidden folders.
5. Creating a stub note uses the existing create-only writer (never overwrites).

## Limits (honest)
- Gap and mention results are heuristics. "Term with no note" only sees bold text and headings; a note that never uses bold has no such terms. A word like "paging" in a different sense will still show up as a mention; you approve each one.
- Names shorter than 4 letters, generic names ("summary", "notes"…) and names shared by two notes are never suggested.
- The index decides what is known: edit a note, let the auto-sync run (about 5 s), then press Refresh.
- Related-note quality on real notes has not been measured; the tests use a synthetic vault.
- No folder/tag filter in the UI yet (the engine supports it).
- Not tested inside real Obsidian by me.
