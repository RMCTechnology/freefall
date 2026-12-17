/**
 * The real gateway in-process with mock models, wired for many concurrent
 * sessions:
 *
 * - planner: a {@link RoutingPlanner} that picks the scripted policy of the
 *   session named in the request's `sessionId` label, adds the configured
 *   latency, records timings and checks that the prompt only ever contains
 *   the marker of its own session (cross-session leakage);
 * - voice: one {@link ScriptedSttProvider} per user (the shared FIFO of
 *   `startLocalGateway` cannot serve concurrent speakers).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockProvider, type ChatProvider, type ChatRequest, type ChatStreamEvent, type MockTurn } from "@freefall/providers";
import { MockTtsProvider } from "@freefall/providers";
import { createVoiceSessionFactory } from "@freefall/voice";
import type { LogFields, Logger } from "@freefall/gateway";
import { ScriptedSttProvider, startLocalGateway, type LocalGateway, type LocalGatewayOptions } from "@freefall/sim-client";
import type { ScriptedPolicy } from "@freefall/eval";

/** One planner stream, as the gateway saw it. */
export interface PlannerCall {
  /** `performance.now()` when the gateway asked the planner. */
  start: number;
  /** When the last content event (text or tool call piece) was produced. */
  lastContent?: number;
  /** When the stream ended. */
  end?: number;
  cancelled: boolean;
  /** The turn asked for a fresh observation (`request_frames`); the agent then waits for the client, up to its observation timeout. */
  requestsObservation?: boolean;
}

/** What the planner needs to know about one session. */
export interface SessionHolder {
  marker: string;
  provider: ChatProvider | undefined;
  calls: PlannerCall[];
}

export interface MarkerViolation {
  sessionId: string;
  expected: string;
  seen: string[];
}

const MARKER_RE = /LTMK-\d+-\d+/g;

/** Planner that serves every session from its own scripted policy. */
export class RoutingPlanner implements ChatProvider {
  readonly provider = "mock";
  readonly model = "mock-planner";
  readonly holders = new Map<string, SessionHolder>();
  readonly violations: MarkerViolation[] = [];
  orphanCalls = 0;
  /** Time spent scanning prompts for foreign markers (harness cost, not gateway cost). */
  scanMs = 0;
  scans = 0;
  /** Prompts that contained their own session's marker (proves the scan can see the instruction). */
  ownMarkerSeen = 0;

  constructor(private readonly scanPrompts: boolean) {}

  register(sessionId: string, holder: SessionHolder): void {
    this.holders.set(sessionId, holder);
  }

  unregister(sessionId: string): void {
    this.holders.delete(sessionId);
  }

  stream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatStreamEvent> {
    const sessionId = request.labels?.["sessionId"] ?? "";
    const holder = this.holders.get(sessionId);
    const inner = holder?.provider;
    if (holder === undefined || inner === undefined) {
      this.orphanCalls++;
      return (async function* (): AsyncGenerator<ChatStreamEvent> {})();
    }
    if (this.scanPrompts) {
      const t = performance.now();
      const seen = new Set(JSON.stringify(request.messages).match(MARKER_RE) ?? []);
      if (seen.delete(holder.marker)) this.ownMarkerSeen++;
      this.scans++;
      this.scanMs += performance.now() - t;
      if (seen.size > 0) this.violations.push({ sessionId, expected: holder.marker, seen: [...seen] });
    }
    const call: PlannerCall = { start: performance.now(), cancelled: false };
    holder.calls.push(call);
    const events = inner.stream(request, signal);
    return (async function* (): AsyncGenerator<ChatStreamEvent> {
      try {
        for await (const event of events) {
          if (event.type === "text.delta" || event.type === "tool_call.start" || event.type === "tool_call.delta") call.lastContent = performance.now();
          if (event.type === "tool_call.start" && event.name === "request_frames") call.requestsObservation = true;
          if (event.type === "done" && event.stopReason === "cancelled") call.cancelled = true;
          yield event;
        }
      } finally {
        call.end = performance.now();
        if (signal?.aborted === true) call.cancelled = true;
      }
    })();
  }
}

function sleepAbortable(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) return resolve(false);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * The mock planner for one task: the scripted policy plus latency and a
 * session marker in its final summary.
 *
 * The policy is consulted *after* the first-token delay, like a model that
 * reads the screen when it answers: `ScriptedPolicy` reasons from what the
 * client has executed so far, and consulting it at the start of the turn would
 * race with the client still processing a barge-in's `action.cancel` (a real
 * model sees "cancel requested; it may or may not have run" and looks again).
 * `settled` additionally waits until the client's in-flight actions match the gateway's.
 */
