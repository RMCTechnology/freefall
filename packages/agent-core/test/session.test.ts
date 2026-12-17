import { createPerceptionStore } from "@freefall/perception";
import {
  MediaKind,
  type AgentDependencies,
  type AuditRecord,
  type ClientMessage,
  type ClientMessageType,
  type ClientPayload,
  type OutboundChannel,
  type SessionContext,
  type SessionLogEntry,
  type SessionSummary,
  type TelemetrySpan,
  type VoiceEvent,
  type VoiceSession,
} from "@freefall/protocol";
import { fixtureAxSnapshot, fixtureFrameMeta, fixturePolicy, fixtureWorkspace } from "@freefall/protocol/fixtures";
import { MockProvider, type MockTurn } from "@freefall/providers";
import { createActionGuard, createInjectionDetector } from "@freefall/safety";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentSession, createAgentSessionFactory, guardEnrich } from "../src/index.ts";
import { call, tick, turn } from "./helpers.ts";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_797_415_200_000);
});
afterEach(() => {
  vi.useRealTimers();
});

let seq = 0;
function msg<T extends ClientMessageType>(type: T, payload: ClientPayload<T>): ClientMessage {
  return { type, seq: ++seq, ts: Date.now(), sessionId: "sess-1", payload } as unknown as ClientMessage;
}

