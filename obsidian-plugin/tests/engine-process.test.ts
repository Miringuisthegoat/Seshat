import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { EngineLauncher, defaultProjectPath, portFromUrl, pythonPath, tidyErrorTail } from "../src/vault/engineProcess";
import type { LauncherSettings } from "../src/vault/engineProcess";

class FakeChild extends EventEmitter {
  pid = 1234;
  stderr = new EventEmitter();
  exitCode: number | null = null;
  killed = false;
  kill() {
    this.killed = true;
    this.exitCode = 1;
    this.emit("exit", 1);
    return true;
  }
}

const SETTINGS: LauncherSettings = { backendUrl: "http://127.0.0.1:8765", engineProjectPath: "C:\\proj\\Seshat", stopEngineOnExit: true };

function setup(opts: { upAfter?: number; envExists?: boolean; platform?: NodeJS.Platform; pidText?: string | null; execOut?: Record<string, { ok: boolean; out: string }>; settings?: Partial<LauncherSettings>; startTimeoutMs?: number } = {}) {
  const child = new FakeChild();
  const calls: { cmd: string; args: string[]; opts: any }[] = [];
  const execs: { cmd: string; args: string[] }[] = [];
  const removed: string[] = [];
  const kills: string[][] = [];
  let up = false;
  let flipped = false;
  let probes = 0;
  const state = { up, spawnCount: 0 };
  const deps: any = {
    platform: opts.platform ?? "win32",
    exists: () => opts.envExists ?? true,
    readText: () => (opts.pidText === undefined ? "4242" : opts.pidText),
    removeFile: (p: string) => removed.push(p),
    dataDir: () => "C:\\data\\Seshat",
    sleep: async () => {
      probes++;
    },
    pollMs: 1,
    startTimeoutMs: opts.startTimeoutMs ?? 50,
    stopTimeoutMs: 10,
    spawn: (cmd: string, args: string[], o: any) => {
      if (cmd === "taskkill") {
        kills.push(args);
        return new FakeChild();
      }
      state.spawnCount++;
      calls.push({ cmd, args, opts: o });
      return child;
    },
    execFile: (cmd: string, args: string[], _o: any, cb: (e: Error | null, out: string) => void) => {
      execs.push({ cmd, args });
      const r = opts.execOut?.[cmd] ?? { ok: true, out: "" };
      cb(r.ok ? null : new Error("fail"), r.out);
    },
  };
  const isUp = async () => {
    if (!flipped && opts.upAfter !== undefined && state.spawnCount > 0 && probes >= opts.upAfter) {
      up = true;
      flipped = true;
    }
    return up;
  };
  const launcher = new EngineLauncher(() => ({ ...SETTINGS, ...opts.settings }), isUp, deps);
  return { launcher, child, calls, execs, removed, kills, setUp: (v: boolean) => (up = v), state };
}

describe("helpers", () => {
  it("reads the port from the engine address", () => {
    expect(portFromUrl("http://127.0.0.1:8765")).toBe(8765);
    expect(portFromUrl("http://localhost:9000/")).toBe(9000);
    expect(portFromUrl("http://127.0.0.1")).toBeNull();
  });
  it("builds the venv python path per platform", () => {
    expect(pythonPath("C:\\p", "win32")).toMatch(/engine.\.venv.Scripts.python\.exe$/);
    expect(pythonPath("/p", "linux")).toMatch(/engine.\.venv.bin.python$/);
  });
  it("defaults the project folder under the home directory", () => {
    expect(defaultProjectPath()).toMatch(/Projects.Seshat$/);
  });
  it("hides bearer tokens and trims long error output", () => {
    expect(tidyErrorTail("boom Bearer abc123 end")).toBe("boom Bearer [hidden] end");
    const long = "x".repeat(2000);
    expect(tidyErrorTail(long).length).toBeLessThanOrEqual(601);
  });
});

