import type { IndexStatus } from "../types";

export function isActive(s: IndexStatus | null): boolean {
  return !!s && ["scanning", "indexing", "embedding", "paused", "cancelling"].includes(s.state);
}

export function indexSummary(s: IndexStatus): { label: string; fraction: number | null } {
  const n = s.counts.files;
  const errs = s.errors.length ? ` · ${s.errors.length} file${s.errors.length === 1 ? "" : "s"} had errors` : "";
  switch (s.state) {
    case "scanning":
      return { label: "Scanning vault…", fraction: null };
    case "indexing":
      return { label: `Indexing ${s.done}/${s.total}`, fraction: s.total ? s.done / s.total : null };
    case "embedding":
      return { label: `Embedding ${s.done}/${s.total}`, fraction: s.total ? s.done / s.total : null };
    case "paused":
      return { label: `Paused at ${s.done}/${s.total}`, fraction: s.total ? s.done / s.total : null };
    case "cancelling":
      return { label: "Cancelling…", fraction: null };
  }
  if (s.last_result === "error") return { label: `Error: ${s.error ?? "unknown"}`, fraction: null };
  if (s.last_result === "interrupted") return { label: "Last run was interrupted. Sync to finish.", fraction: null };
  if (s.last_result === "cancelled") return { label: `Cancelled · ${n} notes indexed${errs}`, fraction: null };
  if (n === 0 && s.counts.chunks === 0 && s.last_result !== "completed") return { label: "Not indexed yet", fraction: null };
  const c = s.counts;
  let sem = "";
  if (s.embedding?.enabled) {
    if (s.embedding.skipped === "model_not_installed") sem = " · model not installed";
    else if (c.chunks > 0 && c.embedded >= c.chunks) sem = " · semantic ready";
    else if (c.chunks > 0) sem = ` · ${c.embedded}/${c.chunks} embedded`;
  }
  return { label: `${n} notes · ${c.chunks} chunks${sem}${errs}`, fraction: null };
}
