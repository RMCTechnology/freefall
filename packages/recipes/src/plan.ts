/**
 * Recipe run planning and replay.
 *
 * {@link planRecipeRun} binds arguments and produces a {@link RunPlan}. The
 * agent runtime then replays it with {@link executeReplay}, which re-resolves
 * every step's semantic selectors against the live accessibility snapshot via
 * an {@link ElementResolver}, falls back to the planner when a step cannot be
 * resolved, and never skips the confirmation pause of a risky step.
 */
import {
  Action,
  isHardBlocked,
  requiresConfirmation,
  type ActionClass,
  type ActionStatus,
  type ElementLocator,
  type Recipe,
  type RecipeArgs,
  type RiskCategory,
} from "@freefall/protocol";
import { UNRESOLVED_AX_REF, UNRESOLVED_DOM_REF } from "./extract.ts";
import { hardenStep } from "./risk.ts";
import { bindAction, bindArgs, renderTemplate, type ArgError, type ParamValue } from "./template.ts";

/** One step of an execution plan, with parameters bound. */
export interface PlannedStep {
  index: number;
  stepId: string;
  description: string;
  /** Action with parameters substituted; target refs are still sentinels until {@link resolveStep}. */
  action: Action;
  /** Locators keyed by target field, with parameters substituted into labels. */
  locators: Record<string, ElementLocator>;
  expectedApp?: string;
  actionClass: ActionClass;
  riskCategory: RiskCategory;
  /** The confirmation pause applies. Recipes never pre-approve anything. */
  requiresConfirmation: boolean;
  /** Always false: a saved recipe cannot pre-approve a risky step. */
  preApproved: false;
  /** Credential/payment step: the agent must hand control to the user. */
  handoff: boolean;
}

/** An execution plan for the agent runtime. */
export interface RunPlan {
  recipeId: string;
  recipeName: string;
  recipeVersion: number;
  args: Record<string, ParamValue>;
  steps: PlannedStep[];
}

/** Result of {@link planRecipeRun}. */
export type PlanResult = { ok: true; plan: RunPlan; warnings: string[] } | { ok: false; errors: ArgError[] };

/** Bind arguments and build the step-by-step plan for a recipe. */
export function planRecipeRun(recipe: Recipe, args: RecipeArgs = {}): PlanResult {
  const bound = bindArgs(recipe, args);
  if (bound.errors.length > 0) return { ok: false, errors: bound.errors };
  const warnings = bound.unknown.map((k) => `Ignored unknown argument "${k}".`);
  const steps = recipe.steps.map((raw, index): PlannedStep => {
    const s = hardenStep(raw);
    const handoff = isHardBlocked(s.riskCategory);
    const locators = Object.fromEntries(
      Object.entries(s.locators).map(([field, loc]) => [
        field,
        {
          ...loc,
          ...(loc.label !== undefined ? { label: renderTemplate(loc.label, bound.values) } : {}),
          ...(loc.path !== undefined ? { path: loc.path.map((p) => renderTemplate(p, bound.values)) } : {}),
        },
      ]),
    );
    const step: PlannedStep = {
      index,
      stepId: s.id,
      description: renderTemplate(s.description, bound.values),
      action: handoff ? s.action : bindAction(s.action, bound.values),
      locators,
      actionClass: s.actionClass,
      riskCategory: s.riskCategory,
      requiresConfirmation: !handoff && (requiresConfirmation(s.riskCategory) || s.actionClass === "irreversible"),
      preApproved: false,
      handoff,
    };
    if (s.expectedApp !== undefined) step.expectedApp = s.expectedApp;
    return step;
  });
  return { ok: true, plan: { recipeId: recipe.id, recipeName: recipe.name, recipeVersion: recipe.version, args: bound.values, steps }, warnings };
}

/* ------------------------------------------------------------------ */
/* Resolution                                                           */
/* ------------------------------------------------------------------ */

/** Query handed to an {@link ElementResolver}. */
export interface LocatorQuery {
  locator: ElementLocator;
  /** Action field the locator belongs to (`target`, `from`, `to`, `ref`). */
  field: string;
  expectedApp?: string | undefined;
}

/** A live element chosen by a resolver. */
export interface ResolvedElement {
  /** Live AX (`e12`) or DOM (`d7`) ref. */
  ref: string;
  /** Confidence in [0, 1]. */
  score: number;
}

