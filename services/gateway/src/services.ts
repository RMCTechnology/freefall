/**
 * The gateway's service container: every store and server package wired
 * together once per process. SQLite (via each package's store interface) is
 * the default; `storage: "memory"` keeps everything in process memory for
 * tests and throwaway runs.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createAgentSession, type AgentConfig, type AgentSessionOptions, type FreefallAgentSession } from "@freefall/agent-core";
import { InMemoryUsageStore, SqliteUsageStore, UsageService, type UsageStore } from "@freefall/billing";
import { createHistoryService, InMemoryHistoryStorage, SqliteHistoryStorage, type HistoryService, type HistoryStorage } from "@freefall/history";
import { systemClock, type AgentDependencies, type Clock, type OutboundChannel, type SessionContext, type VoiceSession } from "@freefall/protocol";
import type { ModelRegistry } from "@freefall/providers";
import { InMemoryRecipeStore, RecipeService, SqliteRecipeStore, type VersionedRecipeStore } from "@freefall/recipes";
import { JsonFileExporter, OtlpHttpExporter, Telemetry, type Exporter } from "@freefall/telemetry";
import { Authenticator } from "./auth.ts";
import type { GatewayConfig } from "./config.ts";
import { createLogger, type Logger } from "./logger.ts";
import { GatewayMetrics } from "./metrics.ts";
import { createProviderSetup, type ProviderSetup, type ProviderSetupOptions, type WorkspaceProviders } from "./providers.ts";
import { InMemoryWorkspaceStore, SqliteWorkspaceStore, type WorkspaceStore } from "./store/workspace-store.ts";

/** Creates the agent session for a connection (default: agent-core's `createAgentSession`). */
export type AgentSessionCreator = (ctx: SessionContext, out: OutboundChannel, deps: AgentDependencies, options: AgentSessionOptions) => FreefallAgentSession;

/** Builds the voice session for a session (default: `@freefall/voice` from the workspace's voice config). */
export type VoiceSessionCreator = (ctx: SessionContext, out: OutboundChannel, providers: WorkspaceProviders) => VoiceSession;

/** Everything the gateway's handlers depend on. */
export interface GatewayServices {
  config: GatewayConfig;
  logger: Logger;
  clock: Clock;
  workspaces: WorkspaceStore;
  usage: UsageService;
  history: HistoryService;
  recipeStore: VersionedRecipeStore;
  recipes: RecipeService;
  telemetry: Telemetry;
  providers: ProviderSetup;
  auth: Authenticator;
  metrics: GatewayMetrics;
  createAgent: AgentSessionCreator;
  /** When set, replaces the default voice wiring. */
  createVoice?: VoiceSessionCreator;
  /** Agent tuning passed to every session. */
  agentConfig?: Partial<AgentConfig>;
  /** Release stores and timers. */
  close(): Promise<void>;
}

/** Overrides for {@link createServices}, mainly for tests. */
export interface ServiceOverrides {
  logger?: Logger;
  clock?: Clock;
  workspaces?: WorkspaceStore;
  usageStore?: UsageStore;
  historyStorage?: HistoryStorage;
  recipeStore?: VersionedRecipeStore;
  telemetry?: Telemetry;
  /** Provider registry (tests pass one with scripted mock providers). */
  registry?: ModelRegistry;
  providerOptions?: Omit<ProviderSetupOptions, "registry">;
  createAgent?: AgentSessionCreator;
  createVoice?: VoiceSessionCreator;
  agentConfig?: Partial<AgentConfig>;
  /** Grace window after the hard quota stop (billing default 30 s). */
  quotaGraceMs?: number;
}