class FakeVoice implements VoiceSession {
  spoken: { text: string; lang: string; interruptible?: boolean; actionId?: string }[] = [];
  cancelled = 0;
  acting: boolean[] = [];
  audio = 0;
  closed = false;
  #push: ((event: VoiceEvent) => void) | undefined;
  #queue: VoiceEvent[] = [];
  readonly events: AsyncIterable<VoiceEvent> = {
    [Symbol.asyncIterator]: () => ({
      next: () =>
        new Promise<IteratorResult<VoiceEvent>>((resolve) => {
          const queued = this.#queue.shift();
          if (queued !== undefined) resolve({ value: queued, done: false });
          else this.#push = (event) => resolve({ value: event, done: false });
        }),
    }),
  };
  emit(event: VoiceEvent): void {
    const push = this.#push;
    this.#push = undefined;
    if (push !== undefined) push(event);
    else this.#queue.push(event);
  }
  handleAudioControl(): void {}
  handleAudioFrame(): void {
    this.audio++;
  }
  speak(text: string, options: { lang: "en" | "tr"; actionId?: string; interruptible?: boolean }) {
    this.spoken.push({ text, ...options });
    return { utteranceId: `say-${this.spoken.length}`, done: Promise.resolve() };
  }
  cancelSpeech(): void {
    this.cancelled++;
  }
  setLocale(): void {}
  setActing(acting: boolean): void {
    this.acting.push(acting);
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

function build(script: MockTurn[], overrides: { voice?: FakeVoice | null; historyDays?: number } = {}) {
  const sent: { type: string; payload: Record<string, unknown> }[] = [];
  const out: OutboundChannel = { send: (type, payload) => void sent.push({ type, payload: payload as Record<string, unknown> }), sendMedia: () => undefined };
  const provider = new MockProvider({ script });
  const voice = overrides.voice === null ? undefined : (overrides.voice ?? new FakeVoice());
  const log: SessionLogEntry[] = [];
  const audits: AuditRecord[] = [];
  const summaries: SessionSummary[] = [];
  const spans: TelemetrySpan[] = [];
  const activity: number[] = [];
  const policy = fixturePolicy();
  if (overrides.historyDays !== undefined) policy.retention.historyDays = overrides.historyDays;
  const workspace = fixtureWorkspace();
  const usageSummary = { workspaceId: workspace.id, plan: workspace.plan, periodStart: 0, periodEnd: 99, activeMinutes: 1200, includedMinutes: 2400, percentUsed: 50, warningsSent: [], exhausted: false };
  let warned = false;
  const deps = {
    providers: { llm: () => provider, chat: () => provider, stt: () => { throw new Error("unused"); }, tts: () => { throw new Error("unused"); } },
    guard: createActionGuard({ enrich: guardEnrich }),
    injection: createInjectionDetector(),
    createPerception: () => createPerceptionStore(),
    createVoice: () => {
      if (voice === undefined) throw new Error("no voice configured");
      return voice;
    },
    usage: {
      checkQuota: async () => ({ allowed: true, summary: usageSummary }),
      recordActivity: async (input: { at: number }) => {
        activity.push(input.at);
        if (warned) return [];
        warned = true;
        return [50 as const];
      },
      summary: async () => usageSummary,
    },
    history: {
      append: async (entry: SessionLogEntry) => void log.push(entry),
      upsertSession: async (summary: SessionSummary) => void summaries.push(summary),
    },
    audit: { append: async (record: AuditRecord) => void audits.push(record) },
    telemetry: { record: (span: TelemetrySpan) => void spans.push(span), start: () => () => undefined, flush: async () => undefined },
    recipes: {},
    clock: { now: () => Date.now() },
  } as unknown as AgentDependencies;
  const ctx: SessionContext = {
    sessionId: "sess-1",
    userId: "user-1",
    workspace,
    policy,
    locale: "auto",
    mode: "act",
    client: { platform: "macos", appVersion: "0.1.0", osVersion: "14.6" },
    capabilities: { accessibility: true, screenRecording: true, microphone: true, browserExtension: { available: false, browsers: [] }, axDiff: true, audioOutput: true, overlays: true, scripts: true, maxFps: 10 },
    plan: { tier: "business", minutesUsed: 0, minutesIncluded: 2400, percentUsed: 0 },
    startedAt: Date.now(),
  };
  const session = createAgentSession(ctx, out, deps);
  const types = () => sent.map((s) => s.type);
  const ofType = (type: string) => sent.filter((s) => s.type === type).map((s) => s.payload);
  return { session, sent, types, ofType, provider, voice, log, audits, summaries, spans, activity, deps, ctx, out };
}

describe("createAgentSession (gateway port)", () => {
  it("runs a typed instruction end to end over the protocol", async () => {
    const t = build([turn(call("click", { ref: "e3", step: "Click the subject field" })), turn(call("done", { summary: "Done." }))]);
    await t.session.handleMessage(msg("observation.ax", { kind: "snapshot", snapshot: fixtureAxSnapshot() }));
    await t.session.handleMessage(msg("text.input", { utteranceId: "u1", text: "click the subject field" }));
    await tick();
    const request = t.ofType("action.request")[0]!;
    expect(request).toMatchObject({ action: { type: "click", target: { ref: "e3" } }, requiresConfirmation: false });
    await t.session.handleMessage(msg("action.result", { actionId: request["actionId"] as string, status: "ok", latencyMs: 9 }));
    await tick();

    expect(t.types()).toEqual(expect.arrayContaining(["agent.state", "plan.update", "action.request", "usage.warning"]));
    expect(t.ofType("usage.warning")[0]).toEqual({ threshold: 50, minutesUsed: 1200, minutesIncluded: 2400, periodEnd: 99 });
    // Speech goes through the voice session, which sends agent.say itself.
    expect(t.types()).not.toContain("agent.say");
    expect(t.voice!.spoken).toEqual([{ text: "Done.", lang: "en", interruptible: true }]);
    expect(t.voice!.acting).toContain(true);
    expect(t.voice!.acting.at(-1)).toBe(false);

    expect(t.log.map((e) => e.kind)).toEqual(["instruction", "plan", "action", "outcome", "agent_say"]);
    expect(t.log.every((e) => e.sessionId === "sess-1" && e.workspaceId === "ws_demo" && e.userId === "user-1")).toBe(true);
    expect(new Set(t.log.map((e) => e.id)).size).toBe(t.log.length);
    expect(t.audits.map((a) => a.kind)).toEqual(expect.arrayContaining(["session.started", "action.executed"]));
    expect(t.spans.map((s) => s.name)).toEqual(expect.arrayContaining(["latency.voice_to_first_action", "planner.turn", "guard.check", "client.action"]));
    expect(t.spans.every((s) => s.traceId === "sess-1" && s.workspaceId === "ws_demo")).toBe(true);
    expect(t.activity.length).toBeGreaterThanOrEqual(1);
    expect(t.summaries.at(-1)).toMatchObject({ outcome: "in_progress", title: "click the subject field", actionCount: 1 });

    await t.session.close("user_stop");
    await tick();
    expect(t.voice!.closed).toBe(true);
    expect(t.ofType("session.ended")).toEqual([{ reason: "user_stop", activeMinutes: expect.any(Number), actionCount: 1 }]);
    expect(t.summaries.at(-1)).toMatchObject({ outcome: "completed", endedAt: expect.any(Number) });
    expect(t.audits.at(-1)).toMatchObject({ kind: "session.ended" });
    // Closed sessions ignore further input.
    const count = t.sent.length;
    await t.session.handleMessage(msg("text.input", { utteranceId: "u2", text: "hello" }));
    await t.session.close("user_stop");
    expect(t.sent).toHaveLength(count);
  });

  it("drives the runtime from voice events, including barge-in and takeover", async () => {
    const t = build([turn(call("click", { ref: "e3" }), { type: "hang" }), turn(call("click", { ref: "e4" }))]);
    await t.session.handleMessage(msg("observation.ax", { kind: "snapshot", snapshot: fixtureAxSnapshot() }));
    await tick();
    t.voice!.emit({ type: "transcript.final", utteranceId: "v1", text: "click the subject field", lang: "en", endOfSpeechAt: Date.now() });
    await tick();
    expect(t.ofType("action.request")).toHaveLength(1);

    t.voice!.emit({ type: "speech_start", utteranceId: "v2", at: Date.now(), bargeIn: false });
    await tick();
    expect(t.ofType("action.cancel")).toEqual([expect.objectContaining({ reason: "barge_in" })]);
    expect(t.voice!.cancelled).toBeGreaterThanOrEqual(1);
    t.voice!.emit({ type: "transcript.final", utteranceId: "v2", text: "no the message body", lang: "en", endOfSpeechAt: Date.now() });
    await tick();
    expect(t.ofType("action.request")).toHaveLength(2);

    await t.session.handleMessage(msg("user.takeover", { source: "keyboard", at: Date.now() }));
    expect(t.ofType("action.cancel").at(-1)).toMatchObject({ reason: "takeover" });
    expect(t.ofType("agent.state").at(-1)).toEqual({ state: "paused" });
    await t.session.handleMessage(msg("user.resume", { at: Date.now() }));
    expect(t.ofType("agent.state").at(-1)).not.toEqual({ state: "paused" });
  });

  it("works text-only when no voice pipeline is available, and masks secrets in the log", async () => {
    const t = build([turn(call("say", { text: "Hello there." }))], { voice: null });
    await t.session.handleMessage(msg("text.input", { utteranceId: "u1", text: "say hello, my card is 4111 1111 1111 1111" }));
    await tick();
    expect(t.ofType("agent.say")[0]).toMatchObject({ text: "Hello there.", lang: "en", interruptible: true, utteranceId: expect.any(String) });
    expect(JSON.stringify(t.log)).not.toContain("4111 1111 1111 1111");
    expect(t.log[0]!.text).toContain("[REDACTED");
    await t.session.handleMessage(msg("audio.control", { event: "vad.start", at: Date.now() }));
    expect(t.ofType("agent.state").at(-1)).toEqual({ state: "listening" });
  });

  it("writes no session log when history retention is disabled", async () => {
    const t = build([turn(call("say", { text: "Hi." }))], { historyDays: 0 });
    await t.session.handleMessage(msg("text.input", { utteranceId: "u1", text: "say hi" }));
    await tick();
    expect(t.log).toEqual([]);
    expect(t.summaries).toEqual([]);
    expect(t.audits.length).toBeGreaterThan(0);
  });

  it("routes media: audio to voice, frames to the planner in memory only", async () => {
    const t = build([turn(call("request_frames", { kind: "frames" })), turn(call("done", { summary: "ok" }))]);
    t.session.handleMedia({ kind: MediaKind.AUDIO_IN, flags: 0, streamId: 1, seq: 1, timestamp: Date.now(), payload: new Uint8Array(640) });
    expect(t.voice!.audio).toBe(1);
    await t.session.handleMessage(msg("text.input", { utteranceId: "u1", text: "look at the canvas" }));
    await tick();
    expect(t.ofType("perception.request").at(-1)).toMatchObject({ kind: "frames.start", fps: 2, reason: "verification" });
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    // A frame without metadata is dropped; with metadata it reaches the planner.
    t.session.handleMedia({ kind: MediaKind.VIDEO_JPEG, flags: 0, streamId: 2, seq: 0, timestamp: Date.now(), payload: jpeg });
    await tick();
    expect(t.provider.calls).toBe(1);
    await t.session.handleMessage(msg("observation.frame.meta", { frame: fixtureFrameMeta(1) }));
    t.session.handleMedia({ kind: MediaKind.VIDEO_JPEG, flags: 0, streamId: 2, seq: 1, timestamp: Date.now(), payload: jpeg });
    await tick();
    expect(t.provider.calls).toBe(2);
    const last = t.provider.requests[1]!.messages.at(-1)!.content as { type: string; data?: Uint8Array }[];
    expect(last.at(-1)).toMatchObject({ type: "image", data: jpeg });
    expect(JSON.stringify([t.log, t.audits, t.spans])).not.toContain("255,216");
  });

  it("suspends on transport loss, resumes, and reports unhandled recipe messages", async () => {
    const t = build([turn(call("click", { ref: "e3" }), { type: "hang" }), turn(call("done", { summary: "ok" }))]);
    await t.session.handleMessage(msg("observation.ax", { kind: "snapshot", snapshot: fixtureAxSnapshot() }));
    await t.session.handleMessage(msg("text.input", { utteranceId: "u1", text: "click the subject field" }));
    await tick();
    t.session.suspend();
    expect(t.session.runtime.snapshot()).toMatchObject({ paused: true, inflight: 0 });
    t.session.resume();
    expect(t.ofType("perception.request").at(-1)).toMatchObject({ kind: "ax.snapshot" });
    await t.session.handleMessage(msg("observation.ax", { kind: "snapshot", snapshot: { ...fixtureAxSnapshot(), snapshotId: "ax-after-resume" } }));
    await tick();
    expect(t.provider.calls).toBe(2);
    await t.session.handleMessage(msg("recipe.list", { requestId: "r1" }));
    expect(t.ofType("error").at(-1)).toMatchObject({ code: "unsupported_message", requestId: "r1" });
    expect(t.session.stats().actionCount).toBe(1);
  });

  it("createAgentSessionFactory forwards unhandled messages to the host", async () => {
    const seen: string[] = [];
    const t = build([]);
    const session = createAgentSessionFactory({ onUnhandledMessage: (m) => void seen.push(m.type), sendSessionEnded: false })(t.ctx, t.out, t.deps);
    await session.handleMessage(msg("recipe.run", { requestId: "r2", name: "weekly report", args: {} }));
    expect(seen).toEqual(["recipe.run"]);
    const before = t.ofType("session.ended").length;
    await session.close("idle_timeout");
    expect(t.ofType("session.ended")).toHaveLength(before);
  });
});
