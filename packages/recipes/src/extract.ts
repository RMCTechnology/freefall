/**
 * Trace to recipe conversion (FR-16): turns the successful actions of a
 * completed session into a parameterised, layout-independent recipe.
 */
import type { Action, ElementLocator, Recipe, RecipeParam, RecipeStep } from "@freefall/protocol";
import { SessionTrace, type SessionTraceInput, type TraceElement, type TraceStep } from "./trace.ts";
import { detectEntities, type Entity } from "./entities.ts";
import { hardenStep, maxRisk } from "./risk.ts";
import { fold } from "./text.ts";

/** Placeholder ref used in stored steps: real refs are session-specific and must be re-resolved at run time. */
export const UNRESOLVED_AX_REF = "e0";
/** Placeholder DOM ref, see {@link UNRESOLVED_AX_REF}. */
export const UNRESOLVED_DOM_REF = "d0";

/** Options for {@link extractRecipe}. */
export interface ExtractOptions {
  /** Recipe name; derived from the first instruction when omitted. */
  name?: string;
  description?: string;
  /** Recipe id; defaults to a random UUID. */
  id?: string;
  /** Clock override (epoch ms) for deterministic tests. */
  now?: number;
  /**
   * User-edited parameter declarations. A declaration whose name matches a
   * detected parameter overrides its type, description, requiredness and
   * default; one with an unknown name and a string `default` that appears in
   * the trace creates a new parameter from that literal.
   */
  params?: RecipeParam[];
}

/** Result of an extraction. */
export interface ExtractionResult {
  recipe: Recipe;
  /** Non-fatal observations, e.g. steps that could not be given a semantic selector. */
  warnings: string[];
}

/** Thrown when a trace holds nothing worth saving. */
export class RecipeExtractionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RecipeExtractionError";
  }
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface ParamDraft {
  name: string;
  type: RecipeParam["type"];
  /** Texts that are replaced by `{{name}}`, longest first. */
  variants: string[];
  def: string | number | boolean;
  kind: Entity["kind"];
  description: string;
  optional?: boolean;
}

const KIND_NAMES: Record<Entity["kind"], string> = {
  email: "email",
  url: "url",
  date: "date",
  amount: "amount",
  reference: "reference_number",
  quoted: "value",
  name: "name",
  number: "number",
};

function toIdentifier(label: string): string | undefined {
  const words = fold(label).split(" ").filter((w) => w !== "").slice(0, 3);
  if (words.length === 0) return undefined;
  const id = words.join("_");
  return /^[a-z_]/.test(id) ? id : `field_${id}`;
}

/** Strings of a step that may hold parameter values. */
function templatableStrings(action: Action): string[] {
  switch (action.type) {
    case "type":
      return [action.text];
    case "browser.fill":
      return [action.value];
    case "browser.navigate":
      return [action.url];
    default:
      return [];
  }
}

function mapTemplatable(action: Action, fn: (s: string) => string): Action {
  switch (action.type) {
    case "type":
      return { ...action, text: fn(action.text) };
    case "browser.fill":
      return { ...action, value: fn(action.value) };
    case "browser.navigate":
      return { ...action, url: fn(action.url) };
    default:
      return action;
  }
}

function isSecureElement(el: TraceElement | undefined): boolean {
  if (el === undefined) return false;
  const hay = `${el.role ?? ""} ${el.identifier ?? ""}`.toLowerCase();
  return hay.includes("secure") || hay.includes("password");
}

function buildLocator(source: "ax" | "dom", el: TraceElement | undefined): ElementLocator | undefined {
  if (el === undefined) return undefined;
  const loc: ElementLocator = { source: el.source ?? source };
  if (el.role !== undefined) loc.role = el.role;
  if (el.label !== undefined && el.label.trim() !== "") loc.label = el.label.trim();
  if (el.identifier !== undefined) loc.identifier = el.identifier;
  if (el.path !== undefined && el.path.length > 0) loc.path = [...el.path];
  if (el.frame !== undefined && el.windowFrame !== undefined && el.windowFrame.w > 0 && el.windowFrame.h > 0) {
    const clamp = (n: number): number => Math.min(1, Math.max(0, n));
    loc.relativePosition = {
      x: clamp((el.frame.x + el.frame.w / 2 - el.windowFrame.x) / el.windowFrame.w),
      y: clamp((el.frame.y + el.frame.h / 2 - el.windowFrame.y) / el.windowFrame.h),
    };
  }
  const meaningful = loc.role !== undefined || loc.label !== undefined || loc.identifier !== undefined || loc.path !== undefined;
  return meaningful ? loc : undefined;
}

/**
 * Replace session-specific refs and fragile coordinates by sentinels and
 * return the locator field names that must be re-resolved at run time.
 */
