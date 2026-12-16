/**
 * Test helpers: fixture loading and a fake `fetch` that streams SSE bodies
 * without any network access.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { FetchLike } from "../src/index.ts";

/** Load a recorded SSE fixture. */
export function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8");
}

/** Options for a streamed fake response. */
export interface StreamOptions {
  /** Bytes per chunk (default 64). Small sizes exercise the SSE parser's buffering. */
  chunkSize?: number;
  /** Delay before each chunk. */
  delayMs?: number;
  /** After sending the text, keep the stream open forever (until cancelled). */
  hang?: boolean;
  status?: number;
  headers?: Record<string, string>;
}

/** Record of the body stream's lifecycle, for cancellation assertions. */
export interface StreamProbe {
  cancelled: boolean;
  chunksSent: number;
}

/** Build a `Response` that streams `text` in chunks. */
export function sseResponse(text: string, options: StreamOptions = {}, probe: StreamProbe = { cancelled: false, chunksSent: 0 }): Response {
  const bytes = new TextEncoder().encode(text);
  const size = options.chunkSize ?? 64;
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
      if (probe.cancelled) return;
      if (offset >= bytes.length) {
        if (options.hang) return new Promise<void>(() => {}); // never resolves
        controller.close();
        return;
      }
      controller.enqueue(bytes.slice(offset, offset + size));
      offset += size;
      probe.chunksSent++;
    },
    cancel() {
      probe.cancelled = true;
    },
  });
  return new Response(body, {
    status: options.status ?? 200,
    headers: { "content-type": "text/event-stream", ...options.headers },
  });
}

/** A recorded request made through the fake fetch. */
export interface RecordedRequest {
  url: string;
  headers: Record<string, string>;
  body: any;
}

/** Fake fetch: records requests and answers with `handler`. Honours `init.signal` like real fetch. */
export function fakeFetch(
  handler: (request: RecordedRequest, callIndex: number) => Response | Promise<Response>,
  options: { ignoreSignal?: boolean } = {},
): FetchLike & { requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const request: RecordedRequest = { url, headers, body: JSON.parse(String(init.body)) };
    requests.push(request);
    const signal = init.signal;
    if (signal?.aborted && !options.ignoreSignal) throw new DOMException("aborted", "AbortError");
    const response = handler(request, requests.length - 1);
    if (options.ignoreSignal || !signal) return response;
    return Promise.race([
      response,
      new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true })),
    ]);
  }) as FetchLike & { requests: RecordedRequest[] };
  fn.requests = requests;
  return fn;
}

/** Fetch that fails like a refused connection. */
export function refusingFetch(): FetchLike & { calls: number } {
  const fn = (async () => {
    fn.calls++;
    const error = new TypeError("fetch failed");
    (error as TypeError & { cause?: unknown }).cause = Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:443"), { code: "ECONNREFUSED" });
    throw error;
  }) as unknown as FetchLike & { calls: number };
  fn.calls = 0;
  return fn;
}

/** Collect all events of an async iterable. */
export async function drain<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const item of iterable) out.push(item);
  return out;
}
