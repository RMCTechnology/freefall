/**
 * REST API for the admin console, the SDK and the client's history view
 * (docs/CONTRACTS.md section 10; FR-17, FR-18, FR-19, FR-20).
 *
 * Every route except health, readiness and metrics requires
 * `Authorization: Bearer <token>`. Workspace routes require the token's
 * workspace to match the path; admin routes need an `owner` or `admin` seat.
 * Bodies and queries are validated with the protocol's zod schemas.
 */
import { randomUUID } from "node:crypto";
import {
  AuditExportQuery,
  AuditListResponse,
  AuditQuery,
  ModelConfig,
  PlanTier,
  PolicyUpdate,
  Region,
  ROUTES,
  Locale,
  SeatInvite,
  SeatUpdate,
  WorkspaceUpdate,
  type HealthResponse,
  type Policy,
  type Seat,
  type SeatRole,
  type UsageResponse,
  type Workspace,
} from "@freefall/protocol";
import { RecipeEntitlementError, RecipeImportError, RecipePermissionError, summarize } from "@freefall/recipes";
import { z } from "zod";
import { AccessError, authenticate, isAdmin, type Principal } from "../access.ts";
import { bearerToken, safeEqual } from "../auth.ts";
import type { GatewayServices } from "../services.ts";
import type { SessionManager } from "../session-manager.ts";
import { HttpError, Router, type HttpResult, type RouteContext } from "./router.ts";

/** Gateway version reported by health checks. */
export const GATEWAY_VERSION = "0.1.0";

/** Extra routes beyond the protocol's `ROUTES` (same template syntax). */
export const GATEWAY_ROUTES = {
  metrics: "/metrics",
  workspaces: "/v1/workspaces",
  safetyFlagged: "/v1/workspaces/:workspaceId/safety/flagged",
  me: "/v1/me",
  myExport: "/v1/me/export",
  myRecipeExport: "/v1/me/recipes/:recipeId/export",
} as const;

/** Operator body for `POST /v1/workspaces` (workspace provisioning). */
export const WorkspaceCreate = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{3,64}$/).optional(),
  name: z.string().min(1).max(200),
  plan: PlanTier,
  region: Region.optional(),
  modelConfig: ModelConfig,
  defaultLocale: Locale.default("auto"),
  owner: z.object({ userId: z.string().min(1).max(128), email: z.email(), displayName: z.string().max(200).optional() }),
});
export type WorkspaceCreate = z.infer<typeof WorkspaceCreate>;

/** Body for `POST /v1/me/recipes`: a recipe export envelope (as JSON value or string). */
export const RecipeImportBody = z.object({
  recipe: z.union([z.string().min(2).max(1_000_000), z.record(z.string(), z.unknown())]),
  scope: z.enum(["user", "shared"]).default("user"),
});

/** Session list query (`cursor`, `limit`). */
const SessionListQuery = z.object({ cursor: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).optional() });

/** State the readiness probe reports. */
export interface ApiState {
  shuttingDown: boolean;
}

const ok = (json: unknown, status = 200): HttpResult => ({ status, json });
const noContent = (): HttpResult => ({ status: 204 });