describe("EngineLauncher.start", () => {
  it("spawns the fixed command with no shell and the configured port", async () => {
    const s = setup({ upAfter: 2 });
    const res = await s.launcher.start();
    expect(res.ok).toBe(true);
    expect(s.launcher.state).toBe("running");
    expect(s.calls).toHaveLength(1);
    const c = s.calls[0];
    expect(c.cmd).toMatch(/python\.exe$/);
    expect(c.args).toEqual(["-m", "app"]);
    expect(c.opts.shell).toBe(false);
    expect(c.opts.windowsHide).toBe(true);
    expect(c.opts.cwd).toMatch(/engine$/);
    expect(c.opts.env.SESHAT_PORT).toBe("8765");
    expect(s.launcher.startedByPlugin).toBe(true);
  });

  it("does not spawn a second engine when one is already answering", async () => {
    const s = setup();
    s.setUp(true);
    const res = await s.launcher.start();
    expect(res.ok).toBe(true);
    expect(s.state.spawnCount).toBe(0);
    expect(s.launcher.state).toBe("running");
    expect(s.launcher.startedByPlugin).toBe(false);
  });

  it("explains a missing environment and spawns nothing", async () => {
    const s = setup({ envExists: false });
    const res = await s.launcher.start();
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/setup_windows\.bat/);
    expect(s.state.spawnCount).toBe(0);
    expect(s.launcher.state).toBe("stopped");
  });

  it("reports the engine's error output when it exits while starting", async () => {
    const s = setup({ startTimeoutMs: 1000 });
    const p = s.launcher.start();
    await Promise.resolve();
    s.child.stderr.emit("data", Buffer.from("ModuleNotFoundError: no module named fastapi"));
    s.child.kill();
    const res = await p;
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/exited while starting/);
    expect(res.message).toMatch(/ModuleNotFoundError/);
    expect(s.launcher.state).toBe("stopped");
  });

  it("gives up after the timeout and kills the child it started", async () => {
    const s = setup({ startTimeoutMs: 5 });
    const res = await s.launcher.start();
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/did not answer/);
    expect(s.child.killed).toBe(true);
    expect(s.launcher.state).toBe("stopped");
  });

  it("refuses to start twice at once", async () => {
    const s = setup({ upAfter: 3 });
    const first = s.launcher.start();
    const second = await s.launcher.start();
    expect(second.ok).toBe(false);
    await first;
    expect(s.state.spawnCount).toBe(1);
  });

  it("falls back to the default project folder when the setting is empty", async () => {
    const s = setup({ upAfter: 1, settings: { engineProjectPath: "  " } });
    await s.launcher.start();
    expect(s.calls[0].opts.cwd).toContain(defaultProjectPath());
  });
});

