/**
 * One client session on the gateway.
 *
 * A `GatewaySession` owns the agent session, envelope sequencing in both
 * directions, the outbound replay buffer and the resume token (NFR-06). It
 * outlives sockets: when the transport drops the session is suspended for
 * the resume window, and `session.resume` with the token and `lastSeq`
 * replays every unacknowledged message before a fresh `session.ready`.
 *
 * It also adapts the agent to the server packages: billing (active-minute
 * meter driven by `agent.state`, takeover and transport events; quota
 * warnings; hard stop), history and audit (through agent-core's hooks),
 * telemetry (handshake, reconnect and per-message spans) and recipes.
 *
 * Inbound messages and media are processed strictly in arrival order on one
 * serial queue. Media is never persisted.
 */
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { guardChatFn, guardEnrich, injectionModelFn, type FreefallAgentSession, type TaskEndInfo } from "@freefall/agent-core";
import { createPerceptionStore } from "@freefall/perception";
import {
  decodeClientMessage,
  decodeMediaFrame,
  DEFAULT_SESSION_LIMITS,
  encodeMediaFrame,
  encodeMessage,
  makeServerMessage,
  MAX_BINARY_FRAME_BYTES,
  MediaKind,
  ReplayBuffer,
  SeqCounter,
  SPAN_NAMES,
  type ActionGuard,
  type AgentDependencies,
  type AppPolicySnapshot,
  type ClientMessage,
  type ClientPayload,
  type ErrorCode,
  type InjectionDetector,
  type Locale,
  type MediaFrame,
  type OutboundChannel,
  type PlanState,
  type Policy,
  type ServerMessage,
  type ServerMessageType,
  type ServerPayloadInput,
  type SessionContext,
  type SessionEndReason,
  type UsageMeter,
  type UsageSummary,
  type UsageThreshold,
} from "@freefall/protocol";
import { configuredModel } from "@freefall/providers";
import { createActionGuard, createInjectionDetector, LlmGuard } from "@freefall/safety";
import { TASK_OUTCOME_SPAN } from "@freefall/telemetry";
import { createVoiceSessionFactory } from "@freefall/voice";
import { AccessError, type Principal } from "./access.ts";
import { errorFields, type Logger } from "./logger.ts";
import { COUNTERS } from "./metrics.ts";
import { effectivePolicy, mergePolicy } from "./policy.ts";
import type { WorkspaceProviders } from "./providers.ts";
import { RecipeHandler, TraceRecorder } from "./recipes.ts";
import type { GatewayServices } from "./services.ts";
import { CLOSE_NORMAL, CLOSE_SUPERSEDED, type Transport } from "./transport.ts";

/** Lifecycle of a gateway session. */
export type SessionState = "starting" | "active" | "suspended" | "ending" | "ended";

/** Close code used when the client's `seq` skips ahead: the client resumes and replays. */
export const CLOSE_SEQUENCE_GAP = 4102;

/** Max video frames per second accepted (FR-07 caps the stream at 10 fps; some slack for bursts). */
const MAX_VIDEO_FRAMES_PER_SECOND = 15;

/** Everything needed to start a session after a successful handshake. */
export interface GatewaySessionOptions {
  services: GatewayServices;
  principal: Principal;
  start: ClientPayload<"session.start">;
  sessionId: string;
  /** Workspace policy before merging with the client's app policy. */
  workspacePolicy: Policy;
  /** Plan and quota state from the handshake quota check. */
  plan: PlanState;
  /** Called once when the session has ended. */
  onEnded: (session: GatewaySession) => void;
  /** Called after the resume token changed (the manager re-indexes it). */
  onTokenRotated: (session: GatewaySession, previousToken: string) => void;
}

/** Result of {@link GatewaySession.resume}. */
export type ResumeResult = { ok: true } | { ok: false; reason: "ended" | "seq_ahead" | "replay_gap" };

interface BufferedMessage {
  seq: number;
  raw: string;
}

interface PendingSend {
  type: ServerMessageType;
  payload: unknown;
}

/** A fresh, unguessable resume token. */
export function newResumeToken(): string {
  return `rt_${randomBytes(32).toString("base64url")}`;
}

