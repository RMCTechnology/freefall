/**
 * `createAgentSession`: the `AgentSession` port for the gateway.
 *
 * Wires one {@link AgentRuntime} to a client connection: protocol messages
 * and voice events become runtime events; runtime commands become protocol
 * messages (speech goes through the voice session). Metering, the session
 * log, audit records and telemetry are adapted from the runtime's hooks to
 * the injected ports. Screen frames and audio are only ever held in memory.
 */
import {
  MediaKind,
  type AgentDependencies,
  type AgentSession,
  type AgentSessionFactory,
  type ClientMessage,
  type FrameMeta,
  type LlmProvider,
  type MediaFrame,
  type ModelRef,
  type OutboundChannel,
  type PerceptionStore,
  type SessionContext,
  type SessionEndReason,
  type VoiceSession,
} from "@freefall/protocol";
import type { ChatProvider } from "@freefall/providers";
import { redact, type AppConfirmationRule } from "@freefall/safety";
import type { PlannerModel } from "./planner.ts";
import { AgentRuntime } from "./runtime.ts";
import type { AgentCommand, AgentConfig, AgentHooks, AgentSpan, AuditEvent, HistoryRecord, TaskEndInfo } from "./types.ts";

/** Options for {@link createAgentSession} beyond the port's dependencies. */
export interface AgentSessionOptions {
  /** Planner model override; default: the workspace's configured planner from `deps.providers`. */
  planner?: PlannerModel;
  config?: Partial<AgentConfig>;
  appRules?: AppConfirmationRule[];
  /** Extra observers, called in addition to the built-in port adapters. */
  hooks?: AgentHooks;
  /** Send `session.ended` from `close()`. Default true. */
  sendSessionEnded?: boolean;
  /** Minimum gap between `UsageMeter.recordActivity` calls. Default 5000 ms. */
  meteringIntervalMs?: number;
  /** Receives client messages the agent does not handle itself (`recipe.*`). */
  onUnhandledMessage?: (message: ClientMessage) => void | Promise<void>;
}

/** The session object returned by {@link createAgentSession}. */
export interface FreefallAgentSession extends AgentSession {
  /** The underlying runtime (for the MCP server, recipes and diagnostics). */
  readonly runtime: AgentRuntime;
  readonly perception: PerceptionStore;
  /** Active minutes and action count so far. */
  stats(): { activeMinutes: number; actionCount: number };
}

const BUSY_STATES = new Set(["thinking", "acting", "awaiting_confirmation", "teaching"]);

function resolvePlanner(deps: AgentDependencies, ref: ModelRef): PlannerModel {
  // Prefer the rich streaming interface when the registry offers it (incremental tool calls, metrics).
  const rich = deps.providers as { chat?: (ref: ModelRef) => ChatProvider };
  if (typeof rich.chat === "function") return rich.chat(ref);
  const llm: LlmProvider = deps.providers.llm(ref);
  return llm;
}

/**
 * Create the agent session for one client connection.
 * Matches `AgentSessionFactory` (extra options are optional).
 */
