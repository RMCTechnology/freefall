/**
 * Agent ports: how the simulated client talks to the agent under test.
 *
 * - {@link createRuntimePort} drives agent-core's `AgentRuntime` directly with
 *   the harness's clock and timers, so runs are deterministic under virtual
 *   time (CI default).
 * - {@link createSessionPort} drives the gateway-facing `AgentSession`
 *   (`createAgentSession`) through protocol messages and a simulated voice
 *   session. Its runtime uses the global timers, so it needs real time.
 *
 * Both deliver the same client messages and voice events and surface the
 * same commands, so the simulated client does not care which one it talks to.
 */
import {
  AgentRuntime,
  createAgentSession,
  type AgentConfig,
  type AgentHooks,
  type LocalTime,
  type PlannerModel,
} from "@freefall/agent-core";
import { createPerceptionStore } from "@freefall/perception";
import {
  MediaKind,
  type ActionGuard,
  type AgentDependencies,
  type ClientMessage,
  type ClientMessageType,
  type ClientPayload,
  type FrameMeta,
  type InjectionDetector,
  type Locale,
  type OutboundChannel,
  type Policy,
  type SessionContext,
  type SessionMode,
  type VoiceEvent,
  type VoiceSession,
  type Workspace,
} from "@freefall/protocol";
import type { TimeSource } from "../time.ts";

/** A command from the agent: a server message type (or `agent.say` / `agent.say.cancel`) and its payload. */
export interface PortCommand {
  type: string;
  payload: Record<string, unknown>;
}

/** Client messages the harness sends (session handshake messages are never sent through a port). */
export type PortMessage = { [T in Exclude<ClientMessageType, "session.start" | "session.resume">]: { type: T; payload: ClientPayload<T> } }[Exclude<ClientMessageType, "session.start" | "session.resume">];

/** The agent under test, as seen by the simulated client. */
export interface AgentPort {
  readonly kind: "runtime" | "session";
  send(message: PortMessage): void;
  /** One screen frame (metadata plus JPEG bytes, held in memory only). */
  frame(meta: FrameMeta, jpeg: Uint8Array): void;
  /** A speech event from the (simulated) voice pipeline. */
  voice(event: VoiceEvent): void;
  onCommand(listener: (command: PortCommand) => void): void;
  close(): Promise<void>;
}

/** Everything a port needs to build the agent. */
export interface PortOptions {
  planner: PlannerModel;
  time: TimeSource;
  policy: Policy;
  guard: ActionGuard;
  injection: InjectionDetector;
  locale: Locale;
  mode: SessionMode;
  sessionId: string;
  workspaceId: string;
  config?: Partial<AgentConfig>;
  hooks: AgentHooks;
  /** The simulated user's local time (the desktop's date, not the host's). */
  localTime?: () => LocalTime;
}

