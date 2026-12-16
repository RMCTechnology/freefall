import { AuditListResponse, ProviderListResponse, SessionListResponse, UsageResponse } from "@freefall/protocol";
import { fixtureAxSnapshot } from "@freefall/protocol/fixtures";
import { verifyJsonlExport } from "@freefall/history";
import { afterEach, describe, expect, it } from "vitest";
import { call, sleep, startHarness, turn, type Harness } from "./helpers.ts";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

describe("health, readiness and metrics", () => {
  it("serves health, readiness and Prometheus metrics without auth", async () => {
    h = await startHarness();
    expect((await h.http("GET", "/healthz")).json).toMatchObject({ status: "ok", region: "uk" });
    expect((await h.http("GET", "/readyz")).json).toMatchObject({ status: "ok", checks: { workspaces: "ok", usage: "ok", sessions: "ok" } });
    const client = await h.start();
    client.close();
    const metrics = await h.http("GET", "/metrics");
    expect(metrics.headers.get("content-type")).toContain("text/plain");
    expect(metrics.text).toContain("freefall_gateway_sessions_started_total 1");
    expect(metrics.text).toContain("freefall_gateway_connections_open");
    expect((await h.http("GET", "/nope")).status).toBe(404);
    expect((await h.http("POST", "/healthz")).status).toBe(405);
  });

  it("protects metrics with a token when configured", async () => {
    h = await startHarness({ config: { metricsToken: "metrics-token-123" } });
    expect((await h.http("GET", "/metrics")).status).toBe(401);
    expect((await h.http("GET", "/metrics", { token: "metrics-token-123" })).status).toBe(200);
  });
});

