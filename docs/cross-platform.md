# Cross-platform polish

- The plugin now finds the engine's data folder the same way the engine does: `SESHAT_DATA_DIR`, else
  `%LOCALAPPDATA%\Seshat` (Windows), else `~/.seshat`. Windows behaviour is unchanged when the variable is unset.
- Messages name the right setup/stop script and key store for the OS (Windows text is identical on Windows).
- New: `src/vault/osText.ts` and `tests/os-text.test.ts`. Patch: `scripts/apply_cross_platform.py`.
