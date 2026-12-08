import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError, SeshatApi } from "../src/api/client";
import type { RequestUrlParam } from "obsidian";

const TOKEN = "t".repeat(43);
const VP = "C:\\Users\\me\\My Vault";
function api(reply: (p: RequestUrlParam) => { status: number; json?: unknown } = () => ({ status: 200, json: {} })) {
  const seen: RequestUrlParam[] = [];
  const p = join(mkdtempSync(join(tmpdir(), "seshat-")), "token.txt");
  writeFileSync(p, TOKEN + "\n");
  const a = new SeshatApi(() => ({ backendUrl: "http://127.0.0.1:8765/", tokenFilePath: p }), (async (r: RequestUrlParam) => {
    seen.push(r);
    const x = reply(r);
    return { status: x.status, json: x.json, text: "" };
  }) as never);
  return { a, seen };
}
const url = (p: RequestUrlParam) => new URL(p.url);

describe("phase 5 client", () => {
  it("srsQueue sends the vault, timezone and limits as an encoded query, with the token", async () => {
    const { a, seen } = api();
    await a.srsQueue(VP, { tz: 180, limit: 50, newLimit: 7 });
    const u = url(seen[0]);
    expect(u.pathname).toBe("/srs/queue");
    expect(u.searchParams.get("vault_path")).toBe(VP);
    expect([u.searchParams.get("tz_offset_minutes"), u.searchParams.get("limit"), u.searchParams.get("new_limit")]).toEqual(["180", "50", "7"]);
    expect(seen[0].method).toBe("GET");
    expect(seen[0].headers?.Authorization).toBe(`Bearer ${TOKEN}`);
  });
  it("keeps a zero new-card limit and a zero timezone (falsy but meaningful)", async () => {
    const { a, seen } = api();
    await a.srsQueue(VP, { tz: 0, newLimit: 0 });
    const u = url(seen[0]);
    expect([u.searchParams.get("tz_offset_minutes"), u.searchParams.get("new_limit")]).toEqual(["0", "0"]);
    expect(u.searchParams.has("limit")).toBe(false);
  });
  it("srsReview posts the card and rating", async () => {
    const { a, seen } = api();
    await a.srsReview(VP, "c1", "good");
    expect(seen[0].method).toBe("POST");
    expect(url(seen[0]).pathname).toBe("/srs/review");
    expect(JSON.parse(seen[0].body as string)).toEqual({ vault_path: VP, card_id: "c1", rating: "good" });
  });
  it("summary, leeches and analytics use the right paths", async () => {
    const { a, seen } = api();
    await a.srsSummary(VP, 180);
    await a.srsLeeches(VP);
    await a.analyticsOverview(VP, 180, 14);
    expect(seen.map((s) => url(s).pathname)).toEqual(["/srs/summary", "/srs/leeches", "/analytics/overview"]);
    expect(url(seen[2]).searchParams.get("days")).toBe("14");
  });
  it("topic calls encode ids and put the vault in the body or query as the engine expects", async () => {
    const { a, seen } = api();
    await a.plannerTopics(VP, "todo");
    await a.plannerAddTopic(VP, { title: "Paging", priority: 3 });
    await a.plannerPatchTopic(VP, "a/b", { status: "done", flagged: false });
    await a.plannerDeleteTopic(VP, "t 1");
    expect(url(seen[0]).searchParams.get("status")).toBe("todo");
    expect(JSON.parse(seen[1].body as string)).toEqual({ vault_path: VP, title: "Paging", priority: 3 });
    expect(url(seen[2]).pathname).toBe("/planner/topics/a%2Fb");
    expect(JSON.parse(seen[2].body as string)).toEqual({ vault_path: VP, status: "done", flagged: false });
    expect(seen[3].method).toBe("DELETE");
    expect(url(seen[3]).pathname).toBe("/planner/topics/t%201");
    expect(url(seen[3]).searchParams.get("vault_path")).toBe(VP);
  });
  it("schedule generation and session updates", async () => {
    const { a, seen } = api();
    await a.plannerGenerate(VP, { week_start: "2026-12-07", tz_offset_minutes: 180, minutes_per_day: { mon: 60 }, session_minutes: 45 });
    await a.plannerPatchSession(VP, "s1", { status: "done", actual_minutes: 50 });
    await a.plannerSchedule(VP, 180, "2026-12-07");
    await a.plannerReport(VP, 180);
    expect(url(seen[0]).pathname).toBe("/planner/schedule/generate");
    expect(JSON.parse(seen[0].body as string)).toEqual({ vault_path: VP, week_start: "2026-12-07", tz_offset_minutes: 180, minutes_per_day: { mon: 60 }, session_minutes: 45 });
    expect(JSON.parse(seen[1].body as string)).toEqual({ vault_path: VP, status: "done", actual_minutes: 50 });
    expect(url(seen[2]).searchParams.get("week_start")).toBe("2026-12-07");
    expect(url(seen[3]).searchParams.has("week_start")).toBe(false);
  });
  it("exam and session helpers", async () => {
    const { a, seen } = api();
    await a.plannerExams(VP);
    await a.plannerAddExam(VP, { title: "CAT", exam_date: "2026-12-20" });
    await a.plannerDeleteExam(VP, "e1");
    await a.plannerAddSession(VP, { topic_id: "t", day: "2026-12-08", minutes: 30 });
    await a.plannerDeleteSession(VP, "s1");
    await a.plannerPriorities(VP, 180, 5);
    expect(seen.map((s) => `${s.method} ${url(s).pathname}`)).toEqual(["GET /planner/exams", "POST /planner/exams", "DELETE /planner/exams/e1", "POST /planner/sessions", "DELETE /planner/sessions/s1", "GET /planner/priorities"]);
  });
  it("maps engine errors to ApiError with the engine's code", async () => {
    const { a } = api(() => ({ status: 409, json: { error: { code: "topic_exists", message: "A topic with this title already exists in that course." } } }));
    await expect(a.plannerAddTopic(VP, { title: "x" })).rejects.toMatchObject({ code: "topic_exists", status: 409 });
    await expect(a.plannerAddTopic(VP, { title: "x" })).rejects.toBeInstanceOf(ApiError);
  });
});
