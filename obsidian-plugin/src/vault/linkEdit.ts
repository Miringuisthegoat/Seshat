/**
 * The ONLY code in the plugin that changes an existing note, and it can only ADD links:
 *  - wrap one mention of a note's name in [[...]], or
 *  - add [[...]] bullets under a "Related" heading at the end of a note.
 *
 * Three guards, all checked again here (the preview window is not trusted):
 *  1. additive: the new text must still contain every character of the old text (nothing is deleted or reworded),
 *  2. unchanged: the write goes through vault.process() and is refused if the note is not byte-for-byte what the user previewed,
 *  3. path: vault-relative .md files only, no hidden folders.
 */

export class EditError extends Error {}
export class EditConflict extends EditError {}

export interface EditPlan {
  path: string;
  before: string;
  after: string;
  summary: string;
}
export interface FileLike {
  path: string;
  extension: string;
}
export interface EditVaultLike {
  getAbstractFileByPath(path: string): unknown | null;
  process(file: never, fn: (data: string) => string): Promise<string>;
}

export const MAX_EDIT_BYTES = 1_000_000;
const WORD = "\\p{L}\\p{N}_";

function blank(s: string): string {
  return s.replace(/[^\n]/g, " ");
}

/** True for every line that is a code-fence line or inside a fenced code block. */
export function fenceFlags(lines: string[]): boolean[] {
  let fence: { ch: string; len: number } | null = null;
  return lines.map((ln) => {
    const m = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(ln);
    if (fence === null) {
      if (m) fence = { ch: m[1][0], len: m[1].length };
      return m !== null;
    }
    if (m && m[1][0] === fence.ch && m[1].length >= fence.len && ln.trim().replace(new RegExp("^\\" + fence.ch + "+"), "") === "") fence = null;
    return true;
  });
}

/** Same length as `text`; everything that must never become a link (frontmatter, code, links, urls, tags, comments, headings) becomes spaces. */
export function maskForLinking(text: string): string {
  const fm = /^---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  let t = fm ? blank(fm[0]) + text.slice(fm[0].length) : text;
  const lines = t.split("\n");
  const flags = fenceFlags(lines);
  const out = lines.map((ln, i) => (flags[i] || /^[ \t]{0,3}#{1,6}[ \t]/.test(ln) ? blank(ln) : ln));
  t = out.join("\n");
  for (const rx of [/!?\[\[[^\[\]]*\]\]/g, /!?\[[^\]\n]*\]\([^)\n]*\)/g, /`[^`\n]*`/g, /<!--[\s\S]*?-->/g, /https?:\/\/\S+/g, /(?<![\w#&/])#[\w/-]*[A-Za-z_][\w/-]*/g]) {
    t = t.replace(rx, (s) => blank(s));
  }
  return t;
}

function escapeRx(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface Mention {
  start: number;
  end: number;
  matched: string;
}

/** The first place any of `names` appears as a whole word (any case) outside code, links, tags and headings. */
export function findMention(text: string, names: string[]): Mention | null {
  const ordered = [...new Set(names.map((n) => n.trim()).filter((n) => n.length >= 3))].sort((a, b) => b.length - a.length);
  if (!ordered.length) return null;
  const rx = new RegExp(`(?<![${WORD}])(?:${ordered.map(escapeRx).join("|")})(?![${WORD}])`, "iu");
  const m = rx.exec(maskForLinking(text));
  return m ? { start: m.index, end: m.index + m[0].length, matched: text.slice(m.index, m.index + m[0].length) } : null;
}

/** Link text that is safe inside [[ ]]. */
export function validLinkText(t: string): boolean {
  return t.length > 0 && !/[\[\]|#^\n\r]/.test(t);
}

export function wikilink(linktext: string, shown?: string): string {
  return shown && shown !== linktext ? `[[${linktext}|${shown}]]` : `[[${linktext}]]`;
}

export function planMentionLink(path: string, before: string, names: string[], linktext: string, targetTitle: string): EditPlan | null {
  if (!validLinkText(linktext)) return null;
  const m = findMention(before, names);
  if (!m) return null;
  const after = before.slice(0, m.start) + wikilink(linktext, m.matched) + before.slice(m.end);
  return { path, before, after, summary: `Turn “${m.matched}” into a link to ${targetTitle}.` };
}

function targetsIn(text: string): Set<string> {
  const set = new Set<string>();
  for (const m of maskForLinkingKeepLinks(text).matchAll(/!?\[\[([^\[\]|#^]+?)(?:[#^][^\[\]|]*)?(?:\|[^\[\]]*)?\]\]/g)) set.add(m[1].trim().replace(/\.md$/i, "").toLowerCase());
  return set;
}

/** Blanks code only, so existing wikilinks stay readable (used to see which links already exist). */
function maskForLinkingKeepLinks(text: string): string {
  const lines = text.split("\n");
  const flags = fenceFlags(lines);
  return lines.map((ln, i) => (flags[i] ? blank(ln) : ln)).join("\n");
}

export const RELATED_HEADING = "Related";

/** Adds `- [[x]]` bullets under a "## Related" heading (created at the end of the note if missing). Links already in the note are skipped. */
export function planRelatedLinks(path: string, before: string, links: { linktext: string; title: string }[]): EditPlan | null {
  const have = targetsIn(before);
  const fresh = links.filter((l) => validLinkText(l.linktext) && !have.has(l.linktext.toLowerCase().replace(/\.md$/, "")));
  const uniq = fresh.filter((l, i) => fresh.findIndex((x) => x.linktext.toLowerCase() === l.linktext.toLowerCase()) === i);
  if (!uniq.length) return null;
  const bullets = uniq.map((l) => `- ${wikilink(l.linktext)}`).join("\n");
  const lines = before.split("\n");
  const codeFlags = fenceFlags(lines);
  let h = -1;
  let level = 0;
  lines.forEach((ln, i) => {
    const m = /^[ \t]{0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(ln);
    if (h === -1 && m && !codeFlags[i] && m[2].trim().toLowerCase() === RELATED_HEADING.toLowerCase()) {
      h = i;
      level = m[1].length;
    }
  });
  let after: string;
  if (h === -1) {
    after = before + (before.endsWith("\n") ? "" : "\n") + `\n## ${RELATED_HEADING}\n${bullets}\n`;
  } else {
    let end = lines.length;
    for (let i = h + 1; i < lines.length; i++) {
      const m = /^[ \t]{0,3}(#{1,6})[ \t]+\S/.exec(lines[i]);
      if (m && !codeFlags[i] && m[1].length <= level) {
        end = i;
        break;
      }
    }
    let last = end - 1;
    while (last > h && lines[last].trim() === "") last--;
    lines.splice(last + 1, 0, ...bullets.split("\n"));
    after = lines.join("\n");
  }
  return { path, before, after, summary: `Add ${uniq.length} link${uniq.length === 1 ? "" : "s"} under “${RELATED_HEADING}”: ${uniq.map((l) => l.title).join(", ")}.` };
}

// ------------------------------------------------------------------------------------------------ diff
export interface DiffLine {
  type: "ctx" | "del" | "add";
  text: string;
}

/** The changed lines with two lines of context. Edits here are small, so a common prefix/suffix diff is exact enough. */
export function lineDiff(before: string, after: string, context = 2): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const out: DiffLine[] = [];
  for (let i = Math.max(0, p - context); i < p; i++) out.push({ type: "ctx", text: a[i] });
  for (let i = p; i < a.length - s; i++) out.push({ type: "del", text: a[i] });
  for (let i = p; i < b.length - s; i++) out.push({ type: "add", text: b[i] });
  for (let i = a.length - s; i < Math.min(a.length, a.length - s + context); i++) out.push({ type: "ctx", text: a[i] });
  return out;
}

