"""LanceDB vector storage: one table of (chunk_id, vector) per vault. Imported lazily."""
from __future__ import annotations

import re
import threading
from pathlib import Path
from typing import Any

_ID = re.compile(r"^[0-9a-f]{8,64}$")
TABLE = "chunks"


class VectorStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._db: Any = None
        self._lock = threading.RLock()

    def _connect(self) -> Any:
        if self._db is None:
            import lancedb  # heavy import: only when vectors are actually used

            self.path.mkdir(parents=True, exist_ok=True)
            self._db = lancedb.connect(str(self.path))
        return self._db

    def _table(self) -> Any:
        try:
            return self._connect().open_table(TABLE)
        except Exception:  # noqa: BLE001  (table does not exist yet)
            return None

    def add(self, ids: list[str], vectors: list[list[float]]) -> None:
        if not ids:
            return
        if len(ids) != len(vectors):
            raise ValueError("ids and vectors differ in length")
        rows = [{"chunk_id": i, "vector": [float(x) for x in v]} for i, v in zip(ids, vectors)]
        with self._lock:
            table = self._table()
            if table is None:
                import pyarrow as pa

                schema = pa.schema([("chunk_id", pa.string()), ("vector", pa.list_(pa.float32(), len(vectors[0])))])
                self._connect().create_table(TABLE, data=rows, schema=schema)
            else:
                table.add(rows)

    def delete(self, ids: list[str]) -> None:
        ids = [i for i in ids if _ID.match(i)]  # ids are uuid hex; anything else is never interpolated
        if not ids:
            return
        with self._lock:
            table = self._table()
            if table is not None:
                table.delete("chunk_id IN (" + ",".join(f"'{i}'" for i in ids) + ")")

    def search(self, vector: list[float], k: int) -> list[dict[str, Any]]:
        with self._lock:
            table = self._table()
            if table is None:
                return []
            rows = table.search([float(x) for x in vector]).metric("cosine").limit(k).to_list()
        return [{"chunk_id": r["chunk_id"], "score": round(1.0 - float(r["_distance"]), 4)} for r in rows]

    def count(self) -> int:
        with self._lock:
            table = self._table()
            return 0 if table is None else int(table.count_rows())

    def reset(self) -> None:
        with self._lock:
            if self._table() is not None:
                self._connect().drop_table(TABLE)
