import { NoteDraft } from "../components/noteExport";
import { WriteError, VaultLike, createNewNote } from "./safeWrite";

export interface SaveDeps {
  vault: VaultLike;
  folder: string;
  /** Shows the preview and returns the user's final folder and name, or null if they cancel. */
  approve: (req: { heading: string; folder: string; name: string; content: string; vault: VaultLike }) => Promise<{ folder: string; name: string } | null>;
}

export type SaveResult = { status: "saved"; path: string } | { status: "cancelled" } | { status: "error"; message: string };

const HEADINGS: Record<NoteDraft["kind"], string> = {
  flashcards: "Save flashcards to your vault?",
  "quiz-review": "Save quiz review to your vault?",
  revision: "Save revision notes to your vault?",
  concepts: "Save key concepts to your vault?",
  related: "Save related-note suggestions to your vault?",
  stub: "Create a new note for this term?",
};

/** Preview first, write only after approval. Cancelling writes nothing. */
export async function saveDraft(draft: NoteDraft, deps: SaveDeps): Promise<SaveResult> {
  const choice = await deps.approve({ heading: HEADINGS[draft.kind], folder: deps.folder, name: draft.title, content: draft.content, vault: deps.vault });
  if (!choice) return { status: "cancelled" };
  try {
    const { path } = await createNewNote(deps.vault, choice.folder, choice.name, draft.content);
    return { status: "saved", path };
  } catch (e) {
    return { status: "error", message: e instanceof WriteError ? e.message : `Could not save the note: ${e instanceof Error ? e.message : String(e)}` };
  }
}
