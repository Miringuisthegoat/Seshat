import { EditConflict, EditError, EditPlan, EditVaultLike, DiffLine, applyEdit, checkEditPath, lineDiff, planMentionLink, planRelatedLinks } from "./linkEdit";

export interface LinkEditRequest {
  heading: string;
  path: string;
  summary: string;
  diff: DiffLine[];
}
export interface FlowDeps {
  vault: EditVaultLike & { read(file: never): Promise<string> };
  /** Shows the preview. Resolves true only if the user presses Apply. */
  approve(req: LinkEditRequest): Promise<boolean>;
  /** Shortest unambiguous link text for a vault path, as written from `fromPath`. */
  linktext(targetPath: string, fromPath: string): string;
}
export type LinkJob =
  | { kind: "mention"; notePath: string; targetPath: string; targetTitle: string; names: string[] }
  | { kind: "related"; notePath: string; targets: { path: string; title: string }[] };
export type LinkOutcome = { status: "applied"; path: string; message: string } | { status: "cancelled" } | { status: "nothing"; message: string } | { status: "error"; message: string };

/** Read the note fresh, build the exact edit, show it, and write it only after approval. */
export async function runLinkJob(job: LinkJob, deps: FlowDeps): Promise<LinkOutcome> {
  const bad = checkEditPath(job.notePath);
  if (bad) return { status: "error", message: bad };
  const file = deps.vault.getAbstractFileByPath(job.notePath);
  if (!file || typeof file !== "object" || (file as { extension?: string }).extension !== "md") return { status: "error", message: "That note no longer exists." };
  let before: string;
  try {
    before = await deps.vault.read(file as never);
  } catch (e) {
    return { status: "error", message: `Could not read the note: ${e instanceof Error ? e.message : String(e)}` };
  }
  let plan: EditPlan | null;
  let heading: string;
  if (job.kind === "mention") {
    plan = planMentionLink(job.notePath, before, job.names, deps.linktext(job.targetPath, job.notePath), job.targetTitle);
    heading = "Add a link to this note?";
    if (!plan) return { status: "nothing", message: "The text to link was not found in the note any more (it may be inside code or already linked)." };
  } else {
    plan = planRelatedLinks(job.notePath, before, job.targets.map((t) => ({ linktext: deps.linktext(t.path, job.notePath), title: t.title })));
    heading = "Add related links to this note?";
    if (!plan) return { status: "nothing", message: "Those links are already in the note." };
  }
  const ok = await deps.approve({ heading, path: plan.path, summary: plan.summary, diff: lineDiff(plan.before, plan.after) });
  if (!ok) return { status: "cancelled" };
  try {
    await applyEdit(deps.vault, plan);
  } catch (e) {
    return { status: "error", message: e instanceof EditConflict || e instanceof EditError ? e.message : `Could not edit the note: ${e instanceof Error ? e.message : String(e)}` };
  }
  return { status: "applied", path: plan.path, message: plan.summary };
}
