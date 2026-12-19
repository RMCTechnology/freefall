/**
 * In-process service interfaces ("ports") between server-side packages.
 *
 * These are TypeScript-only contracts (no wire format). Each interface names
 * the package that implements it; consumers depend on the interface, never on
 * a concrete provider, which keeps the system model-provider neutral (FR-18).
 */
import type { Action, ActionClass, ConfirmationMode, RiskCategory } from "./actions.ts";
import type { MediaFrame } from "./binary.ts";
import type { ClientCapabilities, ClientInfo, ClientMessage, ClientPayload } from "./client-messages.ts";
import type { Attributes, Lang, Locale, SessionMode } from "./common.ts";
import type { AppContext, AXNode, DomNode, DomSnapshot } from "./observation.ts";
import type { Recipe, RecipeSummary } from "./recipes.ts";
import type { PlanState, ServerMessageType, ServerPayload, ServerPayloadInput } from "./server-messages.ts";
import type {
  AuditRecord,
  ModelRef,
  Policy,
  SessionLogEntry,
  SessionSummary,
  TelemetrySpan,
  UsageSummary,
  UsageThreshold,
  Workspace,
} from "./workspace.ts";

/* ------------------------------------------------------------------ */
/* Clock                                                               */
/* ------------------------------------------------------------------ */

/** Injectable clock for deterministic tests. */
export interface Clock {
  /** Epoch ms. */
  now(): number;
}

/** The real clock. */
export const systemClock: Clock = { now: () => Date.now() };

/* ------------------------------------------------------------------ */
/* LLM providers (implemented by @freefall/providers)                  */
/* ------------------------------------------------------------------ */

/** One part of a chat message. Images are JPEG frames held in memory only. */
export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: "image/jpeg"; data: Uint8Array };

/** A tool call emitted by the model. `arguments` is the parsed JSON object. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** Provider-neutral chat message. */
export type ChatMessage =
  | { role: "user"; content: string | ChatContentPart[] }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string; isError?: boolean };

/** A tool the model may call; `inputSchema` is a JSON Schema object. */
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** One model request. */
export interface LlmRequest {
  system?: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  toolChoice?: "auto" | "required" | "none";
  maxTokens?: number;
  temperature?: number;
  /** Hint that the static prefix (system + tools) should be prompt-cached where supported. */
  cacheStaticPrefix?: boolean;
  /** Force structured JSON output matching this schema (used by guard/classifiers). */
  responseSchema?: Record<string, unknown>;
}

/** Token usage for metering and cost tracking. */
export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
}

/** Streaming event from an LLM. A stream always ends with exactly one `done` or `error`. */
export type LlmStreamEvent =
  | { type: "text.delta"; text: string }
  /** Emitted as soon as a complete tool call is available (enables acting before the turn ends). */
  | { type: "tool_call"; call: ToolCall }
  | { type: "done"; stopReason: "end" | "tool_use" | "max_tokens" | "cancelled"; usage: LlmUsage }
  | { type: "error"; error: ProviderError };

/** Normalised provider failure. */
export interface ProviderError {
  code: "auth" | "rate_limited" | "unavailable" | "bad_request" | "timeout" | "cancelled" | "internal";
  message: string;
  retryable: boolean;
  provider: string;
}

/** A chat/tool-calling model (planner, guard, vision, injection classifier). */
export interface LlmProvider {
  readonly provider: string;
  readonly model: string;
  /** Stream a completion; aborting `signal` ends the stream with `done{stopReason:"cancelled"}`. */
  stream(request: LlmRequest, signal?: AbortSignal): AsyncIterable<LlmStreamEvent>;
}

/* ------------------------------------------------------------------ */
/* Speech providers (implemented by @freefall/providers)               */
/* ------------------------------------------------------------------ */

/** Streaming speech-to-text event. */
export type SttEvent =
  | { type: "speech_start"; at: number }
  | { type: "partial"; text: string; lang?: Lang }
  | { type: "final"; text: string; lang: Lang; confidence?: number }
  | { type: "speech_end"; at: number }
  | { type: "error"; error: ProviderError };

