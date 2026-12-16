/**
 * Incremental Server-Sent Events parser (WHATWG HTML "event stream" format).
 *
 * Push decoded text chunks of any size; complete events come out as soon as
 * their terminating blank line arrives, so the first token is never held back
 * by buffering.
 */

/** One dispatched SSE event. */
export interface SseEvent {
  /** `event:` field; `undefined` means the default "message" type. */
  event?: string;
  /** All `data:` lines joined with `\n`. */
  data: string;
  /** `id:` field, if present. */
  id?: string;
  /** `retry:` field in milliseconds, if present. */
  retry?: number;
}

/** Stateful, incremental SSE parser. */
export class SseParser {
  #buffer = "";
  #pendingCarriageReturn = false;
  #started = false;
  #eventType: string | undefined;
  #data: string[] = [];
  #hasData = false;
  #id: string | undefined;
  #retry: number | undefined;

  /** Feed a chunk of decoded text; returns the events completed by it. */
  push(chunk: string): SseEvent[] {
    if (!this.#started) {
      this.#started = chunk.length > 0;
      if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1);
    }
    if (this.#pendingCarriageReturn) {
      // A CR at the end of the previous chunk may be the first half of CRLF.
      if (chunk.startsWith("\n")) chunk = chunk.slice(1);
      this.#pendingCarriageReturn = false;
    }
    this.#buffer += chunk;
    const events: SseEvent[] = [];
    let start = 0;
    for (let i = 0; i < this.#buffer.length; i++) {
      const ch = this.#buffer.charCodeAt(i);
      if (ch !== 10 && ch !== 13) continue;
      const line = this.#buffer.slice(start, i);
      if (ch === 13) {
        if (i + 1 < this.#buffer.length) {
          if (this.#buffer.charCodeAt(i + 1) === 10) i++;
        } else {
          this.#pendingCarriageReturn = true;
        }
      }
      start = i + 1;
      const event = this.#processLine(line);
      if (event) events.push(event);
    }
    this.#buffer = this.#buffer.slice(start);
    return events;
  }

  /**
   * Signal end of input. Per the spec an unterminated final event is
   * discarded, but many servers omit the last blank line, so a pending event
   * with data is dispatched.
   */
  flush(): SseEvent[] {
    const events: SseEvent[] = [];
    if (this.#buffer.length > 0) {
      const event = this.#processLine(this.#buffer);
      this.#buffer = "";
      if (event) events.push(event);
    }
    const last = this.#dispatch();
    if (last) events.push(last);
    return events;
  }

  #processLine(line: string): SseEvent | undefined {
    if (line === "") return this.#dispatch();
    if (line.startsWith(":")) return undefined; // comment / keep-alive
    const colon = line.indexOf(":");
    let field: string;
    let value: string;
    if (colon === -1) {
      field = line;
      value = "";
    } else {
      field = line.slice(0, colon);
      value = line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
    }
    switch (field) {
      case "event":
        this.#eventType = value;
        break;
      case "data":
        this.#data.push(value);
        this.#hasData = true;
        break;
      case "id":
        if (!value.includes("\u0000")) this.#id = value;
        break;
      case "retry":
        if (/^\d+$/.test(value)) this.#retry = Number(value);
        break;
      default:
        break;
    }
    return undefined;
  }

  #dispatch(): SseEvent | undefined {
    const hasData = this.#hasData;
    const event: SseEvent = { data: this.#data.join("\n") };
    if (this.#eventType !== undefined && this.#eventType !== "") event.event = this.#eventType;
    if (this.#id !== undefined) event.id = this.#id;
    if (this.#retry !== undefined) event.retry = this.#retry;
    this.#eventType = undefined;
    this.#data = [];
    this.#hasData = false;
    this.#retry = undefined;
    // Events without data are ignored by the spec (the id persists, which we don't need).
    return hasData ? event : undefined;
  }
}

/** Parse a complete SSE document (useful for fixtures and tests). */
export function parseSseText(text: string): SseEvent[] {
  const parser = new SseParser();
  return [...parser.push(text), ...parser.flush()];
}