/** Drive `AgentRuntime` directly (deterministic with virtual time). */
export function createRuntimePort(options: PortOptions): AgentPort & { runtime: AgentRuntime } {
  const perception = createPerceptionStore({ appBlocklist: options.policy.appBlocklist, allowFrameStreaming: options.policy.allowFrameStreaming });
  const runtime = new AgentRuntime({
    sessionId: options.sessionId,
    workspaceId: options.workspaceId,
    planner: options.planner,
    perception,
    policy: options.policy,
    guard: options.guard,
    injection: options.injection,
    clock: options.time,
    timers: options.time,
    mode: options.mode,
    locale: options.locale,
    capabilities: { screenRecording: true, overlays: true },
    hooks: options.hooks,
    ...(options.config !== undefined ? { config: options.config } : {}),
    ...(options.localTime !== undefined ? { localTime: options.localTime } : {}),
  });
  return {
    kind: "runtime",
    runtime,
    send(message) {
      switch (message.type) {
        case "text.input":
          runtime.handle({ type: "text.input", utteranceId: message.payload.utteranceId, text: message.payload.text });
          return;
        case "audio.control":
          if (message.payload.event === "vad.start") runtime.handle({ type: "speech.start", utteranceId: message.payload.utteranceId ?? "vad", at: message.payload.at });
          return;
        case "observation.ax":
          runtime.handle({ type: "observation.ax", payload: message.payload });
          return;
        case "observation.dom":
          runtime.handle({ type: "observation.dom", payload: message.payload });
          return;
        case "observation.settled":
          runtime.handle({ type: "observation.settled", payload: message.payload });
          return;
        case "action.result":
          runtime.handle({ type: "action.result", payload: message.payload });
          return;
        case "confirmation.response":
          runtime.handle({ type: "confirmation.response", payload: message.payload });
          return;
        case "injection.response":
          runtime.handle({ type: "injection.response", payload: message.payload });
          return;
        case "user.takeover": {
          const p = message.payload;
          runtime.handle({ type: "user.takeover", source: p.source, at: p.at, ...(p.haltLatencyMs !== undefined ? { haltLatencyMs: p.haltLatencyMs } : {}) });
          return;
        }
        case "user.resume":
          runtime.handle({ type: "user.resume", at: message.payload.at });
          return;
        case "user.stop":
          runtime.handle({ type: "user.stop", at: message.payload.at });
          return;
        case "mode.set":
          runtime.handle({ type: "mode.set", mode: message.payload.mode });
          return;
        case "locale.set":
          runtime.handle({ type: "locale.set", locale: message.payload.locale });
          return;
        default:
          // Frame metadata goes through frame(); recipes are out of scope for the benchmark.
          return;
      }
    },
    frame(meta, jpeg) {
      runtime.handle({ type: "observation.frame", meta, jpeg });
    },
    voice(event) {
      switch (event.type) {
        case "speech_start":
          runtime.handle({ type: "speech.start", utteranceId: event.utteranceId, at: event.at, ...(event.bargeIn !== undefined ? { bargeIn: event.bargeIn } : {}) });
          return;
        case "transcript.partial":
          runtime.handle({
            type: "transcript.partial",
            utteranceId: event.utteranceId,
            text: event.text,
            ...(event.stablePrefix !== undefined ? { stablePrefix: event.stablePrefix } : {}),
            ...(event.paused === true ? { paused: true } : {}),
            ...(event.lang !== undefined ? { lang: event.lang } : {}),
          });
          return;
        case "transcript.final":
          runtime.handle({ type: "transcript.final", utteranceId: event.utteranceId, text: event.text, lang: event.lang, endOfSpeechAt: event.endOfSpeechAt });
          return;
        case "error":
          return;
      }
    },
    onCommand(listener) {
      runtime.onCommand((command) => listener(command as unknown as PortCommand));
    },
    async close() {
      runtime.close();
    },
  };
}

/** Voice session fed by the harness instead of a microphone. */
class SimulatedVoiceSession implements VoiceSession {
  readonly #queue: VoiceEvent[] = [];
  #wake: (() => void) | undefined;
  #closed = false;
  #say = 0;
  readonly #emit: (command: PortCommand) => void;

  constructor(emit: (command: PortCommand) => void) {
    this.#emit = emit;
  }

