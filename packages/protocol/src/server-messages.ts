/**
 * Gateway -> client JSON control messages. Same envelope as client messages.
 */
import { z } from "zod";
import { Action, ActionClass, ConfirmationMode, RiskCategory } from "./actions.ts";
import { AxRef, BundleId, DomRef, Id, Lang, Locale, Point, Rect, Seq, SessionMode, Timestamp } from "./common.ts";
import { envelope } from "./envelope.ts";
import { RecipeSummary } from "./recipes.ts";
import { PlanTier, UsageThreshold } from "./workspace.ts";

/** PCM / media format descriptor. */
export const AudioFormat = z.object({
  encoding: z.literal("pcm16le"),
  sampleRate: z.number().int().positive(),
  channels: z.literal(1),
});
export type AudioFormat = z.infer<typeof AudioFormat>;

/** Limits the client must respect for this session. */
export const SessionLimits = z.object({
  /** Frame streaming bounds (FR-07). */
  minFps: z.number().int().min(1),
  maxFps: z.number().int().max(10),
  /** Max encoded video bitrate (NFR-05: <= 2 Mbps). */
  maxVideoKbps: z.number().int().positive(),
  /** Max size of one binary frame including header. */
  maxBinaryFrameBytes: z.number().int().positive(),
  /** Max UI actions per minute (NFR-03). */
  maxActionsPerMinute: z.number().int().positive(),
  /** How long the server keeps a dropped session resumable. */
  resumeWindowMs: z.number().int().positive(),
  audioIn: AudioFormat,
  audioOut: AudioFormat,
});
export type SessionLimits = z.infer<typeof SessionLimits>;

/** Plan and quota state at session start. */
export const PlanState = z.object({
  tier: PlanTier,
  minutesUsed: z.number().nonnegative(),
  minutesIncluded: z.number().nonnegative(),
  percentUsed: z.number().nonnegative(),
});
export type PlanState = z.infer<typeof PlanState>;

/** Effective (merged workspace + local) app policy the client must enforce. */
export const EffectivePolicy = z.object({
  appAllowlist: z.array(BundleId),
  appBlocklist: z.array(BundleId),
  allowScripts: z.boolean(),
  allowFrameStreaming: z.boolean(),
});
export type EffectivePolicy = z.infer<typeof EffectivePolicy>;

/** Session accepted (fresh or resumed). */
export const SessionReady = envelope(
  "session.ready",
  z.object({
    sessionId: Id,
    /** Opaque, single-use; rotated on every `session.ready`. */
    resumeToken: z.string().min(1),
    resumed: z.boolean(),
    /** Highest client `seq` the gateway processed (0 for a fresh session); the client replays anything newer. */
    lastClientSeq: Seq,
    limits: SessionLimits,
    plan: PlanState,
    policy: EffectivePolicy,
    mode: SessionMode,
    locale: Locale,
  }),
);

/** Interim speech recognition result. */
export const TranscriptPartial = envelope(
  "transcript.partial",
  z.object({
    utteranceId: Id,
    text: z.string(),
    lang: Lang.optional(),
  }),
);

/** Final speech recognition result for an utterance. */
export const TranscriptFinal = envelope(
  "transcript.final",
  z.object({
    utteranceId: Id,
    text: z.string(),
    lang: Lang,
    confidence: z.number().min(0).max(1).optional(),
  }),
);

/**
 * The agent speaks. Text is always included (captions, log, accessibility);
 * audio, if any, follows as `AUDIO_OUT` binary frames whose header
 * `streamId` equals `audioStreamId`; the last frame carries the END flag.
 */
export const AgentSay = envelope(
  "agent.say",
  z.object({
    utteranceId: Id,
    text: z.string().max(4000),
    lang: Lang,
    audioStreamId: z.number().int().nonnegative().optional(),
    /** Whether user speech may interrupt this utterance (false only for safety prompts). */
    interruptible: z.boolean().default(true),
    /** Associated action for confirmation prompts. */
    actionId: Id.optional(),
  }),
);

/** Stop playing an utterance immediately (barge-in, FR-03). */
export const AgentSayCancel = envelope("agent.say.cancel", z.object({ utteranceId: Id }));

/** Agent state for the status pill and visible border (transparency). */
export const AgentStateValue = z.enum([
  "idle",
  "listening",
  "thinking",
  "acting",
  "speaking",
  "awaiting_confirmation",
  "awaiting_user",
  "paused",
  "teaching",
]);
export type AgentStateValue = z.infer<typeof AgentStateValue>;

/** Agent state change. */
export const AgentState = envelope("agent.state", z.object({ state: AgentStateValue }));

/** Status of a plan step. */
export const PlanStepStatus = z.enum(["pending", "active", "done", "failed", "skipped", "cancelled"]);
export type PlanStepStatus = z.infer<typeof PlanStepStatus>;

