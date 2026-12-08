import type { CardFormat, FlashCard, NotesResult, NotesTerm, QuizAnswerResult, QuizQuestion, StudySourceRef } from "../types";
import { wikilink } from "./search";

/** Notes Seshat writes carry this property. The engine does not index them, so model-written text never
 *  comes back later as if it were one of your lecture notes. */
export const GENERATED_PROPERTY = "seshat_generated";

export const CARD_FORMAT_LABELS: Record<CardFormat, string> = {
  inline: "One line per card (Front::Back)",
  callout: "Collapsible callouts",
};

export interface NoteDraft {
  kind: "flashcards" | "quiz-review" | "revision" | "concepts" | "related" | "stub";
  title: string; // suggested file name (the user can change it in the preview)
  content: string;
}

// ------------------------------------------------------------------- helpers
const yamlString = (s: string) => JSON.stringify(s.replace(/[\r\n]+/g, " ").trim());

export function cleanTag(raw: string): string {
  return raw.replace(/^#+/, "").replace(/[^\p{L}\p{N}_\-/]/gu, "").slice(0, 50);
}

function frontmatter(type: string, date: string, tags: string[], model: string | null): string {
  const lines = ["---", `${GENERATED_PROPERTY}: true`, `seshat_type: ${type}`, `seshat_created: ${date}`];
  if (model) lines.push(`seshat_model: ${yamlString(model)}`);
  const t = [...new Set(tags.map(cleanTag).filter(Boolean))];
  if (t.length) lines.push(`tags: [${t.join(", ")}]`);
  lines.push("---");
  return lines.join("\n");
}

/** One line, safe for the Front::Back format. */
function oneLine(s: string): string {
  return s.replace(/\r?\n+/g, "<br>").replace(/:{2,}/g, ": :").replace(/\s+/g, " ").trim();
}

const quote = (s: string) => s.split(/\r?\n/).map((l) => (l.trim() ? `> ${l}` : ">")).join("\n");

export function uniqueSources(lists: StudySourceRef[][]): StudySourceRef[] {
  const seen = new Set<string>();
  const out: StudySourceRef[] = [];
  for (const s of lists.flat()) {
    const k = wikilink(s.path, s.heading);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(s);
    }
  }
  return out.sort((a, b) => wikilink(a.path, a.heading).localeCompare(wikilink(b.path, b.heading)));
}

const sourceLine = (s: StudySourceRef[]) => (s.length ? s.map((x) => wikilink(x.path, x.heading)).join(", ") : "");

// ----------------------------------------------------------------- flashcards
export interface DeckExport {
  title: string;
  cards: FlashCard[];
  date: string; // YYYY-MM-DD
  model: string | null; // "provider · model"
  format: CardFormat;
  tag: string; // e.g. "flashcards"; empty for none
}

function inlineCard(c: FlashCard): string {
  return `${oneLine(c.front)}::${oneLine(c.back)}`;
}

function calloutCard(c: FlashCard): string {
  const [first, ...rest] = c.front.trim().split(/\r?\n/);
  const out = [`> [!question]- ${first.trim()}`];
  if (rest.some((l) => l.trim())) out.push(quote(rest.join("\n")));
  out.push(quote(`**Answer:** ${c.back.trim()}`));
  if (c.hint.trim()) out.push(quote(`*Hint: ${c.hint.trim().replace(/\r?\n+/g, " ")}*`));
  const src = sourceLine(c.sources);
  if (src) out.push(quote(`From: ${src}`));
  return out.join("\n");
}

