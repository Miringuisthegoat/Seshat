/** Logic for the "Specific notes" study source: which vault files can be picked, searching them, and the pick limit. */

/** The engine accepts at most 20 path entries per request (see Filters.MAX_ITEMS). */
export const MAX_PICKED_NOTES = 20;
/** Search lists never render more than this many rows, to keep the dialog quick in a big vault. */
export const MAX_LIST_ROWS = 150;

const PICKABLE = new Set(["md", "pdf"]);

/** Notes the index can hold: Markdown and text-based PDFs. */
export function isPickable(path: string): boolean {
  const dot = path.lastIndexOf(".");
  return dot !== -1 && PICKABLE.has(path.slice(dot + 1).toLowerCase());
}

export function fileLabel(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

export function folderOf(path: string): string {
  const k = path.lastIndexOf("/");
  return k === -1 ? "" : path.slice(0, k);
}

/** Every word typed must appear in the path (any case). File-name matches come before folder-only matches. */
export function filterPaths(all: string[], query: string, limit = MAX_LIST_ROWS): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const sorted = [...all].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }));
  if (!words.length) return sorted.slice(0, limit);
  const hits: { path: string; inName: boolean }[] = [];
  for (const path of sorted) {
    const low = path.toLowerCase();
    if (!words.every((w) => low.includes(w))) continue;
    const name = fileLabel(path).toLowerCase();
    hits.push({ path, inName: words.every((w) => name.includes(w)) });
  }
  hits.sort((a, b) => Number(b.inName) - Number(a.inName)); // stable, so each group stays alphabetical
  return hits.slice(0, limit).map((h) => h.path);
}

/** Adds or removes a path. `full` is true when the path was NOT added because the limit is reached. */
export function togglePick(picked: string[], path: string): { picked: string[]; full: boolean } {
  if (picked.includes(path)) return { picked: picked.filter((p) => p !== path), full: false };
  if (picked.length >= MAX_PICKED_NOTES) return { picked, full: true };
  return { picked: [...picked, path], full: false };
}

/** Forgets picks whose file no longer exists (renamed or deleted since they were chosen). */
export function dropMissing(picked: string[], existing: Iterable<string>): string[] {
  const have = new Set(existing);
  return picked.filter((p) => have.has(p));
}

export function pickedSummary(picked: string[]): string {
  if (!picked.length) return "No notes chosen yet.";
  return `${picked.length} note${picked.length === 1 ? "" : "s"} chosen (up to ${MAX_PICKED_NOTES}).`;
}