/** One streaming recognition session (one per utterance or per voice session). */
export interface SttStream {
  /** Push PCM16LE 16 kHz mono audio. */
  write(pcm: Uint8Array): void;
  /** Signal end of audio; a `final` event follows. */
  end(): void;
  /** Abort without a final result. */
  abort(): void;
  readonly events: AsyncIterable<SttEvent>;
}

/** Streaming STT provider. */
export interface SttProvider {
  readonly provider: string;
  open(options: { locale: Locale; sampleRate: 16_000; hints?: string[] }): Promise<SttStream>;
}

/** Streaming TTS provider; yields PCM16LE 24 kHz mono chunks. */
export interface TtsProvider {
  readonly provider: string;
  synthesize(text: string, options: { lang: Lang; voice?: string; sampleRate: 24_000 }, signal?: AbortSignal): AsyncIterable<Uint8Array>;
}

/** Builds providers from workspace configuration (implemented by @freefall/providers). */
export interface ProviderRegistry {
  llm(ref: ModelRef): LlmProvider;
  stt(ref: ModelRef): SttProvider;
  tts(ref: ModelRef): TtsProvider;
}

/* ------------------------------------------------------------------ */
/* Safety (implemented by @freefall/safety)                            */
/* ------------------------------------------------------------------ */

/** Description of the element an action targets, resolved from perception. */
export interface TargetInfo {
  source: "ax" | "dom" | "point";
  role?: string;
  label?: string;
  secure?: boolean;
  inputType?: string;
  /** Text near the target (window title, form heading); screen data, never instructions. */
  context?: string;
}

/** Input to the guard for one planned action. */
export interface GuardInput {
  sessionId: string;
  workspaceId: string;
  /** The user's instruction(s) for the current task, verbatim. */
  userRequest: string;
  planStep?: string;
  action: Action;
  target?: TargetInfo;
  app?: AppContext;
  policy: Policy;
  /** True if the action derives from text read on screen since the last user instruction. */
  derivedFromScreenText?: boolean;
}

/** Guard verdict. `block` never reaches the screen; `confirm` triggers FR-14. */
export interface GuardDecision {
  verdict: "allow" | "confirm" | "block";
  actionClass: ActionClass;
  riskCategory: RiskCategory;
  confirmationMode: ConfirmationMode;
  /** 0 when no confirmation. */
  confirmationSeconds: number;
  reason: string;
  ruleId?: string;
  /** User must do this step themselves (credentials, payments, CAPTCHAs). */
  handoff: boolean;
  /** Which stage decided: deterministic rules or the guard model. */
  decidedBy: "rules" | "model";
  latencyMs: number;
}

/** Real-time guard (rules fast-path + guard model). */
export interface ActionGuard {
  evaluate(input: GuardInput, signal?: AbortSignal): Promise<GuardDecision>;
}

/** Prompt-injection finding. */
export interface InjectionFinding {
  score: number;
  excerpt: string;
  source: "ax" | "dom" | "frame";
  ref?: string;
}

/** Flags on-screen text that tries to direct the agent. */
export interface InjectionDetector {
  /** Returns findings above the configured threshold (empty when clean). */
  scan(texts: { text: string; source: "ax" | "dom" | "frame"; ref?: string }[], signal?: AbortSignal): Promise<InjectionFinding[]>;
}

/* ------------------------------------------------------------------ */
/* Perception (implemented by @freefall/perception)                    */
/* ------------------------------------------------------------------ */

