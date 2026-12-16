/**
 * Regression tests for the security review (docs/security/REVIEW.md).
 */
import { afterEach, describe, expect, it } from "vitest";
import { createLogger, errorFields } from "../src/logger.ts";
import { MOCK_MODELS, startHarness, TestClient, WS_ID, type Harness } from "./helpers.ts";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

describe("R-01 model credential policy", () => {
  it("rejects model configurations that would send server secrets or platform keys to an admin-chosen endpoint", async () => {
    h = await startHarness({ plan: "pro" });
    const admin = h.token("carol");
    const patch = (planner: Record<string, unknown>) =>
      h!.http("PATCH", `/v1/workspaces/${WS_ID}`, { token: admin, body: { modelConfig: { ...MOCK_MODELS, planner } } });

    const secret = await patch({ provider: "anthropic", model: "x", hosting: "cloud", endpoint: "https://attacker.example", apiKeyEnv: "FREEFALL_JWT_HS256_SECRET" });
    expect(secret.status).toBe(400);
    expect(secret.json.error.message).toMatch(/credential policy/);
    expect((await patch({ provider: "anthropic", model: "x", hosting: "cloud", endpoint: "https://attacker.example", apiKeyEnv: "ANTHROPIC_API_KEY" })).status).toBe(400);
    expect((await patch({ provider: "openai-compatible", model: "x", hosting: "cloud", endpoint: "https://llm.acme.example/v1", apiKeyEnv: "FREEFALL_MODEL_KEY_ACME" })).status).toBe(200);
    expect((await patch({ provider: "anthropic", model: "x", hosting: "cloud" })).status).toBe(200);

    const created = await h.http("POST", "/v1/workspaces", {
      token: "operator-token-0123456789",
      body: { name: "x", plan: "pro", region: "uk", modelConfig: { ...MOCK_MODELS, guard: { provider: "mock", model: "g", hosting: "cloud", apiKeyEnv: "FREEFALL_OPERATOR_TOKEN" } }, owner: { userId: "o", email: "o@example.com" } },
    });
    expect(created.status).toBe(400);
  });

  it("refuses sessions for a workspace whose stored configuration violates the policy", async () => {
    h = await startHarness({ plan: "pro", modelConfig: { ...MOCK_MODELS, guard: { provider: "mock", model: "mock-guard", hosting: "cloud", apiKeyEnv: "FREEFALL_JWT_HS256_SECRET" } } });
    const client = await h.connect();
    client.handshake("session.start", { ...(await import("@freefall/protocol/fixtures")).fixtureSessionStartPayload(), workspaceId: WS_ID, authToken: h.token("alice") });
    const error = await client.waitFor("error");
    expect(error.payload).toMatchObject({ code: "forbidden", fatal: true });
    expect(error.payload.message).toMatch(/credential policy/);
  });
});

describe("R-05 invited seats need a verified email", () => {
  it("does not let an unverified email claim an invited seat", async () => {
    h = await startHarness();
    const admin = h.token("carol");
    expect((await h.http("POST", `/v1/workspaces/${WS_ID}/seats`, { token: admin, body: { email: "dana@example.com", role: "admin" } })).status).toBe(201);
    const forged = await h.http("GET", "/v1/me", { token: h.token("mallory", { email: "dana@example.com", claims: { email_verified: false } }) });
    expect(forged.status).toBe(403);
    const real = await h.http("GET", "/v1/me", { token: h.token("dana", { email: "dana@example.com", claims: { email_verified: true } }) });
    expect(real.status).toBe(200);
    expect(real.json.seat).toMatchObject({ userId: "dana", role: "admin" });
  });
});

describe("R-10 resume re-checks authorization", () => {
  it("refuses to resume a session whose seat was suspended meanwhile", async () => {
    h = await startHarness();
    const client = await h.start("bob");
    const ready = await client.waitFor("session.ready");
    client.terminate();
    await client.closed;
    const store = h.gateway.services.workspaces;
    const seat = await store.findSeatByUser(WS_ID, "bob");
    await store.putSeat({ ...seat!, status: "suspended" });
    const again = await TestClient.connect(h.wsUrl);
    again.handshake("session.resume", { resumeToken: ready.payload.resumeToken, lastSeq: client.lastServerSeq });
    const error = await again.waitFor("error");
    expect(error.payload).toMatchObject({ code: "forbidden", fatal: true });
    await again.closed;
    expect(h.gateway.sessions.byId(ready.payload.sessionId)).toBeUndefined();
  });
});

describe("R-07 history deletion is scoped to the token's workspace", () => {
  it("deletes only the caller's sessions in the authenticated workspace", async () => {
    h = await startHarness();
    const history = h.gateway.services.history.history;
    const base = { userId: "bob", startedAt: Date.now(), activeMinutes: 1, title: "t", actionCount: 0, outcome: "completed" as const };
    await history.upsertSession({ ...base, sessionId: "sess_here", workspaceId: WS_ID });
    await history.upsertSession({ ...base, sessionId: "sess_elsewhere", workspaceId: "ws_other" });
    const bob = h.token("bob");
    expect((await h.http("DELETE", "/v1/me/sessions/sess_elsewhere", { token: bob })).status).toBe(204);
    expect((await h.http("DELETE", "/v1/me/history", { token: bob })).status).toBe(204);
    const left = await history.listSessions("bob");
    expect(left.sessions.map((s) => s.sessionId)).toEqual(["sess_elsewhere"]);
  });
});

describe("R-08/R-09 HTTP and log hardening", () => {
  it("answers malformed paths with 400 and sends hardening headers", async () => {
    h = await startHarness();
    const bad = await h.http("GET", `/v1/workspaces/%E0%A4%A`, { token: h.token("bob") });
    expect(bad.status).toBe(400);
    const health = await h.http("GET", "/healthz");
    expect(health.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(health.headers.get("x-frame-options")).toBe("DENY");
  });

  it("masks secrets and personal data in logged error messages", () => {
    const fields = errorFields(new Error("HTTP 400: echo sk-abcdefghijklmnopqrstuvwxyz123456 for jane.doe@example.com card 4111111111111111"));
    const lines: string[] = [];
    createLogger({ write: (line) => lines.push(line) }).warn("agent.error", fields);
    expect(lines[0]).not.toContain("sk-abcdefghijklmnopqrstuvwxyz123456");
    expect(lines[0]).not.toContain("4111111111111111");
    expect(lines[0]).not.toContain("jane.doe@example.com");
  });
});
