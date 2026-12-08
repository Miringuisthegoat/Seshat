"""Registers the Phase 5a routers in engine/app/main.py with two small anchored edits.

Idempotent (safe to run twice) and it never rewrites the file wholesale, so it cannot undo your other edits
(4c exams, 4d notes, ...). If an anchor is missing it stops and tells you the two lines to add by hand.
Usage:  python scripts/apply_phase5a.py   (run from the project root)
"""
import sys
from pathlib import Path

p = Path("engine/app/main.py")
s = p.read_text(encoding="utf-8")
edits = [
    ("from app.api import srs as srs_api\n", "from app.api import study as study_api\n", "after"),
    ("    app.include_router(srs_api.srs_router)\n    app.include_router(srs_api.analytics_router)\n",
     "    app.include_router(study_api.study_router)\n", "after"),
]
for line, anchor, _ in edits:
    if line in s:
        print("already applied:", line.strip().splitlines()[0])
        continue
    if anchor not in s:
        sys.exit(f"Anchor not found: {anchor.strip()}\nAdd this by hand in engine/app/main.py:\n{line}")
    s = s.replace(anchor, anchor + line, 1)
    print("added:", line.strip().splitlines()[0])
p.write_text(s, encoding="utf-8")