/**
 * Finds the live element a locator describes. The perception package's
 * ranking (role/label/fuzzy, EN/TR) is the production implementation;
 * {@link createSnapshotResolver} is a dependency-free baseline.
 */
export interface ElementResolver {
  resolve(query: LocatorQuery): Promise<ResolvedElement | undefined>;
}

/** Why a step could not be run straight from the recipe. */
export type UnresolvedReason = "no_selector" | "element_not_found" | "low_confidence" | "app_mismatch" | "invalid_action";

/** Outcome of resolving one step. */
export type StepResolution =
  | { kind: "ready"; action: Action; resolved: Record<string, ResolvedElement> }
  | { kind: "needs_planner"; reason: UnresolvedReason; detail: string }
  | { kind: "handoff" };

/** Options for {@link resolveStep}. */
export interface ResolveOptions {
  /** Minimum resolver confidence to act on an element (default 0.55). */
  minScore?: number;
  /** Frontmost app, if known; a mismatch with the step's expected app sends the step to the planner. */
  frontmostApp?: string | undefined;
}


function sentinelFields(action: Action): string[] {
  const fields: string[] = [];
  const isSentinel = (t: unknown): boolean => typeof t === "object" && t !== null && "ref" in t && ((t as { ref: string }).ref === UNRESOLVED_AX_REF);
  switch (action.type) {
    case "click":
      if (isSentinel(action.target)) fields.push("target");
      break;
    case "type":
    case "scroll":
      if (action.target !== undefined && isSentinel(action.target)) fields.push("target");
      break;
    case "drag":
      if (isSentinel(action.from)) fields.push("from");
      if (isSentinel(action.to)) fields.push("to");
      break;
    case "browser.click":
    case "browser.fill":
      if (action.ref === UNRESOLVED_DOM_REF) fields.push("ref");
      break;
    default:
  }
  return fields;
}

function withRef(action: Action, field: string, ref: string): Action {
  const set = (t: unknown): unknown => {
    const rest = typeof t === "object" && t !== null ? { ...(t as Record<string, unknown>) } : {};
    delete rest["fallbackPoint"];
    return { ...rest, ref };
  };
  const a = { ...action } as Record<string, unknown>;
  if (field === "ref") a["ref"] = ref;
  else a[field] = set(a[field]);
  return a as Action;
}

/**
 * Re-resolve a step's selectors against the live UI. Returns a ready action
 * with fresh refs, or the reason the planner must take over.
 */
export async function resolveStep(step: PlannedStep, resolver: ElementResolver, options: ResolveOptions = {}): Promise<StepResolution> {
  if (step.handoff) return { kind: "handoff" };
  const minScore = options.minScore ?? 0.55;
  if (
    options.frontmostApp !== undefined &&
    step.expectedApp !== undefined &&
    step.expectedApp !== options.frontmostApp &&
    step.action.type !== "launch" &&
    !step.action.type.startsWith("browser.")
  ) {
    return { kind: "needs_planner", reason: "app_mismatch", detail: `Expected ${step.expectedApp}, found ${options.frontmostApp}.` };
  }
  let action = step.action;
  const resolved: Record<string, ResolvedElement> = {};
  for (const field of sentinelFields(step.action)) {
    const locator = step.locators[field];
    if (locator === undefined) return { kind: "needs_planner", reason: "no_selector", detail: `No selector for ${field}.` };
    const hit = await resolver.resolve({ locator, field, expectedApp: step.expectedApp });
    if (hit === undefined) return { kind: "needs_planner", reason: "element_not_found", detail: `Could not find ${locator.label ?? locator.role ?? field}.` };
    if (hit.score < minScore) return { kind: "needs_planner", reason: "low_confidence", detail: `Best match for ${locator.label ?? locator.role ?? field} scored ${hit.score.toFixed(2)}.` };
    resolved[field] = hit;
    action = withRef(action, field, hit.ref);
  }
  const check = Action.safeParse(action);
  if (!check.success) return { kind: "needs_planner", reason: "invalid_action", detail: check.error.issues[0]?.message ?? "Invalid action." };
  return { kind: "ready", action: check.data, resolved };
}


/* ------------------------------------------------------------------ */
/* Replay                                                               */
/* ------------------------------------------------------------------ */

/** Per-step replay outcome. */
export type StepOutcome = "executed" | "planner" | "handoff" | "declined" | "failed" | "aborted";

