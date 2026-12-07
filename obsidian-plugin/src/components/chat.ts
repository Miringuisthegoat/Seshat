import type { AnswerMode, ChatCitation, ChatMeta } from "../types";
import { cleanHeading, noteName, splitList } from "./search";

export const MAX_NOTE_CHARS = 300_000; // engine limit for current_note.content
export const MAX_SELECTION_CHARS = 50_000; // engine limit for selected_text

export function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

export type ScopeKind = "vault" | "folder" | "note" | "course" | "tag";
export interface ScopeFilter {
  folders: string[];
  tags: string[];
  courses: string[];
}

/** Turns the scope selector into engine filters. `problem` explains why a scope cannot be used. */
export function buildScope(kind: ScopeKind, value: string, activePath: string | null): { scope: ScopeFilter; problem: string | null } {
  const empty: ScopeFilter = { folders: [], tags: [], courses: [] };
  switch (kind) {
    case "vault":
      return { scope: empty, problem: null };
    case "note":
      return activePath ? { scope: { ...empty, folders: [activePath] }, problem: null } : { scope: empty, problem: "Open a note first to limit answers to it." };
    case "folder": {
      if (!activePath) return { scope: empty, problem: "Open a note first to limit answers to its folder." };
      const i = activePath.lastIndexOf("/");
      return i === -1 ? { scope: empty, problem: null } : { scope: { ...empty, folders: [activePath.slice(0, i)] }, problem: null }; // vault root = whole vault
    }
    case "course": {
      const items = splitList(value);
      return items.length ? { scope: { ...empty, courses: items }, problem: null } : { scope: empty, problem: "Type a course name (a folder name or the course: value in frontmatter)." };
    }
    case "tag": {
      const items = splitList(value).map((t) => t.replace(/^#/, ""));
      return items.length ? { scope: { ...empty, tags: items }, problem: null } : { scope: empty, problem: "Type a tag, for example SIT101." };
    }
  }
}

/** Link target understood by Obsidian wikilinks (no .md), e.g. "Daystar/SIT 101/Virtual Memory#Page faults". */
function wikiTarget(c: Pick<ChatCitation, "path" | "heading">): string {
  const h = cleanHeading(c.heading);
  return `${c.path.replace(/\.md$/i, "")}${h ? "#" + h : ""}`;
}

/**
 * Replaces [S1] / [S1, S2] markers with small clickable note links. Markers whose id has no
 * verified citation are dropped, so nothing unverified is ever shown as a source.
 */
export function linkMarkers(answer: string, citations: ChatCitation[]): string {
  const byId = new Map(citations.map((c) => [c.sid, c]));
  return answer
    .replace(/( ?)\[(S\d+(?:\s*,\s*S\d+)*)\]/g, (_m, lead: string, group: string) => {
      const links = group
        .split(",")
        .map((s) => byId.get(s.trim()))
        .filter((c): c is ChatCitation => !!c)
        .map((c) => `<sup>[[${wikiTarget(c)}|${c.n}]]</sup>`);
      return links.length ? lead + links.join(" ") : ""; // unverified marker: drop it with its leading space
    });
}

export function answerModeLabel(m: AnswerMode | string | null | undefined): string {
  return m === "extended" ? "Extended knowledge" : "Vault-only";
}

/** One-line description of what is about to leave the computer. */
export function sendSummary(meta: Pick<ChatMeta, "provider" | "model" | "sent">, selected: boolean, note: boolean): string {
  const notes = new Set(meta.sent.map((p) => p.path)).size;
  const parts: string[] = [];
  if (meta.sent.length) parts.push(`${meta.sent.length} passage${meta.sent.length === 1 ? "" : "s"} from ${notes} note${notes === 1 ? "" : "s"}`);
  if (selected) parts.push("your selected text");
  if (note) parts.push("the open note");
  const what = parts.length ? parts.join(" + ") : "your question only";
  const to = meta.provider ? `${meta.provider}${meta.model ? " · " + meta.model : ""}` : "the model";
  return `Sent to ${to}: ${what}`;
}

/** Errors the user can fix in settings get an "Open settings" action. */
const SETTINGS_CODES = new Set(["provider_not_approved", "free_only_blocked", "paid_not_approved", "model_not_selected", "no_api_key", "auth_failed", "model_not_found", "insufficient_balance"]);
export function errorNeedsSettings(code: string): boolean {
  return SETTINGS_CODES.has(code);
}

export interface QuotaState {
  kind: "rate_limit" | "balance";
  title: string;
  hint: string;
  waitSeconds: number | null; // when the provider told us how long to wait
}

const MAX_AUTO_WAIT_SECONDS = 600;

/** Describes rate-limit / quota / balance errors so the UI can show a clear state instead of a raw message. */
export function quotaState(code: string, retryAfter?: number | null): QuotaState | null {
  if (code === "rate_limited") {
    const wait = typeof retryAfter === "number" && retryAfter > 0 && retryAfter <= MAX_AUTO_WAIT_SECONDS ? Math.ceil(retryAfter) : null;
    return {
      kind: "rate_limit",
      title: "Rate limit or quota reached",
      hint: wait
        ? "The provider asked Seshat to wait. You can retry when the timer ends."
        : "Free quotas usually reset daily. Try again later, pick another model, or approve a fallback provider in Seshat settings.",
      waitSeconds: wait,
    };
  }
  if (code === "insufficient_balance") {
    return { kind: "balance", title: "Provider balance too low", hint: "Top up the provider account, or switch to a free provider or model in Seshat settings.", waitSeconds: null };
  }
  return null;
}

export function formatWait(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r ? `${m} min ${r} s` : `${m} min`;
}

export function conversationLabel(title: string, count: number): string {
  return `${title} · ${Math.ceil(count / 2)} exchange${Math.ceil(count / 2) === 1 ? "" : "s"}`;
}

export { noteName };

export type SelectionAction = "example" | "simplify" | "compare";

/** The question sent for a selected-text action. The quoted start also helps retrieval find related notes. */
export function selectionPrompt(action: SelectionAction, selection: string): string {
  const flat = selection.replace(/\s+/g, " ").trim();
  const quoted = flat.length > 160 ? flat.slice(0, 160).trimEnd() + "…" : flat;
  switch (action) {
    case "example":
      return `Give me a concrete, real-world example that illustrates this, and say how the example maps onto the idea: "${quoted}"`;
    case "simplify":
      return `Rewrite this in simpler language, keeping the meaning and the key terms (explain each key term briefly): "${quoted}"`;
    case "compare":
      return `Compare this with a related concept elsewhere in my notes. Say what each one is, how they differ, and how they connect: "${quoted}"`;
  }
}
