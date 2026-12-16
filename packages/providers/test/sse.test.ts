import { describe, expect, it } from "vitest";
import { parseSseText, SseParser } from "../src/index.ts";
import { fixture } from "./helpers.ts";

describe("SseParser", () => {
  it("parses events, multi-line data, ids, retry and comments", () => {
    const events = parseSseText(": keep-alive\n\nevent: update\nid: 7\nretry: 1500\ndata: line one\ndata: line two\n\ndata:no-space\n\n");
    expect(events).toEqual([
      { event: "update", id: "7", retry: 1500, data: "line one\nline two" },
      // The last event id persists across events, per the spec.
      { id: "7", data: "no-space" },
    ]);
  });

  it("handles CRLF and CR line endings, including CRLF split across chunks", () => {
    const parser = new SseParser();
    const out = [...parser.push("data: a\r"), ...parser.push("\n\r"), ...parser.push("\ndata: b\r\r")];
    expect(out).toEqual([{ data: "a" }, { data: "b" }]);
  });

  it("strips a leading BOM and ignores events without data", () => {
    expect(parseSseText("﻿event: ping\n\ndata: x\n\n")).toEqual([{ data: "x" }]);
  });

  it("dispatches a trailing event without a final blank line on flush", () => {
    const parser = new SseParser();
    expect(parser.push("data: tail")).toEqual([]);
    expect(parser.flush()).toEqual([{ data: "tail" }]);
  });

  it("yields identical events regardless of chunking (byte-by-byte vs whole)", () => {
    for (const name of ["anthropic-tool-use.sse", "openai-chat-tools.sse", "gemini-tools.sse", "openai-responses-tools.sse"]) {
      const text = fixture(name);
      const whole = parseSseText(text);
      const parser = new SseParser();
      const split = [...[...text].flatMap((ch) => parser.push(ch)), ...parser.flush()];
      expect(split).toEqual(whole);
      expect(whole.length).toBeGreaterThan(2);
    }
  });

  it("emits an event as soon as its blank line arrives", () => {
    const parser = new SseParser();
    expect(parser.push("data: first\n")).toEqual([]);
    expect(parser.push("\n")).toEqual([{ data: "first" }]);
  });
});