export function createAgentSession(ctx: SessionContext, out: OutboundChannel, deps: AgentDependencies, options: AgentSessionOptions = {}): FreefallAgentSession {
  const clock = deps.clock;
  const perception = deps.createPerception();
  const base = { sessionId: ctx.sessionId, workspaceId: ctx.workspace.id, userId: ctx.userId };
  const historyEnabled = ctx.policy.retention.historyDays > 0;
  let recordSeq = 0;
  let closed = false;
  let firstInstruction: string | undefined;
  let lastOutcome: TaskEndInfo["outcome"] | undefined;

  const contain = (where: string, error: unknown): void => {
    try {
      options.hooks?.onError?.(where, error);
    } catch {
      // Observers must never break the session.
    }
  };
  const background = (where: string, work: () => Promise<unknown>): void => {
    try {
      work().catch((error: unknown) => contain(where, error));
    } catch (error) {
      contain(where, error);
    }
  };

  /* ----------------------------- metering ----------------------------- */
  let activeSince: number | undefined;
  let activeMs = 0;
  let lastMetered = Number.NEGATIVE_INFINITY;
  const meteringIntervalMs = options.meteringIntervalMs ?? 5_000;
  const meter = (at: number): void => {
    if (at - lastMetered < meteringIntervalMs) return;
    lastMetered = at;
    background("usage.recordActivity", async () => {
      const crossed = await deps.usage.recordActivity({ ...base, at });
      if (crossed.length === 0 || closed) return;
      const summary = await deps.usage.summary(ctx.workspace.id);
      for (const threshold of crossed) {
        out.send("usage.warning", { threshold, minutesUsed: summary.activeMinutes, minutesIncluded: summary.includedMinutes, periodEnd: summary.periodEnd });
      }
    });
  };

  /* ------------------------------ hooks ------------------------------- */
  const hooks: AgentHooks = {
    metering: {
      onActiveChange(active, at) {
        if (active && activeSince === undefined) activeSince = at;
        else if (!active && activeSince !== undefined) {
          activeMs += Math.max(0, at - activeSince);
          activeSince = undefined;
        }
        meter(at);
        options.hooks?.metering?.onActiveChange?.(active, at);
      },
      onActivity(at) {
        meter(at);
        options.hooks?.metering?.onActivity?.(at);
      },
    },
    telemetry: {
      span(span: AgentSpan) {
        deps.telemetry.record({
          traceId: ctx.sessionId,
          spanId: `${ctx.sessionId}-s${++recordSeq}`,
          name: span.name,
          startedAt: Math.max(0, Math.round(span.startedAt)),
          durationMs: span.durationMs,
          durations: span.durations ?? {},
          status: span.status,
          sessionId: ctx.sessionId,
          workspaceId: ctx.workspace.id,
          attributes: span.attributes ?? {},
        });
        options.hooks?.telemetry?.span(span);
      },
    },
    history: {
      record(entry: HistoryRecord) {
        if (entry.kind === "instruction" && firstInstruction === undefined) firstInstruction = redact(entry.text).slice(0, 200);
        if (historyEnabled) {
          background("history.append", () =>
            deps.history.append({
              id: `${ctx.sessionId}-h${++recordSeq}`,
              ...base,
              at: entry.at,
              kind: entry.kind,
              // Transcripts and descriptions may quote secrets the user dictated; mask them before storage.
              text: redact(entry.text).slice(0, 4000),
              ...(entry.lang !== undefined ? { lang: entry.lang } : {}),
              ...(entry.actionId !== undefined ? { actionId: entry.actionId } : {}),
              ...(entry.status !== undefined ? { status: entry.status } : {}),
            }),
          );
        }
        options.hooks?.history?.record(entry);
      },
    },
    audit: {
      audit(event: AuditEvent) {
        background("audit.append", () =>
          deps.audit.append({
            id: `${ctx.sessionId}-a${++recordSeq}`,
            workspaceId: ctx.workspace.id,
            userId: ctx.userId,
            sessionId: ctx.sessionId,
            at: event.at,
            kind: event.kind,
            actor: event.actor,
            summary: event.summary.slice(0, 500),
            ...(event.actionId !== undefined ? { actionId: event.actionId } : {}),
            ...(event.actionType !== undefined ? { actionType: event.actionType } : {}),
            ...(event.actionClass !== undefined ? { actionClass: event.actionClass } : {}),
            ...(event.riskCategory !== undefined ? { riskCategory: event.riskCategory as never } : {}),
            ...(event.bundleId !== undefined ? { bundleId: event.bundleId } : {}),
            metadata: event.metadata ?? {},
          }),
        );
        options.hooks?.audit?.audit(event);
      },
    },
    onTaskEnd(info) {
      lastOutcome = info.outcome;
      upsertSummary(false);
      options.hooks?.onTaskEnd?.(info);
    },
    onError: contain,
  };

  const runtime = new AgentRuntime({
    sessionId: ctx.sessionId,
    workspaceId: ctx.workspace.id,
    planner: options.planner ?? resolvePlanner(deps, ctx.workspace.modelConfig.planner),
    perception,
    policy: ctx.policy,
    guard: deps.guard,
    injection: deps.injection,
    clock,
    mode: ctx.mode,
    locale: ctx.locale,
    capabilities: { screenRecording: ctx.capabilities.screenRecording, overlays: ctx.capabilities.overlays },
    hooks,
    ...(options.appRules !== undefined ? { appRules: options.appRules } : {}),
    ...(options.config !== undefined ? { config: options.config } : {}),
    // The user's zone from the client, not the server's; the server's zone when the client sent none.
    ...(ctx.client.timeZone !== undefined ? { localTime: () => ({ at: clock.now(), timeZone: ctx.client.timeZone as string }) } : {}),
  });

  const stats = (): { activeMinutes: number; actionCount: number } => {
    const running = activeSince !== undefined ? Math.max(0, clock.now() - activeSince) : 0;
    return { activeMinutes: (activeMs + running) / 60_000, actionCount: runtime.snapshot().actionCount };
  };

  function upsertSummary(ended: boolean): void {
    if (!historyEnabled) return;
    const { activeMinutes, actionCount } = stats();
    background("history.upsertSession", () =>
      deps.history.upsertSession({
        ...base,
        startedAt: ctx.startedAt,
        ...(ended ? { endedAt: clock.now() } : {}),
        activeMinutes,
        title: firstInstruction ?? "Session",
        actionCount,
        outcome: !ended ? "in_progress" : lastOutcome === "completed" ? "completed" : lastOutcome === "failed" ? "failed" : "stopped",
      }),
    );
  }

  /* ------------------------------ voice ------------------------------- */
  let voice: VoiceSession | undefined;
  try {
    voice = deps.createVoice(ctx, out);
  } catch (error) {
    contain("createVoice", error); // Text-only session.
  }

  const onCommand = (command: AgentCommand): void => {
    switch (command.type) {
      case "agent.say": {
        const { utteranceId, text, lang, interruptible, actionId } = command.payload;
        if (voice !== undefined) {
          const spoken = voice.speak(text, { lang, interruptible, ...(actionId !== undefined ? { actionId } : {}) });
          spoken.done.catch((error: unknown) => contain("voice.speak", error));
        } else {
          out.send("agent.say", { utteranceId, text, lang, interruptible, ...(actionId !== undefined ? { actionId } : {}) });
        }
        break;
      }
      case "agent.say.cancel":
        if (voice !== undefined) voice.cancelSpeech(command.payload.utteranceId);
        else if (command.payload.utteranceId !== undefined) out.send("agent.say.cancel", { utteranceId: command.payload.utteranceId });
        break;
      case "agent.state":
        voice?.setActing?.(BUSY_STATES.has(command.payload.state));
        out.send("agent.state", command.payload);
        break;
      case "action.request":
        out.send("action.request", command.payload);
        break;
      case "action.cancel":
        out.send("action.cancel", command.payload);
        break;
      case "plan.update":
        out.send("plan.update", command.payload);
        break;
      case "perception.request":
        out.send("perception.request", command.payload);
        break;
      case "overlay.show":
        out.send("overlay.show", command.payload);
        break;
      case "overlay.clear":
        out.send("overlay.clear", command.payload);
        break;
      case "guard.veto":
        out.send("guard.veto", command.payload);
        break;
      case "injection.alert":
        out.send("injection.alert", command.payload);
        break;
      case "confirmation.resolve":
        out.send("confirmation.resolve", command.payload);
        break;
    }
  };
  runtime.onCommand((command) => {
    try {
      onCommand(command);
    } catch (error) {
      contain(`send:${command.type}`, error);
    }
  });

  if (voice !== undefined) {
    const events = voice.events;
    background("voice.events", async () => {
      for await (const event of events) {
        if (closed) return;
        switch (event.type) {
          case "speech_start":
            // The runtime decides from its own state whether this is a barge-in.
            runtime.handle({ type: "speech.start", utteranceId: event.utteranceId, at: event.at });
            break;
          case "transcript.partial":
            runtime.handle({
              type: "transcript.partial",
              utteranceId: event.utteranceId,
              text: event.text,
              ...(event.stablePrefix !== undefined ? { stablePrefix: event.stablePrefix } : {}),
              ...(event.paused === true ? { paused: true } : {}),
              ...(event.lang !== undefined ? { lang: event.lang } : {}),
            });
            break;
          case "transcript.final":
            runtime.handle({ type: "transcript.final", utteranceId: event.utteranceId, text: event.text, lang: event.lang, endOfSpeechAt: event.endOfSpeechAt });
            break;
          case "error":
            contain("voice", new Error(`${event.error.provider}: ${event.error.code}`));
            break;
        }
      }
    });
  }

  upsertSummary(false);
  background("audit.append", () =>
    deps.audit.append({ id: `${ctx.sessionId}-a${++recordSeq}`, workspaceId: ctx.workspace.id, userId: ctx.userId, sessionId: ctx.sessionId, at: clock.now(), kind: "session.started", actor: "user", summary: `session started in ${ctx.mode} mode`, metadata: { platform: ctx.client.platform } }),
  );

  let pendingFrameMeta: FrameMeta | undefined;

  return {
    runtime,
    perception,
    stats,

    async handleMessage(message: ClientMessage): Promise<void> {
      if (closed) return;
      switch (message.type) {
        case "text.input":
          runtime.handle({ type: "text.input", utteranceId: message.payload.utteranceId, text: message.payload.text });
          break;
        case "audio.control":
          if (voice !== undefined) voice.handleAudioControl(message.payload);
          else if (message.payload.event === "vad.start") {
            runtime.handle({ type: "speech.start", utteranceId: message.payload.utteranceId ?? `vad-${message.seq}`, at: message.payload.at });
          }
          break;
        case "observation.ax":
          runtime.handle({ type: "observation.ax", payload: message.payload });
          break;
        case "observation.dom":
          runtime.handle({ type: "observation.dom", payload: message.payload });
          break;
        case "observation.frame.meta":
          pendingFrameMeta = message.payload.frame;
          break;
        case "observation.settled":
          runtime.handle({ type: "observation.settled", payload: message.payload });
          break;
        case "action.result":
          runtime.handle({ type: "action.result", payload: message.payload });
          break;
        case "confirmation.response":
          runtime.handle({ type: "confirmation.response", payload: message.payload });
          break;
        case "injection.response":
          runtime.handle({ type: "injection.response", payload: message.payload });
          break;
        case "user.takeover":
          runtime.handle({
            type: "user.takeover",
            source: message.payload.source,
            at: message.payload.at,
            ...(message.payload.haltLatencyMs !== undefined ? { haltLatencyMs: message.payload.haltLatencyMs } : {}),
          });
          voice?.cancelSpeech();
          break;
        case "user.resume":
          runtime.handle({ type: "user.resume", at: message.payload.at });
          break;
        case "user.stop":
          runtime.handle({ type: "user.stop", at: message.payload.at });
          voice?.cancelSpeech();
          break;
        case "mode.set":
          runtime.handle({ type: "mode.set", mode: message.payload.mode });
          break;
        case "locale.set":
          runtime.handle({ type: "locale.set", locale: message.payload.locale });
          voice?.setLocale(message.payload.locale);
          break;
        case "recipe.list":
        case "recipe.save":
        case "recipe.run":
        case "recipe.delete":
          if (options.onUnhandledMessage !== undefined) await options.onUnhandledMessage(message);
          else {
            out.send("error", { code: "unsupported_message", message: `${message.type} is not handled by this session`, retryable: false, relatesToSeq: message.seq, requestId: message.payload.requestId });
          }
          break;
        case "session.start":
        case "session.resume":
          // Handled by the gateway before the session exists.
          break;
      }
    },

    handleMedia(frame: MediaFrame): void {
      if (closed) return;
      if (frame.kind === MediaKind.AUDIO_IN) {
        voice?.handleAudioFrame(frame);
      } else if (frame.kind === MediaKind.VIDEO_JPEG) {
        const meta = pendingFrameMeta;
        pendingFrameMeta = undefined;
        // A frame without metadata cannot be placed on screen; drop it.
        if (meta !== undefined) runtime.handle({ type: "observation.frame", meta, jpeg: frame.payload });
      }
    },

    suspend(): void {
      runtime.suspend();
      voice?.cancelSpeech();
    },

    resume(): void {
      runtime.resumeTransport();
    },

    async close(reason: SessionEndReason): Promise<void> {
      if (closed) return;
      const now = clock.now();
      runtime.close();
      if (activeSince !== undefined) {
        activeMs += Math.max(0, now - activeSince);
        activeSince = undefined;
      }
      closed = true;
      const { activeMinutes, actionCount } = stats();
      if (voice !== undefined) {
        try {
          await voice.close();
        } catch (error) {
          contain("voice.close", error);
        }
      }
      upsertSummary(true);
      background("audit.append", () =>
        deps.audit.append({ id: `${ctx.sessionId}-a${++recordSeq}`, workspaceId: ctx.workspace.id, userId: ctx.userId, sessionId: ctx.sessionId, at: now, kind: "session.ended", actor: "system", summary: `session ended: ${reason}`, metadata: { reason, actionCount } }),
      );
      if (options.sendSessionEnded !== false) {
        try {
          out.send("session.ended", { reason, activeMinutes, actionCount });
        } catch (error) {
          contain("send:session.ended", error);
        }
      }
      try {
        await deps.telemetry.flush();
      } catch (error) {
        contain("telemetry.flush", error);
      }
    },
  };
}

/** Bind options once and get a plain `AgentSessionFactory` for the gateway. */
export function createAgentSessionFactory(options: AgentSessionOptions = {}): AgentSessionFactory {
  return (ctx, out, deps) => createAgentSession(ctx, out, deps, options);
}
