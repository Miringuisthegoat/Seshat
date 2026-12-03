import { describe, expect, it } from "vitest";
import { indexSummary, isActive } from "../src/components/format";
import type { IndexStatus } from "../src/types";

const base: IndexStatus = {
  vault_id: "v", vault_path: "C:\\v", state: "idle", last_result: null, error: null, errors: [],
  total: 0, done: 0, current: "", plan: null, started_at: null, finished_at: null, counts: { files: 0, chunks: 0, embedded: 0 },
  embedding: { enabled: false, skipped: null, pending: 0 },
};
const s = (o: Partial<IndexStatus>): IndexStatus => ({ ...base, ...o });

describe("indexSummary", () => {
  it("shows progress while indexing", () => {
    expect(indexSummary(s({ state: "indexing", done: 3, total: 12 }))).toEqual({ label: "Indexing 3/12", fraction: 0.25 });
    expect(indexSummary(s({ state: "paused", done: 3, total: 12 })).label).toBe("Paused at 3/12");
    expect(indexSummary(s({ state: "scanning" })).fraction).toBeNull();
  });
  it("describes idle states", () => {
    expect(indexSummary(s({})).label).toBe("Not indexed yet");
    expect(indexSummary(s({ last_result: "completed", counts: { files: 3, chunks: 9, embedded: 0 } })).label).toBe("3 notes · 9 chunks");
    expect(indexSummary(s({ last_result: "completed", counts: { files: 3, chunks: 9, embedded: 0 }, errors: [{ path: "a", error: "x" }] })).label).toContain("1 file had errors");
    expect(indexSummary(s({ last_result: "cancelled", counts: { files: 1, chunks: 2, embedded: 0 } })).label).toContain("Cancelled");
    expect(indexSummary(s({ last_result: "error", error: "disk full" })).label).toBe("Error: disk full");
    expect(indexSummary(s({ last_result: "interrupted" })).label).toContain("interrupted");
  });
  it("reports embedding progress and semantic readiness", () => {
    expect(indexSummary(s({ state: "embedding", done: 2, total: 8 }))).toEqual({ label: "Embedding 2/8", fraction: 0.25 });
    const on = { enabled: true, skipped: null, pending: 0 };
    expect(indexSummary(s({ last_result: "completed", counts: { files: 3, chunks: 9, embedded: 9 }, embedding: on })).label).toBe("3 notes · 9 chunks · semantic ready");
    expect(indexSummary(s({ last_result: "cancelled", state: "idle", counts: { files: 3, chunks: 9, embedded: 4 }, embedding: on })).label).toContain("Cancelled");
    expect(indexSummary(s({ last_result: "completed", counts: { files: 3, chunks: 9, embedded: 4 }, embedding: on })).label).toContain("4/9 embedded");
    expect(indexSummary(s({ last_result: "completed", counts: { files: 3, chunks: 9, embedded: 0 }, embedding: { enabled: true, skipped: "model_not_installed", pending: 9 } })).label).toContain("model not installed");
    expect(isActive(s({ state: "embedding" }))).toBe(true);
  });
  it("isActive", () => {
    expect(isActive(null)).toBe(false);
    expect(isActive(s({ state: "paused" }))).toBe(true);
    expect(isActive(s({ state: "idle" }))).toBe(false);
  });
});