export function plannerFor(policy: ScriptedPolicy, marker: string, latency: { ttftMs: number; interTokenMs: number }, settled: () => Promise<void>): ChatProvider {
  const model = "scripted-policy";
  return {
    provider: "mock",
    model,
    stream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatStreamEvent> {
      const cancelled = (): ChatStreamEvent => ({ type: "done", stopReason: "cancelled", usage: { inputTokens: 0, outputTokens: 0 }, metrics: { ttftMs: null, connectMs: 0, durationMs: 0, attempts: 1 }, provider: "mock", model });
      return (async function* (): AsyncGenerator<ChatStreamEvent> {
        const own = request.signal;
        const abort = own !== undefined && signal !== undefined ? AbortSignal.any([own, signal]) : (own ?? signal);
        if (!(await sleepAbortable(latency.ttftMs, abort))) return yield cancelled();
        await settled();
        if (abort?.aborted === true) return yield cancelled();
        const turn = policy.next(request);
        const marked: MockTurn = {
          ...turn,
          steps: turn.steps.map((step) => (step.type === "tool_call" && step.name === "done" && typeof step.arguments?.["summary"] === "string" ? { ...step, arguments: { ...step.arguments, summary: `${step.arguments["summary"]} [${marker}]` } } : step)),
        };
        const mock = new MockProvider({ model, interTokenLatencyMs: latency.interTokenMs, script: () => marked });
        yield* mock.stream(request, signal);
      })();
    },
  };
}

/** Gateway log records of warn and error level, counted by event (content-free ids and enums only). */
export class CaptureLogger implements Logger {
  readonly counts = new Map<string, { count: number; sample: LogFields | undefined }>();

  constructor(private readonly base: LogFields = {}) {}

  #note(level: string, event: string, fields?: LogFields): void {
    const key = `${level} ${event}`;
    const entry = this.counts.get(key);
    if (entry === undefined) this.counts.set(key, { count: 1, sample: { ...this.base, ...fields } });
    else entry.count++;
  }

  debug(): void {}
  info(): void {}
  warn(event: string, fields?: LogFields): void {
    this.#note("warn", event, fields);
  }
  error(event: string, fields?: LogFields): void {
    this.#note("error", event, fields);
  }
  child(fields: LogFields): Logger {
    const parent = this;
    return {
      debug() {},
      info() {},
      warn: (event, f) => parent.warn(event, { ...fields, ...f }),
      error: (event, f) => parent.error(event, { ...fields, ...f }),
      child: (more) => parent.child({ ...fields, ...more }),
    };
  }
}

export interface LoadGateway {
  local: LocalGateway;
  planner: RoutingPlanner;
  tts: MockTtsProvider;
  logger: CaptureLogger;
  /** Scripted STT of one user. */
  sttFor(userId: string): ScriptedSttProvider;
  /** Stop the gateway and remove its temporary data directory. */
  stop(): Promise<void>;
}

export interface LoadGatewayOptions {
  users: number;
  scanPrompts: boolean;
  /** `sqlite` (the gateway's default) in a temporary directory, or `memory`. */
  storage?: "memory" | "sqlite";
  config?: LocalGatewayOptions["config"];
}

export function userId(index: number): string {
  return `u${index}`;
}

/** Start the gateway for `users` seeded members of one workspace. */
export async function startLoadGateway(options: LoadGatewayOptions): Promise<LoadGateway> {
  const planner = new RoutingPlanner(options.scanPrompts);
  const stts = new Map<string, ScriptedSttProvider>();
  const sttFor = (id: string): ScriptedSttProvider => {
    let stt = stts.get(id);
    if (stt === undefined) {
      stt = new ScriptedSttProvider({ partials: true });
      stts.set(id, stt);
    }
    return stt;
  };
  const tts = new MockTtsProvider({ msPerChar: 2, chunkMs: 40 });
  const voice = createVoiceSessionFactory({ stt: (ctx) => sttFor(ctx.userId), tts });
  const users: Record<string, "member"> = {};
  for (let i = 0; i < options.users; i++) users[userId(i)] = "member";
  const logger = new CaptureLogger();
  const sqlite = options.storage === "sqlite";
  const dataDir = sqlite ? mkdtempSync(join(tmpdir(), "freefall-loadtest-")) : undefined;
  const local = await startLocalGateway({
    users,
    config: { ...(sqlite ? { storage: "sqlite" as const, dataDir: dataDir as string } : {}), ...options.config },
    // `startLocalGateway` always injects an in-memory usage store; undefined lets the gateway build the SQLite one.
    overrides: { logger, createVoice: (ctx, out) => voice(ctx, out), ...(sqlite ? { usageStore: undefined } : {}) },
  });
  // startLocalGateway built its registry around its own planner switch; route the mock planner model to ours.
  local.planner.use(planner);
  return {
    local,
    planner,
    tts,
    logger,
    sttFor,
    async stop() {
      await local.stop();
      if (dataDir !== undefined) rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
