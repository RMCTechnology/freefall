import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./api/client.ts";

/** Async state for one fetch. */
export interface AsyncState<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reload: () => void;
}

/** Run `fn` on mount and whenever `deps` change; ignores stale results. */
export function useAsync<T>(fn: () => Promise<T>, deps: readonly unknown[]): AsyncState<T> {
  const [state, setState] = useState<{ data: T | undefined; error: unknown; loading: boolean }>({ data: undefined, error: undefined, loading: true });
  const [tick, setTick] = useState(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    fnRef.current().then(
      (data) => live && setState({ data, error: undefined, loading: false }),
      (error: unknown) => live && setState({ data: undefined, error, loading: false }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { ...state, reload };
}

/** Map any thrown value to an i18n error key. */
export function errorKey(error: unknown): `error.${"network" | "unauthorized" | "forbidden" | "not_found" | "validation" | "conflict" | "server" | "invalid_response" | "unknown"}` {
  return error instanceof ApiError ? `error.${error.kind}` : "error.unknown";
}

/** Server-provided detail worth showing (validation and conflict messages are written for admins). */
export function errorDetail(error: unknown): string | undefined {
  return error instanceof ApiError && (error.kind === "validation" || error.kind === "conflict") ? error.message : undefined;
}

/** Trigger a browser download for a blob. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
