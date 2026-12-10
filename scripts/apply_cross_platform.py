#!/usr/bin/env python3
"""Cross-platform polish. Windows behaviour is unchanged. Run from the repo root.
 - plugin honours SESHAT_DATA_DIR like the engine (token + pid file location)
 - OS-aware wording in messages (Windows text stays identical on Windows)
 - README: Linux data-dir note, features list
Anchored, idempotent, CRLF-safe, all-or-nothing."""
import pathlib, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
P = ROOT / "obsidian-plugin" / "src"
files = {
    "token": P / "api" / "token.ts",
    "proc": P / "vault" / "engineProcess.ts",
    "ui": P / "components" / "engineUi.ts",
    "settings": P / "views" / "SettingsView.ts",
    "readme": ROOT / "README.md",
}
if not (P / "vault" / "osText.ts").exists():
    print("ERROR: obsidian-plugin/src/vault/osText.ts missing (unzip first); nothing changed"); sys.exit(1)

data, crlf = {}, {}
for k, p in files.items():
    raw = p.read_bytes().decode("utf-8")
    crlf[k] = "\r\n" in raw
    data[k] = raw.replace("\r\n", "\n")

if "osText" in data["token"] and "osText" in data["proc"] and "osText" in data["settings"]:
    print("cross-platform: already applied"); sys.exit(0)

def rep(k, old, new):
    if old not in data[k]:
        print(f"ERROR: anchor not found in {files[k].name}: {old[:70]!r}; nothing changed"); sys.exit(1)
    data[k] = data[k].replace(old, new, 1)

# token.ts
rep("token", 'import { homedir } from "os";\nimport { join } from "path";\n', 'import { join } from "path";\nimport { engineDataDir } from "../vault/osText";\n')
rep("token", '  const base = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Seshat") : join(homedir(), ".seshat");\n  return join(base, "token.txt");',
    '  return join(engineDataDir(), "token.txt");')

# engineProcess.ts
rep("proc", '  return process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Seshat") : join(homedir(), ".seshat");', '  return engineDataDir();')
rep("proc", 'or run scripts\\\\setup_windows.bat first.`', 'or run ${setupScript(this.deps.platform)} first.`')
rep("proc", 'Close the engine window, or run scripts\\\\stop_engine.bat."', 'Close the engine window, or run " + stopScript(this.deps.platform) + "."')
first_import = data["proc"].index("import ")
data["proc"] = data["proc"][:first_import] + 'import { engineDataDir, setupScript, stopScript } from "./osText";\n' + data["proc"][first_import:]

# engineUi.ts
rep("ui", 'Point this at the folder that contains engine\\\\.venv (after running scripts\\\\setup_windows.bat)."',
    'Point this at the folder that contains " + venvPath() + " (after running " + setupScript() + ")."')
rep("ui", 'import { defaultProjectPath } from "../vault/engineProcess";', 'import { defaultProjectPath } from "../vault/engineProcess";\nimport { setupScript, venvPath } from "../vault/osText";')

# SettingsView.ts
rep("settings", 'text: "Keys are stored in Windows Credential Manager by the engine. They are never saved in Obsidian or in your vault."',
    'text: `Keys are stored in ${keyStoreName()} by the engine. They are never saved in Obsidian or in your vault.`')
rep("settings", 'p.key_source === "keyring" ? "Key stored in Windows Credential Manager."', 'p.key_source === "keyring" ? `Key stored in ${keyStoreName()}.`')
rep("settings", '"FastEmbed is not installed in the engine. Run scripts\\\\setup_windows.bat and restart the engine."',
    '`FastEmbed is not installed in the engine. Run ${setupScript()} and restart the engine.`')
rep("settings", '"API keys live in Windows Credential Manager and are never written to your notes or Obsidian settings.",',
    '`API keys live in ${keyStoreName()} and are never written to your notes or Obsidian settings.`,')
rep("settings", 'import { renderEngineSection } from "../components/engineUi";', 'import { renderEngineSection } from "../components/engineUi";\nimport { keyStoreName, setupScript } from "../vault/osText";')

# README
rep("readme", "- App data is stored in `~/.seshat` (override with `SESHAT_DATA_DIR`). On Windows it is `%LOCALAPPDATA%\\Seshat`.",
    "- App data is stored in `~/.seshat`. On Windows it is `%LOCALAPPDATA%\\Seshat`. `SESHAT_DATA_DIR` overrides both, but\n"
    "  the plugin only sees it if Obsidian itself is started from a shell that has it set (apps launched from the desktop\n"
    "  menu usually do not inherit it). Leave it unset unless you need it.")
rep("readme", "- **Safe by design**:",
    "- **Engine on/off in Obsidian**: start and stop the engine from settings, the status bar or the Command Palette\n"
    "  (optional auto-start, off by default), instead of using a terminal.\n"
    "- **Choose your notes**: Quiz, Flashcards, Exams and Notes can study from specific notes you pick, as well as the open\n"
    "  note, a topic, folder, course or tag.\n"
    "- **Safe by design**:")

for k, p in files.items():
    t = data[k]
    p.write_bytes((t.replace("\n", "\r\n") if crlf[k] else t).encode("utf-8"))
print("cross-platform: applied")