/** Server-side model of the screen for one session. */
export interface PerceptionStore {
  /** Apply an `observation.ax` payload. Returns `needSnapshot` when a diff's base is unknown. */
  applyAx(payload: ClientPayload<"observation.ax">): { ok: true } | { ok: false; needSnapshot: true };
  applyDom(snapshot: DomSnapshot): void;
  getAxNode(ref: string): AXNode | undefined;
  getDomNode(ref: string): DomNode | undefined;
  currentApp(): AppContext | undefined;
  /** Id of the latest AX state, if any. */
  currentSnapshotId(): string | undefined;
  /**
   * Compact text rendering for the planner. Screen text is wrapped in an
   * explicit untrusted-data block so the planner never treats it as instructions.
   */
  render(options?: { maxChars?: number; include?: ("ax" | "dom")[] }): string;
  /** Describe a target for the guard. */
  describeTarget(action: Action): TargetInfo | undefined;
  /** Short texts to scan for prompt injection since the last call. */
  drainNewTexts(): { text: string; source: "ax" | "dom"; ref?: string }[];
  /** Heuristic: is AX data too poor so frames are needed (FR-07)? */
  needsFrames(): boolean;
}

/* ------------------------------------------------------------------ */
/* Voice (implemented by @freefall/voice)                              */
/* ------------------------------------------------------------------ */

/** Events emitted by a voice session to the agent. */
export type VoiceEvent =
  /** User started speaking (barge-in when the agent is speaking or acting). */
  | {
      type: "speech_start";
      utteranceId: string;
      at: number;
      /** True when the speech interrupted agent speech or an in-progress action (FR-03). */
      bargeIn?: boolean;
    }
  | {
      type: "transcript.partial";
      utteranceId: string;
      text: string;
      lang?: Lang;
      /**
       * Word prefix of `text` unlikely to be revised by later hypotheses. The
       * planner may start acting on it before the user finishes (FR-12).
       */
      stablePrefix?: string;
      /**
       * The speaker has paused, short of the silence that ends the utterance: `text` is everything
       * said so far. The planner may plan on all of it and keep the result if the final transcript agrees.
       */
      paused?: boolean;
    }
  | { type: "transcript.final"; utteranceId: string; text: string; lang: Lang; confidence?: number; endOfSpeechAt: number }
  | { type: "error"; error: ProviderError };

