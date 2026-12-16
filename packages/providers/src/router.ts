/**
 * Model router: resolves the planner / guard / injection / vision model for a
 * workspace, enforces data residency, and streams through a fallback chain
 * with health tracking, retries and cost accounting.
 *
 * Rules:
 * - Candidates = the workspace's configured model, then deployment fallbacks
 *   for that component, minus anything that violates the workspace's
 *   residency requirement. If nothing is left, resolution throws
 *   `ResidencyViolationError`: a UK/EU workspace never reaches a
 *   non-residency endpoint.
 * - Connection errors (no response at all) are retried on the same endpoint
 *   with exponential backoff and jitter.
 * - Other retryable failures (rate limits, 5xx, timeouts, auth/config
 *   problems) move to the next candidate.
 * - Once any model output has been forwarded, the request is never re-sent:
 *   a later failure is reported as-is.
 */
import type { LlmProvider, ModelKind, ModelRef, Workspace } from "@freefall/protocol";
import { toLlmProvider } from "./bridge.ts";
import type { CostMeter, UsageContext } from "./cost.ts";
import { chatError, describeError, ProviderConfigError, ResidencyViolationError } from "./errors.ts";
import { endpointKey, HealthTracker } from "./health.ts";
import { type ResidencyOptions, ResidencyPolicy, type ResidencyWorkspace } from "./residency.ts";
import {
  type ChatError,
  type ChatProvider,
  type ChatRequest,
  type ChatStreamEvent,
  type ChatUsage,
  type StreamMetrics,
  type StreamTimeouts,
  isContentEvent,
} from "./types.ts";
import { abortableSleep, monotonicNow } from "./util.ts";

/** Model components served by chat models. */
export type ChatModelKind = Extract<ModelKind, "planner" | "guard" | "injection" | "vision">;

/** Workspace fields the router needs. */
export type RoutableWorkspace = Pick<Workspace, "id" | "region" | "plan" | "modelConfig">;

/** Anything that can build a chat provider from a model reference (normally `ModelRegistry`). */
export interface ChatProviderSource {
  chat(ref: ModelRef): ChatProvider;
}

/** Retry policy for connection errors. */
export interface RetryOptions {
  /** Retries per endpoint after the first attempt. Default 2. */
  maxRetries: number;
  /** First backoff delay. Default 100 ms. */
  baseDelayMs: number;
  /** Backoff cap. Default 1000 ms. */
  maxDelayMs: number;
}

/** Default retry policy. */
export const DEFAULT_RETRY: RetryOptions = { maxRetries: 2, baseDelayMs: 100, maxDelayMs: 1_000 };

/** Default per-component timeouts: the guard and classifiers must answer fast or fall back. */
export const DEFAULT_KIND_TIMEOUTS: Readonly<Record<ChatModelKind, Partial<StreamTimeouts>>> = {
  planner: { connectMs: 3_000, firstTokenMs: 8_000, idleMs: 10_000, totalMs: 90_000 },
  vision: { connectMs: 3_000, firstTokenMs: 10_000, idleMs: 10_000, totalMs: 90_000 },
  guard: { connectMs: 1_500, firstTokenMs: 2_000, idleMs: 2_000, totalMs: 5_000 },
  injection: { connectMs: 1_500, firstTokenMs: 3_000, idleMs: 3_000, totalMs: 8_000 },
};

/** Options for `ModelRouter`. */
export interface ModelRouterOptions {
  registry: ChatProviderSource;
  /** Deployment-level fallback models per component, in preference order. */
  fallbacks?: Partial<Record<ChatModelKind, ModelRef[]>>;
  residency?: ResidencyPolicy | ResidencyOptions;
  health?: HealthTracker;
  retry?: Partial<RetryOptions>;
  costs?: CostMeter;
  /** Per-component timeout overrides (merged over `DEFAULT_KIND_TIMEOUTS`). */
  timeouts?: Partial<Record<ChatModelKind, Partial<StreamTimeouts>>>;
  /** Random source in [0, 1) for jitter (tests). */
  random?: () => number;
  /** Monotonic clock in ms. */
  now?: () => number;
}