// ------------------------------------------------------------------------------------------------ guards and writing
/** True when `after` only adds to `before`: the changed middle part of the new text still contains all of the old middle part. */
export function isAdditive(before: string, after: string): boolean {
  if (after.length <= before.length) return false;
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let s = 0;
  while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  return after.slice(p, after.length - s).includes(before.slice(p, before.length - s));
}

export function checkEditPath(path: string): string | null {
  const parts = path.replace(/\\/g, "/").split("/");
  if (!/\.md$/i.test(path)) return "Only Markdown notes can be edited.";
  if (/^[a-zA-Z]:/.test(path) || path.startsWith("/") || parts.some((p) => p === ".." || p === "." || p === "" || p.startsWith("."))) return "That path is not a normal note inside the vault.";
  return null;
}

function isNoteFile(x: unknown): x is FileLike {
  return typeof x === "object" && x !== null && typeof (x as FileLike).path === "string" && (x as FileLike).extension === "md";
}

/** Writes the plan if, and only if, the note is exactly what was previewed. Throws EditError / EditConflict. */
export async function applyEdit(vault: EditVaultLike, plan: EditPlan): Promise<void> {
  const bad = checkEditPath(plan.path);
  if (bad) throw new EditError(bad);
  if (!isAdditive(plan.before, plan.after)) throw new EditError("Refused: the change would remove or alter existing text.");
  if (new TextEncoder().encode(plan.after).length > MAX_EDIT_BYTES) throw new EditError("That note is too large to edit safely.");
  const file = vault.getAbstractFileByPath(plan.path);
  if (!isNoteFile(file)) throw new EditError("That note no longer exists.");
  try {
    await vault.process(file as never, (data) => {
      if (data !== plan.before) throw new EditConflict("The note changed since the preview. Nothing was written; try again.");
      return plan.after;
    });
  } catch (e) {
    if (e instanceof EditError) throw e;
    throw new EditError(`Could not edit the note: ${e instanceof Error ? e.message : String(e)}`);
  }
}
