/**
 * @freefall/gateway
 *
 * The realtime session gateway: the WebSocket endpoint the macOS client
 * connects to (auth, session start/resume with replay, ordered sequencing,
 * audio and media routing, backpressure, heartbeats), the wiring of every
 * server package around agent-core, and the REST admin API.
 *
 * Run it with `tsx src/server.ts`; embed it with {@link createGateway}.
 */

/** Package identifier, useful for diagnostics and telemetry resource attributes. */
export const PACKAGE_NAME = "@freefall/gateway" as const;

export { createGateway, type Gateway } from "./app.ts";
export { loadConfig, parseConfig, describeConfig, ConfigError, GatewayConfigSchema, CONFIG_ENV, type GatewayConfig, type GatewayConfigInput } from "./config.ts";
export { Authenticator, AuthError, signJwt, bearerToken, safeEqual, type AuthenticatorOptions, type AuthFailure, type JwtPayload } from "./auth.ts";
export { AccessError, authenticate, isAdmin, type Principal } from "./access.ts";
export { createLogger, silentLogger, errorFields, type Logger, type LogFields, type LogLevel, type LoggerOptions } from "./logger.ts";
export { GatewayMetrics, COUNTERS } from "./metrics.ts";
export { mergePolicy, effectivePolicy, NOTHING_ALLOWED } from "./policy.ts";
export { createProviderSetup, credentialViolations, WorkspaceProviders, type ProviderSetup, type ProviderSetupOptions } from "./providers.ts";
export { createServices, type GatewayServices, type ServiceOverrides, type AgentSessionCreator, type VoiceSessionCreator } from "./services.ts";
export { GatewaySession, CLOSE_SEQUENCE_GAP, newResumeToken, planStateFrom, type SessionState, type ResumeResult, type GatewaySessionOptions } from "./session.ts";
export { SessionManager } from "./session-manager.ts";
export { SessionSocketServer } from "./ws-server.ts";
export { WsTransport, closeCodeFor, CLOSE_NORMAL, CLOSE_SUPERSEDED, CLOSE_SLOW_CONSUMER, type Transport } from "./transport.ts";
export { RecipeHandler, TraceRecorder, recipeInstruction } from "./recipes.ts";
export { createApiRouter, GATEWAY_ROUTES, GATEWAY_VERSION, WorkspaceCreate, RecipeImportBody } from "./http/api.ts";
export { Router, HttpError, statusFor, type HttpResult, type RouteContext } from "./http/router.ts";
export { InMemoryWorkspaceStore, SqliteWorkspaceStore, defaultPolicy, accountFor, type WorkspaceStore } from "./store/workspace-store.ts";
export { seedDevWorkspace, DEV_OWNER_USER_ID } from "./seed.ts";
