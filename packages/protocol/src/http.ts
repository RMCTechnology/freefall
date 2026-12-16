/**
 * HTTP API served by the gateway for the admin console (FR-18, FR-20), the
 * client's history view (FR-17) and health checks. All JSON; all routes
 * except health require `Authorization: Bearer <token>`. Admin routes require
 * an `owner` or `admin` seat in the workspace. Errors use {@link HttpErrorBody}.
 */
import { z } from "zod";
import { Id, Locale, Timestamp } from "./common.ts";
import { RecipeSummary } from "./recipes.ts";
import { ErrorCode } from "./server-messages.ts";
import {
  AuditKind,
  AuditRecord,
  ModelConfig,
  ModelHosting,
  Policy,
  Region,
  Seat,
  SeatRole,
  SessionLogEntry,
  SessionSummary,
  UsageSummary,
  Workspace,
} from "./workspace.ts";

/** WebSocket endpoint path for client sessions. */
export const WS_SESSION_PATH = "/v1/session";

/** Route templates. `:param` segments are path parameters. */
export const ROUTES = {
  health: "/healthz",
  ready: "/readyz",
  workspace: "/v1/workspaces/:workspaceId",
  policy: "/v1/workspaces/:workspaceId/policy",
  seats: "/v1/workspaces/:workspaceId/seats",
  seat: "/v1/workspaces/:workspaceId/seats/:seatId",
  usage: "/v1/workspaces/:workspaceId/usage",
  audit: "/v1/workspaces/:workspaceId/audit",
  auditExport: "/v1/workspaces/:workspaceId/audit/export",
  providers: "/v1/providers",
  mySessions: "/v1/me/sessions",
  mySessionLog: "/v1/me/sessions/:sessionId/log",
  mySession: "/v1/me/sessions/:sessionId",
  myHistory: "/v1/me/history",
  myRecipes: "/v1/me/recipes",
  myRecipe: "/v1/me/recipes/:recipeId",
} as const;
export type RouteName = keyof typeof ROUTES;

/** Substitute `:params` in a route template (values are URI-encoded). */
export function buildPath(template: string, params: Record<string, string>): string {
  return template.replace(/:([A-Za-z]+)/g, (_, name: string) => {
    const v = params[name];
    if (v === undefined) throw new Error(`missing path parameter ${name}`);
    return encodeURIComponent(v);
  });
}

/** Error response body for every non-2xx response. */
export const HttpErrorBody = z.object({
  error: z.object({ code: ErrorCode, message: z.string() }),
});
export type HttpErrorBody = z.infer<typeof HttpErrorBody>;

/** `GET /healthz`, `GET /readyz`. */
export const HealthResponse = z.object({
  status: z.enum(["ok", "degraded", "down"]),
  version: z.string(),
  region: Region.optional(),
  checks: z.record(z.string(), z.enum(["ok", "degraded", "down"])).default({}),
});
export type HealthResponse = z.infer<typeof HealthResponse>;

/** `GET /v1/workspaces/:id` -> Workspace. `PATCH` body: */
export const WorkspaceUpdate = z.object({
  name: z.string().min(1).max(200).optional(),
  modelConfig: ModelConfig.optional(),
  defaultLocale: Locale.optional(),
});
export type WorkspaceUpdate = z.infer<typeof WorkspaceUpdate>;
export const WorkspaceResponse = Workspace;

/** `PUT /v1/workspaces/:id/policy` body (server sets workspaceId/updatedAt/updatedBy). `GET` returns Policy. */
export const PolicyUpdate = Policy.omit({ workspaceId: true, updatedAt: true, updatedBy: true });
export type PolicyUpdate = z.infer<typeof PolicyUpdate>;
export const PolicyResponse = Policy;

