/**
 * Saved recipes (FR-16): a completed task captured as a parameterised list of
 * steps that can be run again by name.
 *
 * Templating (binding): any string field inside a step's action may contain
 * `{{paramName}}` placeholders, substituted with the run's arguments before
 * the step is sent to the guard. Element refs are not stable across sessions,
 * so each step also stores a {@link ElementLocator} used to re-resolve the
 * target against the live accessibility tree or DOM at run time.
 */
import { z } from "zod";
import { Action, ActionClass, RiskCategory } from "./actions.ts";
import { BundleId, Id, Locale, Timestamp } from "./common.ts";

/**
 * Placeholder pattern used in recipe step strings; capture group 1 is the
 * parameter name. Non-global on purpose: use
 * `new RegExp(RECIPE_PLACEHOLDER.source, "g")` to scan for all occurrences.
 */
export const RECIPE_PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/;

/** Type of a recipe parameter. */
export const RecipeParamType = z.enum(["string", "number", "boolean", "date", "email", "url"]);
export type RecipeParamType = z.infer<typeof RecipeParamType>;

/** Declared recipe parameter. */
export const RecipeParam = z.object({
  name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "identifier"),
  type: RecipeParamType,
  description: z.string().max(500).optional(),
  required: z.boolean().default(true),
  default: z.union([z.string(), z.number(), z.boolean()]).optional(),
});
export type RecipeParam = z.infer<typeof RecipeParam>;

/** Session-independent description of an element, used to re-find a target at run time. */
export const ElementLocator = z.object({
  source: z.enum(["ax", "dom"]),
  role: z.string().optional(),
  label: z.string().optional(),
  identifier: z.string().optional(),
  /** Labels/roles of ancestors from the window (or document) root, outermost first. */
  path: z.array(z.string()).optional(),
  /** Window-relative position hint (0..1 of window width/height). */
  relativePosition: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).optional(),
});
export type ElementLocator = z.infer<typeof ElementLocator>;

/** One recorded recipe step. */
export const RecipeStep = z.object({
  id: Id,
  description: z.string().max(500),
  action: Action,
  /** Locators for the action's targets, keyed by field (`target`, `from`, `to`, `ref`). */
  locators: z.record(z.string(), ElementLocator).default({}),
  /** App expected to be frontmost when the step runs. */
  expectedApp: BundleId.optional(),
  actionClass: ActionClass,
  riskCategory: RiskCategory,
});
export type RecipeStep = z.infer<typeof RecipeStep>;

/** A saved recipe. */
export const Recipe = z.object({
  id: Id,
  workspaceId: Id,
  ownerId: Id,
  name: z.string().min(1).max(120),
  description: z.string().max(1000).optional(),
  locale: Locale.optional(),
  params: z.array(RecipeParam),
  steps: z.array(RecipeStep).min(1),
  /** Session the recipe was extracted from, if any. */
  sourceSessionId: Id.optional(),
  version: z.number().int().positive().default(1),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Recipe = z.infer<typeof Recipe>;

/** Lightweight listing row. */
export const RecipeSummary = Recipe.pick({ id: true, name: true, description: true, params: true, updatedAt: true }).extend({
  stepCount: z.number().int().nonnegative(),
});
export type RecipeSummary = z.infer<typeof RecipeSummary>;

/** Argument values for a recipe run. */
export const RecipeArgs = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));
export type RecipeArgs = z.infer<typeof RecipeArgs>;