function stripTargets(action: Action, locators: Record<string, ElementLocator>, warnings: string[], stepIdx: number): Action {
  const fixTarget = (field: string, t: { ref?: string; point?: { x: number; y: number }; fallbackPoint?: { x: number; y: number } }) => {
    if (locators[field] !== undefined) return { ref: UNRESOLVED_AX_REF };
    if (t.ref !== undefined) {
      warnings.push(`Step ${stepIdx + 1}: no semantic selector for "${field}"; it will fall back to the planner at replay.`);
      return { ref: UNRESOLVED_AX_REF };
    }
    warnings.push(`Step ${stepIdx + 1}: "${field}" is a raw coordinate with no element context; replay depends on layout.`);
    return t.point !== undefined ? { point: t.point } : { ref: UNRESOLVED_AX_REF };
  };
  switch (action.type) {
    case "click":
      return { ...action, target: fixTarget("target", action.target) } as Action;
    case "type":
    case "scroll":
      return action.target === undefined ? action : ({ ...action, target: fixTarget("target", action.target) } as Action);
    case "drag":
      return { ...action, from: fixTarget("from", action.from), to: fixTarget("to", action.to) } as Action;
    case "browser.click":
    case "browser.fill": {
      if (locators["ref"] === undefined) warnings.push(`Step ${stepIdx + 1}: no semantic selector for the DOM element.`);
      const { tabId: _tab, ...rest } = action;
      return { ...rest, ref: UNRESOLVED_DOM_REF } as Action;
    }
    case "browser.navigate": {
      const { tabId: _tab, ...rest } = action;
      return rest as Action;
    }
    default:
      return action;
  }
}

function describeStep(step: TraceStep): string {
  if (step.description !== undefined && step.description.trim() !== "") return step.description.trim().slice(0, 500);
  const a = step.action;
  const label = Object.values(step.elements)[0]?.label;
  const on = label !== undefined ? ` "${label}"` : "";
  switch (a.type) {
    case "click":
    case "browser.click":
      return `Click${on}`;
    case "type":
    case "browser.fill":
      return `Enter text${on !== "" ? ` in${on}` : ""}`;
    case "key":
      return `Press ${a.keys.join("+")}`;
    case "menu":
      return `Choose ${a.path.join(" > ")}`;
    case "launch":
      return `Open ${a.appName ?? a.bundleId ?? "app"}`;
    case "browser.navigate":
      return "Open a web page";
    default:
      return a.type;
  }
}