  readonly events: AsyncIterable<VoiceEvent> = {
    [Symbol.asyncIterator]: () => ({
      next: async (): Promise<IteratorResult<VoiceEvent>> => {
        for (;;) {
          const event = this.#queue.shift();
          if (event !== undefined) return { value: event, done: false };
          if (this.#closed) return { value: undefined, done: true };
          await new Promise<void>((resolve) => (this.#wake = resolve));
        }
      },
    }),
  };

  push(event: VoiceEvent): void {
    this.#queue.push(event);
    const wake = this.#wake;
    this.#wake = undefined;
    wake?.();
  }

  handleAudioControl(): void {}
  handleAudioFrame(): void {}

  speak(text: string, options: { lang: "en" | "tr"; actionId?: string; interruptible?: boolean }): { utteranceId: string; done: Promise<void> } {
    const utteranceId = `say-${++this.#say}`;
    this.#emit({ type: "agent.say", payload: { utteranceId, text, lang: options.lang, interruptible: options.interruptible ?? true, ...(options.actionId !== undefined ? { actionId: options.actionId } : {}) } });
    return { utteranceId, done: Promise.resolve() };
  }

  cancelSpeech(utteranceId?: string): void {
    this.#emit({ type: "agent.say.cancel", payload: utteranceId !== undefined ? { utteranceId } : {} });
  }

  setLocale(): void {}

  async close(): Promise<void> {
    this.#closed = true;
    this.#wake?.();
  }
}

/** Workspace used for benchmark sessions (no secrets; the planner is injected directly). */
export function evalWorkspace(id: string, now: number): Workspace {
  return {
    id,
    name: "Freefall benchmark",
    plan: "business",
    region: "uk",
    defaultLocale: "auto",
    createdAt: now,
    updatedAt: now,
    modelConfig: {
      planner: { provider: "injected", model: "benchmark-planner", hosting: "cloud" },
      guard: { provider: "rules", model: "deterministic", hosting: "on_device" },
      voice: { provider: "simulated", model: "transcript", hosting: "on_device" },
    },
  };
}

/** Drive `createAgentSession` (the gateway port). Requires real time. */
export function createSessionPort(options: PortOptions): AgentPort {
  if (options.time.kind !== "real") throw new Error("the session port runs agent-core's own timers and needs real time");
  const listeners: ((command: PortCommand) => void)[] = [];
  const emit = (command: PortCommand): void => {
    for (const listener of listeners) listener(command);
  };
  const voice = new SimulatedVoiceSession(emit);
  const out: OutboundChannel = {
    send: (type, payload) => emit({ type, payload: payload as Record<string, unknown> }),
    sendMedia: () => undefined,
  };
  const now = options.time.now();
  const ctx: SessionContext = {
    sessionId: options.sessionId,
    userId: "eval-user",
    workspace: evalWorkspace(options.workspaceId, now),
    policy: options.policy,
    locale: options.locale,
    mode: options.mode,
    client: { platform: "macos", appVersion: "eval", osVersion: "14.6", display: { w: 1440, h: 900, scale: 2 } },
    capabilities: {
      accessibility: true,
      screenRecording: true,
      microphone: true,
      browserExtension: { available: true, browsers: ["chrome"] },
      axDiff: true,
      audioOutput: true,
      overlays: true,
      scripts: false,
      maxFps: 10,
    },
    plan: { tier: "business", minutesUsed: 0, minutesIncluded: 6000, percentUsed: 0 },
    startedAt: now,
  };
  const unused = (what: string) => (): never => {
    throw new Error(`${what} is not used by the benchmark`);
  };
  const usageSummary = { workspaceId: options.workspaceId, plan: "business" as const, periodStart: now, periodEnd: now + 30 * 86_400_000, activeMinutes: 0, includedMinutes: 6000, percentUsed: 0, warningsSent: [], exhausted: false };
  const deps: AgentDependencies = {
    providers: { llm: unused("providers.llm"), stt: unused("providers.stt"), tts: unused("providers.tts") },
    guard: options.guard,
    injection: options.injection,
    createPerception: () => createPerceptionStore({ appBlocklist: options.policy.appBlocklist, allowFrameStreaming: options.policy.allowFrameStreaming }),
    createVoice: () => voice,
    usage: { checkQuota: async () => ({ allowed: true, summary: usageSummary }), recordActivity: async () => [], summary: async () => usageSummary },
    history: {
      append: async () => undefined,
      upsertSession: async () => undefined,
      listSessions: async () => ({ sessions: [] }),
      getLog: async () => [],
      deleteSession: async () => undefined,
      deleteAll: async () => undefined,
      purgeExpired: async () => 0,
    },
    audit: { append: async () => undefined, query: async () => ({ records: [] }), export: async function* () {} },
    telemetry: { record: () => undefined, start: () => () => undefined, flush: async () => undefined },
    recipes: { list: async () => [], get: async () => undefined, findByName: async () => undefined, save: async () => undefined, delete: async () => undefined },
    clock: options.time,
  };
  const session = createAgentSession(ctx, out, deps, {
    planner: options.planner,
    hooks: options.hooks,
    sendSessionEnded: true,
    ...(options.config !== undefined ? { config: options.config } : {}),
  });
  let seq = 0;
  const report = (error: unknown): void => options.hooks.onError?.("session.handleMessage", error);
  const envelope = (type: string, payload: unknown): ClientMessage =>
    ({ type, seq: ++seq, ts: options.time.now(), sessionId: options.sessionId, payload }) as unknown as ClientMessage;
  return {
    kind: "session",
    send(message) {
      session.handleMessage(envelope(message.type, message.payload)).catch(report);
    },
    frame(meta, jpeg) {
      session.handleMessage(envelope("observation.frame.meta", { frame: meta })).catch(report);
      session.handleMedia({ kind: MediaKind.VIDEO_JPEG, flags: 0, streamId: 1, seq: meta.frameSeq, timestamp: meta.capturedAt, payload: jpeg });
    },
    voice(event) {
      voice.push(event);
    },
    onCommand(listener) {
      listeners.push(listener);
    },
    async close() {
      await session.close("user_stop");
      await voice.close();
    },
  };
}
