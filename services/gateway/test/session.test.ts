import { fixtureAxSnapshot } from "@freefall/protocol/fixtures";
import { closeCodeFor } from "../src/transport.ts";
import { MediaFlags, MediaKind } from "@freefall/protocol";
import { speechLike, toPcmFrames } from "@freefall/voice";
import { afterEach, describe, expect, it } from "vitest";
import { call, sleep, startHarness, turn, type Harness } from "./helpers.ts";

let h: Harness | undefined;
afterEach(async () => {
  await h?.stop();
  h = undefined;
});

describe("session handshake and a scripted turn", () => {
  it("starts a session and runs a typed instruction end to end", async () => {
    h = await startHarness({ script: [turn(call("click", { ref: "e3", step: "Click the subject field" })), turn(call("done", { summary: "Done." }))] });
    const client = await h.start();
    const ready = await client.waitFor("session.ready");
    expect(ready.seq).toBe(1);
    expect(ready.payload).toMatchObject({ resumed: false, lastClientSeq: 0, mode: "act", plan: { tier: "business" } });
    expect(ready.payload.resumeToken).toMatch(/^rt_/);
    expect(ready.payload.policy.appBlocklist).toContain("com.1password.1password");

    client.send("observation.ax", { kind: "snapshot", snapshot: fixtureAxSnapshot() });
    client.send("text.input", { utteranceId: "u1", text: "click the subject field" });
    const request = await client.waitFor("action.request");
    expect(request.payload).toMatchObject({ action: { type: "click", target: { ref: "e3" } }, requiresConfirmation: false });
    client.send("action.result", { actionId: request.payload.actionId, status: "ok", latencyMs: 9 });

    const say = await client.waitFor("agent.say");
    expect(say.payload.text).toBe("Done.");
    // TTS audio follows on the announced stream, END on the last frame.
    await client.until(() => client.media.some((f) => (f.flags & MediaFlags.END) !== 0), 4000, "AUDIO_OUT END");
    expect(client.media.every((f) => f.kind === MediaKind.AUDIO_OUT && f.streamId === say.payload.audioStreamId)).toBe(true);

    // Server seq is strictly increasing by one; every message carries the session id and an ack.
    const seqs = client.messages.map((m) => m.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    expect(client.messages.every((m) => m.sessionId === ready.payload.sessionId)).toBe(true);
    expect(client.messages.at(-1)!.ack).toBe(client.seq);

    // The session log and audit trail are written through agent-core's hooks.
    await client.until(() => true);
    const log = await h.gateway.services.history.history.getLog("alice", ready.payload.sessionId);
    expect(log.map((e) => e.kind)).toEqual(expect.arrayContaining(["instruction", "action"]));

    client.send("user.stop", { source: "button", at: Date.now() });
    const ended = await client.waitFor("session.ended");
    expect(ended.payload).toMatchObject({ reason: "user_stop", actionCount: 1 });
    expect(await client.closed).toBe(1000);
    expect(h.gateway.sessions.count()).toBe(0);
  });

  it("routes microphone audio through the voice pipeline (mock STT) into the agent", async () => {
    h = await startHarness({
      script: [turn(call("click", { ref: "e4" })), turn(call("done", { summary: "Ok" }))],
      utterances: [{ text: "click the message body", lang: "en" }],
    });
    const client = await h.start();
    client.send("observation.ax", { kind: "snapshot", snapshot: fixtureAxSnapshot() });
    client.send("audio.control", { event: "vad.start", utteranceId: "u1", streamId: 1, at: Date.now() });
    client.sendAudio(1, toPcmFrames(speechLike(400)));
    await sleep(50);
    client.send("audio.control", { event: "vad.end", utteranceId: "u1", streamId: 1, at: Date.now() });
    const final = await client.waitFor("transcript.final");
    expect(final.payload).toMatchObject({ text: "click the message body", lang: "en" });
    const request = await client.waitFor("action.request");
    expect(request.payload.action).toMatchObject({ type: "click", target: { ref: "e4" } });
    expect(h.stt.opened.length).toBeGreaterThanOrEqual(1);
  });

  it("barge-in cancels the in-flight action and replans with the correction", async () => {
    h = await startHarness({
      script: [turn(call("click", { ref: "e3" }), { type: "hang" }), turn(call("click", { ref: "e4" }))],
      utterances: [{ text: "no the message body", lang: "en" }],
    });
    const client = await h.start();
    client.send("observation.ax", { kind: "snapshot", snapshot: fixtureAxSnapshot() });
    client.send("text.input", { utteranceId: "u1", text: "click the subject field" });
    const first = await client.waitFor("action.request");

    const bargeAt = Date.now();
    client.send("audio.control", { event: "vad.start", utteranceId: "u2", streamId: 2, at: bargeAt });
    const cancel = await client.waitFor("action.cancel");
    expect(cancel.payload).toEqual({ actionId: first.payload.actionId, reason: "barge_in" });
    expect(Date.now() - bargeAt).toBeLessThan(500);
    client.send("action.result", { actionId: first.payload.actionId, status: "cancelled", latencyMs: 1, error: { code: "user_denied", message: "barge-in" } });
    client.sendAudio(2, toPcmFrames(speechLike(300)));
    client.send("audio.control", { event: "vad.end", utteranceId: "u2", streamId: 2, at: Date.now() });
    const second = await client.waitFor("action.request", () => true, 4000, 1);
    expect(second.payload.action).toMatchObject({ type: "click", target: { ref: "e4" } });
  });

  it("takeover pauses the agent and cancels in-flight actions until user.resume", async () => {
    h = await startHarness({ script: [turn(call("click", { ref: "e3" }), { type: "hang" })] });
    const client = await h.start();
    client.send("observation.ax", { kind: "snapshot", snapshot: fixtureAxSnapshot() });
    client.send("text.input", { utteranceId: "u1", text: "click the subject field" });
    const request = await client.waitFor("action.request");
    client.send("action.result", { actionId: request.payload.actionId, status: "cancelled", latencyMs: 2, error: { code: "user_takeover", message: "mouse" } });
    client.send("user.takeover", { source: "mouse", at: Date.now(), haltLatencyMs: 9 });
    await client.waitFor("agent.state", (m) => m.payload.state === "paused");
    const requestsBefore = client.all("action.request").length;
    await sleep(100);
    expect(client.all("action.request")).toHaveLength(requestsBefore);
    client.send("user.resume", { at: Date.now() });
    await client.waitFor("agent.state", (m) => m.payload.state !== "paused", 4000, 0);
  });
});

describe("protocol hygiene", () => {
  it("rejects bad tokens with a fatal error and close code 4000 + code index", async () => {
    h = await startHarness();
    const client = await h.connect();
    client.handshake("session.start", {
      protocolVersion: "1.0",
      authToken: "not-a-jwt",
      workspaceId: "ws_test",
      client: { platform: "macos", appVersion: "0.1.0", osVersion: "14.6" },
      capabilities: { accessibility: true, screenRecording: true, microphone: true, browserExtension: { available: false, browsers: [] } },
      appPolicy: {},
    });
    const error = await client.waitFor("error");
    expect(error.seq).toBe(0);
    expect(error.payload).toMatchObject({ code: "unauthorized", fatal: true });
    expect(await client.closed).toBe(closeCodeFor("unauthorized"));
  });

  it("refuses unsupported protocol majors", async () => {
    h = await startHarness();
    const client = await h.connect();
    client.handshake("session.start", {
      protocolVersion: "2.0",
      authToken: h.token("alice"),
      workspaceId: "ws_test",
      client: { platform: "macos", appVersion: "0.1.0", osVersion: "14.6" },
      capabilities: { accessibility: true, screenRecording: true, microphone: true, browserExtension: { available: false, browsers: [] } },
      appPolicy: {},
    });
    expect((await client.waitFor("error")).payload.code).toBe("protocol_version_unsupported");
    expect(await client.closed).toBe(closeCodeFor("protocol_version_unsupported"));
  });

  it("requires a handshake first and times out silent sockets", async () => {
    h = await startHarness({ config: { handshakeTimeoutMs: 500 } });
    const binary = await h.connect();
    binary.ws.send(Buffer.alloc(24));
    expect(await binary.closed).toBe(closeCodeFor("bad_request"));
    const silent = await h.connect();
    expect(await silent.closed).toBe(closeCodeFor("bad_request"));
  });

  it("answers unknown types and invalid payloads without closing, and drops duplicates", async () => {
    h = await startHarness();
    const client = await h.start();
    client.sendRaw(JSON.stringify({ type: "future.message", seq: ++client.seq, ts: Date.now(), payload: {} }));
    const unknown = await client.waitFor("error");
    expect(unknown.payload).toMatchObject({ code: "unsupported_message", fatal: false, relatesToSeq: client.seq });
    client.sendRaw(JSON.stringify({ type: "text.input", seq: ++client.seq, ts: Date.now(), payload: { utteranceId: "x" } }));
    const invalid = await client.waitFor("error", (m) => m.payload.code === "bad_request");
    expect(invalid.payload.relatesToSeq).toBe(client.seq);
    // A duplicate seq is ignored silently; the socket stays open.
    client.send("mode.set", { mode: "teach" });
    client.send("mode.set", { mode: "act" }, { seq: client.seq });
    await sleep(100);
    expect(client.all("overlay.clear")).toHaveLength(0);
    client.send("mode.set", { mode: "act" });
    await client.waitFor("overlay.clear");
    expect(client.all("overlay.clear")).toHaveLength(1);
    expect(client.closeCode).toBeUndefined();
  });

  it("a sequence gap resets the socket; the session resumes and the client replays", async () => {
    h = await startHarness();
    const client = await h.start();
    const token = (await client.waitFor("session.ready")).payload.resumeToken;
    client.send("mode.set", { mode: "act" }, { seq: 5 });
    expect(await client.closed).toBe(4102);
    const again = await h.connect();
    again.handshake("session.resume", { resumeToken: token, lastSeq: client.lastServerSeq });
    const ready = await again.waitFor("session.ready");
    expect(ready.payload).toMatchObject({ resumed: true, lastClientSeq: 0 });
  });

  it("rejects AUDIO_OUT and malformed media from the client without closing", async () => {
    h = await startHarness();
    const client = await h.start();
    client.ws.send(Buffer.from([1, 9, 0, 0]));
    await client.waitFor("error", (m) => m.payload.message.includes("media"));
    expect(client.closeCode).toBeUndefined();
  });
});