/** Plan state for `session.ready` from a usage summary. */
export function planStateFrom(summary: UsageSummary): PlanState {
  return { tier: summary.plan, minutesUsed: summary.activeMinutes, minutesIncluded: summary.includedMinutes, percentUsed: summary.percentUsed };
}

function spanName(type: string): string {
  return `gateway.in.${type.replace(/[^a-z0-9]+/g, "_")}`;
}

/** A client session hosted by the gateway. */
export class GatewaySession {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly ctx: SessionContext;
  /** The outbound channel handed to agent-core and the voice pipeline. */
  readonly channel: OutboundChannel;

  readonly #o: GatewaySessionOptions;
  readonly #services: GatewayServices;
  readonly #log: Logger;
  readonly #appPolicy: AppPolicySnapshot;
  #policy: Policy;
  #locale: Locale;
  #resumeToken: string;
  #state: SessionState = "starting";
  #transport: Transport | undefined;
  readonly #seq = new SeqCounter();
  readonly #replay: ReplayBuffer<BufferedMessage>;
  #lastClientSeq = 0;
  #agent: FreefallAgentSession | undefined;
  #recipes: RecipeHandler | undefined;
  #ready = false;
  readonly #preReady: PendingSend[] = [];
  #queue: Promise<void> = Promise.resolve();
  readonly #inflight = new Set<string>();
  readonly #trace = new TraceRecorder();
  #quotaBlocked = false;
  #ending: Promise<void> | undefined;
  #droppedAt: number | undefined;
  #lastActivity: number;
  #rateWindowStart = 0;
  #rateCount = 0;
  #videoCount = 0;
  #rateErrorSent = false;
  readonly #timers = new Set<NodeJS.Timeout>();
  #graceTimer: NodeJS.Timeout | undefined;
  #quotaTimer: NodeJS.Timeout | undefined;

  private constructor(options: GatewaySessionOptions, transport: Transport) {
    this.#o = options;
    this.#services = options.services;
    const { principal, start, sessionId } = options;
    this.id = sessionId;
    this.workspaceId = principal.workspace.id;
    this.userId = principal.claims.userId;
    this.#log = this.#services.logger.child({ sessionId, workspaceId: this.workspaceId });
    this.#transport = transport;
    this.#resumeToken = newResumeToken();
    this.#replay = new ReplayBuffer<BufferedMessage>(this.#services.config.replayBufferSize);
    this.#appPolicy = start.appPolicy;
    this.#policy = mergePolicy(options.workspacePolicy, start.appPolicy, start.capabilities);
    this.#locale = start.locale;
    const now = this.#services.clock.now();
    this.#lastActivity = now;
    this.ctx = {
      sessionId,
      userId: this.userId,
      workspace: principal.workspace,
      policy: this.#policy,
      locale: start.locale,
      mode: start.mode,
      client: start.client,
      capabilities: start.capabilities,
      plan: options.plan,
      startedAt: now,
    };
    this.channel = {
      send: (type, payload) => this.#send(type, payload),
      sendMedia: (frame) => this.#sendMedia(frame),
    };
  }

  /**
   * Create and start a session on `transport`: start metering, build the
   * agent session and send `session.ready`. Throws {@link AccessError} when
   * the agent cannot be built (e.g. a provider is not configured).
   */
  static async create(options: GatewaySessionOptions, transport: Transport): Promise<GatewaySession> {
    const session = new GatewaySession(options, transport);
    await session.#start();
    return session;
  }

  /** Current lifecycle state. */
  get state(): SessionState {
    return this.#state;
  }

  /** The current (single-use) resume token. */
  get resumeToken(): string {
    return this.#resumeToken;
  }

  /** The socket the session is attached to, if any. */
  get transport(): Transport | undefined {
    return this.#transport;
  }

  /** The agent session (for diagnostics and the MCP server). */
  get agent(): FreefallAgentSession | undefined {
    return this.#agent;
  }

  /** Highest client `seq` processed. */
  get lastClientSeq(): number {
    return this.#lastClientSeq;
  }

  /** Highest server `seq` sent. */
  get lastServerSeq(): number {
    return this.#seq.last;
  }

  /** The merged policy in force. */
  get policy(): Policy {
    return this.#policy;
  }

  /* ------------------------------------------------------------------ */
  /* Start-up                                                            */
  /* ------------------------------------------------------------------ */

