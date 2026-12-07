import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ApiError, SeshatApi } from "../src/api/client";
import type { RequestUrlParam } from "obsidian";

const TOKEN = "t".repeat(43);
function tokenFile(): string {
  const p = join(mkdtempSync(join(tmpdir(), "seshat-")), "token.txt");
  writeFileSync(p, TOKEN + "\n");
  return p;
}
function api(reply: (p: RequestUrlParam) => { status: number; json?: unknown }) {
  const seen: RequestUrlParam[] = [];
  const a = new SeshatApi(
    () => ({ backendUrl: "http://127.0.0.1:8765/", tokenFilePath: tokenFile() }),
    (async (p: RequestUrlParam) => {
      seen.push(p);
      const r = reply(p);
      return { status: r.status, json: r.json, text: "" };
    }) as never
  );
  return { a, seen };
}
const VP = "C:\\Users\\me\\My Vault";

describe("study client", () => {
  it("quizGenerate posts the vault and the source, with the token", async () => {
    const { a, seen } = api(() => ({ status: 200, json: { session_id: "s1", questions: [] } }));
    await a.quizGenerate(VP, { note: { path: "A.md", content: "x" }, num_questions: 5, types: ["mcq"], difficulty: "mixed" });
    expect(seen[0].url).toBe("http://127.0.0.1:8765/quiz/generate");
    expect(seen[0].headers?.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(seen[0].body as string)).toEqual({ vault_path: VP, note: { path: "A.md", content: "x" }, num_questions: 5, types: ["mcq"], difficulty: "mixed" });
  });
  it("answers keep falsy values (index 0, false) and reveal sends the self mark", async () => {
    const { a, seen } = api(() => ({ status: 200, json: {} }));
    await a.quizAnswer(VP, "s", "q", 0);
    await a.quizAnswer(VP, "s", "q", false);
    await a.quizReveal(VP, "s", "q");
    await a.quizReveal(VP, "s", "q", "correct");
    expect(seen.map((s) => JSON.parse(s.body as string).answer ?? "n/a")).toEqual([0, false, "n/a", "n/a"]);
    expect(JSON.parse(seen[2].body as string).self_mark).toBeNull();
    expect(JSON.parse(seen[3].body as string).self_mark).toBe("correct");
  });
  it("encodes ids and vault paths in query strings and unwraps lists", async () => {
    const { a, seen } = api((p) => (p.url.includes("/quiz/sessions") ? { status: 200, json: { sessions: [{ id: "1" }] } } : p.url.includes("/flashcards/decks?") ? { status: 200, json: { decks: [] } } : { status: 204 }));
    expect(await a.quizSessions(VP)).toEqual([{ id: "1" }]);
    expect(await a.decks(VP)).toEqual([]);
    await a.quizDelete(VP, "a b/c");
    await a.deckDelete(VP, "d1");
    await a.clearStudyData(VP);
    expect(seen[0].url).toContain(`vault_path=${encodeURIComponent(VP)}`);
    expect(seen[2].url).toBe(`http://127.0.0.1:8765/quiz/session/a%20b%2Fc?vault_path=${encodeURIComponent(VP)}`);
    expect(seen[2].method).toBe("DELETE");
    expect(seen[4].url).toBe(`http://127.0.0.1:8765/study/progress?vault_path=${encodeURIComponent(VP)}&confirm=true`);
  });
  it("posts card reviews", async () => {
    const { a, seen } = api(() => ({ status: 200, json: { card_id: "c", rating: "good" } }));
    await a.cardReview(VP, "c", "good");
    expect(seen[0].url).toMatch(/\/flashcards\/review$/);
    expect(JSON.parse(seen[0].body as string)).toEqual({ vault_path: VP, card_id: "c", rating: "good" });
  });
  it("surfaces engine error codes and retry-after", async () => {
    const { a } = api(() => ({ status: 429, json: { error: { code: "rate_limited", message: "slow down", retry_after: 12 } } }));
    const e = await a.quizGenerate(VP, { topic: "x", num_questions: 3, types: ["mcq"], difficulty: "easy" }).catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ code: "rate_limited", status: 429, retryAfter: 12 });
    const { a: b } = api(() => ({ status: 409, json: { error: { code: "already_answered", message: "once" } } }));
    expect(await b.quizAnswer(VP, "s", "q", 1).catch((x) => x.code)).toBe("already_answered");
  });
  it("exam calls: generate, start, draft (PUT), grade, list, get, delete", async () => {
    const { a, seen } = api((p) => (p.url.includes("/exam/list") ? { status: 200, json: { exams: [{ id: "e1" }] } } : p.method === "DELETE" ? { status: 204 } : { status: 200, json: {} }));
    await a.examGenerate(VP, { topic: "x", num_questions: 5, types: ["mcq"], difficulty: "mixed", duration_minutes: 30, total_marks: 20 });
    await a.examStart(VP, "e1");
    await a.examDraft(VP, "e1", { q1: 0, q2: false, q3: "text" });
    await a.examGrade(VP, "e1", { q1: 0 });
    expect(await a.examList(VP)).toEqual([{ id: "e1" }]);
    await a.examGet(VP, "e 1");
    await a.examDelete(VP, "e1");
    expect(seen.map((s) => `${s.method} ${s.url.replace("http://127.0.0.1:8765", "").split("?")[0]}`)).toEqual([
      "POST /exam/generate", "POST /exam/start", "PUT /exam/draft", "POST /exam/grade", "GET /exam/list", "GET /exam/e%201", "DELETE /exam/e1"]);
    expect(JSON.parse(seen[2].body as string)).toEqual({ vault_path: VP, exam_id: "e1", answers: { q1: 0, q2: false, q3: "text" } }); // 0 and false survive
    expect(JSON.parse(seen[0].body as string)).toMatchObject({ duration_minutes: 30, total_marks: 20 });
  });
  it("notes call: kind and source go to /notes/generate, response comes back as given", async () => {
    const { a, seen } = api(() => ({ status: 200, json: { kind: "links", links: [], note_path: "n.md" } }));
    const r = await a.notesGenerate(VP, { kind: "links", note: { path: "n.md", content: "x" }, answer_mode: "vault_only" });
    expect(r.kind).toBe("links");
    expect(seen[0].method).toBe("POST");
    expect(seen[0].url).toContain("/notes/generate");
    expect(JSON.parse(seen[0].body as string)).toEqual({ vault_path: VP, kind: "links", note: { path: "n.md", content: "x" }, answer_mode: "vault_only" });
  });
});
