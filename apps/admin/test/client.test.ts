import { describe, expect, it, vi } from "vitest";
import { AdminApi, ApiError } from "../src/api/client.ts";
import { mockFetch, WS, me, usageSummary } from "./helpers.tsx";

const make = (routes: Parameters<typeof mockFetch>[0], extra: { onUnauthorized?: () => void } = {}) => {
  const m = mockFetch(routes);
  const api = new AdminApi({ baseUrl: "https://gw.example.com/", getToken: () => "secret", fetch: m.fetch, ...extra });
  return { api, calls: m.calls };
};

describe("AdminApi", () => {
  it("sends the bearer token and validates /v1/me", async () => {
    const { api, calls } = make({ "GET /v1/me": me() });
    const result = await api.me();
    expect(result.workspace.id).toBe(WS);
    expect(calls[0]?.auth).toBe("Bearer secret");
    expect(calls[0]?.path).toBe("/v1/me");
  });

  it("builds workspace paths and serialises bodies", async () => {
    const { api, calls } = make({ [`POST /v1/workspaces/${WS}/seats`]: () => ({ status: 201, json: { id: "s1", workspaceId: WS, userId: "invite_1", email: "a@b.co", role: "member", status: "invited", createdAt: 1 } }) });
    const seat = await api.inviteSeat(WS, { email: "a@b.co", role: "member" });
    expect(seat.status).toBe("invited");
    expect(calls[0]?.body).toEqual({ email: "a@b.co", role: "member" });
  });

  it("passes audit filters as a query string and skips empty ones", async () => {
    const { api, calls } = make({ [`GET /v1/workspaces/${WS}/audit`]: { records: [] } });
    await api.listAudit(WS, { kind: "seat.changed", limit: 50, userId: "" });
    expect(calls[0]?.search).toBe("?kind=seat.changed&limit=50");
  });

  it("maps HTTP errors to ApiError kinds with the server message", async () => {
    const { api } = make({ [`PUT /v1/workspaces/${WS}/policy`]: () => ({ status: 400, json: { error: { code: "bad_request", message: "Invalid request: nope" } } }) });
    await expect(api.putPolicy(WS, {} as never)).rejects.toMatchObject({ kind: "validation", status: 400, message: "Invalid request: nope", code: "bad_request" });
  });

  it("calls onUnauthorized on 401", async () => {
    const onUnauthorized = vi.fn();
    const { api } = make({ "GET /v1/me": () => ({ status: 401, json: { error: { code: "unauthorized", message: "bad token" } } }) }, { onUnauthorized });
    await expect(api.me()).rejects.toMatchObject({ kind: "unauthorized" });
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });

  it("reports network failures", async () => {
    const api = new AdminApi({ baseUrl: "", getToken: () => undefined, fetch: (() => Promise.reject(new TypeError("down"))) as typeof fetch });
    await expect(api.me()).rejects.toMatchObject({ kind: "network" });
  });

  it("rejects responses that do not match the protocol schema", async () => {
    const { api } = make({ [`GET /v1/workspaces/${WS}/usage`]: { workspace: { nope: true }, seats: [] } });
    const error = await api.usage(WS).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).kind).toBe("invalid_response");
  });

  it("parses usage and returns the export filename from content-disposition", async () => {
    const { api, calls } = make({
      [`GET /v1/workspaces/${WS}/usage`]: { workspace: usageSummary(), seats: [] },
      [`GET /v1/workspaces/${WS}/audit/export`]: () => ({ text: '{"a":1}\n', headers: { "content-disposition": 'attachment; filename="audit-ws_1-2026-12-16.jsonl"' } }),
    });
    expect((await api.usage(WS)).workspace.percentUsed).toBe(12.5);
    const file = await api.exportAudit(WS, { format: "jsonl", from: 5 });
    expect(file.filename).toBe("audit-ws_1-2026-12-16.jsonl");
    expect(await file.blob.text()).toContain('"a":1');
    expect(calls[1]?.search).toBe("?format=jsonl&from=5");
  });

  it("treats 204 deletes as success", async () => {
    const { api } = make({ [`DELETE /v1/workspaces/${WS}/seats/s1`]: () => ({ status: 204 }) });
    await expect(api.removeSeat(WS, "s1")).resolves.toBeUndefined();
  });
});