describe("authorization", () => {
  it("separates members from admins and enforces tenant isolation", async () => {
    h = await startHarness();
    const member = h.token("bob");
    const admin = h.token("carol");
    expect((await h.http("GET", "/v1/workspaces/ws_test")).status).toBe(401);
    expect((await h.http("GET", "/v1/workspaces/ws_test", { token: "garbage" })).status).toBe(401);
    expect((await h.http("GET", "/v1/workspaces/ws_test", { token: member })).status).toBe(200);
    expect((await h.http("GET", "/v1/workspaces/ws_test/seats", { token: member })).status).toBe(403);
    expect((await h.http("PUT", "/v1/workspaces/ws_test/policy", { token: member, body: {} })).status).toBe(403);
    expect((await h.http("GET", "/v1/workspaces/ws_test/audit", { token: member })).status).toBe(403);
    // A token for another workspace never reaches this one, even with an admin role claim.
    expect((await h.http("GET", "/v1/workspaces/ws_test", { token: h.token("carol", { wid: "ws_other", role: "owner" }) })).status).toBe(403);
    // The role comes from the seat, not the token.
    expect((await h.http("GET", "/v1/workspaces/ws_test/seats", { token: h.token("bob", { role: "owner" }) })).status).toBe(403);
    // Expired tokens and users without a seat are rejected.
    expect((await h.http("GET", "/v1/me", { token: h.token("bob", { exp: Math.floor(Date.now() / 1000) - 3600 }) })).status).toBe(401);
    expect((await h.http("GET", "/v1/me", { token: h.token("mallory") })).status).toBe(403);
    const seats = await h.http("GET", "/v1/workspaces/ws_test/seats", { token: admin });
    expect(seats.status).toBe(200);
    expect(seats.json.seats.map((s: { userId: string }) => s.userId).sort()).toEqual(["alice", "bob", "carol"]);
  });

  it("invites seats, binds them on first sign-in and protects the last owner", async () => {
    h = await startHarness();
    const admin = h.token("carol");
    const owner = h.token("alice");
    const invited = await h.http("POST", "/v1/workspaces/ws_test/seats", { token: admin, body: { email: "dave@example.com" } });
    expect(invited.status).toBe(201);
    expect(invited.json).toMatchObject({ status: "invited", role: "member" });
    expect((await h.http("POST", "/v1/workspaces/ws_test/seats", { token: admin, body: { email: "dave@example.com" } })).status).toBe(409);
    expect((await h.http("POST", "/v1/workspaces/ws_test/seats", { token: admin, body: { email: "eve@example.com", role: "owner" } })).status).toBe(403);
    expect((await h.http("POST", "/v1/workspaces/ws_test/seats", { token: admin, body: { email: "not-an-email" } })).status).toBe(400);

    const me = await h.http("GET", "/v1/me", { token: h.token("dave-1", { email: "dave@example.com" }) });
    expect(me.status).toBe(200);
    expect(me.json.seat).toMatchObject({ userId: "dave-1", status: "active", role: "member" });

    expect((await h.http("PATCH", "/v1/workspaces/ws_test/seats/seat_alice", { token: admin, body: { role: "member" } })).status).toBe(403);
    expect((await h.http("PATCH", "/v1/workspaces/ws_test/seats/seat_alice", { token: owner, body: { role: "admin" } })).status).toBe(409);
    expect((await h.http("DELETE", "/v1/workspaces/ws_test/seats/seat_alice", { token: owner })).status).toBe(409);
    expect((await h.http("PATCH", "/v1/workspaces/ws_test/seats/seat_missing", { token: admin, body: { role: "member" } })).status).toBe(404);
  });

  it("suspending a seat ends the user's live session and blocks new ones", async () => {
    h = await startHarness();
    const client = await h.start("bob");
    const res = await h.http("PATCH", "/v1/workspaces/ws_test/seats/seat_bob", { token: h.token("carol"), body: { status: "suspended" } });
    expect(res.status).toBe(200);
    expect((await client.waitFor("session.ended")).payload.reason).toBe("policy");
    expect((await h.http("GET", "/v1/me", { token: h.token("bob") })).status).toBe(403);
  });

  it("provisions workspaces only with the operator token", async () => {
    h = await startHarness();
    const body = { id: "ws_new", name: "New Co", plan: "pro", modelConfig: { planner: { provider: "mock", model: "p" }, guard: { provider: "mock", model: "g" }, voice: { provider: "mock", model: "v" } }, owner: { userId: "olivia", email: "olivia@new.example" } };
    expect((await h.http("POST", "/v1/workspaces", { body })).status).toBe(401);
    expect((await h.http("POST", "/v1/workspaces", { token: h.token("alice"), body })).status).toBe(403);
    const created = await h.http("POST", "/v1/workspaces", { token: "operator-token-0123456789", body });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ id: "ws_new", region: "uk", plan: "pro" });
    const seats = await h.http("GET", "/v1/workspaces/ws_new/seats", { token: h.token("olivia", { wid: "ws_new" }) });
    expect(seats.json.seats).toEqual([expect.objectContaining({ role: "owner", userId: "olivia" })]);
  });
});

