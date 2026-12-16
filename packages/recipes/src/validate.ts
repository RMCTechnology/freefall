/**
 * Recipe validation and JSON import/export.
 */
import { Recipe } from "@freefall/protocol";
import { collectStrings, placeholdersIn } from "./template.ts";
import { hardenStep } from "./risk.ts";

/** Outcome of {@link validateRecipe}. */
export type ValidationResult =
  | { ok: true; recipe: Recipe; warnings: string[] }
  | { ok: false; errors: string[] };

/**
 * Validate an unknown value as a recipe: schema (zod) plus semantic checks.
 *
 * Errors: duplicate step ids or parameter names, undeclared placeholders,
 * placeholders inside `script` steps (injection risk), defaults that do not
 * match the declared type. Warnings: unused parameters, script steps, steps
 * without a semantic selector. The returned recipe has risk classes hardened
 * (raised, never lowered) so confirmation requirements cannot be edited away.
 */
export function validateRecipe(input: unknown): ValidationResult {
  const parsed = Recipe.safeParse(input);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".") || "recipe"}: ${i.message}`) };
  }
  const recipe = parsed.data;
  const errors: string[] = [];
  const warnings: string[] = [];

  const paramNames = new Set<string>();
  for (const p of recipe.params) {
    if (paramNames.has(p.name)) errors.push(`Duplicate parameter "${p.name}".`);
    paramNames.add(p.name);
    if (p.default !== undefined) {
      const t = typeof p.default;
      const okType =
        p.type === "number" ? t === "number" : p.type === "boolean" ? t === "boolean" : t === "string" || t === "number";
      if (!okType) errors.push(`Parameter "${p.name}" default does not match type ${p.type}.`);
    }
  }

  const stepIds = new Set<string>();
  const used = new Set<string>();
  for (const [i, s] of recipe.steps.entries()) {
    if (stepIds.has(s.id)) errors.push(`Duplicate step id "${s.id}".`);
    stepIds.add(s.id);
    const names = [...collectStrings(s.action), ...collectStrings(s.locators), s.description].flatMap(placeholdersIn);
    for (const n of names) {
      used.add(n);
      if (!paramNames.has(n)) errors.push(`Step ${i + 1} references undeclared parameter "${n}".`);
    }
    if (s.action.type === "script") {
      if (placeholdersIn(s.action.source).length > 0 || placeholdersIn(s.action.input ?? "").length > 0) {
        errors.push(`Step ${i + 1}: parameters are not allowed inside script steps.`);
      }
      warnings.push(`Step ${i + 1} runs a script; it is subject to the workspace script policy.`);
    }
    const needsLocator = ["click", "browser.click", "browser.fill"].includes(s.action.type);
    if (needsLocator && Object.keys(s.locators).length === 0) warnings.push(`Step ${i + 1} has no semantic selector and will need the planner at replay.`);
  }
  for (const p of recipe.params) if (!used.has(p.name)) warnings.push(`Parameter "${p.name}" is never used.`);

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, recipe: { ...recipe, steps: recipe.steps.map(hardenStep) }, warnings };
}

/** Marker of the export envelope. */
export const RECIPE_EXPORT_FORMAT = "freefall.recipe" as const;
/** Export envelope version. */
export const RECIPE_EXPORT_VERSION = 1 as const;

/** Serialise a recipe for sharing. Ownership and source-session links are stripped. */
export function exportRecipe(recipe: Recipe): string {
  const { workspaceId: _w, ownerId: _o, sourceSessionId: _s, id: _i, ...portable } = recipe;
  return JSON.stringify({ format: RECIPE_EXPORT_FORMAT, formatVersion: RECIPE_EXPORT_VERSION, recipe: portable }, null, 2);
}

/** Options for {@link importRecipe}. */
export interface ImportOptions {
  workspaceId: string;
  ownerId: string;
  id?: string;
  now?: number;
}

/** Thrown for malformed or invalid import payloads. */
export class RecipeImportError extends Error {
  readonly errors: string[];
  constructor(errors: string[]) {
    super(`Invalid recipe import: ${errors.join("; ")}`);
    this.name = "RecipeImportError";
    this.errors = errors;
  }
}

/** Max import size, to bound parsing cost of untrusted files. */
export const MAX_IMPORT_BYTES = 512 * 1024;

/**
 * Parse an exported recipe, validate it and re-home it to the importing user
 * (new id, version 1). Risk classes are hardened as in {@link validateRecipe}.
 *
 * @throws RecipeImportError
 */
export function importRecipe(json: string, options: ImportOptions): { recipe: Recipe; warnings: string[] } {
  if (json.length > MAX_IMPORT_BYTES) throw new RecipeImportError(["Import is too large."]);
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new RecipeImportError(["Not valid JSON."]);
  }
  if (typeof raw !== "object" || raw === null) throw new RecipeImportError(["Unexpected JSON shape."]);
  const env = raw as { format?: unknown; formatVersion?: unknown; recipe?: unknown };
  if (env.format !== RECIPE_EXPORT_FORMAT) throw new RecipeImportError([`Expected format "${RECIPE_EXPORT_FORMAT}".`]);
  if (env.formatVersion !== RECIPE_EXPORT_VERSION) throw new RecipeImportError([`Unsupported formatVersion ${String(env.formatVersion)}.`]);
  const now = options.now ?? Date.now();
  const candidate = {
    ...(typeof env.recipe === "object" && env.recipe !== null ? env.recipe : {}),
    id: options.id ?? crypto.randomUUID(),
    workspaceId: options.workspaceId,
    ownerId: options.ownerId,
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
  const result = validateRecipe(candidate);
  if (!result.ok) throw new RecipeImportError(result.errors);
  return { recipe: result.recipe, warnings: result.warnings };
}
