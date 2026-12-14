# Phase 7a: PDF support (engine)

- `.pdf` files are indexed with PyMuPDF, one section per page (`Page N`), incrementally like notes.
- Limits: 50 MB and 1500 pages. Scanned, password-protected and damaged PDFs are skipped with a reason. No OCR.
- Chat accepts an open PDF as `current_note`. Its text is read from the local index, never from the client.
  Pages named in the question are used first; otherwise matching passages plus a spread across the file.
- Page citations link as `[[file.pdf#page=4]]`.
- The "include current note" setting also applies to PDFs. Excluded files are never used.
- PyMuPDF is AGPL-3.0 (or commercial). Check this before distributing Seshat.

Plugin changes (open-note label, auto-sync on PDF changes, clickable page citations) are Phase 7b.
