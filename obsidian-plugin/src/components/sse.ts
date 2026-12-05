/** Incremental Server-Sent Events parser. Feed it decoded text chunks of any size. */
export interface SseMessage {
  event: string;
  data: string;
}

export class SseParser {
  private buf = "";

  feed(chunk: string): SseMessage[] {
    this.buf += chunk;
    // A "\r" at the very end may be the first half of "\r\n": hold it back until the next chunk.
    const holdCr = this.buf.endsWith("\r");
    const work = (holdCr ? this.buf.slice(0, -1) : this.buf).replace(/\r\n|\r/g, "\n");
    const blocks = work.split("\n\n");
    this.buf = blocks.pop() ?? "";
    if (holdCr) this.buf += "\r";
    return blocks.map(parseBlock).filter((m): m is SseMessage => m !== null);
  }

  /** Call once when the stream ends: a final block may lack its blank-line terminator. */
  flush(): SseMessage[] {
    const rest = this.buf.replace(/\r\n|\r/g, "\n");
    this.buf = "";
    const m = rest.trim() ? parseBlock(rest) : null;
    return m ? [m] : [];
  }
}

function parseBlock(block: string): SseMessage | null {
  let event = "message";
  const data: string[] = [];
  let seen = false;
  for (const line of block.split("\n")) {
    if (!line || line.startsWith(":")) continue;
    const i = line.indexOf(":");
    const field = i === -1 ? line : line.slice(0, i);
    let value = i === -1 ? "" : line.slice(i + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") {
      event = value;
      seen = true;
    } else if (field === "data") {
      data.push(value);
      seen = true;
    }
  }
  return seen ? { event, data: data.join("\n") } : null;
}
