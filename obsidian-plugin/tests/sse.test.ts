import { describe, expect, it } from "vitest";
import { SseParser } from "../src/components/sse";

function all(chunks: string[]) {
  const p = new SseParser();
  const out = chunks.flatMap((c) => p.feed(c));
  return [...out, ...p.flush()];
}

describe("SseParser", () => {
  it("parses events split at arbitrary chunk boundaries", () => {
    const whole = 'event: delta\ndata: {"text":"Hel"}\n\nevent: delta\ndata: {"text":"lo"}\n\nevent: done\ndata: {"ok":1}\n\n';
    const expected = all([whole]);
    expect(expected.map((m) => m.event)).toEqual(["delta", "delta", "done"]);
    for (let i = 1; i < whole.length; i++) expect(all([whole.slice(0, i), whole.slice(i)])).toEqual(expected);
    expect(all(whole.split(""))).toEqual(expected);
  });

  it("handles CRLF, even when \\r and \\n arrive in different chunks", () => {
    const text = "event: meta\r\ndata: 1\r\n\r\nevent: done\r\ndata: 2\r\n\r\n";
    const expected = [{ event: "meta", data: "1" }, { event: "done", data: "2" }];
    expect(all([text])).toEqual(expected);
    expect(all(text.split(""))).toEqual(expected);
  });

  it("joins multi-line data, ignores comments, defaults the event name", () => {
    expect(all([": ping\n\n", "data: a\ndata: b\n\n"])).toEqual([{ event: "message", data: "a\nb" }]);
  });

  it("strips only one leading space and keeps unicode", () => {
    expect(all(["event: delta\ndata:  é ✓\n\n"])).toEqual([{ event: "delta", data: " é ✓" }]);
  });

  it("emits a final block that lacks its blank-line terminator, via flush", () => {
    const p = new SseParser();
    expect(p.feed("event: done\ndata: x\n")).toEqual([]);
    expect(p.flush()).toEqual([{ event: "done", data: "x" }]);
    expect(p.flush()).toEqual([]);
  });
});
