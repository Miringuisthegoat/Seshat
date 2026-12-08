// Phase 5d: cross-note connections (mirrors engine/app/api/connections.py). All of it is computed locally by the engine.
export interface ConnScope {
  folders?: string[];
  tags?: string[];
  courses?: string[];
}
export interface ConnNoteRef { path: string; title: string; link: string }
export interface ConnOverview {
  stats: { notes: number; links: number; unresolved_links: number; orphans: number; linked_notes: number; avg_links_per_note: number };
  hubs: (ConnNoteRef & { linked_from: number; links_to: number })[];
  orphans: (ConnNoteRef & { words: number })[];
  orphans_truncated: number;
  folders: { folder: string; notes: number; words: number; stubs: number; orphans: number }[];
}
export type ConnRelation = "none" | "links_to" | "linked_from" | "mutual";
export type ConnStrength = "strong" | "moderate" | "weak";
export interface ConnRelated extends ConnNoteRef {
  relation: ConnRelation;
  signals: string[];
  strength: ConnStrength;
  reasons: string[];
  score: number;
}
export interface ConnRelatedResult {
  note_path: string;
  title: string;
  suggestions: ConnRelated[];
  linked: ConnRelated[];
  semantic_used: boolean;
  notes: string[];
  stats: { candidates: number; links_out: number; links_in: number };
}
export interface ConnMention extends ConnNoteRef {
  matched: string;
  count: number;
  heading: string;
  snippet: string;
  /** outgoing only: the note's own name (a second spelling to look for) */
  name?: string;
}
export interface ConnMentionsResult {
  note_path: string;
  title: string;
  outgoing?: ConnMention[];
  incoming?: ConnMention[];
  names?: string[];
}
export interface ConnGaps {
  unresolved_links: { target: string; count: number; from: { path: string; title: string }[] }[];
  unresolved_total: number;
  stubs: { path: string; title: string; words: number; linked_from: number }[];
  stubs_total: number;
  undefined_terms: { term: string; source: "bold" | "heading"; defined_in: string; defined_in_title: string; notes: number; mentioned_in: { path: string; title: string }[] }[];
  undefined_total: number;
  planner_topics: { id: string; title: string; course: string; note_path: string; reason: string; possible: { path: string; title: string }[] }[];
  planner_total: number;
  method: string;
}
