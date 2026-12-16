/**
 * Workspace, policy, seat, usage and audit contracts shared by the gateway,
 * billing, history, safety and the admin console (FR-18, FR-19, FR-20).
 */
import { z } from "zod";
import { ActionClass, ConfirmationMode, RiskCategory } from "./actions.ts";
import { Attributes, BundleId, DurationMs, Id, Lang, Locale, Timestamp } from "./common.ts";

/** Commercial plan. */
export const PlanTier = z.enum(["personal", "pro", "business", "enterprise"]);
export type PlanTier = z.infer<typeof PlanTier>;

/** Data-processing region (NFR-08). */
export const Region = z.enum(["uk", "eu", "tr", "us"]);
export type Region = z.infer<typeof Region>;

/** Where a model runs. */
export const ModelHosting = z.enum(["cloud", "eu_hosted", "on_prem", "on_device"]);
export type ModelHosting = z.infer<typeof ModelHosting>;

/**
 * Reference to a model behind the provider-neutral interface.
 * `provider` is a registry id understood by `@freefall/providers`
 * (e.g. `anthropic`, `openai`, `google`, `mistral`, `openai-compatible`,
 * `rmc-speech`, `mock`). Secrets are never stored here: `apiKeyEnv` names the
 * environment variable that holds the key on the server.
 */
export const ModelRef = z.object({
  provider: z.string().min(1).max(64),
  model: z.string().min(1).max(128),
  hosting: ModelHosting.default("cloud"),
  /** Base URL for EU-hosted, on-prem or OpenAI-compatible endpoints. */
  endpoint: z.url().optional(),
  region: Region.optional(),
  apiKeyEnv: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]*$/, "environment variable name")
    .optional(),
});
export type ModelRef = z.infer<typeof ModelRef>;

/** Per-workspace model choice (FR-18). */
export const ModelConfig = z.object({
  planner: ModelRef,
  guard: ModelRef,
  /** Real-time voice provider (STT + TTS, or a combined live provider). */
  voice: ModelRef,
  /** Optional separate TTS when `voice` is STT-only. */
  tts: ModelRef.optional(),
  /** Optional prompt-injection classifier; defaults to the guard model. */
  injection: ModelRef.optional(),
  /** Optional vision model for frame-based steps; defaults to the planner. */
  vision: ModelRef.optional(),
});
export type ModelConfig = z.infer<typeof ModelConfig>;

