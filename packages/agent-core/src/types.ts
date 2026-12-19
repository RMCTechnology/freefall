/**
 * Public event, command, hook and configuration types of the agent runtime.
 *
 * The runtime is transport-agnostic: it consumes {@link AgentEvent}s and
 * emits {@link AgentCommand}s. The gateway adapter (`createAgentSession`)
 * maps protocol messages to events and commands to protocol messages.
 */
import type {
  ActionResultBody,
  AgentStateValue,
  Attributes,
  AuditKind,
  ClientPayload,
  Clock,
  FrameMeta,
  Lang,
  Locale,
  ServerPayloadInput,
  SessionLogKind,
  SessionMode,
} from "@freefall/protocol";
import {
  DEFAULT_ACTION_TIMEOUT_MS,
  MAX_ACTIONS_PER_MINUTE,
} from "@freefall/protocol";

/* ------------------------------------------------------------------ */
/* Events (input)                                                      */
/* ------------------------------------------------------------------ */

/** Everything the runtime reacts to. */
export type AgentEvent =
  /** The user started speaking. `bargeIn` defaults to true while the agent is busy. */
  | { type: "speech.start"; utteranceId: string; at?: number; bargeIn?: boolean }
  /**
   * Interim transcript. `stablePrefix` is the part unlikely to change (FR-12). `paused` marks a pause in the
   * speech: `text` is everything said so far and may well be the whole instruction.
   */
  | { type: "transcript.partial"; utteranceId: string; text: string; stablePrefix?: string; paused?: boolean; lang?: Lang }
  /** Final transcript of one utterance. An empty text means the speech contained no words. */
  | { type: "transcript.final"; utteranceId: string; text: string; lang?: Lang; endOfSpeechAt?: number }
  /** Typed instruction (FR-05); handled exactly like a final transcript. */
  | { type: "text.input"; utteranceId: string; text: string; lang?: Lang }
  | { type: "observation.ax"; payload: ClientPayload<"observation.ax"> }
  | { type: "observation.dom"; payload: ClientPayload<"observation.dom"> }
  /** One screen frame. Held in memory only, never persisted (NFR-07). */
  | { type: "observation.frame"; meta: FrameMeta; jpeg: Uint8Array }
  | { type: "observation.settled"; payload: ClientPayload<"observation.settled"> }
  | { type: "action.result"; payload: ActionResultBody }
  | { type: "confirmation.response"; payload: ClientPayload<"confirmation.response"> }
  | { type: "injection.response"; payload: ClientPayload<"injection.response"> }
  /** Physical user input (FR-13). */
  | { type: "user.takeover"; source?: "mouse" | "keyboard"; at?: number; haltLatencyMs?: number }
  | { type: "user.resume"; at?: number }
  /** The user ended the session. */
  | { type: "user.stop"; at?: number }
  | { type: "mode.set"; mode: SessionMode }
  | { type: "locale.set"; locale: Locale };

/** Discriminator values of {@link AgentEvent}. */
export type AgentEventType = AgentEvent["type"];

/* ------------------------------------------------------------------ */
/* Commands (output)                                                   */
/* ------------------------------------------------------------------ */

/** Server message types the runtime emits verbatim as commands. */
export type WireCommandType =
  | "action.request"
  | "action.cancel"
  | "agent.state"
  | "plan.update"
  | "perception.request"
  | "overlay.show"
  | "overlay.clear"
  | "guard.veto"
  | "injection.alert"
  | "confirmation.resolve";

/** A command whose payload is exactly the payload of the server message of the same name. */
export type WireCommand = { [T in WireCommandType]: { type: T; payload: ServerPayloadInput<T> } }[WireCommandType];

/** The agent speaks. The voice pipeline turns this into `agent.say` plus audio. */
export interface SayCommand {
  type: "agent.say";
  payload: {
    /** Runtime-allocated id; a voice pipeline may replace it with its own. */
    utteranceId: string;
    text: string;
    lang: Lang;
    /** False only for safety prompts (confirmation, injection alert). */
    interruptible: boolean;
    actionId?: string;
  };
}

/** Stop agent speech (barge-in, takeover). Omitted id = everything. */
export interface SayCancelCommand {
  type: "agent.say.cancel";
  payload: { utteranceId?: string };
}

