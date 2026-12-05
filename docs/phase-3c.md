# Phase 3c: context, citations, injection defence

Pipeline used by the chat API (3d):

    hits = retriever(...)                                   # 3b, dicts/objects with chunk_id, path, heading, content, score
    pkg  = ContextBuilder(...).build(q, hits, mode=..., current_note=..., selected_text=..., history=...)
    if pkg.no_evidence: return INSUFFICIENT_MESSAGE          # vault-only, nothing to ground on: no model call
    answer = provider.generate(pkg.system, pkg.messages)    # 3a
    res = CitationResolver(index_db, vault_root).resolve(answer, pkg)
    # res.text (clean), res.citations (verified wikilinks), res.related, res.warnings, res.uncited

Rules enforced: sources are numbered S1..Sn; only ids that were sent can be cited; links are built from index
metadata, checked against the index and the vault on disk; unknown ids and deleted notes are stripped.
Note text is neutralised (delimiter lookalikes, control/bidi chars, chat-template tokens), scanned for
instruction-like patterns (flagged + warned, still treated as data), and wrapped in <source> blocks.
Limit: pattern detection is heuristic and is a warning layer, not a guarantee; the prompt rules and the
absence of any tool execution are the real defence.
