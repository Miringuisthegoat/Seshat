import type { NoteDraft } from "./noteExport";
import type { ConnGaps, ConnOverview, ConnRelated, ConnStrength } from "../types/phase5d";

export const STRENGTH_LABEL: Record<ConnStrength, string> = { strong: "Strong match", moderate: "Likely related", weak: "Possible" };

export function relationHint(r: ConnRelated): string {
  if (r.relation === "linked_from") return "This note already links here, but you do not link back.";
  return "";
}

/** Splits a snippet around the first occurrence of `matched` so the match can be shown in bold. */
export function splitSnippet(snippet: string, matched: string): [string, string, string] {
  const i = matched ? snippet.toLowerCase().indexOf(matched.toLowerCase()) : -1;
  return i < 0 ? [snippet, "", ""] : [snippet.slice(0, i), snippet.slice(i, i + matched.length), snippet.slice(i + matched.length)];
}

export function statsLine(s: ConnOverview["stats"]): string {
  const parts = [`${s.notes} note${s.notes === 1 ? "" : "s"}`, `${s.links} link${s.links === 1 ? "" : "s"}`, `${s.orphans} with no links`];
  if (s.unresolved_links) parts.push(`${s.unresolved_links} broken link${s.unresolved_links === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

export function showingLine(shown: number, total: number): string {
  return total > shown ? `Showing ${shown} of ${total}.` : "";
}

export function gapsTotal(g: ConnGaps): number {
  return g.unresolved_total + g.stubs_total + g.undefined_total + g.planner_total;
}

/** A new, nearly empty note for a term or broken link. The user fills it in; the "Mentioned in" list is a starting point. */
export function buildStubNote(title: string, mentionedIn: { path: string; title: string }[]): NoteDraft {
  const clean = title.trim().replace(/[\\/:*?"<>|#^[\]]+/g, " ").replace(/\s+/g, " ").trim() || "Untitled";
  const parts = [`# ${clean}`, ""];
  if (mentionedIn.length) {
    parts.push("## Mentioned in");
    for (const n of mentionedIn.slice(0, 10)) parts.push(`- [[${n.path.replace(/\.md$/i, "")}|${n.title}]]`);
  }
  return { kind: "stub", title: clean, content: parts.join("\n").trimEnd() + "\n" };
}