/** Everything the runtime asks the outside world to do. */
export type AgentCommand = WireCommand | SayCommand | SayCancelCommand;
/** Discriminator values of {@link AgentCommand}. */
export type AgentCommandType = AgentCommand["type"];
/** Narrow {@link AgentCommand} by type. */
export type AgentCommandOf<T extends AgentCommandType> = Extract<AgentCommand, { type: T }>;

/* ------------------------------------------------------------------ */
/* Timers                                                              */
/* ------------------------------------------------------------------ */

/** Timer facility injected next to the clock so tests can run on fake time. */
export interface TimerHost {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Timers backed by the global `setTimeout` (looked up per call so fake timers apply). */
export const systemTimers: TimerHost = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>),
};

export type { Clock };

/* ------------------------------------------------------------------ */
/* Hooks (metering, telemetry, history, audit)                         */
/* ------------------------------------------------------------------ */

/** Usage metering hook (FR-19). The gateway adapts it to the billing meter. */
export interface MeteringHook {
  /** The agent switched between active (thinking, acting, speaking, waiting on a confirmation) and idle. */
  onActiveChange?(active: boolean, at: number): void;
  /** A user or agent activity happened at `at` (instruction, action, speech). */
  onActivity?(at: number): void;
}

/** A finished, content-free span (NFR-12). */
export interface AgentSpan {
  name: string;
  startedAt: number;
  durationMs: number;
  status: "ok" | "error";
  durations?: Record<string, number>;
  attributes?: Attributes;
}

/** Telemetry hook. Spans never contain screen text or transcripts. */
export interface TelemetryHook {
  span(span: AgentSpan): void;
}

/** One line for the user-visible session log (FR-17). */
export interface HistoryRecord {
  at: number;
  kind: SessionLogKind;
  text: string;
  lang?: Lang;
  actionId?: string;
  status?: ActionResultBody["status"];
}

/** Session-log hook. */
export interface HistoryHook {
  record(entry: HistoryRecord): void;
}

/** One content-free audit event (FR-20). */
export interface AuditEvent {
  at: number;
  kind: AuditKind;
  actor: "user" | "agent" | "system";
  /** Content-free summary such as `click AXButton in com.apple.mail`. */
  summary: string;
  actionId?: string;
  actionType?: string;
  actionClass?: "read" | "reversible" | "irreversible";
  riskCategory?: string;
  bundleId?: string;
  metadata?: Attributes;
}

/** Audit hook. */
export interface AuditHook {
  audit(event: AuditEvent): void;
}

/** How a task ended. */
export type TaskOutcome = "completed" | "cancelled" | "failed";

/** Summary handed to {@link AgentHooks.onTaskEnd}. */
export interface TaskEndInfo {
  taskId: string;
  outcome: TaskOutcome;
  /** Machine-readable cause, e.g. `done`, `user_stop`, `denied`, `stuck`, `turn_limit`, `provider_error`. */
  reason: string;
  /** What the agent told the user, if anything. */
  summary?: string;
  /** The model provider's error when `reason` is `provider_error` (code and provider message, no screen content). */
  providerError?: { code: string; message: string; provider?: string };
  turns: number;
  actions: number;
  durationMs: number;
}

/** Optional observers. Every hook is called synchronously and must not throw. */
export interface AgentHooks {
  metering?: MeteringHook;
  telemetry?: TelemetryHook;
  history?: HistoryHook;
  audit?: AuditHook;
  /** A task reached a terminal state. */
  onTaskEnd?(info: TaskEndInfo): void;
  /** An internal error was contained (content-free description). */
  onError?(where: string, error: unknown): void;
}

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