export function buildDeckNote(d: DeckExport): NoteDraft {
  const cards = d.cards.filter((c) => c.front.trim() && c.back.trim());
  const render = d.format === "callout" ? calloutCard : inlineCard;
  const joiner = d.format === "callout" ? "\n\n" : "\n";
  const own = cards.filter((c) => c.grounded);
  const general = cards.filter((c) => !c.grounded);
  const parts: string[] = [
    frontmatter("flashcards", d.date, [d.tag, "seshat"], d.model),
    "",
    `# ${d.title.replace(/\r?\n/g, " ").trim() || "Flashcards"}`,
    "",
    "> Written by Seshat's AI from your notes. Check each answer against the linked notes before you rely on it.",
    "",
  ];
  if (own.length) parts.push("## From your notes", "", own.map(render).join(joiner), "");
  if (general.length) parts.push("## General knowledge (not from your notes)", "", general.map(render).join(joiner), "");
  const src = uniqueSources(own.map((c) => c.sources));
  if (src.length) parts.push("## Sources", "", ...src.map((s) => `- ${wikilink(s.path, s.heading)}`), "");
  return { kind: "flashcards", title: d.title, content: parts.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n" };
}

// ---------------------------------------------------------------- quiz review
export interface QuizExport {
  title: string;
  questions: QuizQuestion[];
  outcomes: Map<string, QuizAnswerResult>;
  answers: Map<string, string>; // what the student chose or typed, when known
  date: string;
  model: string | null;
  tag: string;
}

const VERDICT: Record<string, string> = { correct: "Correct", partial: "Partly correct", incorrect: "Not quite" };

export function buildQuizReviewNote(q: QuizExport): NoteDraft {
  let points = 0;
  let answered = 0;
  for (const r of q.outcomes.values()) {
    points += r.score;
    answered++;
  }
  const total = q.questions.length;
  const pct = total ? Math.round((points / total) * 100) : 0;
  const parts: string[] = [
    frontmatter("quiz-review", q.date, [q.tag, "seshat"], q.model),
    "",
    `# ${q.title.replace(/\r?\n/g, " ").trim() || "Quiz review"}`,
    "",
    "> AI-generated practice quiz, not an official examination. Check the answers against the linked notes.",
    "",
    `**Score:** ${pct}% (${answered} of ${total} answered)`,
    "",
  ];
  for (const question of q.questions) {
    const r = q.outcomes.get(question.id);
    parts.push(`## ${question.index + 1}. ${question.prompt.replace(/\s+/g, " ").trim().slice(0, 120)}`, "");
    if (question.prompt.trim().length > 120 || /\n/.test(question.prompt)) parts.push(question.prompt.trim(), "");
    if (question.options.length) parts.push(...question.options.map((o) => `- ${o}`), "");
    if (!r) {
      parts.push("*Not answered.*", "");
      continue;
    }
    const mine = q.answers.get(question.id);
    parts.push(`**Result:** ${r.revealed ? "Answer shown" : VERDICT[r.verdict] ?? r.verdict}${mine ? ` · **Your answer:** ${mine.replace(/\s+/g, " ").trim()}` : ""}`);
    if (r.feedback.trim()) parts.push("", r.feedback.trim());
    parts.push("", `**Correct answer:** ${r.correct_answer.trim()}`);
    if (r.explanation.trim()) parts.push("", r.explanation.trim());
    if (r.key_points.length) parts.push("", ...r.key_points.map((k) => `- ${k}`));
    parts.push("", r.sources.length ? `From: ${sourceLine(r.sources)}` : r.grounded ? "" : "*General knowledge, not from your notes.*", "");
  }
  return { kind: "quiz-review", title: q.title, content: parts.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n" };
}

// ------------------------------------------------------- 4d-2: note intelligence
const GENERAL_NOTE = "*General knowledge, not from your notes.*";
const GENERATED_BY = "> Written by Seshat's AI from your notes. Check it against the linked notes before you rely on it.";

function termLine(t: NotesTerm): string {
  const src = sourceLine(t.sources);
  return `- **${t.term.replace(/\*+/g, "")}**: ${t.definition.replace(/\s*\r?\n\s*/g, " ").trim()}${src ? ` (${src})` : ""}`;
}

export interface NotesExport {
  result: NotesResult;
  date: string;
  noteName?: string; // for related-notes: the note the suggestions are for
}

export function buildNotesNote(x: NotesExport): NoteDraft {
  const r = x.result;
  const model = r.provider && r.model ? `${r.provider} · ${r.model}` : null;
  if (r.kind === "links") {
    const name = x.noteName || r.note_path.replace(/^.*\//, "").replace(/\.md$/i, "");
    const parts = [
      frontmatter("related-notes", x.date, ["seshat"], model),
      "",
      `# Related notes for ${name.replace(/\r?\n/g, " ")}`,
      "",
      "> Suggested by Seshat's AI. Each link points to a note in your vault; the reason is the AI's opinion.",
      "",
      ...r.links.map((l) => `- ${wikilink(l.path, l.heading)}${l.reason ? `: ${l.reason.replace(/\s+/g, " ").trim()}` : ""}`),
    ];
    return { kind: "related", title: `Related notes for ${name}`, content: parts.join("\n").trimEnd() + "\n" };
  }
  if (r.kind === "concepts") {
    const own = r.concepts.filter((c) => c.grounded);
    const general = r.concepts.filter((c) => !c.grounded);
    const parts = [frontmatter("key-concepts", x.date, ["concepts", "seshat"], model), "", `# ${r.title.replace(/\r?\n/g, " ").trim() || "Key concepts"}`, "", GENERATED_BY, ""];
    if (own.length) parts.push("## From your notes", "", ...own.map(termLine), "");
    if (general.length) parts.push("## General knowledge (not from your notes)", "", ...general.map(termLine), "");
    return { kind: "concepts", title: r.title, content: parts.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n" };
  }
  const parts = [frontmatter("revision-notes", x.date, ["revision", "seshat"], model), "", `# ${r.title.replace(/\r?\n/g, " ").trim() || "Revision notes"}`, "", GENERATED_BY, ""];
  if (r.overview.trim()) parts.push("## Overview", "", r.overview.trim(), "");
  for (const sec of r.sections) {
    parts.push(`## ${sec.heading.replace(/\r?\n/g, " ").trim()}`, "", ...sec.points.map((p) => `- ${p.replace(/\s*\r?\n\s*/g, " ").trim()}`), "");
    parts.push(sec.sources.length ? `*From: ${sourceLine(sec.sources)}*` : GENERAL_NOTE, "");
  }
  if (r.key_terms.length) parts.push("## Key terms", "", ...r.key_terms.map(termLine), "");
  const src = uniqueSources([...r.sections.map((s) => s.sources), ...r.key_terms.map((t) => t.sources)]);
  if (src.length) parts.push("## Sources", "", ...src.map((s) => `- ${wikilink(s.path, s.heading)}`), "");
  return { kind: "revision", title: r.title, content: parts.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n" };
}

export function today(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
