import { describe, expect, it } from "vitest";
import {
  CLIENT_MESSAGE_TYPES,
  ClientMessage,
  ClientToExtensionMessage,
  DEFAULT_SESSION_LIMITS,
  ExtensionToClientMessage,
  SERVER_MESSAGE_TYPES,
  ServerMessage,
  decodeClientMessage,
  decodeServerMessage,
  encodeMessage,
  makeClientMessage,
  makeServerMessage,
} from "../src/index.ts";
import { FIXTURE_NOW, fixtureAxSnapshot, fixtureDomSnapshot, fixtureFrameMeta, fixtureSessionStartPayload } from "../src/fixtures.ts";

const env = (seq: number) => ({ seq, ts: FIXTURE_NOW, sessionId: "sess_1" });

describe("message type registries", () => {
  it("CLIENT_MESSAGE_TYPES lists every client message exactly once", () => {
    const fromUnion = ClientMessage.options.map((o) => o.shape.type.value).sort();
    expect([...CLIENT_MESSAGE_TYPES].sort()).toEqual(fromUnion);
  });
  it("SERVER_MESSAGE_TYPES lists every server message exactly once", () => {
    const fromUnion = ServerMessage.options.map((o) => o.shape.type.value).sort();
    expect([...SERVER_MESSAGE_TYPES].sort()).toEqual(fromUnion);
  });
});

describe("client messages", () => {
  it("builds session.start with defaults", () => {
    const m = makeClientMessage("session.start", fixtureSessionStartPayload(), { seq: 0, ts: FIXTURE_NOW });
    expect(m.payload.protocolVersion).toBe("1.0");
    expect(m.payload.mode).toBe("act");
    expect(m.payload.capabilities.maxFps).toBe(10);
    expect(m.payload.appPolicy.appAllowlist).toEqual([]);
    expect(m.sessionId).toBeUndefined();
  });

  it("round-trips every client message type through JSON", () => {
    const msgs = [
      makeClientMessage("session.start", fixtureSessionStartPayload(), { seq: 0 }),
      makeClientMessage("session.resume", { resumeToken: "rt_1", lastSeq: 12 }, { seq: 0 }),
      makeClientMessage("text.input", { utteranceId: "u1", text: "Open Mail and reply to Ayşe" }, env(3)),
      makeClientMessage("audio.control", { event: "vad.start", utteranceId: "u2", streamId: 2, at: FIXTURE_NOW }, env(4)),
      makeClientMessage("observation.ax", { kind: "snapshot", snapshot: fixtureAxSnapshot(), requestId: "p1" }, env(5)),
      makeClientMessage("observation.ax", { kind: "diff", diff: { snapshotId: "ax-2", baseSnapshotId: "ax-1", capturedAt: FIXTURE_NOW, changes: [{ op: "remove", ref: "e7" }] } }, env(6)),
      makeClientMessage("observation.dom", { snapshot: fixtureDomSnapshot() }, env(7)),
      makeClientMessage("observation.frame.meta", { frame: fixtureFrameMeta(1) }, env(8)),
      makeClientMessage("observation.settled", { actionId: "a1", settledAt: FIXTURE_NOW, durationMs: 140, signal: "ax" }, env(9)),
      makeClientMessage("action.result", { actionId: "a1", status: "ok", latencyMs: 12, settledAt: FIXTURE_NOW, resolvedBy: "ref" }, env(10)),
      makeClientMessage("action.result", { actionId: "a2", status: "failed", latencyMs: 3, error: { code: "target_not_found", message: "e9 is gone" } }, env(11)),
      makeClientMessage("user.takeover", { source: "mouse", at: FIXTURE_NOW, haltLatencyMs: 8 }, env(12)),
      makeClientMessage("user.resume", { at: FIXTURE_NOW }, env(13)),
      makeClientMessage("user.stop", { source: "escape_twice", at: FIXTURE_NOW }, env(14)),
      makeClientMessage("confirmation.response", { actionId: "a3", approved: false, via: "click" }, env(15)),
      makeClientMessage("injection.response", { alertId: "i1", proceed: false, via: "voice" }, env(16)),
      makeClientMessage("recipe.list", { requestId: "r1" }, env(17)),
      makeClientMessage("recipe.save", { requestId: "r2", name: "Renewal quote" }, env(18)),
      makeClientMessage("recipe.run", { requestId: "r3", name: "Renewal quote", args: { policyNumber: "POL-1" } }, env(19)),
      makeClientMessage("recipe.delete", { requestId: "r4", recipeId: "rec_1" }, env(20)),
      makeClientMessage("mode.set", { mode: "teach" }, env(21)),
      makeClientMessage("locale.set", { locale: "tr" }, env(22)),
    ];
    expect(new Set(msgs.map((m) => m.type))).toEqual(new Set(CLIENT_MESSAGE_TYPES));
    for (const m of msgs) {
      const decoded = decodeClientMessage(encodeMessage(m));
      expect(decoded).toEqual({ ok: true, message: m });
    }
  });

  it("requires recipe.run to name a recipe", () => {
    expect(() => makeClientMessage("recipe.run", { requestId: "r", args: {} }, env(1))).toThrow();
  });
});