/** A candidate the router dropped, and why. */
export interface ExcludedCandidate {
  ref: ModelRef;
  reason: string;
}

/** The resolved chain for one component. */
export interface ResolvedChain {
  kind: ChatModelKind;
  candidates: ModelRef[];
  excluded: ExcludedCandidate[];
  residencyRequired: boolean;
}

/** Per-call context for cost records. */
export interface RouteContext {
  sessionId?: string;
  labels?: Record<string, string>;
}

/** The configured model for a component, applying the documented defaults. */
export function configuredModel(workspace: Pick<Workspace, "modelConfig">, kind: ChatModelKind): ModelRef {
  const config = workspace.modelConfig;
  switch (kind) {
    case "planner":
      return config.planner;
    case "guard":
      return config.guard;
    case "injection":
      return config.injection ?? config.guard;
    case "vision":
      return config.vision ?? config.planner;
  }
}

/** A residency violation in a workspace's model configuration. */
export interface ModelConfigViolation {
  kind: ModelKind;
  ref: ModelRef;
  reason: string;
}

/**
 * Validate every model in a workspace's configuration against its residency
 * requirement. The gateway should call this before saving `modelConfig`.
 */
export function validateModelConfig(
  workspace: Pick<Workspace, "region" | "plan" | "modelConfig">,
  residency: ResidencyPolicy | ResidencyOptions = {},
): ModelConfigViolation[] {
  const policy = residency instanceof ResidencyPolicy ? residency : new ResidencyPolicy(residency);
  const violations: ModelConfigViolation[] = [];
  const entries = Object.entries(workspace.modelConfig) as [ModelKind, ModelRef | undefined][];
  for (const [kind, ref] of entries) {
    if (!ref) continue;
    const result = policy.check(ref, workspace);
    if (!result.ok) violations.push({ kind, ref, reason: result.reason });
  }
  return violations;
}

/** Resolves and routes chat models for workspaces. Share one instance per process. */
export class ModelRouter {
  readonly registry: ChatProviderSource;
  readonly health: HealthTracker;
  readonly residency: ResidencyPolicy;
  readonly costs: CostMeter | undefined;
  readonly #fallbacks: Partial<Record<ChatModelKind, ModelRef[]>>;
  readonly #retry: RetryOptions;
  readonly #timeouts: Partial<Record<ChatModelKind, Partial<StreamTimeouts>>>;
  readonly #random: () => number;
  readonly #now: () => number;

  constructor(options: ModelRouterOptions) {
    this.registry = options.registry;
    this.health = options.health ?? new HealthTracker();
    this.residency = options.residency instanceof ResidencyPolicy ? options.residency : new ResidencyPolicy(options.residency);
    this.costs = options.costs;
    this.#fallbacks = options.fallbacks ?? {};
    this.#retry = { ...DEFAULT_RETRY, ...options.retry };
    this.#timeouts = options.timeouts ?? {};
    this.#random = options.random ?? Math.random;
    this.#now = options.now ?? monotonicNow;
  }

