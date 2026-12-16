import { RECONNECT_TARGET_MS } from "@freefall/protocol";
import { fixtureAxSnapshot } from "@freefall/protocol/fixtures";
import { afterEach, describe, expect, it } from "vitest";
import { closeCodeFor } from "../src/transport.ts";
import { call, sleep, startHarness, turn, type Harness } from "./helpers.ts";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

describe("reconnect and resume (NFR-06)", () => {
  it("replays unacknowledged messages unchanged, then session.ready{resumed}, and the turn continues", async () => {
    h = await startHarness({ script: [turn(call("click", { ref: "e3" })), turn(call("click", { ref: "e4" })), turn(call("done", { summary: "All done." }))] });
    const client = await h.start();
    const firstReady = await client.waitFor("session.ready");
    client.send("observation.ax", { kind: "snapshot", snapshot: fixtureAxSnapshot() });
    client.send("text.input", { utteranceId: "u1", text: "click the subject field" });
    const request = await client.waitFor("action.request");
    // Pretend the client only processed messages before the action.request.
    const lastSeq = request.seq - 1;
    const rawBySeq = new Map(client.messages.map((m, i) => [m.seq, client.raw[i]!]));

    client.terminate();
    await client.closed;
    await h.gateway.sessions.byId(firstReady.payload.sessionId)!.idle();
    await sleep(20);
    expect(h.gateway.sessions.byId(firstReady.payload.sessionId)!.state).toBe("suspended");

    const started = Date.now();
    const again = await h.connect();
    again.handshake("session.resume", { resumeToken: firstReady.payload.resumeToken, lastSeq });
    const ready = await again.waitFor("session.ready");
    expect(Date.now() - started).toBeLessThan(RECONNECT_TARGET_MS);
    expect(ready.payload).toMatchObject({ resumed: true, sessionId: firstReady.payload.sessionId, lastClientSeq: client.seq });
    expect(ready.payload.resumeToken).not.toBe(firstReady.payload.resumeToken);

    // Everything after lastSeq arrives before session.ready, byte-for-byte as first sent.
    const replayed = again.messages.slice(0, again.messages.indexOf(ready));
    expect(replayed[0]!.seq).toBe(lastSeq + 1);
    expect(replayed.map((m) => m.seq)).toEqual(replayed.map((_, i) => lastSeq + 1 + i));
    expect(ready.seq).toBe(replayed.at(-1)!.seq + 1);
    for (const [i, m] of replayed.entries()) {
      if (rawBySeq.has(m.seq)) expect(again.raw[i]).toBe(rawBySeq.get(m.seq));
    }
    expect(replayed.map((m) => m.type)).toContain("action.request");
    // The runtime withdrew the in-flight action while the transport was down.
    expect(replayed.find((m) => m.type === "action.cancel")?.payload).toMatchObject({ actionId: request.payload.actionId, reason: "replan" });

    // The client continues its own numbering.
    again.seq = client.seq;
    again.send("action.result", { actionId: request.payload.actionId, status: "cancelled", latencyMs: 1, error: { code: "user_denied", message: "transport lost" } });
    const next = await again.waitFor("action.request", (m) => m.payload.actionId !== request.payload.actionId);
    expect(next.payload.action).toMatchObject({ type: "click", target: { ref: "e4" } });

    // The old token is single-use.
    const stale = await h.connect();
    stale.handshake("session.resume", { resumeToken: firstReady.payload.resumeToken, lastSeq: 0 });
    expect((await stale.waitFor("error")).payload).toMatchObject({ code: "resume_failed", fatal: true });
    expect(await stale.closed).toBe(closeCodeFor("resume_failed"));
  });

  it("a second socket resuming a half-open session supersedes the first", async () => {
    h = await startHarness();
    const client = await h.start();
    const ready = await client.waitFor("session.ready");
    const again = await h.connect();
    again.handshake("session.resume", { resumeToken: ready.payload.resumeToken, lastSeq: client.lastServerSeq });
    await again.waitFor("session.ready", (m) => m.payload.resumed);
    expect(await client.closed).toBe(4100);
    expect(h.gateway.sessions.count("active")).toBe(1);
  });

  it("fails resume after the resume window and ends the session", async () => {
    h = await startHarness({ config: { resumeWindowMs: 1000 } });
    const client = await h.start();
    const ready = await client.waitFor("session.ready");
    client.terminate();
    await sleep(1300);
    expect(h.gateway.sessions.count()).toBe(0);
    const again = await h.connect();
    again.handshake("session.resume", { resumeToken: ready.payload.resumeToken, lastSeq: client.lastServerSeq });
    expect((await again.waitFor("error")).payload.code).toBe("resume_failed");
  });

  it("fails resume when acknowledged messages were trimmed (replay gap)", async () => {
    h = await startHarness();
    const client = await h.start();
    const ready = await client.waitFor("session.ready");
    client.send("mode.set", { mode: "teach" }); // carries ack = 1, trimming session.ready
    client.send("mode.set", { mode: "act" });
    await client.waitFor("overlay.clear");
    client.send("locale.set", { locale: "en" }); // ack covers overlay.clear too
    await sleep(50);
    client.terminate();
    await client.closed;
    const again = await h.connect();
    again.handshake("session.resume", { resumeToken: ready.payload.resumeToken, lastSeq: 0 });
    expect((await again.waitFor("error")).payload.code).toBe("resume_failed");
    await sleep(50);
    expect(h.gateway.sessions.count()).toBe(0);
  });
});