/** A plan step as shown to the user. */
export const PlanStep = z.object({
  id: Id,
  description: z.string().max(500),
  status: PlanStepStatus,
});
export type PlanStep = z.infer<typeof PlanStep>;

/** The agent's current plan (full replacement each revision). */
export const PlanUpdate = envelope(
  "plan.update",
  z.object({
    planId: Id,
    revision: z.number().int().nonnegative(),
    goal: z.string().max(1000),
    steps: z.array(PlanStep),
    reason: z.enum(["initial", "refined", "barge_in", "replan", "recipe", "completed", "cancelled", "failed"]),
  }),
);

/** Ask the client to execute an action (after guard approval). */
export const ActionRequest = envelope(
  "action.request",
  z.object({
    actionId: Id,
    planStepId: Id.optional(),
    action: Action,
    actionClass: ActionClass,
    riskCategory: RiskCategory,
    requiresConfirmation: z.boolean(),
    /** Countdown length when `requiresConfirmation` (FR-14), else 0. */
    confirmationSeconds: z.number().int().min(0).max(30),
    confirmationMode: ConfirmationMode.default("countdown"),
    /** Short user-facing description in the session language, e.g. "Click Send". */
    description: z.string().max(300),
    /** Whether the client must wait for settle before reporting `action.result`. */
    expectSettle: z.boolean().default(true),
    /** Client gives up (status `timeout`) after this long, excluding confirmation time. */
    timeoutMs: z.number().int().positive().max(60_000).default(10_000),
  }),
);

/** Cancel a pending or in-flight action. The client still sends an `action.result` (status `cancelled`) if it had not finished. */
export const ActionCancel = envelope(
  "action.cancel",
  z.object({
    actionId: Id,
    reason: z.enum(["barge_in", "user_stop", "takeover", "replan", "guard", "denied", "timeout", "session_end"]),
  }),
);

/** A confirmation was resolved server-side (e.g. the user said "yes, send it"). */
export const ConfirmationResolve = envelope(
  "confirmation.resolve",
  z.object({
    actionId: Id,
    approved: z.boolean(),
    via: z.literal("voice"),
  }),
);

/** Ask the client for perception data. */
export const PerceptionRequest = envelope(
  "perception.request",
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ax.snapshot"),
      requestId: Id,
      scope: z.enum(["focused_window", "focused_app", "menu_bar"]).default("focused_window"),
      maxDepth: z.number().int().positive().max(64).optional(),
      maxNodes: z.number().int().positive().max(5000).optional(),
    }),
    z.object({
      kind: z.literal("frames.start"),
      requestId: Id,
      /** Event-driven upper bound (FR-07: 2..10 fps). */
      fps: z.number().int().min(2).max(10),
      region: Rect.optional(),
      displayId: z.number().int().nonnegative().optional(),
      reason: z.enum(["poor_accessibility", "canvas_app", "verification", "teaching"]),
    }),
    z.object({ kind: z.literal("frames.stop"), requestId: Id }),
    z.object({ kind: z.literal("dom.snapshot"), requestId: Id, tabId: z.number().int().optional() }),
  ]),
);

/** Where an overlay item is anchored. */
export const OverlayAnchor = z.union([
  z.strictObject({ ref: AxRef }),
  z.strictObject({ domRef: DomRef, tabId: z.number().int().optional() }),
  z.strictObject({ rect: Rect }),
  z.strictObject({ point: Point }),
]);
export type OverlayAnchor = z.infer<typeof OverlayAnchor>;

/** One teaching-mode overlay element (FR-15). */
export const OverlayItem = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("highlight"),
    anchor: OverlayAnchor,
    shape: z.enum(["box", "circle"]).default("box"),
    label: z.string().max(200).optional(),
  }),
  z.object({
    type: z.literal("pointer"),
    anchor: OverlayAnchor,
    label: z.string().max(200).optional(),
  }),
  z.object({
    type: z.literal("caption"),
    text: z.string().max(500),
    anchor: OverlayAnchor.optional(),
    position: z.enum(["near", "top", "bottom"]).default("near"),
  }),
]);
export type OverlayItem = z.infer<typeof OverlayItem>;

/** Show (or replace) an overlay group. */
export const OverlayShow = envelope(
  "overlay.show",
  z.object({
    overlayId: Id,
    items: z.array(OverlayItem).min(1).max(20),
    /** Auto-clear after this long; omitted = until cleared. */
    ttlMs: z.number().int().positive().optional(),
  }),
);

/** Clear one overlay group, or all overlays when `overlayId` is omitted. */
export const OverlayClear = envelope("overlay.clear", z.object({ overlayId: Id.optional() }));