/** `GET /v1/workspaces/:id/seats`. */
export const SeatListResponse = z.object({ seats: z.array(Seat) });
export type SeatListResponse = z.infer<typeof SeatListResponse>;
/** `POST /v1/workspaces/:id/seats` body -> Seat (status `invited`). */
export const SeatInvite = z.object({ email: z.email(), role: SeatRole.default("member"), displayName: z.string().max(200).optional() });
export type SeatInvite = z.infer<typeof SeatInvite>;
/** `PATCH /v1/workspaces/:id/seats/:seatId` body -> Seat. `DELETE` -> 204. */
export const SeatUpdate = z.object({ role: SeatRole.optional(), status: z.enum(["active", "suspended"]).optional() });
export type SeatUpdate = z.infer<typeof SeatUpdate>;

/** `GET /v1/workspaces/:id/usage` -> current period, pooled plus per seat. */
export const UsageResponse = z.object({ workspace: UsageSummary, seats: z.array(UsageSummary) });
export type UsageResponse = z.infer<typeof UsageResponse>;

/** Query for `GET /v1/workspaces/:id/audit` (query-string values are strings). */
export const AuditQuery = z.object({
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
  kind: AuditKind.optional(),
  userId: Id.optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});
export type AuditQuery = z.infer<typeof AuditQuery>;
export const AuditListResponse = z.object({ records: z.array(AuditRecord), nextCursor: z.string().optional() });
export type AuditListResponse = z.infer<typeof AuditListResponse>;

/**
 * Query for `GET /v1/workspaces/:id/audit/export`. Response is a download:
 * `application/x-ndjson` (one AuditRecord per line) or `text/csv`.
 */
export const AuditExportQuery = z.object({
  from: z.coerce.number().int().nonnegative().optional(),
  to: z.coerce.number().int().nonnegative().optional(),
  format: z.enum(["jsonl", "csv"]).default("jsonl"),
});
export type AuditExportQuery = z.infer<typeof AuditExportQuery>;

/** Model component kinds a provider can serve. */
export const ModelKind = z.enum(["planner", "guard", "voice", "tts", "injection", "vision"]);
export type ModelKind = z.infer<typeof ModelKind>;

/** One entry of the provider catalog shown in the admin model picker. */
export const ProviderInfo = z.object({
  id: z.string(),
  displayName: z.string(),
  kinds: z.array(ModelKind),
  hosting: z.array(ModelHosting),
  regions: z.array(Region),
  models: z.array(z.object({ id: z.string(), kinds: z.array(ModelKind), displayName: z.string().optional() })),
  /** Whether the server has credentials configured for it. */
  configured: z.boolean(),
  /** Provider needs a custom `endpoint` (EU-hosted / on-prem / OpenAI-compatible). */
  requiresEndpoint: z.boolean().default(false),
});
export type ProviderInfo = z.infer<typeof ProviderInfo>;
/** `GET /v1/providers`. */
export const ProviderListResponse = z.object({ providers: z.array(ProviderInfo) });
export type ProviderListResponse = z.infer<typeof ProviderListResponse>;

/** `GET /v1/me/sessions?cursor=&limit=`. */
export const SessionListResponse = z.object({ sessions: z.array(SessionSummary), nextCursor: z.string().optional() });
export type SessionListResponse = z.infer<typeof SessionListResponse>;
/** `GET /v1/me/sessions/:sessionId/log`. `DELETE /v1/me/sessions/:sessionId` and `DELETE /v1/me/history` -> 204. */
export const SessionLogResponse = z.object({ sessionId: Id, entries: z.array(SessionLogEntry) });
export type SessionLogResponse = z.infer<typeof SessionLogResponse>;

/** `GET /v1/me/recipes`. `DELETE /v1/me/recipes/:recipeId` -> 204. */
export const RecipeListResponse = z.object({ recipes: z.array(RecipeSummary) });
export type RecipeListResponse = z.infer<typeof RecipeListResponse>;

/** Token claims the gateway derives from a bearer token (dev tokens and real IdP tokens alike). */
export const AuthClaims = z.object({
  userId: Id,
  workspaceId: Id,
  role: SeatRole,
  email: z.email().optional(),
  expiresAt: Timestamp,
});
export type AuthClaims = z.infer<typeof AuthClaims>;
