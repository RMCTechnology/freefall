/**
 * RecipeService: the entry point used by the gateway/agent runtime. It
 * enforces plan entitlement (Pro/Business), scope rules for per-user versus
 * shared-workspace recipes, versioning, and name-based lookup.
 */
import type { PlanTier, Recipe, RecipeArgs, RecipeSummary, SeatRole } from "@freefall/protocol";
import { extractRecipe, type ExtractOptions, type ExtractionResult } from "./extract.ts";
import { resolveByName, type NameMatch } from "./match.ts";
import { planRecipeRun, type RunPlan } from "./plan.ts";
import { SHARED_OWNER_ID, type VersionedRecipeStore } from "./store.ts";
import type { ArgError } from "./template.ts";
import type { SessionTraceInput } from "./trace.ts";
import { exportRecipe, importRecipe, validateRecipe } from "./validate.ts";

/** Decides whether a plan may use recipes. May be async (billing lookup). */
export type PlanEntitlementCheck = (plan: PlanTier, workspaceId: string) => boolean | Promise<boolean>;

/** Default entitlement: Pro and Business (and Enterprise, which includes Business). Personal is excluded. */
export const defaultPlanEntitlement: PlanEntitlementCheck = (plan) => plan === "pro" || plan === "business" || plan === "enterprise";

/** Thrown when a workspace's plan does not include recipes. */
export class RecipeEntitlementError extends Error {
  readonly code = "recipes_not_entitled" as const;
  constructor(readonly plan: PlanTier) {
    super(`Recipes are available on Pro and Business plans (current plan: ${plan}).`);
    this.name = "RecipeEntitlementError";
  }
}

/** Thrown when the actor may not perform an operation on a recipe. */
export class RecipePermissionError extends Error {
  readonly code = "recipes_forbidden" as const;
  constructor(message: string) {
    super(message);
    this.name = "RecipePermissionError";
  }
}

/** Thrown when a recipe or argument set is invalid. */
export class RecipeValidationError extends Error {
  constructor(
    message: string,
    readonly errors: string[],
  ) {
    super(message);
    this.name = "RecipeValidationError";
  }
}

/** Who is calling. */
export interface RecipeActor {
  workspaceId: string;
  userId: string;
  /** Seat role; shared recipes can be changed or deleted by owner/admin only. */
  role?: SeatRole;
}

/** Where a recipe lives. */
export type RecipeScope = "user" | "shared";

/** Service construction options. */
export interface RecipeServiceOptions {
  store: VersionedRecipeStore;
  /** Looks up the workspace's current plan. */
  getPlan(workspaceId: string): Promise<PlanTier>;
  /** Entitlement predicate; defaults to {@link defaultPlanEntitlement}. */
  entitlement?: PlanEntitlementCheck;
  now?: () => number;
  newId?: () => string;
}

/** Result of resolving a recipe run request. */
export type RunRequestResult =
  | { status: "ready"; recipe: Recipe; plan: RunPlan; warnings: string[] }
  | { status: "invalid_args"; recipe: Recipe; errors: ArgError[] }
  | { status: "ambiguous"; candidates: NameMatch<RecipeSummary>[] }
  | { status: "not_found" };

/** Recipes use case layer. */
export class RecipeService {
  readonly #opts: RecipeServiceOptions;

  constructor(options: RecipeServiceOptions) {
    this.#opts = options;
  }

  #now(): number {
    return (this.#opts.now ?? Date.now)();
  }

  /** @throws RecipeEntitlementError when the workspace plan excludes recipes. */
  async assertEntitled(workspaceId: string): Promise<void> {
    const plan = await this.#opts.getPlan(workspaceId);
    const allowed = await (this.#opts.entitlement ?? defaultPlanEntitlement)(plan, workspaceId);
    if (!allowed) throw new RecipeEntitlementError(plan);
  }

  /** Whether the workspace may use recipes (non-throwing variant). */
  async isEntitled(workspaceId: string): Promise<boolean> {
    try {
      await this.assertEntitled(workspaceId);
      return true;
    } catch (e) {
      if (e instanceof RecipeEntitlementError) return false;
      throw e;
    }
  }

  #canManageShared(actor: RecipeActor): boolean {
    return actor.role === "owner" || actor.role === "admin";
  }

  /** List recipes visible to the actor (own and shared). */
  async list(actor: RecipeActor): Promise<RecipeSummary[]> {
    await this.assertEntitled(actor.workspaceId);
    return this.#opts.store.list(actor.workspaceId, actor.userId);
  }

