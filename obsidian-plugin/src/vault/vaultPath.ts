import { App, FileSystemAdapter } from "obsidian";

/** Absolute vault folder on disk, or null when the vault is not on a local filesystem. */
export function getVaultPath(app: App): string | null {
  const adapter = app.vault.adapter;
  return adapter instanceof FileSystemAdapter ? adapter.getBasePath() : null;
}
