/** Auth token handling and the signed-in session context. */
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { AdminApi, ApiError, type MeResponse } from "./api/client.ts";

const STORAGE_KEY = "freefall.admin.session";

/** Persisted sign-in (tab-scoped storage; the token is never written to localStorage). */
export interface StoredSession {
  baseUrl: string;
  token: string;
}

/** Read the stored sign-in, if any. */
export function loadStoredSession(): StoredSession | undefined {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (raw === null) return undefined;
    const v = JSON.parse(raw) as Partial<StoredSession>;
    return typeof v.token === "string" && typeof v.baseUrl === "string" ? { baseUrl: v.baseUrl, token: v.token } : undefined;
  } catch {
    return undefined;
  }
}

function storeSession(s: StoredSession | undefined): void {
  try {
    if (s === undefined) window.sessionStorage.removeItem(STORAGE_KEY);
    else window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable: session lasts until reload */
  }
}

/** A signed-in admin. */
export interface AdminSession {
  api: AdminApi;
  me: MeResponse;
  workspaceId: string;
  /** Internal admins (build flag) also see the gross-margin indicator. */
  internal: boolean;
}

interface SessionValue {
  session: AdminSession | undefined;
  /** Verifies the token against `GET /v1/me`; throws {@link ApiError} or `NotAdminError`. */
  signIn: (baseUrl: string, token: string) => Promise<void>;
  signOut: () => void;
  /** Restoring a stored session on first load. */
  restoring: boolean;
}

/** Thrown when the token belongs to a plain member. */
export class NotAdminError extends Error {
  override readonly name = "NotAdminError";
}

const SessionContext = createContext<SessionValue | undefined>(undefined);

/** Build-time default gateway address. */
export const DEFAULT_GATEWAY_URL: string = import.meta.env.VITE_GATEWAY_URL ?? "";

/** Provides the signed-in session. `fetchImpl` is injectable for tests. */
export function SessionProvider({ children, fetchImpl, internal }: { children: ReactNode; fetchImpl?: typeof fetch; internal?: boolean }) {
  const [session, setSession] = useState<AdminSession | undefined>(undefined);
  const [restoring, setRestoring] = useState<boolean>(() => loadStoredSession() !== undefined);
  const tokenRef = useRef<string | undefined>(undefined);
  const started = useRef(false);
  const isInternal = internal ?? import.meta.env.VITE_INTERNAL_ADMIN === "true";

  const signOut = useCallback(() => {
    tokenRef.current = undefined;
    storeSession(undefined);
    setSession(undefined);
  }, []);

  const connect = useCallback(
    async (baseUrl: string, token: string): Promise<void> => {
      tokenRef.current = token;
      const api = new AdminApi({ baseUrl, getToken: () => tokenRef.current, onUnauthorized: signOut, ...(fetchImpl !== undefined ? { fetch: fetchImpl } : {}) });
      try {
        const me = await api.me();
        if (me.role === "member") throw new NotAdminError("not an admin");
        storeSession({ baseUrl, token });
        setSession({ api, me, workspaceId: me.workspace.id, internal: isInternal });
      } catch (error) {
        tokenRef.current = undefined;
        throw error;
      }
    },
    [fetchImpl, isInternal, signOut],
  );

  if (!started.current) {
    started.current = true;
    const stored = loadStoredSession();
    if (stored !== undefined) {
      void connect(stored.baseUrl, stored.token)
        .catch(() => storeSession(undefined))
        .finally(() => setRestoring(false));
    }
  }

  const value = useMemo<SessionValue>(() => ({ session, signIn: connect, signOut, restoring }), [session, connect, signOut, restoring]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

/** Access the session context. */
export function useSessionContext(): SessionValue {
  const v = useContext(SessionContext);
  if (v === undefined) throw new Error("useSessionContext must be used inside SessionProvider");
  return v;
}

/** The signed-in session; only call below the login gate. */
export function useAdmin(): AdminSession {
  const { session } = useSessionContext();
  if (session === undefined) throw new Error("not signed in");
  return session;
}

/** Whether the error means the user must authenticate again. */
export function isAuthError(error: unknown): boolean {
  return error instanceof ApiError && error.kind === "unauthorized";
}