  /** Extract a recipe from a completed session trace and store it. */
  async saveFromTrace(actor: RecipeActor, trace: SessionTraceInput, options: ExtractOptions & { scope?: RecipeScope } = {}): Promise<ExtractionResult & { saved: Recipe }> {
    await this.assertEntitled(actor.workspaceId);
    const extraction = extractRecipe({ ...trace, workspaceId: actor.workspaceId, ownerId: actor.userId }, { ...options, now: this.#now() });
    const saved = await this.save(actor, extraction.recipe, options.scope ?? "user");
    return { ...extraction, saved };
  }

  /**
   * Store a recipe in the actor's scope. If a recipe with the same name
   * already exists there, it is replaced and its version incremented (the old
   * version stays in history).
   */
  async save(actor: RecipeActor, recipe: Recipe, scope: RecipeScope = "user"): Promise<Recipe> {
    await this.assertEntitled(actor.workspaceId);
    // Shared recipes run as other users' instructions, so only workspace admins may publish or
    // replace them (security review R-04): a member cannot plant steps in a colleague's session.
    if (scope === "shared" && !this.#canManageShared(actor)) {
      throw new RecipePermissionError(
        (await this.#sharedNameExists(actor, recipe.name)) ? "Only workspace admins can replace a shared recipe." : "Only workspace admins can publish a shared recipe.",
      );
    }
    const ownerId = scope === "shared" ? SHARED_OWNER_ID : actor.userId;
    const validated = validateRecipe({ ...recipe, workspaceId: actor.workspaceId, ownerId });
    if (!validated.ok) throw new RecipeValidationError("Invalid recipe", validated.errors);
    const existing = await this.#findInScope(actor.workspaceId, ownerId, recipe.name);
    const now = this.#now();
    const next: Recipe = existing
      ? { ...validated.recipe, id: existing.id, version: existing.version + 1, createdAt: existing.createdAt, updatedAt: now }
      : { ...validated.recipe, id: validated.recipe.id || (this.#opts.newId ?? (() => crypto.randomUUID()))(), version: 1, createdAt: now, updatedAt: now };
    await this.#opts.store.save(next);
    return next;
  }

  async #findInScope(workspaceId: string, ownerId: string, name: string): Promise<Recipe | undefined> {
    const found = await this.#opts.store.findByName(workspaceId, ownerId, name);
    return found !== undefined && found.ownerId === ownerId ? found : undefined;
  }

  async #sharedNameExists(actor: RecipeActor, name: string): Promise<boolean> {
    return (await this.#findInScope(actor.workspaceId, SHARED_OWNER_ID, name)) !== undefined;
  }

  /** Fetch a recipe by id if visible to the actor. */
  async get(actor: RecipeActor, recipeId: string): Promise<Recipe | undefined> {
    await this.assertEntitled(actor.workspaceId);
    const r = await this.#opts.store.get(actor.workspaceId, recipeId);
    return r !== undefined && (r.ownerId === actor.userId || r.ownerId === SHARED_OWNER_ID) ? r : undefined;
  }

  /** Delete a recipe. Own recipes: owner; shared: workspace admin/owner. */
  async delete(actor: RecipeActor, recipeId: string): Promise<boolean> {
    const r = await this.get(actor, recipeId);
    if (r === undefined) return false;
    if (r.ownerId === SHARED_OWNER_ID && !this.#canManageShared(actor)) throw new RecipePermissionError("Only workspace admins can delete a shared recipe.");
    await this.#opts.store.delete(actor.workspaceId, recipeId);
    return true;
  }

  /**
   * Resolve a run request by id or by spoken name (EN/TR, fuzzy) and plan it.
   * Returns `ambiguous` with candidates when several recipes fit equally.
   */
  async prepareRun(actor: RecipeActor, ref: { recipeId?: string; name?: string }, args: RecipeArgs = {}): Promise<RunRequestResult> {
    await this.assertEntitled(actor.workspaceId);
    let recipe: Recipe | undefined;
    if (ref.recipeId !== undefined) {
      recipe = await this.get(actor, ref.recipeId);
    } else if (ref.name !== undefined) {
      const exact = await this.#opts.store.findByName(actor.workspaceId, actor.userId, ref.name);
      if (exact !== undefined) recipe = exact;
      else {
        const resolution = resolveByName(ref.name, await this.#opts.store.list(actor.workspaceId, actor.userId));
        if (resolution.status === "ambiguous") return { status: "ambiguous", candidates: resolution.candidates };
        if (resolution.status === "match") recipe = await this.#opts.store.get(actor.workspaceId, resolution.item.id);
      }
    }
    if (recipe === undefined) return { status: "not_found" };
    const validated = validateRecipe(recipe);
    if (!validated.ok) throw new RecipeValidationError("Stored recipe is invalid", validated.errors);
    const planned = planRecipeRun(validated.recipe, args);
    if (!planned.ok) return { status: "invalid_args", recipe: validated.recipe, errors: planned.errors };
    return { status: "ready", recipe: validated.recipe, plan: planned.plan, warnings: [...validated.warnings, ...planned.warnings] };
  }

  /** Export a visible recipe as portable JSON. */
  async export(actor: RecipeActor, recipeId: string): Promise<string> {
    const r = await this.get(actor, recipeId);
    if (r === undefined) throw new RecipeValidationError("Recipe not found", ["not_found"]);
    return exportRecipe(r);
  }

  /** Import exported JSON into the actor's scope. */
  async import(actor: RecipeActor, json: string, scope: RecipeScope = "user"): Promise<{ recipe: Recipe; warnings: string[] }> {
    await this.assertEntitled(actor.workspaceId);
    const ownerId = scope === "shared" ? SHARED_OWNER_ID : actor.userId;
    const imported = importRecipe(json, { workspaceId: actor.workspaceId, ownerId, now: this.#now() });
    const saved = await this.save(actor, imported.recipe, scope);
    return { recipe: saved, warnings: imported.warnings };
  }

  /** Earlier versions of a recipe, oldest first. */
  async history(actor: RecipeActor, recipeId: string): Promise<Recipe[]> {
    const r = await this.get(actor, recipeId);
    return r === undefined ? [] : this.#opts.store.history(actor.workspaceId, recipeId);
  }
}
