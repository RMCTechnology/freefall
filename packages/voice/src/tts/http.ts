/** HTTP helpers for TTS adapters: streaming response bodies and error mapping. */
import { errorCodeForStatus, providerError, VoiceProviderError } from "../errors.ts";
import { isAbortError } from "../util/abort.ts";

/** `fetch`-compatible function (injectable for tests). */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** POST JSON and return the response, throwing {@link VoiceProviderError} on HTTP errors. */
export async function postJson(
  provider: string,
  fetchImpl: FetchLike,
  url: string,
  body: unknown,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> {
  let res: Response;
  try {
    const init: RequestInit = {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    };
    if (signal) init.signal = signal;
    res = await fetchImpl(url, init);
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new VoiceProviderError(providerError(provider, "unavailable", error instanceof Error ? error.message : String(error)));
  }
  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.text()).slice(0, 300);
    } catch {
      /* ignore body read errors */
    }
    throw new VoiceProviderError(providerError(provider, errorCodeForStatus(res.status), `HTTP ${res.status}${detail ? `: ${detail}` : ""}`));
  }
  return res;
}

/**
 * Iterate a response body as byte chunks. Ends quietly when `signal` aborts
 * (the consumer is cancelling), cancelling the underlying stream.
 */
export async function* readBody(res: Response, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const onAbort = () => {
    reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    for (;;) {
      if (signal?.aborted) return;
      let result: Awaited<ReturnType<typeof reader.read>>;
      try {
        result = await reader.read();
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) return;
        throw error;
      }
      if (result.done) return;
      if (signal?.aborted) return;
      if (result.value.byteLength > 0) yield result.value;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    try {
      reader.releaseLock();
    } catch {
      /* a read may still be pending after cancel */
    }
  }
}