/** Build the API router. */
export function createApiRouter(services: GatewayServices, sessions: SessionManager, state: ApiState): Router {
  const router = new Router();
  const { config, workspaces, usage, history, recipes, clock } = services;

  const principal = async (ctx: RouteContext, workspaceId?: string): Promise<Principal> =>
    authenticate(services, bearerToken(ctx.req.headers.authorization), workspaceId);
  const member = (ctx: RouteContext): Promise<Principal> => principal(ctx, ctx.params["workspaceId"]);
  const admin = async (ctx: RouteContext): Promise<Principal> => {
    const p = await member(ctx);
    if (!isAdmin(p.role)) throw new AccessError("forbidden", "Workspace admin role required.");
    return p;
  };
  const audit = (p: Principal, kind: "policy.changed" | "seat.changed" | "model_config.changed", summary: string, metadata: Record<string, string | number | boolean> = {}): Promise<unknown> =>
    history.audit.record({ workspaceId: p.workspace.id, userId: p.claims.userId, kind, actor: "admin", summary, metadata });
  const operator = (ctx: RouteContext): void => {
    const token = bearerToken(ctx.req.headers.authorization);
    if (config.operatorToken === undefined || token === undefined || !safeEqual(token, config.operatorToken)) {
      throw new AccessError(token === undefined ? "unauthorized" : "forbidden", "Operator token required.");
    }
  };

  /* ------------------------------- health ------------------------------ */
  router.on("GET", ROUTES.health, async () => ok({ status: "ok", version: GATEWAY_VERSION, region: config.region, checks: {} } satisfies HealthResponse));

  router.on("GET", ROUTES.ready, async () => {
    const checks: Record<string, "ok" | "degraded" | "down"> = {};
    try {
      await workspaces.getWorkspace("__readiness__");
      checks["workspaces"] = "ok";
    } catch {
      checks["workspaces"] = "down";
    }
    try {
      await usage.summary("__readiness__").catch((e: unknown) => {
        if (!(e instanceof Error && e.name === "BillingError")) throw e;
      });
      checks["usage"] = "ok";
    } catch {
      checks["usage"] = "down";
    }
    checks["sessions"] = state.shuttingDown ? "down" : "ok";
    const down = Object.values(checks).includes("down");
    const body: HealthResponse = { status: down ? "down" : "ok", version: GATEWAY_VERSION, region: config.region, checks };
    return ok(body, down ? 503 : 200);
  });

  router.on("GET", GATEWAY_ROUTES.metrics, async (ctx) => {
    if (config.metricsToken !== undefined) {
      const token = bearerToken(ctx.req.headers.authorization);
      if (token === undefined || !safeEqual(token, config.metricsToken)) throw new AccessError("unauthorized", "Metrics token required.");
    }
    return { status: 200, text: services.metrics.render(services.telemetry.registry), contentType: "text/plain; version=0.0.4; charset=utf-8" };
  });

  /* ----------------------------- workspaces ---------------------------- */
  router.on("POST", GATEWAY_ROUTES.workspaces, async (ctx) => {
    operator(ctx);
    const body = WorkspaceCreate.parse(await ctx.body());
    const now = clock.now();
    const workspace: Workspace = {
      id: body.id ?? `ws_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
      name: body.name,
      plan: body.plan,
      region: body.region ?? config.region,
      modelConfig: body.modelConfig,
      defaultLocale: body.defaultLocale,
      createdAt: now,
      updatedAt: now,
    };
    if ((await workspaces.getWorkspace(workspace.id)) !== undefined) throw new HttpError(409, "bad_request", "Workspace already exists.");
    const violations = services.providers.validate(workspace);
    if (violations.length > 0) throw new HttpError(400, "bad_request", `Data residency violation: ${violations.map((v) => v.reason).join("; ")}`);
    const credentials = services.providers.validateCredentials(workspace);
    if (credentials.length > 0) throw new HttpError(400, "bad_request", `Model credential policy violation: ${credentials.map((v) => `${v.kind}: ${v.reason}`).join("; ")}`);
    await workspaces.putWorkspace(workspace);
    const seat: Seat = {
      id: `seat_${randomUUID()}`,
      workspaceId: workspace.id,
      userId: body.owner.userId,
      email: body.owner.email,
      ...(body.owner.displayName !== undefined ? { displayName: body.owner.displayName } : {}),
      role: "owner",
      status: "active",
      createdAt: now,
    };
    await workspaces.putSeat(seat);
    return ok(workspace, 201);
  });

  router.on("GET", ROUTES.workspace, async (ctx) => ok((await member(ctx)).workspace));

  router.on("PATCH", ROUTES.workspace, async (ctx) => {
    const p = await admin(ctx);
    const update = WorkspaceUpdate.parse((await ctx.body()) ?? {});
    const next: Workspace = {
      ...p.workspace,
      ...(update.name !== undefined ? { name: update.name } : {}),
      ...(update.modelConfig !== undefined ? { modelConfig: update.modelConfig } : {}),
      ...(update.defaultLocale !== undefined ? { defaultLocale: update.defaultLocale } : {}),
      updatedAt: clock.now(),
    };
    if (update.modelConfig !== undefined) {
      const credentials = services.providers.validateCredentials(next);
      if (credentials.length > 0) {
        throw new HttpError(400, "bad_request", `Model credential policy violation: ${credentials.map((v) => `${v.kind}: ${v.reason}`).join("; ")}`);
      }
      const violations = services.providers.validate(next);
      if (violations.length > 0) {
        throw new HttpError(400, "bad_request", `Data residency violation for region ${next.region}: ${violations.map((v) => `${v.kind}: ${v.reason}`).join("; ")}`);
      }
    }
    await workspaces.putWorkspace(next);
    if (update.modelConfig !== undefined) {
      const kinds = Object.keys(update.modelConfig).join(",");
      await audit(p, "model_config.changed", "model configuration changed", { kinds });
    }
    return ok(next);
  });

  /* ------------------------------- policy ------------------------------ */
  router.on("GET", ROUTES.policy, async (ctx) => ok(await workspaces.getPolicy((await member(ctx)).workspace.id)));

  router.on("PUT", ROUTES.policy, async (ctx) => {
    const p = await admin(ctx);
    const update = PolicyUpdate.parse(await ctx.body());
    const policy: Policy = { ...update, workspaceId: p.workspace.id, updatedAt: clock.now(), updatedBy: p.claims.userId };
    await workspaces.putPolicy(policy);
    history.retention.setFromPolicy(policy);
    for (const session of sessions.forWorkspace(p.workspace.id)) session.applyWorkspacePolicy(policy);
    await audit(p, "policy.changed", "workspace policy changed", {
      allowlist: policy.appAllowlist.length,
      blocklist: policy.appBlocklist.length,
      confirmationMode: policy.confirmation.defaultMode,
      historyDays: policy.retention.historyDays,
    });
    return ok(policy);
  });

  /* -------------------------------- seats ------------------------------ */
  router.on("GET", ROUTES.seats, async (ctx) => {
    const p = await admin(ctx);
    return ok({ seats: await workspaces.listSeats(p.workspace.id) });
  });

  router.on("POST", ROUTES.seats, async (ctx) => {
    const p = await admin(ctx);
    const invite = SeatInvite.parse(await ctx.body());
    if (invite.role === "owner" && p.role !== "owner") throw new AccessError("forbidden", "Only an owner can invite an owner.");
    if ((await workspaces.findSeatByEmail(p.workspace.id, invite.email)) !== undefined) throw new HttpError(409, "bad_request", "A seat with this email already exists.");
    const seat: Seat = {
      id: `seat_${randomUUID()}`,
      workspaceId: p.workspace.id,
      // Bound to the real user id when the invitee first signs in with this email.
      userId: `invite_${randomUUID()}`,
      email: invite.email,
      ...(invite.displayName !== undefined ? { displayName: invite.displayName } : {}),
      role: invite.role,
      status: "invited",
      createdAt: clock.now(),
    };
    await workspaces.putSeat(seat);
    await audit(p, "seat.changed", "seat invited", { seatId: seat.id, role: seat.role });
    return ok(seat, 201);
  });

  const ensureOwnerRemains = async (workspaceId: string, changing: Seat, next: { role?: SeatRole; removed?: boolean; suspended?: boolean }): Promise<void> => {
    if (changing.role !== "owner" || changing.status !== "active") return;
    const losesOwner = next.removed === true || next.suspended === true || (next.role !== undefined && next.role !== "owner");
    if (!losesOwner) return;
    const owners = (await workspaces.listSeats(workspaceId)).filter((s) => s.role === "owner" && s.status === "active" && s.id !== changing.id);
    if (owners.length === 0) throw new HttpError(409, "bad_request", "A workspace must keep at least one active owner.");
  };

  const endUserSessions = (workspaceId: string, userId: string): void => {
    for (const session of sessions.forUser(workspaceId, userId)) void session.end("policy");
  };

  router.on("PATCH", ROUTES.seat, async (ctx) => {
    const p = await admin(ctx);
    const update = SeatUpdate.parse(await ctx.body());
    const seat = await workspaces.getSeat(p.workspace.id, ctx.params["seatId"] ?? "");
    if (seat === undefined) throw new HttpError(404, "not_found", "Seat not found.");
    if ((seat.role === "owner" || update.role === "owner") && p.role !== "owner") throw new AccessError("forbidden", "Only an owner can change owner seats.");
    await ensureOwnerRemains(p.workspace.id, seat, { ...(update.role !== undefined ? { role: update.role } : {}), suspended: update.status === "suspended" });
    const next: Seat = { ...seat, ...(update.role !== undefined ? { role: update.role } : {}), ...(update.status !== undefined ? { status: update.status } : {}) };
    await workspaces.putSeat(next);
    if (next.status === "suspended") endUserSessions(p.workspace.id, next.userId);
    await audit(p, "seat.changed", "seat updated", { seatId: seat.id, role: next.role, status: next.status });
    return ok(next);
  });

  router.on("DELETE", ROUTES.seat, async (ctx) => {
    const p = await admin(ctx);
    const seat = await workspaces.getSeat(p.workspace.id, ctx.params["seatId"] ?? "");
    if (seat === undefined) throw new HttpError(404, "not_found", "Seat not found.");
    if (seat.role === "owner" && p.role !== "owner") throw new AccessError("forbidden", "Only an owner can remove an owner.");
    await ensureOwnerRemains(p.workspace.id, seat, { removed: true });
    await workspaces.deleteSeat(p.workspace.id, seat.id);
    endUserSessions(p.workspace.id, seat.userId);
    await audit(p, "seat.changed", "seat removed", { seatId: seat.id });
    return noContent();
  });

  /* -------------------------------- usage ------------------------------ */
  router.on("GET", ROUTES.usage, async (ctx) => {
    const p = await admin(ctx);
    const seats = (await workspaces.listSeats(p.workspace.id)).filter((s) => s.status === "active");
    const body: UsageResponse = {
      workspace: await usage.summary(p.workspace.id),
      seats: await Promise.all(seats.map((s) => usage.summary(p.workspace.id, s.userId))),
    };
    return ok(body);
  });

  /* -------------------------------- audit ------------------------------ */
  router.on("GET", ROUTES.audit, async (ctx) => {
    const p = await admin(ctx);
    const q = AuditQuery.parse(ctx.query);
    let page;
    try {
      page = await history.audit.query(p.workspace.id, {
        limit: q.limit,
        ...(q.from !== undefined ? { from: q.from } : {}),
        ...(q.to !== undefined ? { to: q.to } : {}),
        ...(q.kind !== undefined ? { kind: q.kind } : {}),
        ...(q.userId !== undefined ? { userId: q.userId } : {}),
        ...(q.cursor !== undefined ? { cursor: q.cursor } : {}),
      });
    } catch (error) {
      if (error instanceof Error && /cursor/i.test(error.message)) throw new HttpError(400, "bad_request", "Invalid cursor.");
      throw error;
    }
    return ok(AuditListResponse.parse(page));
  });

  router.on("GET", ROUTES.auditExport, async (ctx) => {
    const p = await admin(ctx);
    const q = AuditExportQuery.parse(ctx.query);
    const stream = history.audit.export(p.workspace.id, {
      format: q.format,
      exportedBy: p.claims.userId,
      ...(q.from !== undefined ? { from: q.from } : {}),
      ...(q.to !== undefined ? { to: q.to } : {}),
    });
    const date = new Date(clock.now()).toISOString().slice(0, 10);
    return {
      status: 200,
      stream,
      contentType: q.format === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson; charset=utf-8",
      headers: { "content-disposition": `attachment; filename="audit-${p.workspace.id}-${date}.${q.format === "csv" ? "csv" : "jsonl"}"` },
    };
  });

  router.on("GET", GATEWAY_ROUTES.safetyFlagged, async (ctx) => {
    const p = await admin(ctx);
    const unreviewedOnly = ctx.query["unreviewed"] === "true";
    return ok({ sessions: await history.history.listFlagged(p.workspace.id, { unreviewedOnly }) });
  });

  /* ------------------------------ providers ---------------------------- */
  router.on("GET", ROUTES.providers, async (ctx) => {
    await principal(ctx);
    return ok({ providers: services.providers.catalog() });
  });

  /* --------------------------------- me -------------------------------- */
  router.on("GET", GATEWAY_ROUTES.me, async (ctx) => {
    const p = await principal(ctx);
    return ok({
      userId: p.claims.userId,
      role: p.role,
      ...(p.claims.email !== undefined ? { email: p.claims.email } : {}),
      seat: p.seat,
      workspace: { id: p.workspace.id, name: p.workspace.name, plan: p.workspace.plan, region: p.workspace.region },
    });
  });

  router.on("GET", GATEWAY_ROUTES.myExport, async (ctx) => {
    const p = await principal(ctx);
    const json = await history.privacy.exportUserDataJson(p.claims.userId, { workspaceId: p.workspace.id });
    return { status: 200, text: json, contentType: "application/json; charset=utf-8", headers: { "content-disposition": `attachment; filename="freefall-export.json"` } };
  });

  router.on("GET", ROUTES.mySessions, async (ctx) => {
    const p = await principal(ctx);
    const q = SessionListQuery.parse(ctx.query);
    try {
      const page = await history.history.listSessions(p.claims.userId, { ...(q.cursor !== undefined ? { cursor: q.cursor } : {}), ...(q.limit !== undefined ? { limit: q.limit } : {}) });
      return ok({ sessions: page.sessions.filter((s) => s.workspaceId === p.workspace.id), ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}) });
    } catch (error) {
      if (error instanceof Error && error.name === "HistoryError") throw new HttpError(400, "bad_request", "Invalid cursor.");
      throw error;
    }
  });

  router.on("GET", ROUTES.mySessionLog, async (ctx) => {
    const p = await principal(ctx);
    const sessionId = ctx.params["sessionId"] ?? "";
    const entries = (await history.history.getLog(p.claims.userId, sessionId)).filter((e) => e.workspaceId === p.workspace.id);
    return ok({ sessionId, entries });
  });

  router.on("DELETE", ROUTES.mySession, async (ctx) => {
    const p = await principal(ctx);
    await history.history.deleteSession(p.claims.userId, ctx.params["sessionId"] ?? "", { workspaceId: p.workspace.id });
    return noContent();
  });

  router.on("DELETE", ROUTES.myHistory, async (ctx) => {
    const p = await principal(ctx);
    await history.history.deleteAll(p.claims.userId, { workspaceId: p.workspace.id });
    return noContent();
  });

  /* ------------------------------- recipes ----------------------------- */
  const recipeActor = (p: Principal) => ({ workspaceId: p.workspace.id, userId: p.claims.userId, role: p.role });
  const recipeErrors = async (work: () => Promise<HttpResult>): Promise<HttpResult> => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof RecipeEntitlementError || error instanceof RecipePermissionError) throw new AccessError("forbidden", error.message);
      if (error instanceof RecipeImportError) throw new HttpError(400, "bad_request", error.message.slice(0, 1000));
      throw error;
    }
  };

  router.on("GET", ROUTES.myRecipes, async (ctx) => {
    const p = await principal(ctx);
    return recipeErrors(async () => ok({ recipes: await recipes.list(recipeActor(p)) }));
  });

  router.on("POST", ROUTES.myRecipes, async (ctx) => {
    const p = await principal(ctx);
    const body = RecipeImportBody.parse(await ctx.body());
    return recipeErrors(async () => {
      const json = typeof body.recipe === "string" ? body.recipe : JSON.stringify(body.recipe);
      const { recipe, warnings } = await recipes.import(recipeActor(p), json, body.scope);
      await history.audit.record({ workspaceId: p.workspace.id, userId: p.claims.userId, kind: "recipe.saved", actor: "user", summary: `recipe imported (${recipe.steps.length} steps)`, metadata: { count: recipe.steps.length } });
      return ok({ recipe: summarize(recipe), warnings }, 201);
    });
  });

  router.on("GET", ROUTES.myRecipe, async (ctx) => {
    const p = await principal(ctx);
    return recipeErrors(async () => {
      const recipe = await recipes.get(recipeActor(p), ctx.params["recipeId"] ?? "");
      if (recipe === undefined) throw new HttpError(404, "not_found", "Recipe not found.");
      return ok(recipe);
    });
  });

  router.on("GET", GATEWAY_ROUTES.myRecipeExport, async (ctx) => {
    const p = await principal(ctx);
    return recipeErrors(async () => {
      const id = ctx.params["recipeId"] ?? "";
      if ((await recipes.get(recipeActor(p), id)) === undefined) throw new HttpError(404, "not_found", "Recipe not found.");
      return { status: 200, text: await recipes.export(recipeActor(p), id), contentType: "application/json; charset=utf-8" };
    });
  });

  router.on("DELETE", ROUTES.myRecipe, async (ctx) => {
    const p = await principal(ctx);
    return recipeErrors(async () => {
      const removed = await recipes.delete(recipeActor(p), ctx.params["recipeId"] ?? "");
      if (!removed) throw new HttpError(404, "not_found", "Recipe not found.");
      await history.audit.record({ workspaceId: p.workspace.id, userId: p.claims.userId, kind: "recipe.deleted", actor: "user", summary: "recipe deleted" });
      return noContent();
    });
  });

  return router;
}
