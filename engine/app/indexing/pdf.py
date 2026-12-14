"""Text-based PDF extraction, one page at a time. No OCR.

Each page becomes a section headed "Page N", so chunks never cross pages and citations can name the page.
PyMuPDF is imported lazily: it is only loaded when there is a PDF to read.
"""
from __future__ import annotations

import io
from pathlib import Path
from typing import Callable

from app.indexing.markdown import ParsedNote, Section

MAX_PDF_BYTES = 50 * 1024 * 1024
MAX_PDF_PAGES = 1500


class PdfSkipped(Exception):
    """The file cannot be indexed; the message is shown to the user."""


class PdfCancelled(Exception):
    pass


def is_pdf(path: str) -> bool:
    return path.lower().endswith(".pdf")


def page_heading(number: int) -> str:
    return f"Page {number}"


def parse_pdf(path: Path, title: str, should_continue: Callable[[], bool] = lambda: True) -> tuple[ParsedNote, bytes]:
    """Returns the parsed document and the bytes that were read (for hashing). Never writes to the file."""
    try:
        import pymupdf
    except ImportError as e:  # recorded as an error, so it is retried after installing
        raise RuntimeError("PyMuPDF is not installed. Run: pip install -e engine") from e

    data = path.read_bytes()
    pymupdf.TOOLS.mupdf_display_errors(False)  # damaged PDFs would otherwise spam the console
    try:
        doc = pymupdf.open(stream=io.BytesIO(data), filetype="pdf")
    except Exception as e:
        raise PdfSkipped("Not a readable PDF (damaged file?)") from e
    with doc:
        if doc.needs_pass:
            raise PdfSkipped("Password-protected PDF")
        if doc.page_count > MAX_PDF_PAGES:
            raise PdfSkipped(f"PDF has more than {MAX_PDF_PAGES} pages")
        sections: list[Section] = []
        for i in range(doc.page_count):
            if not should_continue():
                raise PdfCancelled()
            blocks = doc[i].get_text("blocks", sort=True)
            text = "\n\n".join(b[4].strip() for b in blocks if b[6] == 0 and b[4].strip())
            text = text.replace("\x00", "")
            if text:
                heading = page_heading(i + 1)
                sections.append(Section(heading, [heading], 1, text))
    if not sections:
        raise PdfSkipped("No selectable text (scanned PDF? OCR is not supported)")
    return ParsedNote(title=title, sections=sections), data