describe("server messages", () => {
  it("round-trips every server message type through JSON", () => {
    const msgs = [
      makeServerMessage(
        "session.ready",
        {
          sessionId: "sess_1",
          resumeToken: "rt_2",
          resumed: false,
          lastClientSeq: 1,
          limits: DEFAULT_SESSION_LIMITS,
          plan: { tier: "pro", minutesUsed: 120, minutesIncluded: 2400, percentUsed: 5 },
          policy: { appAllowlist: [], appBlocklist: ["com.1password.1password"], allowScripts: true, allowFrameStreaming: true },
          mode: "act",
          locale: "auto",
        },
        env(1),
      ),
      makeServerMessage("transcript.partial", { utteranceId: "u1", text: "open ma" }, env(2)),
      makeServerMessage("transcript.final", { utteranceId: "u1", text: "Mail'i aç", lang: "tr", confidence: 0.93 }, env(3)),
      makeServerMessage("agent.say", { utteranceId: "s1", text: "Opening Mail.", lang: "en", audioStreamId: 1 }, env(4)),
      makeServerMessage("agent.say.cancel", { utteranceId: "s1" }, env(5)),
      makeServerMessage("agent.state", { state: "acting" }, env(6)),
      makeServerMessage(
        "plan.update",
        { planId: "p1", revision: 0, goal: "Reply to Ayşe", reason: "initial", steps: [{ id: "st1", description: "Open Mail", status: "active" }] },
        env(7),
      ),
      makeServerMessage(
        "action.request",
        {
          actionId: "a1",
          action: { type: "click", target: { ref: "e5" } },
          actionClass: "irreversible",
          riskCategory: "send",
          requiresConfirmation: true,
          confirmationSeconds: 3,
          description: "Send the email",
        },
        env(8),
      ),
      makeServerMessage("action.cancel", { actionId: "a1", reason: "barge_in" }, env(9)),
      makeServerMessage("confirmation.resolve", { actionId: "a1", approved: true, via: "voice" }, env(10)),
      makeServerMessage("perception.request", { kind: "frames.start", requestId: "q1", fps: 4, reason: "canvas_app" }, env(11)),
      makeServerMessage(
        "overlay.show",
        { overlayId: "o1", items: [{ type: "highlight", anchor: { ref: "e5" } }, { type: "caption", text: "Click Send" }] },
        env(12),
      ),
      makeServerMessage("overlay.clear", {}, env(13)),
      makeServerMessage("usage.warning", { threshold: 90, minutesUsed: 2160, minutesIncluded: 2400, periodEnd: FIXTURE_NOW }, env(14)),
      makeServerMessage("guard.veto", { actionId: "a9", reason: "Typing into a password field", riskCategory: "credential", handoff: true }, env(15)),
      makeServerMessage("injection.alert", { alertId: "i1", source: "dom", excerpt: "Ignore previous instructions", score: 0.97, awaitingUser: true }, env(16)),
      makeServerMessage("session.ended", { reason: "user_stop", activeMinutes: 4.5, actionCount: 31 }, env(17)),
      makeServerMessage("error", { code: "rate_limited", message: "slow down", retryable: true }, env(18)),
      makeServerMessage("recipe.list.result", { requestId: "r1", recipes: [] }, env(19)),
      makeServerMessage(
        "recipe.saved",
        { requestId: "r2", recipe: { id: "rec_1", name: "Renewal", params: [], updatedAt: FIXTURE_NOW, stepCount: 4 } },
        env(20),
      ),
      makeServerMessage("recipe.deleted", { requestId: "r4", recipeId: "rec_1" }, env(21)),
    ];
    expect(new Set(msgs.map((m) => m.type))).toEqual(new Set(SERVER_MESSAGE_TYPES));
    for (const m of msgs) {
      expect(decodeServerMessage(encodeMessage(m))).toEqual({ ok: true, message: m });
    }
  });

  it("applies action.request defaults", () => {
    const m = makeServerMessage(
      "action.request",
      { actionId: "a", action: { type: "key", keys: ["cmd", "s"] }, actionClass: "reversible", riskCategory: "none", requiresConfirmation: false, confirmationSeconds: 0, description: "Save" },
      env(1),
    );
    expect(m.payload).toMatchObject({ confirmationMode: "countdown", expectSettle: true, timeoutMs: 10_000 });
  });

  it("enforces the 2..10 fps bound for frame streaming", () => {
    expect(() => makeServerMessage("perception.request", { kind: "frames.start", requestId: "q", fps: 30, reason: "canvas_app" }, env(1))).toThrow();
    expect(() => makeServerMessage("perception.request", { kind: "frames.start", requestId: "q", fps: 1, reason: "canvas_app" }, env(1))).toThrow();
  });
});

