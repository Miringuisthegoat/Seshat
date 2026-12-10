import { homedir } from "os";
import { join } from "path";

/** Where the engine keeps its data: SESHAT_DATA_DIR, else %LOCALAPPDATA%\Seshat on Windows, else ~/.seshat. Mirrors engine/app/core/paths.py. */
export function engineDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.SESHAT_DATA_DIR) return env.SESHAT_DATA_DIR;
  if (env.LOCALAPPDATA) return join(env.LOCALAPPDATA, "Seshat");
  return join(homedir(), ".seshat");
}

const win = (platform: NodeJS.Platform) => platform === "win32";

/** The setup script to name in messages, for this OS. */
export function setupScript(platform: NodeJS.Platform = process.platform): string {
  return win(platform) ? "scripts\\setup_windows.bat" : "scripts/setup_linux.sh";
}

/** The stop script to name in messages, for this OS. */
export function stopScript(platform: NodeJS.Platform = process.platform): string {
  return win(platform) ? "scripts\\stop_engine.bat" : "scripts/stop_engine.sh";
}

/** Path style for the venv folder named in messages. */
export function venvPath(platform: NodeJS.Platform = process.platform): string {
  return win(platform) ? "engine\\.venv" : "engine/.venv";
}

/** Where the engine stores API keys on this OS. */
export function keyStoreName(platform: NodeJS.Platform = process.platform): string {
  return win(platform) ? "Windows Credential Manager" : "your system keyring";
}
