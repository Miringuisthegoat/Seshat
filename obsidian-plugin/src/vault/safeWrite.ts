/**
 * The only code in the plugin that writes notes. It can create a new .md file and nothing else:
 * no overwrite, no append, no rename, no delete. The vault object it receives has no way to do those things.
 *
 * Paths are vault-relative and are validated here before anything reaches the Obsidian vault API
 * (no "..", no drive letters, no hidden folders such as .obsidian or .git).
 */

export interface VaultLike {
  getAbstractFileByPath(path: string): unknown | null;
  create(path: string, data: string): Promise<unknown>;
  createFolder(path: string): Promise<unknown>;
  /** Used for a case-insensitive "is this name taken" check (Windows and macOS are case-insensitive). */
  getAllLoadedFiles?(): { path: string }[];
}

export class WriteError extends Error {}

export const MAX_NOTE_BYTES = 1_000_000;
const MAX_PATH_CHARS = 200; // Windows paths break near 260 once the vault location is added
const MAX_SUFFIX = 99;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** A file name that is safe on Windows and does not break Obsidian links. Never returns an empty string. */
export function sanitizeFileName(raw: string): string {
  let s = raw
    .trim()
    .replace(/\.md$/i, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[\\/:*?"<>|#^[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(/^\.+/, "").trim();
  if (s.length > 100) s = s.slice(0, 100);
  s = s.replace(/[. ]+$/, "");
  if (!s) return "Untitled";
  if (RESERVED.test(s)) return `${s} note`;
  return s;
}

export type FolderCheck = { ok: true; folder: string } | { ok: false; error: string };

/** Validates a vault-relative folder. An empty string means the vault root. */
export function checkFolder(raw: string): FolderCheck {
  const t = raw.trim();
  if (/^[a-zA-Z]:/.test(t) || t.startsWith("~")) return { ok: false, error: "Use a folder inside the vault, not a full path." };
  const parts = t.split(/[\\/]+/).filter((p) => p.length > 0);
  for (const p of parts) {
    if (p === "." || p === "..") return { ok: false, error: 'Folder names cannot contain "." or "..".' };
    if (p.startsWith(".")) return { ok: false, error: "Hidden folders (starting with a dot) are not allowed." };
    if (/[\u0000-\u001f<>:"|?*]/.test(p)) return { ok: false, error: 'Folder names cannot contain < > : " | ? * .' };
    if (/[. ]$/.test(p)) return { ok: false, error: "Folder names cannot end with a dot or a space." };
    if (RESERVED.test(p)) return { ok: false, error: `"${p}" is a reserved name on Windows.` };
  }
  return { ok: true, folder: parts.join("/") };
}

function isFolder(x: unknown): boolean {
  return typeof x === "object" && x !== null && "children" in x;
}

function taken(vault: VaultLike, path: string): boolean {
  if (vault.getAbstractFileByPath(path)) return true;
  const all = vault.getAllLoadedFiles?.();
  if (!all) return false;
  const lower = path.toLowerCase();
  return all.some((f) => f.path.toLowerCase() === lower);
}

export type NotePlan =
  | { ok: true; folder: string; name: string; path: string; adjusted: boolean; folderExists: boolean }
  | { ok: false; error: string };

/** Works out where a new note would go. Reads the vault, changes nothing. A taken name gets " 2", " 3", ... */
export function planNote(vault: VaultLike, folderRaw: string, nameRaw: string): NotePlan {
  const f = checkFolder(folderRaw);
  if (!f.ok) return f;
  const base = sanitizeFileName(nameRaw);
  // every folder on the way must either not exist yet or be a folder (not a note with that name)
  let acc = "";
  let folderExists = true;
  for (const part of f.folder ? f.folder.split("/") : []) {
    acc = acc ? `${acc}/${part}` : part;
    const hit = vault.getAbstractFileByPath(acc);
    if (hit && !isFolder(hit)) return { ok: false, error: `"${acc}" is a file, not a folder.` };
    if (!hit) folderExists = false;
  }
  const make = (n: string) => (f.folder ? `${f.folder}/${n}.md` : `${n}.md`);
  for (let i = 1; i <= MAX_SUFFIX; i++) {
    const name = i === 1 ? base : `${base} ${i}`;
    const path = make(name);
    if (path.length > MAX_PATH_CHARS) return { ok: false, error: "That path is too long. Use a shorter folder or title." };
    if (!taken(vault, path)) {
      return { ok: true, folder: f.folder, name, path, adjusted: name !== nameRaw.trim().replace(/\.md$/i, ""), folderExists };
    }
  }
  return { ok: false, error: "Too many notes with that name already exist. Choose a different title." };
}

function alreadyExists(e: unknown): boolean {
  return e instanceof Error && /already exists/i.test(e.message);
}

/** Creates the folders (if missing) and one new note. Throws WriteError; never replaces an existing file. */
export async function createNewNote(vault: VaultLike, folderRaw: string, nameRaw: string, content: string): Promise<{ path: string }> {
  if (!content.trim()) throw new WriteError("There is nothing to save.");
  if (new TextEncoder().encode(content).length > MAX_NOTE_BYTES) throw new WriteError("That note is too large to save.");
  const body = content.endsWith("\n") ? content : content + "\n";
  for (let attempt = 0; attempt < 3; attempt++) {
    const plan = planNote(vault, folderRaw, nameRaw);
    if (!plan.ok) throw new WriteError(plan.error);
    try {
      let acc = "";
      for (const part of plan.folder ? plan.folder.split("/") : []) {
        acc = acc ? `${acc}/${part}` : part;
        if (!vault.getAbstractFileByPath(acc)) {
          try {
            await vault.createFolder(acc);
          } catch (e) {
            if (!alreadyExists(e)) throw e;
          }
        }
      }
      // check again right before writing: the folder step took time and the user may be syncing files
      if (taken(vault, plan.path)) continue;
      await vault.create(plan.path, body);
      return { path: plan.path };
    } catch (e) {
      if (alreadyExists(e)) continue; // someone created it in between; pick the next free name
      throw new WriteError(`Could not save the note: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  throw new WriteError("Could not find a free file name. Try a different title.");
}
