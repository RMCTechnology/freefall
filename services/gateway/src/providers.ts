/**
 * Model provider wiring (FR-18) with data-residency enforcement (NFR-08).
 *
 * One {@link ProviderSetup} per process: a `ModelRegistry` (chat adapters
 * plus the voice package's STT/TTS adapters), a `ModelRouter` (fallbacks,
 * retries, health) and the residency policy. Each session gets a
 * {@link WorkspaceProviders} view bound to its workspace, so every model the
 * session touches is checked against the workspace's residency requirement.
 */
import {
  configuredModel,
  endpointKey,
  ModelRegistry,
  ModelRouter,
  providerCatalog,
  ResidencyPolicy,
  toLlmProvider,
  validateModelConfig,
  type CatalogEntry,
  type ChatModelKind,
  type ChatProvider,
  type CostMeter,
  type ModelConfigViolation,
  type ModelRegistryOptions,
  type ResidencyOptions,
} from "@freefall/providers";
import { modelCredentialViolation, type LlmProvider, type ModelRef, type ProviderInfo, type ProviderRegistry, type SttProvider, type TtsProvider, type Workspace } from "@freefall/protocol";
import { registerVoiceProviders } from "@freefall/voice";

/** Process-wide provider objects. */
export interface ProviderSetup {
  registry: ModelRegistry;
  router: ModelRouter;
  residency: ResidencyPolicy;
  /** Admin model-picker catalogue with the `configured` flag filled in. */
  catalog(): ProviderInfo[];
  /** Residency violations in a workspace's model configuration (empty = ok). */
  validate(workspace: Pick<Workspace, "region" | "plan" | "modelConfig">): ModelConfigViolation[];
  /**
   * Credential-policy violations in a model configuration (empty = ok): an
   * `apiKeyEnv` naming a variable that is not a model key, or a platform key
   * aimed at a custom endpoint (security review R-01).
   */
  validateCredentials(workspace: Pick<Workspace, "modelConfig">): ModelConfigViolation[];
  /** Providers bound to one workspace (and session, for cost attribution). */
  forWorkspace(workspace: Workspace, sessionId?: string): WorkspaceProviders;
}

/** Options for {@link createProviderSetup}. */
export interface ProviderSetupOptions {
  /** Use this registry instead of building one (tests inject mock factories). */
  registry?: ModelRegistry;
  registryOptions?: ModelRegistryOptions;
  residency?: ResidencyPolicy | ResidencyOptions;
  fallbacks?: Partial<Record<ChatModelKind, ModelRef[]>>;
  costs?: CostMeter;
  catalog?: readonly CatalogEntry[];
  /** Environment the credential policy reads its allowlists from. Default `process.env`. */
  credentialEnv?: Record<string, string | undefined>;
}

/** Credential-policy violations of every model reference in a configuration. */
export function credentialViolations(workspace: Pick<Workspace, "modelConfig">, env: Record<string, string | undefined> = process.env): ModelConfigViolation[] {
  const out: ModelConfigViolation[] = [];
  for (const [kind, ref] of Object.entries(workspace.modelConfig) as [ModelConfigViolation["kind"], ModelRef | undefined][]) {
    if (ref === undefined) continue;
    const reason = modelCredentialViolation(ref, env);
    if (reason !== undefined) out.push({ kind, ref, reason });
  }
  return out;
}

/** Build the provider registry, router and residency policy. */
export function createProviderSetup(options: ProviderSetupOptions = {}): ProviderSetup {
  const registry = options.registry ?? new ModelRegistry(options.registryOptions ?? {});
  registerVoiceProviders(registry);
  const residency = options.residency instanceof ResidencyPolicy ? options.residency : new ResidencyPolicy(options.residency ?? {});
  const router = new ModelRouter({
    registry,
    residency,
    ...(options.fallbacks !== undefined ? { fallbacks: options.fallbacks } : {}),
    ...(options.costs !== undefined ? { costs: options.costs } : {}),
  });
  return {
    registry,
    router,
    residency,
    catalog: () => providerCatalog(registry, options.catalog),
    validate: (workspace) => validateModelConfig(workspace, residency),
    validateCredentials: (workspace) => credentialViolations(workspace, options.credentialEnv ?? process.env),
    forWorkspace: (workspace, sessionId) => new WorkspaceProviders(workspace, registry, router, residency, sessionId),
  };
}

const CHAT_KINDS: readonly ChatModelKind[] = ["planner", "guard", "injection", "vision"];

/**
 * `ProviderRegistry` (plus agent-core's rich `chat()` accessor) for one
 * workspace. Configured chat components are resolved through the router (so
 * deployment fallbacks and health apply); any other model reference, and all
 * speech providers, must pass the residency check first. A violation throws
 * `ResidencyViolationError`, so no request ever reaches a disallowed endpoint.
 */
export class WorkspaceProviders implements ProviderRegistry {
  constructor(
    readonly workspace: Workspace,
    readonly registry: ModelRegistry,
    readonly router: ModelRouter,
    readonly residency: ResidencyPolicy,
    readonly sessionId?: string,
  ) {}

  /** The configured component a reference belongs to, if any. */
  kindOf(ref: ModelRef): ChatModelKind | undefined {
    const key = endpointKey(ref);
    return CHAT_KINDS.find((kind) => endpointKey(configuredModel(this.workspace, kind)) === key);
  }

  /** Streaming chat provider (used by agent-core for planner, guard and classifiers). */
  chat(ref: ModelRef): ChatProvider {
    const kind = this.kindOf(ref);
    if (kind !== undefined) return this.router.resolve(this.workspace, kind, this.sessionId !== undefined ? { sessionId: this.sessionId } : {});
    this.residency.assert(ref, this.workspace);
    return this.registry.chat(ref);
  }

  llm(ref: ModelRef): LlmProvider {
    return toLlmProvider(this.chat(ref));
  }

  stt(ref: ModelRef): SttProvider {
    this.residency.assert(ref, this.workspace);
    return this.registry.stt(ref);
  }

  tts(ref: ModelRef): TtsProvider {
    this.residency.assert(ref, this.workspace);
    return this.registry.tts(ref);
  }
}
