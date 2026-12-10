import { engineDataDir, setupScript, stopScript } from "./osText";
import { execFile as nodeExecFile, spawn as nodeSpawn } from "child_process";
import type { ChildProcess } from "child_process";
import { existsSync, readFileSync, unlinkSync } from "fs";
import { homedir } from "os";
import { join } from "path";

/**
 * Starts and stops the local Seshat engine from inside Obsidian.
 *
 * Safety rules (deliberate):
 *  - The command is fixed: <project>\engine\.venv\Scripts\python.exe -m app. No shell, no user or model supplied arguments.
 *  - It only stops (a) the process it started itself, or (b) the process named in the engine's own pid file, and only
 *    when the engine answers /health and that pid really is a python process.
 *  - It never deletes anything except the engine's pid file after it has stopped that engine.
 */

export type EngineState = "stopped" | "starting" | "running" | "stopping";

export interface LauncherSettings {
  backendUrl: string;
  engineProjectPath: string; // empty = default guess (~/Projects/Seshat)
  stopEngineOnExit: boolean;
}

export interface LauncherDeps {
  spawn: typeof nodeSpawn;
  execFile: typeof nodeExecFile;
  exists: (p: string) => boolean;
  readText: (p: string) => string | null;
  removeFile: (p: string) => void;
  sleep: (ms: number) => Promise<void>;
  platform: NodeJS.Platform;
  dataDir: () => string;
  startTimeoutMs: number;
  stopTimeoutMs: number;
  pollMs: number;
}

export interface ActionResult {
  ok: boolean;
  message: string;
}

export function defaultProjectPath(): string {
  return join(homedir(), "Projects", "Seshat");
}

export function defaultDataDir(): string {
  return engineDataDir();
}

export function portFromUrl(url: string): number | null {
  const m = /:(\d{2,5})\/?$/.exec(url.trim());
  const n = m ? Number(m[1]) : NaN;
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
}

export function pythonPath(project: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? join(project, "engine", ".venv", "Scripts", "python.exe") : join(project, "engine", ".venv", "bin", "python");
}

/** Last part of the engine's error output, with anything that looks like a bearer token removed. */
export function tidyErrorTail(raw: string, max = 600): string {
  const cleaned = raw.replace(/Bearer\s+\S+/gi, "Bearer [hidden]").trim();
  return cleaned.length > max ? "…" + cleaned.slice(cleaned.length - max) : cleaned;
}

const defaultDeps = (): LauncherDeps => ({
  spawn: nodeSpawn,
  execFile: nodeExecFile,
  exists: existsSync,
  readText: (p) => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return null;
    }
  },
  removeFile: (p) => {
    try {
      unlinkSync(p);
    } catch {
      /* already gone */
    }
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  platform: process.platform,
  dataDir: defaultDataDir,
  startTimeoutMs: 90_000, // first start loads the index libraries and can be slow on this laptop
  stopTimeoutMs: 10_000,
  pollMs: 500,
});

export class EngineLauncher {
  private deps: LauncherDeps;
  private child: ChildProcess | null = null;
  private owned = false;
  private tail = "";
  private listeners = new Set<() => void>();
  state: EngineState = "stopped";
  lastError = "";

