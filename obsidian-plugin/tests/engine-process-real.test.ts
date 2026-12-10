import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EngineLauncher } from "../src/vault/engineProcess";

// Real child process, real HTTP. A stand-in "engine" (tiny /health server) lives where the launcher expects
// engine/.venv/bin/python -m app. POSIX only; on Windows the launcher looks for Scripts\python.exe, so this is skipped.
const hasPython = (() => {
  try {
    execFileSync("python3", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

async function ping(port: number): Promise<boolean> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`);
    return r.ok;
  } catch {
    return false;
  }
}

describe.skipIf(process.platform === "win32" || !hasPython)("EngineLauncher with a real process", () => {
  it("starts, answers /health, stops, and the port goes quiet", async () => {
    const project = mkdtempSync(join(tmpdir(), "seshat-proj-"));
    const app = join(project, "engine", "app");
    const bin = join(project, "engine", ".venv", "bin");
    mkdirSync(app, { recursive: true });
    mkdirSync(bin, { recursive: true });
    const py = execFileSync("python3", ["-c", "import sys;print(sys.executable)"]).toString().trim();
    symlinkSync(py, join(bin, "python"));
    writeFileSync(join(app, "__init__.py"), "");
    writeFileSync(
      join(app, "__main__.py"),
      [
        "import os, http.server",
        "class H(http.server.BaseHTTPRequestHandler):",
        "    def do_GET(self):",
        "        self.send_response(200); self.end_headers(); self.wfile.write(b'{\"status\":\"ok\"}')",
        "    def log_message(self, *a): pass",
        "http.server.HTTPServer(('127.0.0.1', int(os.environ['SESHAT_PORT'])), H).serve_forever()",
      ].join("\n")
    );
    const port = 20000 + Math.floor(Math.random() * 20000);
    const data = mkdtempSync(join(tmpdir(), "seshat-data-"));
    const launcher = new EngineLauncher(
      () => ({ backendUrl: `http://127.0.0.1:${port}`, engineProjectPath: project, stopEngineOnExit: true }),
      () => ping(port),
      { dataDir: () => data, startTimeoutMs: 15000, stopTimeoutMs: 5000 }
    );

    expect(await ping(port)).toBe(false);
    const started = await launcher.start();
    expect(started.message).toBe("Engine started.");
    expect(started.ok).toBe(true);
    expect(await ping(port)).toBe(true);
    expect(launcher.state).toBe("running");
    expect(launcher.startedByPlugin).toBe(true);

    // A second start must not spawn another engine.
    const again = await launcher.start();
    expect(again.message).toMatch(/already running/);

    const stopped = await launcher.stop();
    expect(stopped.ok).toBe(true);
    expect(await ping(port)).toBe(false);
    expect(launcher.state).toBe("stopped");
    expect(existsSync(join(data, "engine.pid"))).toBe(false);
  }, 30000);

  it("reports a clear error when the engine process crashes at startup", async () => {
    const project = mkdtempSync(join(tmpdir(), "seshat-proj-"));
    const app = join(project, "engine", "app");
    const bin = join(project, "engine", ".venv", "bin");
    mkdirSync(app, { recursive: true });
    mkdirSync(bin, { recursive: true });
    symlinkSync(execFileSync("python3", ["-c", "import sys;print(sys.executable)"]).toString().trim(), join(bin, "python"));
    writeFileSync(join(app, "__init__.py"), "");
    writeFileSync(join(app, "__main__.py"), "import not_a_real_module_xyz\n");
    const launcher = new EngineLauncher(
      () => ({ backendUrl: "http://127.0.0.1:29999", engineProjectPath: project, stopEngineOnExit: true }),
      async () => false,
      { startTimeoutMs: 15000 }
    );
    const res = await launcher.start();
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/exited while starting/);
    expect(res.message).toMatch(/not_a_real_module_xyz/);
    expect(launcher.state).toBe("stopped");
  }, 30000);
});
