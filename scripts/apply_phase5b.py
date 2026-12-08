"""Registers the Phase 5b planner router in engine/app/main.py (two small anchored edits).
Idempotent; never rewrites the file wholesale. Requires Phase 5a to be applied first (the planner reuses its services).
Usage: python scripts/apply_phase5b.py   (from the project root)
"""
import sys
from pathlib import Path

if not Path("engine/app/api/srs.py").exists():
    sys.exit("Phase 5a is not installed (engine/app/api/srs.py missing). Apply seshat-phase5a.zip first.")
p = Path("engine/app/main.py")
s = p.read_text(encoding="utf-8")
edits = [("from app.api import planner as planner_api\n", "from app.api import srs as srs_api\n", "before"),
         ("    app.include_router(planner_api.router)\n", "    app.include_router(srs_api.analytics_router)\n", "after")]
for line, anchor, where in edits:
    if line in s:
        print("already applied:", line.strip())
        continue
    if anchor not in s:
        sys.exit(f"Anchor not found: {anchor.strip()}\nAdd this by hand in engine/app/main.py:\n{line}")
    s = s.replace(anchor, (line + anchor) if where == "before" else (anchor + line), 1)
    print("added:", line.strip())
p.write_text(s, encoding="utf-8")