describe("EngineLauncher.stop", () => {
  it("kills its own child, waits for the engine to go quiet, and removes the pid file", async () => {
    const s = setup({ upAfter: 1 });
    await s.launcher.start();
    // After the child is killed the engine stops answering.
    const origKill = s.child.kill.bind(s.child);
    s.child.kill = () => {
      s.setUp(false);
      return origKill();
    };
    const res = await s.launcher.stop();
    expect(res.ok).toBe(true);
    expect(s.child.killed).toBe(true);
    expect(s.launcher.state).toBe("stopped");
    expect(s.removed.some((p) => p.endsWith("engine.pid"))).toBe(true);
    expect(s.execs).toHaveLength(0); // its own child needs no pid-file lookup
    expect(s.kills).toEqual([["/PID", "1234", "/T", "/F"]]); // whole tree on Windows
  });

  it("falls back to the pid file when killing the launcher leaves the real engine answering", async () => {
    const s = setup({ upAfter: 1, execOut: { tasklist: { ok: true, out: '"python.exe","4242"' }, taskkill: { ok: true, out: "" } } });
    await s.launcher.start();
    // killing the launcher does not stop the engine; only the pid-file taskkill does
    s.launcher["isUp"] = async () => !s.execs.some((e) => e.cmd === "taskkill");
    const res = await s.launcher.stop();
    expect(res.ok).toBe(true);
    expect(s.execs.map((e) => e.cmd)).toEqual(["tasklist", "taskkill"]);
    expect(s.execs[1].args).toEqual(["/PID", "4242", "/T", "/F"]);
  });

  it("uses the plain kill and no taskkill on other platforms", async () => {
    const s = setup({ upAfter: 1, platform: "linux" });
    await s.launcher.start();
    const orig = s.child.kill.bind(s.child);
    s.child.kill = () => (s.setUp(false), orig());
    const res = await s.launcher.stop();
    expect(res.ok).toBe(true);
    expect(s.kills).toHaveLength(0);
  });

  it("reports not running when nothing answers", async () => {
    const s = setup();
    const res = await s.launcher.stop();
    expect(res.ok).toBe(true);
    expect(res.message).toMatch(/not running/);
    expect(s.execs).toHaveLength(0);
  });

  it("stops an engine started elsewhere using the pid file, after checking it is python", async () => {
    const s = setup({ execOut: { tasklist: { ok: true, out: '"python.exe","4242","Console","1","107,736 K"' }, taskkill: { ok: true, out: "" } } });
    s.setUp(true);
    s.launcher["isUp"] = async () => {
      // goes quiet once taskkill has been called
      return !s.execs.some((e) => e.cmd === "taskkill");
    };
    const res = await s.launcher.stop();
    expect(res.ok).toBe(true);
    expect(s.execs.map((e) => e.cmd)).toEqual(["tasklist", "taskkill"]);
    expect(s.execs[1].args).toEqual(["/PID", "4242", "/T", "/F"]);
  });

  it("leaves a non-python process alone", async () => {
    const s = setup({ execOut: { tasklist: { ok: true, out: '"chrome.exe","4242","Console","1","1 K"' } } });
    s.setUp(true);
    const res = await s.launcher.stop();
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/not a Python process/);
    expect(s.execs.map((e) => e.cmd)).toEqual(["tasklist"]);
    expect(s.launcher.state).toBe("running");
  });

  it("rejects a pid file with anything but digits", async () => {
    const s = setup({ pidText: "4242 & calc" });
    s.setUp(true);
    const res = await s.launcher.stop();
    expect(res.ok).toBe(false);
    expect(s.execs).toHaveLength(0);
  });

  it("reports an engine that will not stop", async () => {
    const s = setup({ execOut: { tasklist: { ok: true, out: '"python.exe","4242"' }, taskkill: { ok: true, out: "" } } });
    s.setUp(true); // never goes quiet
    const res = await s.launcher.stop();
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/did not stop/);
    expect(s.launcher.state).toBe("running");
  });
});

describe("EngineLauncher.dispose and refresh", () => {
  it("stops only an engine it started, and only when the setting is on", async () => {
    const a = setup({ upAfter: 1 });
    await a.launcher.start();
    a.launcher.dispose();
    expect(a.child.killed).toBe(true);
    expect(a.kills).toEqual([["/PID", "1234", "/T", "/F"]]);

    const b = setup({ upAfter: 1, settings: { stopEngineOnExit: false } });
    await b.launcher.start();
    b.launcher.dispose();
    expect(b.child.killed).toBe(false);

    const c = setup();
    c.setUp(true);
    await c.launcher.start(); // already running elsewhere
    c.launcher.dispose();
    expect(c.child.killed).toBe(false);
    expect(c.removed).toHaveLength(0);
  });

  it("refresh follows the real engine state and notifies listeners", async () => {
    const s = setup();
    const seen: string[] = [];
    s.launcher.onChange(() => seen.push(s.launcher.state));
    s.setUp(true);
    expect(await s.launcher.refresh()).toBe("running");
    s.setUp(false);
    expect(await s.launcher.refresh()).toBe("stopped");
    expect(seen).toEqual(["running", "stopped"]);
  });

  it("reports whether the python environment exists", () => {
    expect(setup({ envExists: true }).launcher.envFound()).toBe(true);
    expect(setup({ envExists: false }).launcher.envFound()).toBe(false);
  });
});