/** A workspace (tenant). Every stored record is scoped by `workspaceId`. */
export const Workspace = z.object({
  id: Id,
  name: z.string().min(1).max(200),
  plan: PlanTier,
  region: Region,
  modelConfig: ModelConfig,
  defaultLocale: Locale.default("auto"),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Workspace = z.infer<typeof Workspace>;

/** Per-risk override of the confirmation behaviour. */
export const ConfirmationOverride = z.object({
  riskCategory: RiskCategory,
  mode: ConfirmationMode,
  seconds: z.number().int().min(1).max(30),
});
export type ConfirmationOverride = z.infer<typeof ConfirmationOverride>;

/**
 * Workspace policy (FR-20). Safety enforces it server-side; the client
 * enforces the app lists locally (masking and refusal) from the snapshot sent
 * in `session.start`.
 */
export const Policy = z.object({
  workspaceId: Id,
  /** If non-empty, only these apps may be seen or controlled. */
  appAllowlist: z.array(BundleId).default([]),
  /** Apps that are never seen or controlled; their windows are masked before frames leave the device. */
  appBlocklist: z.array(BundleId).default([]),
  confirmation: z
    .object({
      defaultMode: ConfirmationMode.default("countdown"),
      defaultSeconds: z.number().int().min(1).max(30).default(3),
      overrides: z.array(ConfirmationOverride).default([]),
    })
    .default({ defaultMode: "countdown", defaultSeconds: 3, overrides: [] }),
  /** Allow FR-10 script actions (AppleScript/JXA/Shortcuts/URL schemes). */
  allowScripts: z.boolean().default(true),
  /** Allow FR-07 frame streaming fallback. */
  allowFrameStreaming: z.boolean().default(true),
  retention: z
    .object({
      /** Days to keep the FR-17 session text log; 0 disables history. */
      historyDays: z.number().int().min(0).max(3650).default(30),
      /** Days to keep audit records. */
      auditDays: z.number().int().min(0).max(3650).default(365),
    })
    .default({ historyDays: 30, auditDays: 365 }),
  updatedAt: Timestamp,
  updatedBy: Id.optional(),
});
export type Policy = z.infer<typeof Policy>;
export type PolicyInput = z.input<typeof Policy>;

/**
 * Policy subset sent by the client in `session.start` (the user's local app
 * policy). The server merges it with the workspace policy; the stricter rule wins.
 */
export const AppPolicySnapshot = z.object({
  appAllowlist: z.array(BundleId).default([]),
  appBlocklist: z.array(BundleId).default([]),
});
export type AppPolicySnapshot = z.infer<typeof AppPolicySnapshot>;

/** Seat role inside a workspace. */
export const SeatRole = z.enum(["owner", "admin", "member"]);
export type SeatRole = z.infer<typeof SeatRole>;

/** A licensed user in a workspace. */
export const Seat = z.object({
  id: Id,
  workspaceId: Id,
  userId: Id,
  email: z.email(),
  displayName: z.string().max(200).optional(),
  role: SeatRole,
  status: z.enum(["active", "invited", "suspended"]),
  createdAt: Timestamp,
});
export type Seat = z.infer<typeof Seat>;

/** Usage warning thresholds in percent of included minutes (FR-19). */
export const UsageThreshold = z.union([z.literal(50), z.literal(90), z.literal(100)]);
export type UsageThreshold = z.infer<typeof UsageThreshold>;
export const USAGE_THRESHOLDS = [50, 90, 100] as const satisfies readonly UsageThreshold[];

/** Usage for a billing period, workspace-wide or for one seat. */
export const UsageSummary = z.object({
  workspaceId: Id,
  /** Omitted for pooled workspace-wide usage. */
  seatId: Id.optional(),
  plan: PlanTier,
  periodStart: Timestamp,
  periodEnd: Timestamp,
  /** Metered active minutes (fractional, FR-19). */
  activeMinutes: z.number().nonnegative(),
  includedMinutes: z.number().nonnegative(),
  percentUsed: z.number().nonnegative(),
  /** Thresholds already notified this period. */
  warningsSent: z.array(UsageThreshold),
  /** True when the hard cap is reached and new sessions are refused. */
  exhausted: z.boolean(),
});
export type UsageSummary = z.infer<typeof UsageSummary>;

/** Included active hours per plan per month (BRD commercial model). Business is per seat, pooled. */
export const PLAN_INCLUDED_MINUTES: Readonly<Record<PlanTier, number>> = {
  personal: 10 * 60,
  pro: 40 * 60,
  business: 40 * 60,
  enterprise: 200 * 60,
};

/** Kinds of audit record. Audit records never contain screen content or audio. */
export const AuditKind = z.enum([
  "session.started",
  "session.ended",
  "action.executed",
  "action.failed",
  "action.blocked",
  "action.confirmed",
  "action.denied",
  "guard.veto",
  "injection.alert",
  "user.takeover",
  "policy.changed",
  "seat.changed",
  "model_config.changed",
  "history.deleted",
  "recipe.saved",
  "recipe.run",
  "recipe.deleted",
  "audit.exported",
]);
export type AuditKind = z.infer<typeof AuditKind>;

/** Append-only audit record (FR-20 audit export). */
export const AuditRecord = z.object({
  id: Id,
  workspaceId: Id,
  userId: Id.optional(),
  sessionId: Id.optional(),
  at: Timestamp,
  kind: AuditKind,
  actor: z.enum(["user", "agent", "admin", "system"]),
  /** Short, content-free description, e.g. "click on AXButton 'Send' in com.apple.mail". */
  summary: z.string().max(500),
  actionId: Id.optional(),
  actionType: z.string().optional(),
  actionClass: ActionClass.optional(),
  riskCategory: RiskCategory.optional(),
  bundleId: BundleId.optional(),
  metadata: Attributes.default({}),
});
export type AuditRecord = z.infer<typeof AuditRecord>;

/** Kind of entry in the user-visible session log (FR-17). */
export const SessionLogKind = z.enum([
  "instruction",
  "agent_say",
  "plan",
  "action",
  "outcome",
  "confirmation",
  "veto",
  "injection_alert",
  "takeover",
  "note",
]);
export type SessionLogKind = z.infer<typeof SessionLogKind>;

/** One line of the user-reviewable session text log (FR-17). */
export const SessionLogEntry = z.object({
  id: Id,
  sessionId: Id,
  workspaceId: Id,
  userId: Id,
  at: Timestamp,
  kind: SessionLogKind,
  /** Human-readable text (the user's instruction, the agent's reply, an action description). */
  text: z.string().max(4000),
  lang: Lang.optional(),
  actionId: Id.optional(),
  status: z.enum(["ok", "failed", "blocked", "cancelled", "timeout"]).optional(),
});
export type SessionLogEntry = z.infer<typeof SessionLogEntry>;

/** Summary row for the session history list. */
export const SessionSummary = z.object({
  sessionId: Id,
  workspaceId: Id,
  userId: Id,
  startedAt: Timestamp,
  endedAt: Timestamp.optional(),
  activeMinutes: z.number().nonnegative(),
  title: z.string().max(200),
  actionCount: z.number().int().nonnegative(),
  outcome: z.enum(["completed", "stopped", "failed", "in_progress"]),
});
export type SessionSummary = z.infer<typeof SessionSummary>;

/**
 * A telemetry span (NFR-12). Content-free by contract: names, durations,
 * counters, enums and ids only; never screen text, transcripts or audio.
 */
export const TelemetrySpan = z.object({
  traceId: Id,
  spanId: Id,
  parentSpanId: Id.optional(),
  /** Dotted span name, see {@link SPAN_NAMES}. */
  name: z.string().min(1).max(128),
  startedAt: Timestamp,
  durationMs: DurationMs,
  /** Named sub-durations, e.g. `{ asr: 180, plan: 320, guard: 40, dispatch: 12 }`. */
  durations: z.record(z.string(), DurationMs).default({}),
  status: z.enum(["ok", "error"]),
  sessionId: Id.optional(),
  workspaceId: Id.optional(),
  attributes: Attributes.default({}),
});
export type TelemetrySpan = z.infer<typeof TelemetrySpan>;

/** Canonical span names used for latency budgets (NFR-01/02/04). */
export const SPAN_NAMES = {
  /** End of user phrase (VAD end / final transcript) to first action dispatched. */
  voiceToFirstAction: "latency.voice_to_first_action",
  /** Action settled to next action dispatched. */
  actionToAction: "latency.action_to_action",
  /** Physical user input to agent input halted (client-measured). */
  takeoverStop: "latency.takeover_stop",
  /** Barge-in speech start to plan cancelled/updated. */
  bargeIn: "latency.barge_in",
  planner: "planner.turn",
  guard: "guard.check",
  stt: "voice.stt",
  tts: "voice.tts_first_audio",
  action: "client.action",
  settle: "client.settle",
  reconnect: "transport.reconnect",
} as const;
