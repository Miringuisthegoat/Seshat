"""Phase 7a: anchored edits to existing engine files. Safe to run twice; changes nothing if any anchor is missing."""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1] / "engine"

# file -> list of (marker proving it is applied, old, new)
EDITS = {
    "pyproject.toml": [('"pymupdf', '    "lancedb>=0.20",\n', '    "lancedb>=0.20",\n    "pymupdf>=1.24",\n')],
    "app/indexing/scanner.py": [('(".md", ".pdf")', 'DEFAULT_EXTENSIONS = (".md",)', 'DEFAULT_EXTENSIONS = (".md", ".pdf")')],
    "app/indexing/manager.py": [
        ("from app.indexing.pdf import",
         "from app.indexing.markdown import parse_markdown\n",
         "from app.indexing.markdown import parse_markdown\nfrom app.indexing.pdf import MAX_PDF_BYTES, PdfCancelled, PdfSkipped, is_pdf, parse_pdf\n"),
        ("def _size_limit(",
         "ACTIVE_STATES = (",
         "def _size_limit(path: str) -> int:\n    return MAX_PDF_BYTES if is_pdf(path) else MAX_FILE_BYTES\n\n\nACTIVE_STATES = ("),
        ("f.size <= _size_limit(f.path) and self._same_hash",
         'f.size <= MAX_FILE_BYTES and self._same_hash', 'f.size <= _size_limit(f.path) and self._same_hash'),
        ("if by_hash and f.size <= _size_limit",
         "if by_hash and f.size <= MAX_FILE_BYTES:", "if by_hash and f.size <= _size_limit(f.path):"),
        ("if self._cancel:  # stopped inside",
         "                self._index_one(f)\n",
         "                self._index_one(f)\n                if self._cancel:  # stopped inside a large PDF\n                    result = \"cancelled\"\n                    break\n"),
        ("if f.size > _size_limit(f.path):",
         '            if f.size > MAX_FILE_BYTES:\n                self.db.mark_file(f, "skipped", "File larger than 5 MB")\n                return\n',
         '            if f.size > _size_limit(f.path):\n                self.db.mark_file(f, "skipped", f"File larger than {_size_limit(f.path) // (1024 * 1024)} MB")\n                return\n'
         '            if is_pdf(f.path):\n'
         '                try:\n'
         '                    parsed, data = parse_pdf(self.root / f.path, Path(f.path).stem, self._checkpoint)\n'
         '                except PdfSkipped as e:\n'
         '                    self.db.mark_file(f, "skipped", str(e))\n'
         '                    return\n'
         '                except PdfCancelled:\n'
         '                    return  # left as it was; the next sync picks it up\n'
         '                chunks = chunk_sections(parsed.sections, s.chunk_tokens, s.chunk_overlap)\n'
         '                self.db.replace_file(f, hashlib.sha256(data).hexdigest(), parsed, chunks)\n'
         '                return\n'),
    ],
    "app/rag/citations.py": [
        ("_PDF_PAGE",
         '_HEADING_BAD = re.compile(r"[#^|\\[\\]]")\n',
         '_HEADING_BAD = re.compile(r"[#^|\\[\\]]")\n_PDF_PAGE = re.compile(r"Page (\\d+)")\n'),
        ('#page={page.group(1)}',
         '        target = target[:-3]\n',
         '        target = target[:-3]\n'
         '    page = _PDF_PAGE.fullmatch(heading) if target.lower().endswith(".pdf") else None\n'
         '    if page:  # Obsidian\'s syntax for a PDF page\n'
         '        return f"[[{target}#page={page.group(1)}]]"\n'),
    ],
    "app/rag/chat.py": [
        ("from app.rag.open_pdf import",
         "from app.rag.filters import Filters\n",
         "from app.rag.filters import Filters\nfrom app.indexing.pdf import is_pdf\nfrom app.rag.open_pdf import open_pdf_hits\n"),
        ("pdf_hits, question = [], inp.message",
         "        builder = ContextBuilder(max_passages=s.retrieval_top_k, app_name=s.app_name)\n        pkg = builder.build(\n            inp.message, res.chunks,",
         "        pdf_hits, question = [], inp.message\n"
         "        if note and is_pdf(note.get(\"path\", \"\")):\n"
         "            path = note[\"path\"].replace(\"\\\\\", \"/\")\n"
         "            pdf_hits, pdf_warnings = open_pdf_hits(mgr, self.retriever, path, inp.message, max(1, s.retrieval_top_k - 2))\n"
         "            warnings.extend(pdf_warnings)\n"
         "            note = None  # never the client's text: passages come from the index\n"
         "            if pdf_hits:\n"
         "                question = f\"{inp.message}\\n(The PDF I have open is: {_attr_path(path)})\"\n\n"
         "        builder = ContextBuilder(max_passages=s.retrieval_top_k, app_name=s.app_name,\n"
         "                                 max_per_note=s.retrieval_top_k if pdf_hits else 3)\n"
         "        pkg = builder.build(\n            question, [*pdf_hits, *res.chunks],"),
        ("def _attr_path(",
         "class ChatService:\n",
         "def _attr_path(path: str) -> str:\n    return neutralize(path).replace(\"\\n\", \" \")[:200]\n\n\nclass ChatService:\n"),
        ("from app.rag.sanitize import neutralize",
         "from app.rag.retriever import HybridRetriever, RetrievalResult\n",
         "from app.rag.retriever import HybridRetriever, RetrievalResult\nfrom app.rag.sanitize import neutralize\n"),
    ],
}


def main() -> int:
    out: dict[Path, str] = {}
    for rel, edits in EDITS.items():
        path = ROOT / rel
        raw = path.read_bytes().decode("utf-8")
        crlf = "\r\n" in raw
        text = raw.replace("\r\n", "\n")
        changed = False
        for marker, old, new in edits:
            if marker in text:
                continue
            if text.count(old) != 1:
                print(f"STOP: expected text not found in engine/{rel}: {old.strip()[:60]!r}\nNothing was changed.")
                return 1
            text = text.replace(old, new)
            changed = True
        if changed:
            out[path] = text.replace("\n", "\r\n") if crlf else text
    for path, text in out.items():
        path.write_bytes(text.encode("utf-8"))
        print("patched", path.relative_to(ROOT.parent))
    print("Phase 7a applied." if out else "Phase 7a: already applied.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