function deriveName(instruction: string, entities: Entity[]): string {
  let text = instruction;
  for (const e of [...entities].sort((a, b) => b.index - a.index)) text = text.slice(0, e.index) + text.slice(e.index + e.literal.length);
  text = text
    .replace(/^(please|can you|could you|lütfen|lutfen)\s+/i, "")
    .replace(/\s+/g, " ")
    .replace(/["“”'()]/g, "")
    .replace(/\b(for|to|from|of|into|in|with|için|icin)\s*([,.]|$)/gi, "$2")
    .replace(/[\s,.;:-]+$/, "")
    .trim();
  if (text === "") return "Untitled recipe";
  text = text.charAt(0).toUpperCase() + text.slice(1);
  return text.length > 80 ? `${text.slice(0, 77).trimEnd()}...` : text;
}

/**
 * Convert a completed session into a recipe.
 *
 * - Only steps with status `ok` are kept.
 * - Literal values that appear both in the user's instruction and in what the
 *   agent typed (emails, dates, amounts, reference numbers, names, quoted
 *   strings, URLs) become typed parameters with the observed value as default.
 * - Targets become semantic locators (role, label, ancestor path, relative
 *   position); raw refs are replaced by sentinels, fallback points dropped.
 * - Secure-field input and credential/payment steps are stored redacted and
 *   hand back to the user at replay.
 *
 * @throws RecipeExtractionError when the trace has no successful steps.
 */
export function extractRecipe(traceInput: SessionTraceInput, options: ExtractOptions = {}): ExtractionResult {
  const trace = SessionTrace.parse(traceInput);
  const ok = trace.steps.filter((s) => s.status === "ok");
  if (ok.length === 0) throw new RecipeExtractionError("The session has no successful steps to save as a recipe.");

  const warnings: string[] = [];
  const nowMs = options.now ?? Date.now();

  // 1. Candidate parameters: instruction entities that actually show up in agent-produced strings.
  const seen = new Set<string>();
  const entities: Entity[] = [];
  for (const instr of trace.instructions) {
    for (const e of detectEntities(instr)) {
      const key = e.literal.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      entities.push(e);
    }
  }
  const corpus: string[] = [];
  for (const s of ok) {
    corpus.push(...templatableStrings(s.action));
    for (const el of Object.values(s.elements)) {
      if (el.label !== undefined) corpus.push(el.label);
      if (el.path !== undefined) corpus.push(...el.path);
    }
  }
  const corpusLower = corpus.map((c) => c.toLowerCase());

  const usedNames = new Set<string>();
  const drafts: ParamDraft[] = [];
  const claim = (base: string): string => {
    let name = base;
    for (let i = 2; usedNames.has(name); i++) name = `${base}_${i}`;
    usedNames.add(name);
    return name;
  };
  const labelFor = (literal: string): string | undefined => {
    for (const s of ok) {
      const t = templatableStrings(s.action)[0];
      if (t !== undefined && t.trim().toLowerCase() === literal.toLowerCase()) {
        const label = Object.values(s.elements)[0]?.label;
        if (label !== undefined) return toIdentifier(label);
      }
    }
    return undefined;
  };
  for (const e of entities) {
    let variants = [e.literal];
    let type = e.type;
    let def: string | number | boolean = e.value;
    if (e.kind === "amount") {
      const core = /\d[\d.,]*/.exec(e.literal)?.[0].replace(/[.,]+$/, "");
      if (core !== undefined) {
        variants = [core];
        if (/^\d+(\.\d+)?$/.test(core)) {
          type = "number";
          def = Number(core);
        } else {
          type = "string";
          def = core;
        }
      }
    }
    if (!variants.some((v) => corpusLower.some((c) => c.includes(v.toLowerCase())))) continue;
    const name = claim(labelFor(e.literal) ?? KIND_NAMES[e.kind]);
    drafts.push({ name, type, variants, def, kind: e.kind, description: `Value taken from the instruction (${e.kind})` });
  }

  for (const o of options.params ?? []) {
    const existing = drafts.find((d) => d.name === o.name);
    if (existing !== undefined) {
      existing.type = o.type;
      if (o.description !== undefined) existing.description = o.description;
      if (o.default !== undefined) existing.def = o.default;
      if (o.required === false) existing.optional = true;
    } else if (typeof o.default === "string" && o.default !== "" && corpusLower.some((c) => c.includes((o.default as string).toLowerCase()))) {
      usedNames.add(o.name);
      drafts.push({ name: o.name, type: o.type, variants: [o.default], def: o.default, kind: "quoted", description: o.description ?? "User-defined parameter", optional: o.required === false });
    } else {
      warnings.push(`Parameter "${o.name}" was ignored: its value does not occur in the trace.`);
    }
  }

  const replacer = drafts.length === 0 ? undefined : buildReplacer(drafts);
  const tpl = (s: string): string => (replacer === undefined ? s : replacer(s));

  // 2. Steps.
  const steps: RecipeStep[] = ok.map((ts, i) => {
    const locators: Record<string, ElementLocator> = {};
    let secure = false;
    for (const [field, el] of Object.entries(ts.elements)) {
      if (isSecureElement(el)) secure = true;
      const loc = buildLocator(field === "ref" && ts.action.type.startsWith("browser.") ? "dom" : el.source, el);
      if (loc === undefined) continue;
      if (loc.label !== undefined) loc.label = tpl(loc.label);
      if (loc.path !== undefined) loc.path = loc.path.map(tpl);
      locators[field] = loc;
    }
    let riskCategory = ts.riskCategory;
    let actionClass = ts.actionClass;
    if (secure && (ts.action.type === "type" || ts.action.type === "browser.fill")) riskCategory = maxRisk(riskCategory, "credential");
    let action = stripTargets(ts.action, locators, warnings, i);
    const handoff = riskCategory === "credential" || riskCategory === "payment";
    action = handoff ? redact(action) : mapTemplatable(action, tpl);
    let description = describeStep(ts);
    description = handoff ? description.replace(/\S+@\S+/g, "…") : tpl(description);
    if (riskCategory !== "none" && actionClass === "read") actionClass = "irreversible";
    const step: RecipeStep = {
      id: `s${i + 1}`,
      description,
      action,
      locators,
      actionClass,
      riskCategory,
    };
    if (ts.bundleId !== undefined) step.expectedApp = ts.bundleId;
    return hardenStep(step);
  });

  const params: RecipeParam[] = drafts.map((d) => ({
    name: d.name,
    type: d.type,
    description: d.description,
    required: d.optional !== true,
    default: d.def,
  }));

  const name = options.name?.trim() || deriveName(trace.instructions[0] ?? "", entities);
  const recipe: Recipe = {
    id: options.id ?? crypto.randomUUID(),
    workspaceId: trace.workspaceId,
    ownerId: trace.ownerId,
    name,
    params,
    steps,
    sourceSessionId: trace.sessionId,
    version: 1,
    createdAt: nowMs,
    updatedAt: nowMs,
  };
  if (options.description !== undefined) recipe.description = options.description;
  if (trace.locale !== undefined) recipe.locale = trace.locale;
  return { recipe, warnings };
}

function redact(action: Action): Action {
  if (action.type === "type") return { ...action, text: "" };
  if (action.type === "browser.fill") return { ...action, value: "" };
  return action;
}

function buildReplacer(drafts: ParamDraft[]): (s: string) => string {
  const pairs = drafts.flatMap((d) => d.variants.map((v) => ({ v: v.toLowerCase(), name: d.name })));
  pairs.sort((a, b) => b.v.length - a.v.length);
  const byVariant = new Map(pairs.map((p) => [p.v, p.name]));
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${pairs.map((p) => escapeRe(p.v)).join("|")})(?![\\p{L}\\p{N}])`, "giu");
  return (s) => s.replace(re, (m) => `{{${byVariant.get(m.toLowerCase()) ?? m}}}`);
}