/** Report row for one step. */
export interface StepReport {
  stepId: string;
  outcome: StepOutcome;
  reason?: string;
}

/** Final replay report. */
export interface ReplayReport {
  completed: boolean;
  steps: StepReport[];
}

/** Hooks the agent runtime supplies to {@link executeReplay}. */
export interface ReplayDeps {
  resolver: ElementResolver;
  /** Send the action through the normal guard/confirmation/transport path and report the result status. */
  execute(step: PlannedStep, action: Action): Promise<ActionStatus>;
  /**
   * Run the confirmation pause for a risky step (spoken prompt plus countdown or explicit approval).
   * Resolve true only on approval. Never bypassed, whatever the recipe says.
   */
  confirm(step: PlannedStep, action: Action): Promise<boolean>;
  /** Let the planner complete one step the recipe could not. Resolve "done" when the step is accomplished, "abort" to stop the run. */
  fallback(step: PlannedStep, reason: string): Promise<"done" | "abort">;
  /** Hand a credential/payment step to the user. Resolve "resumed" when they finished it, "abort" to stop. */
  handoff(step: PlannedStep): Promise<"resumed" | "abort">;
  /** Frontmost app lookup, for expected-app checks. */
  frontmostApp?(): Promise<string | undefined>;
  /** Cancels the run, e.g. on user takeover. */
  signal?: AbortSignal;
  onProgress?(report: StepReport, step: PlannedStep): void;
}

/**
 * Replay a plan step by step.
 *
 * For each step: hand off hard-blocked steps; resolve selectors against the
 * live UI; if resolution fails, or the executed action fails, ask the planner
 * to finish that step; run the confirmation pause for risky steps before
 * executing; stop on decline, takeover, abort or an unrecoverable failure.
 */
export async function executeReplay(plan: RunPlan, deps: ReplayDeps): Promise<ReplayReport> {
  const reports: StepReport[] = [];
  const push = (step: PlannedStep, r: StepReport): StepReport => {
    reports.push(r);
    deps.onProgress?.(r, step);
    return r;
  };
  for (const step of plan.steps) {
    if (deps.signal?.aborted) {
      push(step, { stepId: step.stepId, outcome: "aborted", reason: "cancelled" });
      return { completed: false, steps: reports };
    }
    if (step.handoff) {
      const r = await deps.handoff(step);
      if (r === "abort") {
        push(step, { stepId: step.stepId, outcome: "aborted", reason: "handoff_abandoned" });
        return { completed: false, steps: reports };
      }
      push(step, { stepId: step.stepId, outcome: "handoff" });
      continue;
    }
    const resolution = await resolveStep(step, deps.resolver, { frontmostApp: await deps.frontmostApp?.() });
    if (resolution.kind === "needs_planner") {
      const r = await deps.fallback(step, `${resolution.reason}: ${resolution.detail}`);
      if (r === "abort") {
        push(step, { stepId: step.stepId, outcome: "aborted", reason: resolution.reason });
        return { completed: false, steps: reports };
      }
      push(step, { stepId: step.stepId, outcome: "planner", reason: resolution.reason });
      continue;
    }
    if (resolution.kind === "handoff") continue;
    if (step.requiresConfirmation) {
      const approved = await deps.confirm(step, resolution.action);
      if (!approved) {
        push(step, { stepId: step.stepId, outcome: "declined" });
        return { completed: false, steps: reports };
      }
    }
    if (deps.signal?.aborted) {
      push(step, { stepId: step.stepId, outcome: "aborted", reason: "cancelled" });
      return { completed: false, steps: reports };
    }
    const status = await deps.execute(step, resolution.action);
    if (status === "ok") {
      push(step, { stepId: step.stepId, outcome: "executed" });
      continue;
    }
    if (status === "cancelled" || status === "blocked") {
      push(step, { stepId: step.stepId, outcome: "aborted", reason: status });
      return { completed: false, steps: reports };
    }
    // failed / timeout: planner gets one chance to finish the step.
    const r = await deps.fallback(step, `execution_${status}`);
    if (r === "abort") {
      push(step, { stepId: step.stepId, outcome: "failed", reason: status });
      return { completed: false, steps: reports };
    }
    push(step, { stepId: step.stepId, outcome: "planner", reason: `execution_${status}` });
  }
  return { completed: true, steps: reports };
}
