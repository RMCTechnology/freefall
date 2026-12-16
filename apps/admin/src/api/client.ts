/**
 * Typed client for the gateway REST admin API. Every response is validated
 * with the zod schemas from `@freefall/protocol`; failures surface as
 * {@link ApiError} with a stable `kind` the UI maps to an error state.
 */
import {
  AuditListResponse,
  AuditRecord,
  HttpErrorBody,
  PolicyResponse,
  ProviderListResponse,
  RecipeSummary,
  Seat,
  SeatListResponse,
  SessionListResponse,
  UsageResponse,
  Workspace,
  ROUTES,
  buildPath,
  type AuditExportQuery,
  type AuditKind,
  type PolicyUpdate,
  type ProviderInfo,
  type SeatInvite,
  type SeatUpdate,
  type WorkspaceUpdate,
} from "@freefall/protocol";
import { z } from "zod";

/** Gateway-specific routes (not part of the protocol `ROUTES`). */
export const ADMIN_ROUTES = {
  me: "/v1/me",
  myRecipeExport: "/v1/me/recipes/:recipeId/export",
  safetyFlagged: "/v1/workspaces/:workspaceId/safety/flagged",
} as const;

/** `GET /v1/me`. */
export const MeResponse = z.object({
  userId: z.string(),
  role: z.enum(["owner", "admin", "member"]),
  email: z.string().optional(),
  seat: Seat.nullish(),
  workspace: z.object({ id: z.string(), name: z.string(), plan: Workspace.shape.plan, region: Workspace.shape.region }),
});
export type MeResponse = z.infer<typeof MeResponse>;

/** `POST /v1/me/recipes` response. */
export const RecipeImportResponse = z.object({ recipe: RecipeSummary, warnings: z.array(z.string()).default([]) });
export type RecipeImportResponse = z.infer<typeof RecipeImportResponse>;

const RecipeListBody = z.object({ recipes: z.array(RecipeSummary) });

/** Why a request failed. */
export type ApiErrorKind = "network" | "unauthorized" | "forbidden" | "not_found" | "validation" | "conflict" | "server" | "invalid_response";

/** Error thrown for every failed request. */
export class ApiError extends Error {
  override readonly name = "ApiError";
  constructor(
    readonly kind: ApiErrorKind,
    readonly status: number,
    message: string,
    /** Protocol error code from the response body, when present. */
    readonly code?: string,
  ) {
    super(message);
  }
}

function kindFor(status: number): ApiErrorKind {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status >= 500) return "server";
  return "validation";
}

/** Options for {@link AdminApi}. */
export interface AdminApiOptions {
  /** Gateway base URL without trailing slash; empty for same origin. */
  baseUrl: string;
  /** Returns the current bearer token (read on every request). */
  getToken: () => string | undefined;
  /** Called when the gateway answers 401 so the app can sign the user out. */
  onUnauthorized?: () => void;
  /** Injectable for tests; defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

/** A downloaded export. */
export interface ExportFile {
  blob: Blob;
  filename: string;
}

/** Audit search filters. */
export interface AuditFilters {
  from?: number;
  to?: number;
  kind?: AuditKind;
  userId?: string;
  cursor?: string;
  limit?: number;
}

/** Typed gateway admin client bound to one workspace. */
export class AdminApi {
  readonly #opts: AdminApiOptions;

  constructor(options: AdminApiOptions) {
    this.#opts = options;
  }

  async #send(method: string, path: string, init: { query?: Record<string, string | number | undefined>; body?: unknown } = {}): Promise<Response> {
    const url = new URL(`${this.#opts.baseUrl.replace(/\/+$/, "")}${path}`, typeof location === "undefined" ? "http://localhost" : location.href);
    for (const [k, v] of Object.entries(init.query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { accept: "application/json" };
    const token = this.#opts.getToken();
    if (token !== undefined) headers["authorization"] = `Bearer ${token}`;
    if (init.body !== undefined) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await (this.#opts.fetch ?? fetch)(url.toString(), { method, headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) });
    } catch {
      throw new ApiError("network", 0, "Could not reach the gateway.");
    }
    if (res.ok) return res;
    let message = `Request failed (${res.status}).`;
    let code: string | undefined;
    try {
      const parsed = HttpErrorBody.safeParse(await res.json());
      if (parsed.success) {
        message = parsed.data.error.message;
        code = parsed.data.error.code;
      }
    } catch {
      /* non-JSON error body */
    }
    if (res.status === 401) this.#opts.onUnauthorized?.();
    throw new ApiError(kindFor(res.status), res.status, message, code);
  }

  async #json<T>(schema: z.ZodType<T>, method: string, path: string, init?: { query?: Record<string, string | number | undefined>; body?: unknown }): Promise<T> {
    const res = await this.#send(method, path, init);
    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new ApiError("invalid_response", res.status, "The gateway returned an unreadable response.");
    }
    const parsed = schema.safeParse(data);
    if (!parsed.success) throw new ApiError("invalid_response", res.status, "The gateway returned an unexpected response.");
    return parsed.data;
  }