describe("quota (FR-19)", () => {
  it("refuses a new session when the quota is exhausted", async () => {
    h = await startHarness({ plan: "personal", usedMinutes: 600 });
    const client = await h.connect();
    client.handshake("session.start", {
      authToken: h.token("alice"),
      workspaceId: "ws_test",
      client: { platform: "macos", appVersion: "0.1.0", osVersion: "14.6" },
      capabilities: { accessibility: true, screenRecording: true, microphone: true, browserExtension: { available: false, browsers: [] } },
      appPolicy: {},
    });
    expect((await client.waitFor("error")).payload).toMatchObject({ code: "quota_exhausted", fatal: true });
    expect(await client.closed).toBe(closeCodeFor("quota_exhausted"));
  });

  it("warns at 50/90/100 % and hard-stops the session at the cap", async () => {
    h = await startHarness({ plan: "personal", usedMinutes: 599, config: { meteringFlushMs: 1000 }, overrides: { quotaGraceMs: 0 } });
    const client = await h.start();
    const ended = await client.waitFor("session.ended", () => true, 6000);
    expect(ended.payload.reason).toBe("quota_exhausted");
    expect(client.all("usage.warning").map((w) => w.payload.threshold)).toEqual([50, 90, 100]);
    const cap = client.all("usage.warning")[2]!.payload;
    expect(cap.minutesIncluded).toBe(600);
    expect(cap.minutesUsed).toBeGreaterThan(599);
    expect(await client.closed).toBe(1000);
  });

  it("lets the in-flight action finish within the grace window, then stops", async () => {
    h = await startHarness({
      plan: "personal",
      usedMinutes: 599,
      script: [turn(call("click", { ref: "e3" }), { type: "hang" })],
      config: { meteringFlushMs: 1000 },
      overrides: { quotaGraceMs: 10_000 },
    });
    const client = await h.start();
    client.send("observation.ax", { kind: "snapshot", snapshot: fixtureAxSnapshot() });
    client.send("text.input", { utteranceId: "u1", text: "click the subject field" });
    const request = await client.waitFor("action.request");
    await client.waitFor("usage.warning", (m) => m.payload.threshold === 100, 6000);
    await sleep(100);
    expect(client.all("session.ended")).toHaveLength(0);
    client.send("action.result", { actionId: request.payload.actionId, status: "ok", latencyMs: 5 });
    expect((await client.waitFor("session.ended")).payload.reason).toBe("quota_exhausted");
  });
});

describe("data residency (NFR-08)", () => {
  it("refuses a session whose models violate the workspace region", async () => {
    h = await startHarness({
      region: "uk",
      plan: "business",
      modelConfig: {
        planner: { provider: "anthropic", model: "claude-sonnet-4-5", hosting: "cloud" },
        guard: { provider: "mock", model: "mock-guard", hosting: "cloud" },
        voice: { provider: "mock", model: "mock-voice", hosting: "cloud" },
      },
    });
    const client = await h.connect();
    client.handshake("session.start", {
      authToken: h.token("alice"),
      workspaceId: "ws_test",
      client: { platform: "macos", appVersion: "0.1.0", osVersion: "14.6" },
      capabilities: { accessibility: true, screenRecording: true, microphone: true, browserExtension: { available: false, browsers: [] } },
      appPolicy: {},
    });
    const error = await client.waitFor("error");
    expect(error.payload).toMatchObject({ code: "forbidden", fatal: true });
    expect(error.payload.message).toMatch(/residency/);
    expect(await client.closed).toBe(closeCodeFor("forbidden"));
  });

  it("validates model changes against residency in the admin API", async () => {
    h = await startHarness({ region: "eu" });
    const admin = h.token("carol");
    const bad = await h.http("PATCH", "/v1/workspaces/ws_test", {
      token: admin,
      body: { modelConfig: { planner: { provider: "openai", model: "gpt-4.1" }, guard: { provider: "mock", model: "g" }, voice: { provider: "mock", model: "v" } } },
    });
    expect(bad.status).toBe(400);
    expect(bad.json.error.message).toMatch(/residency/i);
    const good = await h.http("PATCH", "/v1/workspaces/ws_test", {
      token: admin,
      body: {
        modelConfig: {
          planner: { provider: "openai-compatible", model: "qwen", hosting: "eu_hosted", endpoint: "https://llm.eu.example.com/v1", region: "eu" },
          guard: { provider: "mock", model: "g" },
          voice: { provider: "mock", model: "v" },
        },
      },
    });
    expect(good.status).toBe(200);
    expect(good.json.modelConfig.planner.provider).toBe("openai-compatible");
    const audit = await h.http("GET", "/v1/workspaces/ws_test/audit?kind=model_config.changed", { token: admin });
    expect(audit.json.records).toHaveLength(1);
  });

  it("refuses workspaces homed in another region", async () => {
    h = await startHarness({ region: "uk", config: { region: "eu" } });
    const res = await h.http("GET", "/v1/workspaces/ws_test", { token: h.token("bob") });
    expect(res.status).toBe(403);
  });
});