describe("policy, usage, audit and providers", () => {
  it("updates policy (applied to live sessions), audits it and exports the audit trail", async () => {
    h = await startHarness();
    const admin = h.token("carol");
    const client = await h.start("bob");
    const put = await h.http("PUT", "/v1/workspaces/ws_test/policy", {
      token: admin,
      body: { appBlocklist: ["com.apple.keychainaccess"], confirmation: { defaultMode: "explicit", defaultSeconds: 5, overrides: [] }, retention: { historyDays: 7, auditDays: 400 } },
    });
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ workspaceId: "ws_test", updatedBy: "carol", confirmation: { defaultMode: "explicit" } });
    expect((await h.http("GET", "/v1/workspaces/ws_test/policy", { token: h.token("bob") })).json.appBlocklist).toEqual(["com.apple.keychainaccess"]);
    const live = h.gateway.sessions.byId(client.sessionId!)!;
    // Merged with the client's local blocklist; the stricter union applies.
    expect(live.policy.appBlocklist).toEqual(expect.arrayContaining(["com.apple.keychainaccess", "com.1password.1password"]));
    expect(live.policy.confirmation.defaultMode).toBe("explicit");
    expect((await h.http("PUT", "/v1/workspaces/ws_test/policy", { token: admin, body: { appBlocklist: ["not a bundle id!"] } })).status).toBe(400);

    const audit = await h.http("GET", "/v1/workspaces/ws_test/audit?kind=policy.changed", { token: admin });
    const page = AuditListResponse.parse(audit.json);
    expect(page.records).toHaveLength(1);
    expect(page.records[0]).toMatchObject({ actor: "admin", userId: "carol" });
    expect((await h.http("GET", "/v1/workspaces/ws_test/audit?limit=0", { token: admin })).status).toBe(400);

    const jsonl = await h.http("GET", "/v1/workspaces/ws_test/audit/export?format=jsonl", { token: admin });
    expect(jsonl.status).toBe(200);
    expect(jsonl.headers.get("content-type")).toContain("application/x-ndjson");
    expect(jsonl.headers.get("content-disposition")).toContain("attachment");
    const lines = jsonl.text.trim().split("\n").map((l) => JSON.parse(l) as { kind: string });
    expect(lines.map((l) => l.kind)).toEqual(expect.arrayContaining(["policy.changed", "audit.exported", "session.started"]));
    expect(verifyJsonlExport(jsonl.text).ok).toBe(true);
    const csv = await h.http("GET", "/v1/workspaces/ws_test/audit/export?format=csv", { token: admin });
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(csv.text.split("\r\n")[0]).toContain("seq,id,at");
  });

  it("reports usage pooled and per seat, and lists providers", async () => {
    h = await startHarness();
    const usage = await h.http("GET", "/v1/workspaces/ws_test/usage", { token: h.token("alice") });
    expect(usage.status).toBe(200);
    const parsed = UsageResponse.parse(usage.json);
    expect(parsed.workspace).toMatchObject({ plan: "business", workspaceId: "ws_test" });
    expect(parsed.seats).toHaveLength(3);
    const providers = ProviderListResponse.parse((await h.http("GET", "/v1/providers", { token: h.token("bob") })).json);
    expect(providers.providers.map((p) => p.id)).toEqual(expect.arrayContaining(["anthropic", "openai-compatible"]));
  });
});