/** Usage threshold crossed (FR-19). */
export const UsageWarning = envelope(
  "usage.warning",
  z.object({
    threshold: UsageThreshold,
    minutesUsed: z.number().nonnegative(),
    minutesIncluded: z.number().nonnegative(),
    periodEnd: Timestamp,
  }),
);

/** The guard vetoed a planned action; nothing reached the screen. */
export const GuardVeto = envelope(
  "guard.veto",
  z.object({
    actionId: Id.optional(),
    reason: z.string().max(500),
    ruleId: z.string().max(64).optional(),
    riskCategory: RiskCategory.optional(),
    /** True when the user must do this step themselves (hard blocks: credentials, payments, CAPTCHAs). */
    handoff: z.boolean(),
  }),
);

/** On-screen text tried to direct the agent; the agent is waiting for the user. */
export const InjectionAlert = envelope(
  "injection.alert",
  z.object({
    alertId: Id,
    source: z.enum(["ax", "dom", "frame"]),
    /** Short, truncated excerpt for the user to judge (<= 300 chars). */
    excerpt: z.string().max(300),
    ref: z.union([AxRef, DomRef]).optional(),
    score: z.number().min(0).max(1),
    awaitingUser: z.boolean(),
  }),
);

/** Session over; the client should close the socket. */
export const SessionEnded = envelope(
  "session.ended",
  z.object({
    reason: z.enum([
      "user_stop",
      "quota_exhausted",
      "idle_timeout",
      "auth_expired",
      "policy",
      "error",
      "server_shutdown",
      "replaced",
    ]),
    activeMinutes: z.number().nonnegative(),
    actionCount: z.number().int().nonnegative(),
  }),
);

/** Error codes for the `error` message. */
export const ErrorCode = z.enum([
  "bad_request",
  "unsupported_message",
  "protocol_version_unsupported",
  "unauthorized",
  "forbidden",
  "workspace_not_found",
  "not_found",
  "quota_exhausted",
  "rate_limited",
  "resume_failed",
  "provider_unavailable",
  "internal",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** Protocol or service error. `fatal` errors are followed by socket close. */
export const ErrorMessage = envelope(
  "error",
  z.object({
    code: ErrorCode,
    message: z.string().max(1000),
    retryable: z.boolean(),
    fatal: z.boolean().default(false),
    /** Client `seq` of the message that caused the error, if any. */
    relatesToSeq: Seq.optional(),
    requestId: Id.optional(),
  }),
);

/** Response to `recipe.list`. */
export const RecipeListResult = envelope(
  "recipe.list.result",
  z.object({ requestId: Id, recipes: z.array(RecipeSummary) }),
);

/** Response to `recipe.save`. */
export const RecipeSaved = envelope("recipe.saved", z.object({ requestId: Id, recipe: RecipeSummary }));

/** Response to `recipe.delete`. */
export const RecipeDeleted = envelope("recipe.deleted", z.object({ requestId: Id, recipeId: Id }));

/** Every gateway -> client message (discriminator: `type`). */
export const ServerMessage = z.discriminatedUnion("type", [
  SessionReady,
  TranscriptPartial,
  TranscriptFinal,
  AgentSay,
  AgentSayCancel,
  AgentState,
  PlanUpdate,
  ActionRequest,
  ActionCancel,
  ConfirmationResolve,
  PerceptionRequest,
  OverlayShow,
  OverlayClear,
  UsageWarning,
  GuardVeto,
  InjectionAlert,
  SessionEnded,
  ErrorMessage,
  RecipeListResult,
  RecipeSaved,
  RecipeDeleted,
]);
export type ServerMessage = z.infer<typeof ServerMessage>;
/** Input shape (defaults not applied) of {@link ServerMessage}. */
export type ServerMessageInput = z.input<typeof ServerMessage>;
export type ServerMessageType = ServerMessage["type"];
/** Narrow {@link ServerMessage} by type. */
export type ServerMessageOf<T extends ServerMessageType> = Extract<ServerMessage, { type: T }>;
/** Payload of a server message type. */
export type ServerPayload<T extends ServerMessageType> = ServerMessageOf<T>["payload"];
/** Payload input shape (defaults optional) of a server message type. */
export type ServerPayloadInput<T extends ServerMessageType> = Extract<ServerMessageInput, { type: T }>["payload"];

/** All server message type names. */
export const SERVER_MESSAGE_TYPES = [
  "session.ready",
  "transcript.partial",
  "transcript.final",
  "agent.say",
  "agent.say.cancel",
  "agent.state",
  "plan.update",
  "action.request",
  "action.cancel",
  "confirmation.resolve",
  "perception.request",
  "overlay.show",
  "overlay.clear",
  "usage.warning",
  "guard.veto",
  "injection.alert",
  "session.ended",
  "error",
  "recipe.list.result",
  "recipe.saved",
  "recipe.deleted",
] as const satisfies readonly ServerMessageType[];