  /** Identify the token's user, role and workspace. */
  me(): Promise<MeResponse> {
    return this.#json(MeResponse, "GET", ADMIN_ROUTES.me);
  }

  /** Fetch the workspace. */
  getWorkspace(workspaceId: string): Promise<Workspace> {
    return this.#json(Workspace, "GET", buildPath(ROUTES.workspace, { workspaceId }));
  }

  /** Update name, default locale or model configuration (residency-checked server side). */
  updateWorkspace(workspaceId: string, update: WorkspaceUpdate): Promise<Workspace> {
    return this.#json(Workspace, "PATCH", buildPath(ROUTES.workspace, { workspaceId }), { body: update });
  }

  /** Fetch the workspace policy. */
  getPolicy(workspaceId: string) {
    return this.#json(PolicyResponse, "GET", buildPath(ROUTES.policy, { workspaceId }));
  }

  /** Replace the workspace policy. */
  putPolicy(workspaceId: string, policy: PolicyUpdate) {
    return this.#json(PolicyResponse, "PUT", buildPath(ROUTES.policy, { workspaceId }), { body: policy });
  }

  /** List seats. */
  async listSeats(workspaceId: string): Promise<Seat[]> {
    return (await this.#json(SeatListResponse, "GET", buildPath(ROUTES.seats, { workspaceId }))).seats;
  }

  /** Invite a seat. */
  inviteSeat(workspaceId: string, invite: SeatInvite): Promise<Seat> {
    return this.#json(Seat, "POST", buildPath(ROUTES.seats, { workspaceId }), { body: invite });
  }

  /** Change a seat's role or suspend/reactivate it. */
  updateSeat(workspaceId: string, seatId: string, update: SeatUpdate): Promise<Seat> {
    return this.#json(Seat, "PATCH", buildPath(ROUTES.seat, { workspaceId, seatId }), { body: update });
  }

  /** Remove a seat. */
  async removeSeat(workspaceId: string, seatId: string): Promise<void> {
    await this.#send("DELETE", buildPath(ROUTES.seat, { workspaceId, seatId }));
  }

  /** Current-period usage, pooled and per seat. */
  usage(workspaceId: string): Promise<UsageResponse> {
    return this.#json(UsageResponse, "GET", buildPath(ROUTES.usage, { workspaceId }));
  }

  /** One page of audit records. */
  listAudit(workspaceId: string, filters: AuditFilters = {}): Promise<AuditListResponse> {
    return this.#json(AuditListResponse, "GET", buildPath(ROUTES.audit, { workspaceId }), { query: { ...filters } });
  }

  /** Download the audit log as JSONL or CSV. */
  async exportAudit(workspaceId: string, query: Partial<Pick<AuditExportQuery, "from" | "to" | "format">> = {}): Promise<ExportFile> {
    const format = query.format ?? "jsonl";
    const res = await this.#send("GET", buildPath(ROUTES.auditExport, { workspaceId }), { query: { format, from: query.from, to: query.to } });
    const blob = await res.blob();
    const match = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "");
    return { blob, filename: match?.[1] ?? `audit.${format}` };
  }

  /** Model provider catalog for the picker. */
  async providers(): Promise<ProviderInfo[]> {
    return (await this.#json(ProviderListResponse, "GET", ROUTES.providers)).providers;
  }

  /** The signed-in admin's own sessions (self-service history). */
  listMySessions(limit = 50) {
    return this.#json(SessionListResponse, "GET", ROUTES.mySessions, { query: { limit } });
  }

  /** Delete one of the signed-in user's sessions. */
  async deleteMySession(sessionId: string): Promise<void> {
    await this.#send("DELETE", buildPath(ROUTES.mySession, { sessionId }));
  }

  /** Delete all of the signed-in user's history. */
  async deleteMyHistory(): Promise<void> {
    await this.#send("DELETE", ROUTES.myHistory);
  }

  /** Recipes visible to the signed-in user (own and workspace-shared). */
  async listRecipes() {
    return (await this.#json(RecipeListBody, "GET", ROUTES.myRecipes)).recipes;
  }

  /** Import a recipe export (JSON text) into the workspace-shared or personal scope. */
  importRecipe(recipeJson: string, scope: "user" | "shared"): Promise<RecipeImportResponse> {
    return this.#json(RecipeImportResponse, "POST", ROUTES.myRecipes, { body: { recipe: recipeJson, scope } });
  }

  /** Export one recipe as JSON text. */
  async exportRecipe(recipeId: string): Promise<ExportFile> {
    const res = await this.#send("GET", buildPath(ADMIN_ROUTES.myRecipeExport, { recipeId }));
    return { blob: await res.blob(), filename: `recipe-${recipeId}.json` };
  }

  /** Delete a recipe. */
  async deleteRecipe(recipeId: string): Promise<void> {
    await this.#send("DELETE", buildPath(ROUTES.myRecipe, { recipeId }));
  }
}

export { AuditRecord };
