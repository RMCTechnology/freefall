/**
 * Small shared helpers: tool-call assembly, base64, ids, abortable sleep.
 */
import { randomUUID } from "node:crypto";
import type { ChatContentEvent } from "./types.ts";

/** Encode bytes as standard base64 (images for frame fallback; held in memory only). */
export function toBase64(data: Uint8Array): string {
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64");
}

/** Generate a tool-call id for providers that do not supply one. */
export function generateToolCallId(): string {
  return `call_${randomUUID().replaceAll("-", "").slice(0, 24)}`;
}

/** Parse JSON tool arguments. Empty input means "no arguments". */
export function parseToolArguments(raw: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const text = raw.trim();
  if (text === "") return { ok: true, value: {} };
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, error: "tool arguments are not a JSON object" };
    }
    return { ok: true, value: value as Record<string, unknown> };
  } catch (error) {
    return { ok: false, error: `invalid tool arguments JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

interface OpenToolCall {
  index: number;
  id: string;
  name: string;
  args: string;
}

/**
 * Assembles incrementally streamed tool calls into `tool_call.*` events.
 * Provider-side keys (content block index, tool index, item id) are mapped to
 * a dense per-turn `index` starting at 0.
 */
export class ToolCallAssembler {
  readonly #open = new Map<string, OpenToolCall>();
  #next = 0;

  /** Number of tool calls started in this turn. */
  get count(): number {
    return this.#next;
  }

  /** True if a call with this key is currently open. */
  has(key: string | number): boolean {
    return this.#open.has(String(key));
  }

  /** Start a call. Returns its `tool_call.start` event. */
  start(key: string | number, id: string | undefined, name: string): ChatContentEvent {
    const call: OpenToolCall = { index: this.#next++, id: id && id.length > 0 ? id : generateToolCallId(), name, args: "" };
    this.#open.set(String(key), call);
    return { type: "tool_call.start", index: call.index, id: call.id, name: call.name };
  }

  /** Append an argument fragment. Returns a `tool_call.delta` event, or nothing for unknown keys / empty fragments. */
  delta(key: string | number, fragment: string): ChatContentEvent | undefined {
    const call = this.#open.get(String(key));
    if (!call || fragment.length === 0) return undefined;
    call.args += fragment;
    return { type: "tool_call.delta", index: call.index, id: call.id, argumentsDelta: fragment };
  }

  /** Update the name of an open call (some servers send it late). */
  rename(key: string | number, name: string): void {
    const call = this.#open.get(String(key));
    if (call && name) call.name = name;
  }

  /** Close a call and return its `tool_call.end` event. */
  end(key: string | number): ChatContentEvent | undefined {
    const k = String(key);
    const call = this.#open.get(k);
    if (!call) return undefined;
    this.#open.delete(k);
    const parsed = parseToolArguments(call.args);
    if (parsed.ok) {
      return { type: "tool_call.end", index: call.index, call: { id: call.id, name: call.name, arguments: parsed.value }, rawArguments: call.args };
    }
    return {
      type: "tool_call.end",
      index: call.index,
      call: { id: call.id, name: call.name, arguments: {} },
      rawArguments: call.args,
      parseError: parsed.error,
    };
  }

  /** Close every open call in start order. */
  endAll(): ChatContentEvent[] {
    const keys = [...this.#open.entries()].sort((a, b) => a[1].index - b[1].index).map(([k]) => k);
    const events: ChatContentEvent[] = [];
    for (const key of keys) {
      const event = this.end(key);
      if (event) events.push(event);
    }
    return events;
  }

  /** Emit start + one delta + end for a call that arrives complete (e.g. Gemini). */
  complete(id: string | undefined, name: string, args: unknown): ChatContentEvent[] {
    const key = `__complete_${this.#next}`;
    const events: ChatContentEvent[] = [this.start(key, id, name)];
    const json = args === undefined || args === null ? "" : JSON.stringify(args);
    const delta = this.delta(key, json);
    if (delta) events.push(delta);
    const end = this.end(key);
    if (end) events.push(end);
    return events;
  }
}

/**
 * Sleep for `ms`, resolving early (with `false`) if `signal` aborts.
 * Resolves `true` when the full delay elapsed.
 */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Join a base URL and a path without doubling or dropping slashes. */
export function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

/** Monotonic milliseconds. */
export function monotonicNow(): number {
  return performance.now();
}
