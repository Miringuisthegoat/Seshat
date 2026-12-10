import { describe, expect, it } from "vitest";
import { join } from "path";
import { homedir } from "os";
import { engineDataDir, keyStoreName, setupScript, stopScript, venvPath } from "../src/vault/osText";

describe("engineDataDir", () => {
  it("prefers SESHAT_DATA_DIR, as the engine does", () => {
    expect(engineDataDir({ SESHAT_DATA_DIR: "/data/s", LOCALAPPDATA: "C:\\L" })).toBe("/data/s");
  });
  it("uses %LOCALAPPDATA%\\Seshat when only that is set (unchanged Windows behaviour)", () => {
    expect(engineDataDir({ LOCALAPPDATA: "C:\\L" })).toBe(join("C:\\L", "Seshat"));
  });
  it("falls back to ~/.seshat", () => {
    expect(engineDataDir({})).toBe(join(homedir(), ".seshat"));
  });
  it("ignores an empty SESHAT_DATA_DIR", () => {
    expect(engineDataDir({ SESHAT_DATA_DIR: "", LOCALAPPDATA: "C:\\L" })).toBe(join("C:\\L", "Seshat"));
  });
});

describe("OS wording", () => {
  it("keeps the Windows wording on Windows", () => {
    expect(setupScript("win32")).toBe("scripts\\setup_windows.bat");
    expect(stopScript("win32")).toBe("scripts\\stop_engine.bat");
    expect(venvPath("win32")).toBe("engine\\.venv");
    expect(keyStoreName("win32")).toBe("Windows Credential Manager");
  });
  it("names the Linux scripts and keyring elsewhere", () => {
    expect(setupScript("linux")).toBe("scripts/setup_linux.sh");
    expect(stopScript("linux")).toBe("scripts/stop_engine.sh");
    expect(venvPath("linux")).toBe("engine/.venv");
    expect(keyStoreName("linux")).toBe("your system keyring");
  });
});
