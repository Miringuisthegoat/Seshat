import type { RetrievalHit, RetrievalResponse } from "../types";

/** "a, b ; #c" -> ["a","b","#c"]. Empty items dropped. */
export function splitList(s: string): string[] {
  return s.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
}

/** Obsidian heading links cannot contain these characters; Obsidian itself treats them as spaces. */
export function cleanHeading(h: string): string {
  return h.replace(/[#|^:[\]]/g, " ").replace(/\s+/g, " ").trim();
}

/** The part after "#": a heading, or Obsidian's page=N for a PDF passage labelled "Page N". */
export function anchor(path: string, heading: string): string {
  const page = /\.pdf$/i.test(path) ? /^Page (\d+)$/.exec(heading) : null;
  return page ? `page=${page[1]}` : cleanHeading(heading);
}

/** Link target understood by workspace.openLinkText, e.g. "Daystar/SIT 101/Virtual Memory.md#Page faults". */
export function linkTarget(path: string, heading: string): string {
  const h = anchor(path, heading);
  return h ? `${path}#${h}` : path;
}

/** Wikilink text for display or copying, without the .md extension. */
export function wikilink(path: string, heading: string): string {
  const h = anchor(path, heading);
  return `[[${path.replace(/\.md$/i, "")}${h ? "#" + h : ""}]]`;
}

export function noteName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

export function modeLabel(r: Pick<RetrievalResponse, "mode">): string {
  return r.mode === "hybrid" ? "Hybrid (meaning + keywords)" : r.mode === "semantic_only" ? "Meaning only" : "Keywords only";
}

export function badges(h: RetrievalHit): string[] {
  const out: string[] = [];
  if (h.channels.includes("semantic")) out.push(h.semantic_score !== null ? `meaning ${Math.round(h.semantic_score * 100)}%` : "meaning");
  if (h.channels.includes("keyword")) out.push("keywords");
  return out;
}

/** Ensures only the newest request may update the UI. */
export class LatestGate {
  private n = 0;
  next(): number {
    return ++this.n;
  }
  isLatest(id: number): boolean {
    return id === this.n;
  }
}