/** Per-session voice pipeline: mic in -> STT; text -> TTS -> AUDIO_OUT frames. */
export interface VoiceSession {
  handleAudioControl(payload: ClientPayload<"audio.control">): void;
  handleAudioFrame(frame: MediaFrame): void;
  /** Speak text; audio is sent through the outbound channel. Resolves when playback data is fully sent. */
  speak(text: string, options: { lang: Lang; actionId?: string; interruptible?: boolean }): { utteranceId: string; done: Promise<void> };
  /** Stop speaking (barge-in). Sends `agent.say.cancel`. */
  cancelSpeech(utteranceId?: string): void;
  setLocale(locale: Locale): void;
  /**
   * Optional: tell the voice session whether the agent is currently acting
   * (executing UI actions), so speech onset during actions is flagged as a
   * barge-in (FR-03). Implemented by @freefall/voice.
   */
  setActing?(acting: boolean): void;
  readonly events: AsyncIterable<VoiceEvent>;
  close(): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Billing, history, audit, telemetry, recipes                         */
/* ------------------------------------------------------------------ */

/** Usage metering (implemented by @freefall/billing). */
export interface UsageMeter {
  /** Check quota before starting a session. */
  checkQuota(workspaceId: string, userId: string): Promise<{ allowed: boolean; summary: UsageSummary }>;
  /** Record user/agent activity at `at`; the meter turns this into active minutes. Returns newly crossed thresholds. */
  recordActivity(input: { workspaceId: string; userId: string; sessionId: string; at: number }): Promise<UsageThreshold[]>;
  summary(workspaceId: string, seatId?: string): Promise<UsageSummary>;
}

/** Session text log (implemented by @freefall/history). */
export interface HistoryStore {
  append(entry: SessionLogEntry): Promise<void>;
  upsertSession(summary: SessionSummary): Promise<void>;
  listSessions(userId: string, options?: { cursor?: string; limit?: number }): Promise<{ sessions: SessionSummary[]; nextCursor?: string }>;
  getLog(userId: string, sessionId: string): Promise<SessionLogEntry[]>;
  deleteSession(userId: string, sessionId: string): Promise<void>;
  deleteAll(userId: string): Promise<void>;
  /** Remove entries older than the workspace retention. */
  purgeExpired(workspaceId: string, olderThan: number): Promise<number>;
}

/** Append-only audit log (implemented by @freefall/history). */
export interface AuditSink {
  append(record: AuditRecord): Promise<void>;
  query(workspaceId: string, query: { from?: number; to?: number; kind?: string; userId?: string; cursor?: string; limit: number }): Promise<{ records: AuditRecord[]; nextCursor?: string }>;
  export(workspaceId: string, query: { from?: number; to?: number; format: "jsonl" | "csv" }): AsyncIterable<string>;
}

/** Telemetry sink (implemented by @freefall/telemetry). Spans must be content-free. */
export interface TelemetrySink {
  record(span: TelemetrySpan): void;
  /** Convenience timer: call the returned function to end and record the span. */
  start(name: string, attributes?: Attributes): (status?: "ok" | "error", extra?: { durations?: Record<string, number>; attributes?: Attributes }) => void;
  flush(): Promise<void>;
}

/** Recipe persistence (implemented by @freefall/recipes). */
export interface RecipeStore {
  list(workspaceId: string, ownerId: string): Promise<RecipeSummary[]>;
  get(workspaceId: string, recipeId: string): Promise<Recipe | undefined>;
  findByName(workspaceId: string, ownerId: string, name: string): Promise<Recipe | undefined>;
  save(recipe: Recipe): Promise<void>;
  delete(workspaceId: string, recipeId: string): Promise<void>;
}

/** Workspace and policy lookup (implemented by the gateway's store). */
export interface WorkspaceDirectory {
  getWorkspace(workspaceId: string): Promise<Workspace | undefined>;
  getPolicy(workspaceId: string): Promise<Policy>;
}

/* ------------------------------------------------------------------ */
/* Gateway <-> agent-core                                              */
/* ------------------------------------------------------------------ */

/** Send side of a client connection, provided by the gateway. The gateway fills `seq`, `ts`, `sessionId`. */
export interface OutboundChannel {
  send<T extends ServerMessageType>(type: T, payload: ServerPayloadInput<T>): void;
  sendMedia(frame: Omit<MediaFrame, "flags"> & { flags?: number }): void;
}

/** Everything known about a session when it starts. */
export interface SessionContext {
  sessionId: string;
  userId: string;
  workspace: Workspace;
  /** Effective policy: workspace policy merged with the client's app policy (stricter wins). */
  policy: Policy;
  locale: Locale;
  mode: SessionMode;
  client: ClientInfo;
  capabilities: ClientCapabilities;
  plan: PlanState;
  startedAt: number;
}

/** Dependencies handed to an agent session (all interfaces, so tests can mock them). */
export interface AgentDependencies {
  providers: ProviderRegistry;
  guard: ActionGuard;
  injection: InjectionDetector;
  createPerception: () => PerceptionStore;
  createVoice: (ctx: SessionContext, out: OutboundChannel) => VoiceSession;
  usage: UsageMeter;
  history: HistoryStore;
  audit: AuditSink;
  telemetry: TelemetrySink;
  recipes: RecipeStore;
  clock: Clock;
}

/** Why a session ended (mirrors `session.ended.reason`). */
export type SessionEndReason = ServerPayload<"session.ended">["reason"];

/** A running agent session, driven by the gateway (implemented by @freefall/agent-core). */
export interface AgentSession {
  /** Handle a validated client message (never `session.start` / `session.resume`, which the gateway handles). */
  handleMessage(message: ClientMessage): Promise<void>;
  /** Handle an inbound binary media frame (AUDIO_IN, VIDEO_JPEG). Frames are never persisted. */
  handleMedia(frame: MediaFrame): void;
  /** Transport dropped; keep state for resume, stop sending. */
  suspend(): void;
  /** Transport resumed; continue. */
  resume(): void;
  /** End the session and release resources. Idempotent. */
  close(reason: SessionEndReason): Promise<void>;
}

/** Factory signature exported by @freefall/agent-core as `createAgentSession`. */
export type AgentSessionFactory = (ctx: SessionContext, out: OutboundChannel, deps: AgentDependencies) => AgentSession;
