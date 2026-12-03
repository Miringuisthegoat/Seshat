"""Benchmark indexing on a synthetic vault. Usage: python bench/bench_index.py [notes=300]
Reports wall time, python heap peak (tracemalloc) and process peak memory where available."""
from __future__ import annotations

import random
import sys
import tempfile
import time
import tracemalloc
from pathlib import Path

from app.indexing.registry import ManagerRegistry
from app.models.settings import AppSettings

WORDS = "memory page frame process thread kernel cache disk queue stack heap lock semaphore paging segment tlb".split()


def make_vault(root: Path, n: int) -> int:
    (root / ".obsidian").mkdir(parents=True)
    rnd = random.Random(1)
    total = 0
    for i in range(n):
        d = root / f"Course {i % 8}"
        d.mkdir(exist_ok=True)
        parts = [f"---\ntags: [c{i % 8}, topic{i % 20}]\n---\n# Note {i}\n"]
        for h in range(6):
            body = "\n\n".join(" ".join(rnd.choices(WORDS, k=70)) for _ in range(3))
            parts.append(f"\n## Section {h}\n{body}\nSee [[Note {rnd.randrange(n)}]].\n")
        text = "".join(parts)
        (d / f"Note {i}.md").write_text(text, encoding="utf-8")
        total += len(text)
    return total


def peak_rss_mb() -> str:
    try:
        import resource  # POSIX only

        return f"{resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024:.0f} MB (process peak)"
    except ImportError:
        return "n/a on this OS (watch python.exe in Task Manager)"


def main() -> None:
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 300
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        vault, data = Path(tmp) / "vault", Path(tmp) / "data"
        size = make_vault(vault, n)
        mgr = ManagerRegistry(data, lambda: AppSettings()).get(str(vault))
        tracemalloc.start()
        t0 = time.perf_counter()
        mgr.start_sync()
        mgr.join(600)
        full = time.perf_counter() - t0
        _, peak = tracemalloc.get_traced_memory()
        t1 = time.perf_counter()
        mgr.start_sync()
        mgr.join(60)
        noop = time.perf_counter() - t1
        st = mgr.status()
        print(f"notes={n} vault={size / 1e6:.1f} MB chunks={st['counts']['chunks']}")
        print(f"full index: {full:.2f}s   no-change sync: {noop:.3f}s   python heap peak: {peak / 1e6:.1f} MB")
        mgr.db.close()  # release the SQLite file before the temp folder is removed (Windows)
        print(f"process peak: {peak_rss_mb()}   index db: {(data / 'vaults' / mgr.vault_id / 'index.db').stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main()