  /**
   * Compute the candidate chain for a component. Healthy endpoints keep their
   * configured order; endpoints with an open circuit move to the end.
   * Throws `ResidencyViolationError` when no candidate is allowed.
   */
  chain(workspace: ResidencyWorkspace & Pick<Workspace, "modelConfig">, kind: ChatModelKind): ResolvedChain {
    const residencyRequired = this.residency.requires(workspace);
    const seen = new Set<string>();
    const allowed: ModelRef[] = [];
    const excluded: ExcludedCandidate[] = [];
    for (const ref of [configuredModel(workspace, kind), ...(this.#fallbacks[kind] ?? [])]) {
      const key = endpointKey(ref);
      if (seen.has(key)) continue;
      seen.add(key);
      const result = this.residency.check(ref, workspace);
      if (result.ok) allowed.push(ref);
      else excluded.push({ ref, reason: result.reason });
    }
    if (allowed.length === 0) {
      const reasons = excluded.map((e) => e.reason).join("; ");
      throw new ResidencyViolationError(
        `no ${kind} model satisfies data residency for region ${workspace.region}: ${reasons}`,
        configuredModel(workspace, kind).provider,
      );
    }
    const healthy = allowed.filter((ref) => this.health.isAvailable(endpointKey(ref)));
    const unhealthy = allowed.filter((ref) => !healthy.includes(ref));
    return { kind, candidates: [...healthy, ...unhealthy], excluded, residencyRequired };
  }

  /** A chat provider for a component of a workspace, with fallback, retry and metering. */
  resolve(workspace: RoutableWorkspace, kind: ChatModelKind, context: RouteContext = {}): RoutedChatProvider {
    const chain = this.chain(workspace, kind);
    const usage: UsageContext = { workspaceId: workspace.id, kind };
    if (context.sessionId) usage.sessionId = context.sessionId;
    if (context.labels) usage.labels = context.labels;
    return new RoutedChatProvider(this, chain, usage, { ...DEFAULT_KIND_TIMEOUTS[kind], ...this.#timeouts[kind] });
  }

  /** Planner for a workspace. */
  planner(workspace: RoutableWorkspace, context?: RouteContext): RoutedChatProvider {
    return this.resolve(workspace, "planner", context);
  }

  /** Guard model for a workspace. */
  guard(workspace: RoutableWorkspace, context?: RouteContext): RoutedChatProvider {
    return this.resolve(workspace, "guard", context);
  }

  /** The routed provider narrowed to the protocol `LlmProvider` port. */
  llm(workspace: RoutableWorkspace, kind: ChatModelKind, context?: RouteContext): LlmProvider {
    return toLlmProvider(this.resolve(workspace, kind, context));
  }

  /** @internal Backoff delay for retry `attempt` (0-based), with equal jitter. */
  _backoff(attempt: number): number {
    const exp = Math.min(this.#retry.maxDelayMs, this.#retry.baseDelayMs * 2 ** attempt);
    return exp / 2 + this.#random() * (exp / 2);
  }

  /** @internal */
  get _retry(): RetryOptions {
    return this.#retry;
  }

  /** @internal */
  get _now(): () => number {
    return this.#now;
  }
}

/** Whether an uncommitted failure should move on to the next candidate. */
function shouldFallBack(error: ChatError): boolean {
  if (error.kind === "cancelled" || error.code === "cancelled") return false;
  if (error.kind === "config" || error.code === "auth") return true; // misconfigured endpoint: try the next one
  if (error.code === "bad_request") return false; // our request is wrong; another model won't fix it
  return error.retryable;
}

/** Streams through a resolved chain. Implements `ChatProvider`. */
export class RoutedChatProvider implements ChatProvider {
  constructor(
    private readonly router: ModelRouter,
    /** The resolved chain (for diagnostics and admin display). */
    readonly resolved: ResolvedChain,
    private readonly usageContext: UsageContext,
    private readonly kindTimeouts: Partial<StreamTimeouts>,
  ) {}

  /** Provider id of the primary candidate. */
  get provider(): string {
    return this.resolved.candidates[0]?.provider ?? "none";
  }

  /** Model of the primary candidate. */
  get model(): string {
    return this.resolved.candidates[0]?.model ?? "none";
  }

  stream(request: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatStreamEvent> {
    return this.#run(request, signal);
  }

  async *#run(request: ChatRequest, extraSignal?: AbortSignal): AsyncGenerator<ChatStreamEvent> {
    const now = this.router._now;
    const startedAt = now();
    const signal = request.signal && extraSignal ? AbortSignal.any([request.signal, extraSignal]) : (request.signal ?? extraSignal);
    const attemptRequest: ChatRequest = { ...request, timeouts: { ...this.kindTimeouts, ...request.timeouts } };
    if (signal) attemptRequest.signal = signal;
    else delete attemptRequest.signal;
    const retry = this.router._retry;
    let attempts = 0;
    let lastError: ChatError | undefined;
    const metricsFrom = (inner: StreamMetrics | undefined, ttftMs: number | null): StreamMetrics => ({
      ttftMs,
      connectMs: inner?.connectMs ?? null,
      durationMs: now() - startedAt,
      attempts,
    });
    const cancelledEvent = (): ChatStreamEvent => ({
      type: "done",
      stopReason: "cancelled",
      usage: { inputTokens: 0, outputTokens: 0 },
      metrics: metricsFrom(undefined, null),
      provider: this.provider,
      model: this.model,
    });

    for (const ref of this.resolved.candidates) {
      const key = endpointKey(ref);
      let provider: ChatProvider;
      try {
        provider = this.router.registry.chat(ref);
      } catch (error) {
        const message = error instanceof ProviderConfigError ? error.message : String(error);
        lastError = chatError(ref.provider, "config", "bad_request", message, { model: ref.model, retryable: false });
        continue;
      }

      for (let retryIndex = 0; ; retryIndex++) {
        if (signal?.aborted) {
          yield cancelledEvent();
          return;
        }
        attempts++;
        let committed = false;
        let ttftMs: number | null = null;
        let failure: { error: ChatError } | undefined;

        try {
          for await (const event of provider.stream(attemptRequest)) {
            if (isContentEvent(event)) {
              if (!committed) {
                committed = true;
                ttftMs = now() - startedAt;
              }
              yield event;
              continue;
            }
            if (event.type === "usage") {
              yield event;
              continue;
            }
            if (event.type === "done") {
              const outcome = event.stopReason === "cancelled" ? "cancelled" : "done";
              this.#meter(ref, event.usage, outcome, ttftMs);
              if (outcome === "done") this.router.health.recordSuccess(key, event.metrics.ttftMs);
              const done: ChatStreamEvent = { ...event, metrics: metricsFrom(event.metrics, ttftMs) };
              yield done;
              return;
            }
            // event.type === "error"
            if (event.usage) this.#meter(ref, event.usage, "error", ttftMs);
            this.router.health.recordFailure(key, event.error);
            if (committed) {
              yield { ...event, metrics: metricsFrom(event.metrics, ttftMs) };
              return;
            }
            failure = { error: event.error };
            break;
          }
        } catch (thrown) {
          // A provider must not throw, but a third-party factory might: treat it as a broken stream.
          const error = chatError(ref.provider, "stream", "internal", `provider threw: ${describeError(thrown)}`, { model: ref.model, retryable: true });
          this.router.health.recordFailure(key, error);
          if (committed) {
            yield { type: "error", error, metrics: metricsFrom(undefined, ttftMs) };
            return;
          }
          failure = { error };
        }

        if (!failure) {
          // The inner stream ended without a terminal event: treat as a broken stream.
          const error = chatError(ref.provider, "stream", "internal", "provider stream ended without a terminal event", { model: ref.model });
          if (committed) {
            yield { type: "error", error, metrics: metricsFrom(undefined, ttftMs) };
            return;
          }
          failure = { error };
        }
        lastError = failure.error;
        if (failure.error.kind === "cancelled" || signal?.aborted) {
          yield cancelledEvent();
          return;
        }
        if (failure.error.kind === "connection" && retryIndex < retry.maxRetries) {
          if (!(await abortableSleep(this.router._backoff(retryIndex), signal))) {
            yield cancelledEvent();
            return;
          }
          continue;
        }
        break;
      }

      if (lastError && !shouldFallBack(lastError)) break;
    }

    const error =
      lastError ?? chatError(this.provider, "config", "unavailable", "no model candidates available", { model: this.model, retryable: false });
    yield { type: "error", error, metrics: metricsFrom(undefined, null) };
  }

  #meter(ref: ModelRef, usage: ChatUsage, outcome: "done" | "error" | "cancelled", ttftMs: number | null): void {
    const costs = this.router.costs;
    if (!costs) return;
    if (outcome !== "done" && usage.inputTokens === 0 && usage.outputTokens === 0) return;
    costs.record({ ...this.usageContext, provider: ref.provider, model: ref.model, usage, outcome, ttftMs });
  }
}