  constructor(
    private getSettings: () => LauncherSettings,
    private isUp: () => Promise<boolean>,
    deps: Partial<LauncherDeps> = {}
  ) {
    this.deps = { ...defaultDeps(), ...deps };
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(state: EngineState) {
    this.state = state;
    this.listeners.forEach((fn) => fn());
  }

  /** True when this plugin session started the running engine. */
  get startedByPlugin(): boolean {
    return this.owned && this.child !== null && this.child.exitCode === null;
  }

  projectPath(): string {
    return this.getSettings().engineProjectPath.trim() || defaultProjectPath();
  }

  /** True when the engine's Python environment exists at the configured project folder. */
  envFound(): boolean {
    return this.deps.exists(pythonPath(this.projectPath(), this.deps.platform));
  }

  /** Re-read the real state from the engine (no side effects). */
  async refresh(): Promise<EngineState> {
    if (this.state === "starting" || this.state === "stopping") return this.state;
    const up = await this.isUp();
    const next: EngineState = up ? "running" : "stopped";
    if (next !== this.state) this.set(next);
    return this.state;
  }

  async start(): Promise<ActionResult> {
    if (this.state === "starting") return { ok: false, message: "The engine is already starting." };
    if (this.state === "stopping") return { ok: false, message: "The engine is still stopping." };
    this.set("starting"); // claimed before any await, so two quick clicks cannot both spawn an engine
    if (await this.isUp()) {
      this.set("running");
      return { ok: true, message: "The engine is already running." };
    }
    const project = this.projectPath();
    const python = pythonPath(project, this.deps.platform);
    if (!this.deps.exists(python)) {
      return this.fail(`Engine environment not found: ${python}. Set the Seshat project folder in settings, or run ${setupScript(this.deps.platform)} first.`);
    }
    const cwd = join(project, "engine");
    const env: NodeJS.ProcessEnv = { ...process.env };
    const port = portFromUrl(this.getSettings().backendUrl);
    if (port) env.SESHAT_PORT = String(port);

    this.lastError = "";
    this.tail = "";
    let child: ChildProcess;
    try {
      child = this.deps.spawn(python, ["-m", "app"], { cwd, env, windowsHide: true, shell: false, stdio: ["ignore", "ignore", "pipe"] });
    } catch (e) {
      return this.fail(`Could not start the engine: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.child = child;
    this.owned = true;
    let exited = false;
    child.stderr?.on("data", (d: Buffer | string) => {
      this.tail = (this.tail + String(d)).slice(-4000); // bounded
    });
    child.on("error", (e: Error) => {
      exited = true;
      this.tail += `\n${e.message}`;
    });
    child.on("exit", () => {
      exited = true;
      if (this.child === child) {
        this.child = null;
        this.owned = false;
      }
      if (this.state === "running" || this.state === "starting") this.set("stopped");
    });

    const deadline = this.deps.startTimeoutMs;
    for (let waited = 0; waited <= deadline; waited += this.deps.pollMs) {
      if (exited) return this.fail(`The engine exited while starting.\n${tidyErrorTail(this.tail)}`.trim());
      if (await this.isUp()) {
        this.set("running");
        return { ok: true, message: "Engine started." };
      }
      await this.deps.sleep(this.deps.pollMs);
    }
    this.killChild();
    return this.fail(`The engine did not answer within ${Math.round(deadline / 1000)} seconds.\n${tidyErrorTail(this.tail)}`.trim());
  }

  async stop(): Promise<ActionResult> {
    if (this.state === "stopping") return { ok: false, message: "The engine is already stopping." };
    if (this.state === "starting") return { ok: false, message: "The engine is still starting." };
    this.set("stopping"); // claimed before any await
    if (!(await this.isUp())) {
      this.killChild(); // nothing answering, but make sure our own child is gone
      this.set("stopped");
      return { ok: true, message: "The engine is not running." };
    }
    if (this.child && this.child.exitCode === null) {
      this.killChild();
      if (await this.waitDown()) return this.stopped();
      // The launcher process ended but the real interpreter may still be answering: use the engine's own pid file.
    }
    if (await this.isUp()) {
      const res = await this.stopByPidFile();
      if (!res.ok) {
        this.set("running");
        this.lastError = res.message;
        return res;
      }
    }
    if (await this.waitDown()) return this.stopped();
    this.set("running");
    this.lastError = "The engine did not stop in time.";
    return { ok: false, message: this.lastError };
  }

  private async waitDown(): Promise<boolean> {
    for (let waited = 0; waited <= this.deps.stopTimeoutMs; waited += this.deps.pollMs) {
      if (!(await this.isUp())) return true;
      await this.deps.sleep(this.deps.pollMs);
    }
    return false;
  }

  private stopped(): ActionResult {
    this.removePidFile();
    this.set("stopped");
    return { ok: true, message: "Engine stopped." };
  }

  /** Synchronous and best effort, for plugin unload and Obsidian closing. Stops only what this plugin started. */
  dispose(): void {
    if (this.getSettings().stopEngineOnExit && this.startedByPlugin) {
      this.killChild();
      this.removePidFile();
    }
  }

  // ---- internals ------------------------------------------------------
  private fail(message: string): ActionResult {
    this.lastError = message;
    this.set("stopped");
    return { ok: false, message };
  }

  /**
   * On Windows a venv's python.exe is a small launcher that starts the real interpreter as a child process, so
   * killing only the launcher can leave the engine running. taskkill /T ends the whole tree. It is spawned
   * (fire and forget) rather than awaited so this also works synchronously while Obsidian is closing.
   */
  private killChild() {
    const c = this.child;
    if (!c || c.exitCode !== null) return;
    if (this.deps.platform === "win32" && c.pid) {
      try {
        const k = this.deps.spawn("taskkill", ["/PID", String(c.pid), "/T", "/F"], { windowsHide: true, shell: false, stdio: "ignore" });
        k.on("error", () => undefined);
      } catch {
        /* fall back to the plain kill below */
      }
    }
    try {
      c.kill();
    } catch {
      /* already gone */
    }
  }

  private pidFile(): string {
    return join(this.deps.dataDir(), "engine.pid");
  }

  private removePidFile() {
    this.deps.removeFile(this.pidFile());
  }

  private run(cmd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
    return new Promise((resolve) => {
      try {
        this.deps.execFile(cmd, args, { windowsHide: true, timeout: 8000 }, (err, stdout) => resolve({ ok: !err, out: String(stdout ?? "") }));
      } catch {
        resolve({ ok: false, out: "" });
      }
    });
  }

  /** Stops an engine that was started elsewhere (terminal or an earlier Obsidian session). */
  private async stopByPidFile(): Promise<ActionResult> {
    const raw = (this.deps.readText(this.pidFile()) ?? "").trim();
    if (!/^\d{1,9}$/.test(raw)) return { ok: false, message: "Could not find the engine's process id. Close the engine window, or run " + stopScript(this.deps.platform) + "." };
    const pid = String(Number(raw));
    if (this.deps.platform === "win32") {
      const probe = await this.run("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"]);
      if (!/^"python/i.test(probe.out.trim())) return { ok: false, message: "The saved process id is not a Python process, so Seshat left it alone." };
      const kill = await this.run("taskkill", ["/PID", pid, "/T", "/F"]);
      return kill.ok ? { ok: true, message: "Stopping engine." } : { ok: false, message: "Windows refused to stop the engine process." };
    }
    const probe = await this.run("ps", ["-p", pid, "-o", "comm="]);
    if (!/python/i.test(probe.out)) return { ok: false, message: "The saved process id is not a Python process, so Seshat left it alone." };
    const kill = await this.run("kill", [pid]);
    return kill.ok ? { ok: true, message: "Stopping engine." } : { ok: false, message: "Could not stop the engine process." };
  }
}