describe("history and recipes", () => {
  it("lists, reads and deletes the user's session history", async () => {
    h = await startHarness({ script: [turn(call("click", { ref: "e3" })), turn(call("done", { summary: "Done." }))] });
    const client = await h.start("bob");
    client.send("observation.ax", { kind: "snapshot", snapshot: fixtureAxSnapshot() });
    client.send("text.input", { utteranceId: "u1", text: "click the subject field" });
    const request = await client.waitFor("action.request");
    client.send("action.result", { actionId: request.payload.actionId, status: "ok", latencyMs: 4 });
    await client.waitFor("agent.say");
    client.send("user.stop", { source: "button", at: Date.now() });
    await client.closed;
    await sleep(50);

    const token = h.token("bob");
    const list = SessionListResponse.parse((await h.http("GET", "/v1/me/sessions", { token })).json);
    expect(list.sessions).toHaveLength(1);
    expect(list.sessions[0]).toMatchObject({ title: "click the subject field", outcome: "completed", actionCount: 1 });
    const log = await h.http("GET", `/v1/me/sessions/${list.sessions[0]!.sessionId}/log`, { token });
    expect(log.json.entries.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(["instruction", "action", "outcome"]));
    // Another user cannot read it.
    expect((await h.http("GET", `/v1/me/sessions/${list.sessions[0]!.sessionId}/log`, { token: h.token("carol") })).json.entries).toEqual([]);
    expect((await h.http("DELETE", `/v1/me/sessions/${list.sessions[0]!.sessionId}`, { token })).status).toBe(204);
    expect(SessionListResponse.parse((await h.http("GET", "/v1/me/sessions", { token })).json).sessions).toHaveLength(0);
    expect((await h.http("DELETE", "/v1/me/history", { token })).status).toBe(204);
    expect((await h.http("GET", "/v1/me/export", { token })).status).toBe(200);
  });

  it("saves, lists, runs and deletes recipes over the socket (FR-16)", async () => {
    h = await startHarness({
      script: [turn(call("click", { ref: "e3", step: "Click the subject field" })), turn(call("done", { summary: "Done." })), turn(call("click", { ref: "e3" })), turn(call("done", { summary: "Recipe done." }))],
    });
    const client = await h.start();
    client.send("observation.ax", { kind: "snapshot", snapshot: fixtureAxSnapshot() });
    client.send("recipe.save", { requestId: "r0", name: "Too early" });
    expect((await client.waitFor("error", (m) => m.payload.requestId === "r0")).payload.code).toBe("bad_request");

    client.send("text.input", { utteranceId: "u1", text: "click the subject field" });
    const request = await client.waitFor("action.request");
    client.send("action.result", { actionId: request.payload.actionId, status: "ok", latencyMs: 4 });
    await client.waitFor("agent.say");

    client.send("recipe.save", { requestId: "r1", name: "Focus subject" });
    const saved = await client.waitFor("recipe.saved");
    expect(saved.payload).toMatchObject({ requestId: "r1", recipe: { name: "Focus subject", stepCount: 1 } });

    client.send("recipe.list", { requestId: "r2" });
    expect((await client.waitFor("recipe.list.result")).payload.recipes.map((r) => r.name)).toEqual(["Focus subject"]);

    client.send("recipe.run", { requestId: "r3", name: "focus subject", args: {} });
    const replayed = await client.waitFor("action.request", () => true, 4000, 1);
    expect(replayed.payload).toMatchObject({ action: { type: "click", target: { ref: "e3" } }, requiresConfirmation: false });
    const instruction = JSON.stringify(h.planner.requests.at(-1));
    expect(instruction).toContain("Focus subject");

    client.send("recipe.run", { requestId: "r4", name: "something else entirely", args: {} });
    expect((await client.waitFor("error", (m) => m.payload.requestId === "r4")).payload.code).toBe("not_found");

    const http = await h.http("GET", "/v1/me/recipes", { token: h.token("alice") });
    expect(http.json.recipes).toHaveLength(1);
    const exported = await h.http("GET", `/v1/me/recipes/${saved.payload.recipe.id}/export`, { token: h.token("alice") });
    expect(JSON.parse(exported.text)).toMatchObject({ format: "freefall.recipe" });

    client.send("recipe.delete", { requestId: "r5", recipeId: saved.payload.recipe.id });
    expect((await client.waitFor("recipe.deleted")).payload).toEqual({ requestId: "r5", recipeId: saved.payload.recipe.id });

    const imported = await h.http("POST", "/v1/me/recipes", { token: h.token("alice"), body: { recipe: exported.text } });
    expect(imported.status).toBe(201);
    expect(imported.json.recipe.name).toBe("Focus subject");
    expect((await h.http("POST", "/v1/me/recipes", { token: h.token("alice"), body: { recipe: "{}" } })).status).toBe(400);
    const kinds = (await h.gateway.services.history.audit.query("ws_test", { limit: 200 })).records.map((r) => r.kind);
    expect(kinds).toEqual(expect.arrayContaining(["recipe.saved", "recipe.run", "recipe.deleted"]));
  });

  it("refuses recipes on plans without the entitlement", async () => {
    h = await startHarness({ plan: "personal" });
    const client = await h.start();
    client.send("recipe.list", { requestId: "r1" });
    expect((await client.waitFor("error")).payload).toMatchObject({ code: "forbidden", requestId: "r1" });
    expect((await h.http("GET", "/v1/me/recipes", { token: h.token("alice") })).status).toBe(403);
  });
});