/** Tunables of the runtime. All durations are milliseconds. */
export interface AgentConfig {
  /** Character budget of the rendered screen in one planner request (about 4 characters per token). */
  screenMaxChars: number;
  /** Planner turns kept verbatim in the context; older ones are summarised to one line per step. */
  historyTurns: number;
  /** One-line summaries of older steps kept in the context. */
  historySummaryLines: number;
  /** Planner output cap per turn. Thinking counts toward it on models that think before they answer. */
  plannerMaxTokens: number;
  plannerTemperature: number;
  /** Planner turns allowed per task before the agent gives up. */
  maxTurnsPerTask: number;
  /** Actions allowed per task. */
  maxActionsPerTask: number;
  /** Failed actions in a row before the agent reports it is stuck. */
  maxConsecutiveFailures: number;
  /** The same action on an unchanged screen this many times in a row means the agent is stuck. */
  maxRepeatedActions: number;
  /** Planner turns without any tool call or text before the agent gives up. */
  maxEmptyTurns: number;
  /** Retries of a planner turn after a retryable provider error. */
  plannerRetries: number;
  plannerRetryDelayMs: number;
  /** Enable planning on stable partial transcripts (FR-12). */
  speculative: boolean;
  /** Words a stable prefix needs before planning starts. */
  speculativeMinWords: number;
  /** Plan on the whole partial transcript when the speaker pauses, instead of waiting for the final one. */
  speculativeOnPause: boolean;
  /** Extra stable words that restart a speculative turn which has produced nothing yet. */
  speculativeRestartWords: number;
  /** Actions that may run before the instruction is final. */
  speculativeMaxActions: number;
  /** Action types that may run speculatively, if classed read or reversible and allowed without confirmation. */
  speculativeActionTypes: readonly string[];
  /** Batched (no-settle) actions that may be in flight at once (NFR-03). */
  pipelineDepth: number;
  /** Sliding-window cap on dispatched actions (NFR-03). */
  maxActionsPerMinute: number;
  /** Client-side timeout sent with each action. */
  actionTimeoutMs: number;
  /** Extra time the server waits for an `action.result` beyond the client timeout. */
  actionResultGraceMs: number;
  /** Budget for the injected guard on read and reversible actions; on overrun the deterministic verdict is used. */
  guardBudgetMs: number;
  /** Budget for the injected guard on irreversible actions; on overrun the action is blocked. */
  guardIrreversibleBudgetMs: number;
  /** How long an action waits for an injection scan that is still running. */
  injectionWaitMs: number;
  /** Extra time after a countdown confirmation before the server assumes the answer was lost. */
  confirmationGraceMs: number;
  /** How long an explicit confirmation waits for an answer. */
  explicitConfirmationTimeoutMs: number;
  /** After a barge-in with no usable transcript, resume the interrupted task after this long. */
  bargeInResumeMs: number;
  /** How long to wait for a requested snapshot or frame before planning without it. */
  observationWaitMs: number;
  /** Quiet time after the user acted in teaching mode before the next hint is planned. */
  teachSettleMs: number;
  /** Screen texts remembered for the derived-from-screen check. */
  maxScreenTexts: number;
}

/** Defaults tuned for the NFR-01/02/03 latency and throughput targets. */
export const DEFAULT_AGENT_CONFIG: AgentConfig = {
  screenMaxChars: 14_000,
  historyTurns: 6,
  historySummaryLines: 30,
  plannerMaxTokens: 4096,
  plannerTemperature: 0,
  maxTurnsPerTask: 40,
  maxActionsPerTask: 200,
  maxConsecutiveFailures: 3,
  maxRepeatedActions: 3,
  maxEmptyTurns: 2,
  plannerRetries: 1,
  plannerRetryDelayMs: 150,
  speculative: true,
  speculativeMinWords: 3,
  speculativeOnPause: true,
  speculativeRestartWords: 4,
  speculativeMaxActions: 1,
  // Waiting is not a first step: it does nothing for the user and holds up the turn that follows the final transcript.
  speculativeActionTypes: ["launch", "browser.navigate", "click", "browser.click", "scroll"],
  pipelineDepth: 3,
  maxActionsPerMinute: MAX_ACTIONS_PER_MINUTE,
  actionTimeoutMs: DEFAULT_ACTION_TIMEOUT_MS,
  actionResultGraceMs: 2_000,
  guardBudgetMs: 400,
  guardIrreversibleBudgetMs: 2_500,
  injectionWaitMs: 250,
  confirmationGraceMs: 2_000,
  explicitConfirmationTimeoutMs: 30_000,
  bargeInResumeMs: 8_000,
  observationWaitMs: 1_500,
  teachSettleMs: 400,
  maxScreenTexts: 400,
};

/** Agent state as shown in the status pill. */
export type { AgentStateValue };
