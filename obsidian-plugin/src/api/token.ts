import { readFileSync } from "fs";
import { join } from "path";
import { engineDataDir } from "../vault/osText";

/** Default token location, matching the engine: %LOCALAPPDATA%\Seshat\token.txt */
export function defaultTokenPath(): string {
  return join(engineDataDir(), "token.txt");
}

export function readToken(path?: string): string | null {
  try {
    return readFileSync(path || defaultTokenPath(), "utf8").trim() || null;
  } catch {
    return null;
  }
}