/** Build all services from the configuration. */
export function createServices(config: GatewayConfig, overrides: ServiceOverrides = {}): GatewayServices {
  const clock = overrides.clock ?? systemClock;
  const logger = overrides.logger ?? createLogger({ level: config.logLevel, base: { service: "freefall-gateway", region: config.region } });
  const sqlite = config.storage === "sqlite";
  if (sqlite) mkdirSync(config.dataDir, { recursive: true });
  const dbPath = (name: string): string => join(config.dataDir, `${name}.db`);

  const workspaces = overrides.workspaces ?? (sqlite ? new SqliteWorkspaceStore(dbPath("workspaces"), { now: () => clock.now() }) : new InMemoryWorkspaceStore({ now: () => clock.now() }));
  const usageStore = overrides.usageStore ?? (sqlite ? new SqliteUsageStore(dbPath("usage")) : new InMemoryUsageStore());
  const usage = new UsageService({ store: usageStore, accounts: workspaces, clock, ...(overrides.quotaGraceMs !== undefined ? { graceMs: overrides.quotaGraceMs } : {}) });
  const historyStorage = overrides.historyStorage ?? (sqlite ? new SqliteHistoryStorage(dbPath("history")) : new InMemoryHistoryStorage());
  const history = createHistoryService({ storage: historyStorage, clock });
  const recipeStore = overrides.recipeStore ?? (sqlite ? new SqliteRecipeStore(dbPath("recipes")) : new InMemoryRecipeStore());
  const recipes = new RecipeService({
    store: recipeStore,
    getPlan: async (workspaceId) => {
      const w = await workspaces.getWorkspace(workspaceId);
      if (w === undefined) throw new Error("unknown workspace");
      return w.plan;
    },
    now: () => clock.now(),
  });

  const exporters: Exporter[] = [];
  if (config.otlpEndpoint !== undefined) exporters.push(new OtlpHttpExporter({ endpoint: config.otlpEndpoint }));
  if (config.telemetryFile !== undefined) exporters.push(new JsonFileExporter(config.telemetryFile));
  const telemetry =
    overrides.telemetry ??
    new Telemetry({
      clock,
      exporters,
      resource: { serviceName: "freefall-gateway", environment: config.env },
      onRejected: (violations) => logger.warn("telemetry.rejected", { count: violations.length }),
    });

  const providers = createProviderSetup({
    ...(overrides.registry !== undefined ? { registry: overrides.registry } : {}),
    ...overrides.providerOptions,
    registryOptions: { anthropic: { effort: config.anthropicEffort }, ...overrides.providerOptions?.registryOptions },
  });
  const auth = new Authenticator({
    ...(config.jwtHs256Secret !== undefined ? { hs256Secret: config.jwtHs256Secret } : {}),
    ...(config.jwtRs256PublicKey !== undefined ? { rs256PublicKey: config.jwtRs256PublicKey } : {}),
    ...(config.jwtIssuer !== undefined ? { issuer: config.jwtIssuer } : {}),
    ...(config.jwtAudience !== undefined ? { audience: config.jwtAudience } : {}),
    devAuth: config.devAuth,
    devWorkspaceId: config.devWorkspaceId,
    now: () => clock.now(),
  });

  const closers: (() => unknown)[] = [];
  if (overrides.workspaces === undefined) closers.push(() => workspaces.close());
  if (overrides.usageStore === undefined && usageStore instanceof SqliteUsageStore) closers.push(() => usageStore.close());
  if (overrides.historyStorage === undefined && historyStorage instanceof SqliteHistoryStorage) closers.push(() => historyStorage.close());
  if (overrides.recipeStore === undefined && recipeStore instanceof SqliteRecipeStore) closers.push(() => recipeStore.close());

  return {
    config,
    logger,
    clock,
    workspaces,
    usage,
    history,
    recipeStore,
    recipes,
    telemetry,
    providers,
    auth,
    metrics: new GatewayMetrics(),
    createAgent: overrides.createAgent ?? createAgentSession,
    ...(overrides.createVoice !== undefined ? { createVoice: overrides.createVoice } : {}),
    ...(overrides.agentConfig !== undefined ? { agentConfig: overrides.agentConfig } : {}),
    async close() {
      try {
        await telemetry.flush();
      } catch {
        // Exporter failures are not fatal at shutdown.
      }
      for (const close of closers) {
        try {
          await close();
        } catch (error) {
          logger.warn("store.close_failed", { errorName: (error as Error).name });
        }
      }
    },
  };
}