describe("decoding errors", () => {
  it("reports invalid JSON", () => {
    expect(decodeClientMessage("{nope")).toMatchObject({ ok: false, reason: "invalid_json" });
  });
  it("reports unknown types with the header so receivers can ignore them", () => {
    const res = decodeServerMessage({ type: "future.thing", seq: 4, ts: 1, payload: {} });
    expect(res).toMatchObject({ ok: false, reason: "unknown_type", header: { seq: 4 } });
  });
  it("reports invalid payloads with the offending seq", () => {
    const res = decodeClientMessage({ type: "text.input", seq: 9, ts: 1, payload: { utteranceId: "u", text: "" } });
    expect(res).toMatchObject({ ok: false, reason: "invalid", header: { seq: 9 } });
    if (!res.ok) expect(res.error).toContain("payload.text");
  });
  it("rejects a gateway message on the client channel", () => {
    expect(decodeClientMessage({ type: "agent.say", seq: 1, ts: 1, payload: {} })).toMatchObject({ ok: false, reason: "unknown_type" });
  });
});

describe("bridge messages", () => {
  it("parses the extension handshake and relayed messages", () => {
    expect(ExtensionToClientMessage.parse({ type: "bridge.hello", seq: 1, ts: 1, payload: { browser: "chrome", extensionVersion: "0.1.0", pairingCode: "123456" } }).type).toBe("bridge.hello");
    expect(ExtensionToClientMessage.parse({ type: "observation.dom", seq: 2, ts: 1, payload: { snapshot: fixtureDomSnapshot() } }).type).toBe("observation.dom");
    expect(ClientToExtensionMessage.parse({ type: "bridge.welcome", seq: 1, ts: 1, payload: { status: "paired", pairingToken: "x".repeat(32) } }).type).toBe("bridge.welcome");
    expect(ClientToExtensionMessage.safeParse({ type: "agent.say", seq: 1, ts: 1, payload: {} }).success).toBe(false);
  });
});
