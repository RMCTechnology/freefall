import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { App } from "../src/App.tsx";
import { I18nProvider } from "../src/i18n.tsx";
import { SessionProvider } from "../src/session.tsx";

export interface Call {
  method: string;
  path: string;
  search: string;
  body: unknown;
  auth: string | null;
}
export type Handler = (call: Call) => { status?: number; json?: unknown; text?: string; headers?: Record<string, string> } | undefined;

/** A fetch mock routed by `METHOD /path`; unmatched requests fail the test. */
export function mockFetch(routes: Record<string, Handler | unknown>) {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const call: Call = { method, path: url.pathname, search: url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: headers.get("authorization") };
    calls.push(call);
    const route = routes[`${method} ${url.pathname}`];
    if (route === undefined) return new Response(JSON.stringify({ error: { code: "not_found", message: `no mock for ${method} ${url.pathname}` } }), { status: 404 });
    const out = typeof route === "function" ? (route as Handler)(call) : { json: route };
    const status = out?.status ?? (out?.json === undefined && out?.text === undefined ? 204 : 200);
    if (out?.text !== undefined) return new Response(out.text, { status, headers: out.headers });
    return new Response(status === 204 ? null : JSON.stringify(out?.json), { status, headers: { "content-type": "application/json", ...(out?.headers ?? {}) } });
  }) as typeof fetch;
  return { fetch: fn, calls };
}

export const WS = "ws_1";
export const me = (role: "owner" | "admin" | "member" = "owner") => ({
  userId: "u1",
  role,
  email: "boss@example.com",
  workspace: { id: WS, name: "Acme Insurance", plan: "business", region: "eu" },
});

export const usageSummary = (over: Record<string, unknown> = {}) => ({
  workspaceId: WS,
  plan: "business",
  periodStart: Date.UTC(2026, 11, 1),
  periodEnd: Date.UTC(2027, 0, 1),
  activeMinutes: 300,
  includedMinutes: 2400,
  percentUsed: 12.5,
  warningsSent: [],
  exhausted: false,
  ...over,
});

export function renderApp(ui: ReactElement, opts: { fetch: typeof fetch; internal?: boolean; lang?: "en" | "tr" }) {
  return render(
    <I18nProvider initial={opts.lang ?? "en"}>
      <SessionProvider fetchImpl={opts.fetch} internal={opts.internal ?? false}>
        {ui}
      </SessionProvider>
    </I18nProvider>,
  );
}

export const renderConsole = (opts: Parameters<typeof renderApp>[1]) => renderApp(<App />, opts);

/** Seed a stored sign-in so the app opens signed in. */
export function seedSession(): void {
  window.sessionStorage.setItem("freefall.admin.session", JSON.stringify({ baseUrl: "https://gw.example.com", token: "tok" }));
}
