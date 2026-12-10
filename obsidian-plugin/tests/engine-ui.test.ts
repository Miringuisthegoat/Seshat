import { describe, expect, it } from "vitest";
import { Notice } from "obsidian";
import { runStart, runStop, statusText, toggleEngine } from "../src/components/engineUi";
import type { EngineHost } from "../src/components/engineUi";
import type { EngineState } from "../src/vault/engineProcess";

function host(state: EngineState, startOk = true, stopOk = true) {
  const log: string[] = [];
  const h: EngineHost = {
    refreshViews: () => log.push("refresh"),
    engine: {
      state,
      refresh: async () => h.engine.state,
      start: async () => (log.push("start"), startOk ? { ok: true, message: "Engine started." } : { ok: false, message: "env missing" }),
      stop: async () => (log.push("stop"), stopOk ? { ok: true, message: "Engine stopped." } : { ok: false, message: "refused" }),
    } as any,
  };
  return { h, log };
}

describe("engine UI helpers", () => {
  it("labels each state for the status bar", () => {
    expect(statusText("running").text).toContain("on");
    expect(statusText("stopped").text).toContain("off");
    expect(statusText("starting").text).toContain("starting");
    expect(statusText("stopping").text).toContain("stopping");
  });

  it("toggle starts an engine that is off and stops one that is on", async () => {
    const off = host("stopped");
    await toggleEngine(off.h);
    expect(off.log).toEqual(["start", "refresh"]);
    const on = host("running");
    await toggleEngine(on.h);
    expect(on.log).toEqual(["stop", "refresh"]);
  });

  it("toggle does nothing while the engine is changing state", async () => {
    const s = host("starting");
    await toggleEngine(s.h);
    expect(s.log).toEqual([]);
  });

  it("shows the failure reason and returns false when start fails", async () => {
    Notice.messages.length = 0;
    const s = host("stopped", false);
    expect(await runStart(s.h)).toBe(false);
    expect(Notice.messages.some((m) => m.includes("env missing"))).toBe(true);
  });

  it("reports a refused stop", async () => {
    Notice.messages.length = 0;
    const s = host("running", true, false);
    expect(await runStop(s.h)).toBe(false);
    expect(Notice.messages.some((m) => m.includes("refused"))).toBe(true);
  });
});