  async #start(): Promise<void> {
    const { usage, logger } = this.#services;
    await usage.startSession({ workspaceId: this.workspaceId, userId: this.userId, sessionId: this.id, at: this.ctx.startedAt });
    try {
      const providers = this.#services.providers.forWorkspace(this.ctx.workspace, this.id);
      const deps = this.#dependencies(providers);
      this.#agent = this.#services.createAgent(this.ctx, this.channel, deps, {
        ...(this.#services.agentConfig !== undefined ? { config: this.#services.agentConfig } : {}),
        onUnhandledMessage: (message) => (RecipeHandler.handles(message) ? this.#recipes?.handle(message) : undefined),
        hooks: {
          onError: (where, error) => this.#log.warn("agent.error", { where, ...errorFields(error) }),
          onTaskEnd: (info) => this.#recordTaskOutcome(info),
        },
      });
    } catch (error) {
      await usage.stopSession(this.id).catch(() => undefined);
      logger.warn("session.agent_failed", { sessionId: this.id, ...errorFields(error) });
      const residency = error instanceof Error && error.name === "ResidencyViolationError";
      throw new AccessError(residency ? "forbidden" : "provider_unavailable", residency ? "Model configuration violates data residency." : "Model providers are not available.", !residency);
    }
    this.#recipes = new RecipeHandler({
      service: this.#services.recipes,
      audit: this.#services.history.audit,
      out: this.channel,
      actor: { workspaceId: this.workspaceId, userId: this.userId, role: this.#o.principal.role },
      sessionId: this.id,
      locale: () => this.#locale,
      trace: this.#trace,
      instruct: (text, utteranceId) => {
        this.#trace.instruction(text);
        this.#agent?.runtime.handle({ type: "text.input", utteranceId, text });
      },
      now: () => this.#services.clock.now(),
      onError: (where, error) => this.#log.warn("recipes.error", { where, ...errorFields(error) }),
    });
    this.#state = "active";
    this.#ready = true;
    this.#send("session.ready", this.#readyPayload(false, this.ctx.plan));
    for (const pending of this.#preReady.splice(0)) this.#send(pending.type, pending.payload as never);
    this.#startTimers();
    this.#log.info("session.started", { userId: this.userId, mode: this.ctx.mode, locale: this.ctx.locale, platform: this.ctx.client.platform });
  }

  #dependencies(providers: WorkspaceProviders): AgentDependencies {
    const s = this.#services;
    const usage = s.usage;
    const meter: UsageMeter = {
      checkQuota: (workspaceId, userId) => usage.checkQuota(workspaceId, userId),
      recordActivity: async (input) => {
        const crossed = await usage.recordActivity(input);
        // agent-core sends `usage.warning` for these itself; the gateway only enforces the hard stop.
        this.#onThresholds(crossed, false);
        return crossed;
      },
      summary: (workspaceId, seatId) => usage.summary(workspaceId, seatId),
    };
    const voiceFactory =
      s.createVoice !== undefined
        ? undefined
        : createVoiceSessionFactory({
            registry: providers,
            onTtsUnavailable: (error) => this.#log.warn("voice.tts_unavailable", { provider: error.provider, errorCode: error.code }),
          });
    return {
      providers,
      guard: this.#guard(providers),
      injection: this.#injection(providers),
      createPerception: () => createPerceptionStore(),
      createVoice: (ctx, out) => (s.createVoice !== undefined ? s.createVoice(ctx, out, providers) : voiceFactory!(ctx, out)),
      usage: meter,
      history: s.history.history,
      audit: s.history.audit,
      telemetry: s.telemetry,
      recipes: s.recipeStore,
      clock: s.clock,
    };
  }

  /** Rules plus the workspace's guard model; rules only when the model cannot be built. */
  #guard(providers: WorkspaceProviders): ActionGuard {
    try {
      const model = providers.chat(this.ctx.workspace.modelConfig.guard);
      return createActionGuard({
        enrich: guardEnrich,
        lang: () => (this.#locale === "tr" ? "tr" : "en"),
        model: new LlmGuard({
          complete: guardChatFn(model),
          onEvent: (event) => this.#log.debug("guard.event", { type: event.type, actionType: event.actionType, latencyMs: Math.round(event.latencyMs) }),
        }),
      });
    } catch (error) {
      this.#log.warn("guard.model_unavailable", errorFields(error));
      return createActionGuard({ enrich: guardEnrich });
    }
  }

  /** Heuristic injection detector plus the workspace's classifier model when available. */
  #injection(providers: WorkspaceProviders): InjectionDetector {
    try {
      const model = providers.chat(configuredModel(this.ctx.workspace, "injection"));
      return createInjectionDetector({ model: injectionModelFn(model), onModelError: () => this.#log.debug("injection.model_error") });
    } catch (error) {
      this.#log.warn("injection.model_unavailable", errorFields(error));
      return createInjectionDetector();
    }
  }

  #readyPayload(resumed: boolean, plan: PlanState): ServerPayloadInput<"session.ready"> {
    const caps = this.ctx.capabilities;
    return {
      sessionId: this.id,
      resumeToken: this.#resumeToken,
      resumed,
      lastClientSeq: this.#lastClientSeq,
      limits: {
        ...DEFAULT_SESSION_LIMITS,
        maxFps: Math.max(DEFAULT_SESSION_LIMITS.minFps, Math.min(DEFAULT_SESSION_LIMITS.maxFps, caps.maxFps)),
        maxBinaryFrameBytes: MAX_BINARY_FRAME_BYTES,
        resumeWindowMs: this.#services.config.resumeWindowMs,
      },
      plan,
      policy: effectivePolicy(this.#policy),
      mode: this.#agent?.runtime.mode ?? this.ctx.mode,
      locale: this.#locale,
    };
  }

  #startTimers(): void {
    const { config } = this.#services;
    const idleCheck = setInterval(() => {
      if (this.#state === "active" && this.#services.clock.now() - this.#lastActivity >= config.idleTimeoutMs) void this.end("idle_timeout");
    }, Math.min(60_000, Math.max(1_000, Math.floor(config.idleTimeoutMs / 4))));
    const meterFlush = setInterval(() => {
      if (this.#state !== "active" && this.#state !== "suspended") return;
      this.#services.usage
        .recordActivity({ workspaceId: this.workspaceId, userId: this.userId, sessionId: this.id, at: this.#services.clock.now() })
        .then((crossed) => this.#onThresholds(crossed, true))
        .catch((error: unknown) => this.#log.warn("usage.flush_failed", errorFields(error)));
    }, config.meteringFlushMs);
    for (const t of [idleCheck, meterFlush]) {
      t.unref();
      this.#timers.add(t);
    }
  }

  #touch(): void {
    this.#lastActivity = this.#services.clock.now();
  }

  /* ------------------------------------------------------------------ */
  /* Outbound                                                            */
  /* ------------------------------------------------------------------ */

  #send<T extends ServerMessageType>(type: T, payload: ServerPayloadInput<T>): void {
    if (this.#state === "ended") return;
    if (!this.#ready) {
      this.#preReady.push({ type, payload });
      return;
    }
    if (type === "action.request" && this.#quotaBlocked) {
      // Hard stop (FR-19): no new action reaches the client once the quota and grace are spent.
      this.#log.info("quota.action_refused");
      void this.end("quota_exhausted");
      return;
    }
    let message: ServerMessage;
    try {
      message = makeServerMessage(type, payload, { seq: this.#seq.last + 1, ts: this.#services.clock.now(), sessionId: this.id, ack: this.#lastClientSeq });
    } catch (error) {
      // Never put an invalid message on the wire (and never burn a seq for it).
      this.#log.error("outbound.invalid", { type, ...errorFields(error) });
      return;
    }
    this.#seq.next();
    this.#observe(message);
    const raw = encodeMessage(message);
    this.#replay.push({ seq: message.seq, raw });
    this.#write(raw);
  }

  #write(raw: string): void {
    const transport = this.#transport;
    if (transport === undefined || this.#state === "suspended" || this.#state === "starting") return;
    transport.sendText(raw);
    this.#services.metrics.inc("messages_out_total");
    if (transport.bufferedAmount > this.#services.config.socketHardLimitBytes) {
      // The client stopped reading. Drop the socket; it can resume and get a replay.
      this.#services.metrics.inc("sockets_dropped_slow_total");
      this.#log.warn("transport.slow_consumer", { bufferedBytes: transport.bufferedAmount });
      transport.terminate();
    }
  }

  #sendMedia(frame: Omit<MediaFrame, "flags"> & { flags?: number }): void {
    const transport = this.#transport;
    const metrics = this.#services.metrics;
    if (transport === undefined || this.#state !== "active" || !this.#ready) {
      metrics.inc("media_frames_dropped_total", { reason: "detached" });
      return;
    }
    if (transport.bufferedAmount > this.#services.config.mediaHighWaterBytes) {
      // Real-time audio: late audio is worse than a gap. Control messages are never dropped.
      metrics.inc("media_frames_dropped_total", { reason: "backpressure" });
      return;
    }
    let bytes: Uint8Array;
    try {
      bytes = encodeMediaFrame(frame);
    } catch (error) {
      this.#log.error("outbound.media_invalid", errorFields(error));
      return;
    }
    transport.sendBinary(bytes);
    metrics.inc("media_frames_out_total");
  }

  /**
   * One `task.outcome` span per finished task: the input of the task
   * success-rate SLO. Content-free: outcome, counts and duration only.
   */
  #recordTaskOutcome(info: TaskEndInfo): void {
    const outcome = info.outcome === "completed" ? "success" : info.outcome === "failed" ? "failure" : "aborted";
    const now = this.#services.clock.now();
    this.#services.telemetry.record({
      traceId: randomBytes(16).toString("hex"),
      spanId: randomBytes(8).toString("hex"),
      name: TASK_OUTCOME_SPAN,
      startedAt: Math.max(0, Math.round(now - info.durationMs)),
      durationMs: Math.max(0, info.durationMs),
      durations: {},
      status: info.outcome === "failed" ? "error" : "ok",
      sessionId: this.id,
      workspaceId: this.workspaceId,
      attributes: { outcome, stepCount: info.turns, actionCount: info.actions, mode: this.ctx.mode },
    });
    this.#services.metrics.inc(COUNTERS.tasks, { outcome });
  }

  /**
   * Keep the session for safety review (BRD: flagged items are retained
   * separately). The reason is a rule id or source, never screen or user text.
   */
  #flagForReview(reason: string): void {
    this.#services.history.history
      .flagSession(this.id, { reason, at: this.#services.clock.now() })
      .catch((error: unknown) => this.#log.debug("history.flag_skipped", errorFields(error)));
  }

  /** Side effects of outbound messages: metering, quota, trace, activity, safety flags. */
  #observe(message: ServerMessage): void {
    switch (message.type) {
      case "injection.alert":
        this.#flagForReview(`injection_alert:${message.payload.source}`);
        break;
      case "guard.veto":
        if (message.payload.ruleId === "injection.flagged_source" || message.payload.ruleId === "guard.model_veto" || message.payload.ruleId === "intent.contradicted") {
          this.#flagForReview(`guard_veto:${message.payload.ruleId}`);
        }
        break;
      case "agent.state":
        this.#services.usage
          .stateChanged(this.id, message.payload.state, this.#services.clock.now())
          .then((crossed) => this.#onThresholds(crossed, true))
          .catch((error: unknown) => this.#log.warn("usage.state_failed", errorFields(error)));
        break;
      case "action.request":
        this.#inflight.add(message.payload.actionId);
        this.#trace.request(message.payload, this.#agent?.perception);
        this.#touch();
        break;
      case "transcript.final":
        this.#trace.instruction(message.payload.text);
        this.#touch();
        break;
      default:
        break;
    }
  }

  #sendError(code: ErrorCode, message: string, extra: { relatesToSeq?: number; requestId?: string; retryable?: boolean; fatal?: boolean } = {}): void {
    this.#send("error", {
      code,
      message,
      retryable: extra.retryable ?? false,
      fatal: extra.fatal ?? false,
      ...(extra.relatesToSeq !== undefined ? { relatesToSeq: extra.relatesToSeq } : {}),
      ...(extra.requestId !== undefined ? { requestId: extra.requestId } : {}),
    });
  }

  /* ------------------------------------------------------------------ */
  /* Quota                                                               */
  /* ------------------------------------------------------------------ */

  #onThresholds(crossed: readonly UsageThreshold[], send: boolean): void {
    if (crossed.length === 0 || this.#state === "ended" || this.#state === "ending") return;
    const work = async (): Promise<void> => {
      if (send) {
        const { summary } = await this.#services.usage.checkQuota(this.workspaceId, this.userId);
        for (const threshold of crossed) {
          this.#send("usage.warning", { threshold, minutesUsed: summary.activeMinutes, minutesIncluded: summary.includedMinutes, periodEnd: summary.periodEnd });
        }
      }
      if (crossed.includes(100)) await this.#checkHardStop();
    };
    work().catch((error: unknown) => this.#log.warn("usage.threshold_failed", errorFields(error)));
  }

  async #checkHardStop(): Promise<void> {
    const status = await this.#services.usage.quotaStatus(this.workspaceId, this.userId);
    if (status.allowNewAction || this.#quotaBlocked) return;
    this.#quotaBlocked = true;
    this.#log.info("quota.exhausted", { inflight: this.#inflight.size });
    if (this.#inflight.size === 0) {
      void this.end("quota_exhausted");
      return;
    }
    // Let the current action finish within the grace window, then stop.
    const wait = Math.max(0, (status.graceEndsAt ?? this.#services.clock.now()) - this.#services.clock.now());
    this.#quotaTimer = setTimeout(() => void this.end("quota_exhausted"), wait);
    this.#quotaTimer.unref();
  }

  /* ------------------------------------------------------------------ */
  /* Inbound                                                             */
  /* ------------------------------------------------------------------ */

  /** Handle a JSON text frame from `transport`. */
  handleText(transport: Transport, data: string): void {
    if (transport !== this.#transport || this.#state !== "active") return;
    const metrics = this.#services.metrics;
    metrics.inc("messages_in_total");
    const decoded = decodeClientMessage(data);
    if (!decoded.ok) {
      const seq = decoded.header?.seq;
      if (seq !== undefined && seq === this.#lastClientSeq + 1) this.#lastClientSeq = seq;
      metrics.inc("messages_rejected_total", { reason: decoded.reason });
      if (decoded.reason === "unknown_type") this.#sendError("unsupported_message", decoded.error.slice(0, 1000), seq !== undefined ? { relatesToSeq: seq } : {});
      else this.#sendError("bad_request", `Invalid message: ${decoded.error}`.slice(0, 1000), seq !== undefined ? { relatesToSeq: seq } : {});
      return;
    }
    const message = decoded.message;
    if (message.type === "session.start" || message.type === "session.resume") {
      this.#sendError("bad_request", "Session already established.", { relatesToSeq: message.seq });
      return;
    }
    if (message.seq <= this.#lastClientSeq) {
      // Duplicate (e.g. a client replay overlapping what we already processed).
      metrics.inc("messages_rejected_total", { reason: "duplicate" });
      return;
    }
    if (message.seq !== this.#lastClientSeq + 1) {
      // A gap cannot be repaired on this socket: reset the transport; the client resumes
      // and replays everything after `session.ready.lastClientSeq`.
      metrics.inc("messages_rejected_total", { reason: "sequence_gap" });
      this.#log.warn("inbound.sequence_gap", { expected: this.#lastClientSeq + 1, got: message.seq });
      this.#sendError("bad_request", `Sequence gap: expected ${this.#lastClientSeq + 1}, got ${message.seq}. Reconnect and resume.`, { relatesToSeq: message.seq, retryable: true });
      transport.close(CLOSE_SEQUENCE_GAP, "sequence gap");
      this.detach(transport, "sequence_gap");
      return;
    }
    this.#lastClientSeq = message.seq;
    if (message.ack !== undefined) this.#replay.ack(message.ack);
    if (this.#rateLimited(message)) return;
    this.#enqueue(() => this.#dispatch(message));
  }

  /** Handle a binary media frame from `transport`. */
  handleBinary(transport: Transport, data: Buffer): void {
    if (transport !== this.#transport || this.#state !== "active") return;
    let frame: MediaFrame;
    try {
      frame = decodeMediaFrame(data, MAX_BINARY_FRAME_BYTES);
    } catch {
      this.#services.metrics.inc("messages_rejected_total", { reason: "bad_media" });
      this.#sendError("bad_request", "Invalid media frame.");
      return;
    }
    if (frame.kind === MediaKind.AUDIO_OUT) {
      this.#sendError("bad_request", "AUDIO_OUT frames are server-to-client only.");
      return;
    }
    if (frame.kind === MediaKind.VIDEO_JPEG) {
      this.#rollRateWindow();
      if (++this.#videoCount > MAX_VIDEO_FRAMES_PER_SECOND) {
        this.#services.metrics.inc("media_frames_dropped_total", { reason: "rate" });
        return;
      }
    }
    this.#services.metrics.inc("media_frames_in_total");
    this.#enqueue(() => this.#agent?.handleMedia(frame));
  }

  #rollRateWindow(): void {
    const now = this.#services.clock.now();
    if (now - this.#rateWindowStart >= 1_000) {
      this.#rateWindowStart = now;
      this.#rateCount = 0;
      this.#videoCount = 0;
      this.#rateErrorSent = false;
    }
  }

  /** Over the per-second budget, observations are dropped; control messages never are. */
  #rateLimited(message: ClientMessage): boolean {
    this.#rollRateWindow();
    this.#rateCount += 1;
    if (this.#rateCount <= this.#services.config.maxInboundMessagesPerSecond || !message.type.startsWith("observation.")) return false;
    this.#services.metrics.inc("messages_rejected_total", { reason: "rate_limited" });
    if (!this.#rateErrorSent) {
      this.#rateErrorSent = true;
      this.#sendError("rate_limited", "Too many observations; some were dropped.", { relatesToSeq: message.seq, retryable: true });
    }
    return true;
  }

  #enqueue(task: () => void | Promise<void>): void {
    this.#queue = this.#queue.then(task).catch((error: unknown) => {
      this.#log.error("inbound.failed", errorFields(error));
    });
  }

  /** Wait until every queued inbound message has been processed (tests, shutdown). */
  idle(): Promise<void> {
    return this.#queue;
  }

  async #dispatch(message: ClientMessage): Promise<void> {
    const agent = this.#agent;
    if (agent === undefined || this.#state === "ended" || this.#state === "ending") return;
    const started = performance.now();
    const at = this.#services.clock.now();
    switch (message.type) {
      case "text.input":
        this.#trace.instruction(message.payload.text);
        this.#touch();
        break;
      case "audio.control":
        if (message.payload.event === "vad.start") this.#touch();
        break;
      case "action.result":
        this.#inflight.delete(message.payload.actionId);
        this.#trace.result(message.payload);
        this.#touch();
        break;
      case "user.takeover":
        this.#touch();
        this.#meterEvent({ type: "takeover", at });
        break;
      case "user.resume":
        this.#touch();
        this.#meterEvent({ type: "takeover_end", at });
        break;
      case "locale.set":
        this.#locale = message.payload.locale;
        this.#touch();
        break;
      case "observation.ax":
      case "observation.dom":
      case "observation.frame.meta":
      case "observation.settled":
        break;
      default:
        this.#touch();
        break;
    }
    await agent.handleMessage(message);
    if (message.type === "user.stop") {
      await this.end("user_stop");
    } else if (message.type === "action.result" && this.#quotaBlocked && this.#inflight.size === 0) {
      void this.end("quota_exhausted");
    }
    this.#services.telemetry.recordDuration(spanName(message.type), performance.now() - started, { transport: "ws" });
  }

  #meterEvent(event: { type: "takeover" | "takeover_end" | "disconnect" | "reconnect"; at: number }): void {
    this.#services.usage
      .applyEvent(this.id, event)
      .then((crossed) => this.#onThresholds(crossed, true))
      .catch((error: unknown) => this.#log.warn("usage.event_failed", errorFields(error)));
  }

  /* ------------------------------------------------------------------ */
  /* Transport loss and resume (NFR-06)                                  */
  /* ------------------------------------------------------------------ */

  /** The transport closed or failed. The session stays resumable for the resume window. */
  detach(transport: Transport, reason: string): void {
    if (transport !== this.#transport) return;
    this.#transport = undefined;
    if (this.#state !== "active") return;
    this.#state = "suspended";
    this.#droppedAt = this.#services.clock.now();
    this.#agent?.suspend();
    this.#meterEvent({ type: "disconnect", at: this.#droppedAt });
    this.#graceTimer = setTimeout(() => void this.end("error"), this.#services.config.resumeWindowMs);
    this.#graceTimer.unref();
    this.#log.info("session.suspended", { reason });
  }

  /**
   * Attach a new transport after `session.resume`: replay every message after
   * `lastSeq` unchanged, then send `session.ready{resumed:true}` with a
   * rotated token and the highest client `seq` processed.
   */
  async resume(transport: Transport, lastSeq: number): Promise<ResumeResult> {
    if (this.#state === "ending" || this.#state === "ended" || this.#state === "starting") return { ok: false, reason: "ended" };
    if (lastSeq > this.#seq.last) return { ok: false, reason: "seq_ahead" };
    if (this.#replay.since(lastSeq) === undefined) return { ok: false, reason: "replay_gap" };
    let plan = this.ctx.plan;
    try {
      plan = planStateFrom((await this.#services.usage.checkQuota(this.workspaceId, this.userId)).summary);
    } catch (error) {
      this.#log.warn("usage.summary_failed", errorFields(error));
    }
    const status = this.#state as SessionState;
    if (status === "ending" || status === "ended") return { ok: false, reason: "ended" };
    const replay = this.#replay.since(lastSeq);
    if (replay === undefined) return { ok: false, reason: "replay_gap" };

    const previous = this.#transport;
    if (previous !== undefined && previous !== transport) {
      // A half-open socket is being replaced; the replay covers anything it lost.
      this.#transport = undefined;
      previous.close(CLOSE_SUPERSEDED, "superseded by resume");
    }
    if (this.#graceTimer !== undefined) clearTimeout(this.#graceTimer);
    this.#graceTimer = undefined;
    const wasSuspended = status === "suspended";
    const droppedAt = this.#droppedAt;
    this.#droppedAt = undefined;
    this.#transport = transport;
    this.#state = "active";

    for (const message of replay) transport.sendText(message.raw);
    const previousToken = this.#resumeToken;
    this.#resumeToken = newResumeToken();
    this.#o.onTokenRotated(this, previousToken);
    this.#send("session.ready", this.#readyPayload(true, plan));

    if (wasSuspended) {
      const now = this.#services.clock.now();
      this.#agent?.resume();
      this.#meterEvent({ type: "reconnect", at: now });
      if (droppedAt !== undefined) {
        this.#services.telemetry.recordDuration(SPAN_NAMES.reconnect, Math.max(0, now - droppedAt), { transport: "ws", resumed: true, count: replay.length });
      }
    }
    this.#touch();
    this.#services.metrics.inc("sessions_resumed_total");
    this.#log.info("session.resumed", { replayed: replay.length, lastSeq });
    return { ok: true };
  }

  /* ------------------------------------------------------------------ */
  /* Policy and end                                                      */
  /* ------------------------------------------------------------------ */

  /** Apply a changed workspace policy to the running agent (merged with the client's app policy). */
  applyWorkspacePolicy(policy: Policy): void {
    this.#policy = mergePolicy(policy, this.#appPolicy, this.ctx.capabilities);
    this.#agent?.runtime.setPolicy(this.#policy);
  }

  /**
   * End the session: close the agent (which sends `session.ended`), stop
   * metering, close the socket with 1000. Idempotent.
   */
  end(reason: SessionEndReason): Promise<void> {
    this.#ending ??= this.#end(reason);
    return this.#ending;
  }

  async #end(reason: SessionEndReason): Promise<void> {
    this.#state = "ending";
    for (const t of this.#timers) clearInterval(t);
    this.#timers.clear();
    if (this.#graceTimer !== undefined) clearTimeout(this.#graceTimer);
    if (this.#quotaTimer !== undefined) clearTimeout(this.#quotaTimer);
    let stats = { activeMinutes: 0, actionCount: 0 };
    if (this.#agent !== undefined) {
      try {
        stats = this.#agent.stats();
        await this.#agent.close(reason);
      } catch (error) {
        this.#log.error("agent.close_failed", errorFields(error));
      }
    }
    this.#state = "ended";
    try {
      await this.#services.usage.stopSession(this.id);
    } catch (error) {
      this.#log.warn("usage.stop_failed", errorFields(error));
    }
    const transport = this.#transport;
    this.#transport = undefined;
    transport?.close(CLOSE_NORMAL, reason);
    this.#services.metrics.inc("sessions_ended_total", { reason });
    this.#log.info("session.ended", { reason, actionCount: stats.actionCount, activeMinutes: Math.round(stats.activeMinutes * 100) / 100 });
    this.#o.onEnded(this);
  }
}
