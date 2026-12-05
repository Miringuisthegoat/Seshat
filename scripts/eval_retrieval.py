r"""Measure retrieval quality on YOUR notes with the real embedding model.

Usage (engine must be running, model installed, index synced):
    engine\.venv\Scripts\python scripts\eval_retrieval.py my_questions.json [--json report.json]

my_questions.json: see docs/eval_questions.example.json. Write 15-30 real questions you would ask,
each with the note (and optionally heading) that should answer it. Nothing leaves your computer:
this calls only the local /retrieval/search endpoint (no language model, no cloud).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "engine"))
from app.rag.evaluation import Expect, Summary, evaluate  # noqa: E402

MODES = ("keyword", "semantic", "hybrid")


def token() -> str:
    base = os.environ.get("SESHAT_DATA_DIR") or os.path.join(os.environ.get("LOCALAPPDATA", str(Path.home())), "Seshat")
    return (Path(base) / "token.txt").read_text(encoding="utf-8").strip()


def search(url: str, tok: str, body: dict) -> dict:
    req = urllib.request.Request(url.rstrip("/") + "/retrieval/search", data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        try:
            msg = json.load(e)["error"]["message"]
        except Exception:  # noqa: BLE001
            msg = str(e)
        raise SystemExit(f"Engine returned HTTP {e.code}: {msg}")
    except urllib.error.URLError as e:
        raise SystemExit(f"Cannot reach the engine at {url}: {e.reason}. Start it with scripts\\start_engine.bat")


def run(cfg: dict, url: str, tok: str, mode: str, threshold: float, kmax: int) -> Summary:
    rows = []
    for c in cfg["cases"]:
        body = {"vault_path": cfg["vault_path"], "query": c["query"], "top_k": kmax, "mode": mode, "threshold": threshold,
                **(c.get("filters") or {})}
        hits = search(url, tok, body)["results"]
        rows.append((c["query"], hits, [Expect(e["path"], e.get("heading")) for e in c["expect"]]))
    return evaluate(rows, cfg["ks"])[0]


def line(label: str, s: Summary, ks: list[int]) -> str:
    hit = "  ".join(f"hit@{k} {s.hit_at[k]:.2f}" for k in ks)
    return f"{label:<22} MRR {s.mrr:.3f}  {hit}  avg results {s.avg_returned}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("questions")
    ap.add_argument("--url", default="http://127.0.0.1:8765")
    ap.add_argument("--json", help="write the full report to this file")
    a = ap.parse_args()
    cfg = json.loads(Path(a.questions).read_text(encoding="utf-8"))
    cfg.setdefault("ks", [1, 3, 5])
    kmax = max(cfg["ks"])
    tok = token()
    report: dict = {"modes": {}, "thresholds": {}}

    print(f"{len(cfg['cases'])} questions, vault {cfg['vault_path']}\n\nChannels (threshold 0):")
    for m in MODES:
        try:
            s = run(cfg, a.url, tok, m, 0.0, kmax)
        except SystemExit as e:
            if m == "semantic" and "semantic" in str(e).lower():
                print(f"{m:<22} unavailable: {e}")
                continue
            raise
        report["modes"][m] = s.__dict__
        print(line(m, s, cfg["ks"]))

    print("\nHybrid at different semantic-similarity thresholds (look for the highest value that does not lower MRR/hit@k):")
    for t in cfg.get("thresholds", [0, 0.3, 0.4, 0.5, 0.6]):
        s = run(cfg, a.url, tok, "hybrid", float(t), kmax)
        report["thresholds"][str(t)] = s.__dict__
        print(line(f"threshold {t}", s, cfg["ks"]))
    if a.json:
        Path(a.json).write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"\nReport written to {a.json}")


if __name__ == "__main__":
    main()
