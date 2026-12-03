import { readFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";

/** Default token location, matching the engine: %LOCALAPPDATA%\Seshat\token.txt */
export function defaultTokenPath(): string {
  const base = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Seshat") : join(homedir(), ".seshat");
  return join(base, "token.txt");
}

export function readToken(path?: string): string | null {
  try {
    return readFileSync(path || defaultTokenPath(), "utf8").trim() || null;
  } catch {
    return null;
  }
}
