/**
 * Parameter binding: validate and coerce run arguments against a recipe's
 * declared parameters and substitute `{{name}}` placeholders.
 */
import { RECIPE_PLACEHOLDER, type Action, type Recipe, type RecipeArgs, type RecipeParam } from "@freefall/protocol";
import { parseAmount } from "./entities.ts";

/** A bound argument value. */
export type ParamValue = string | number | boolean;

/** Problem with a supplied argument. */
export interface ArgError {
  param: string;
  code: "missing" | "invalid";
  message: string;
}

/** Result of {@link bindArgs}. */
export interface BindResult {
  values: Record<string, ParamValue>;
  errors: ArgError[];
  /** Supplied argument names that the recipe does not declare. */
  unknown: string[];
}

const TRUE_WORDS = new Set(["true", "yes", "y", "1", "on", "evet", "dogru", "doğru"]);
const FALSE_WORDS = new Set(["false", "no", "n", "0", "off", "hayir", "hayır", "yanlis", "yanlış"]);
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

/** Coerce one raw value to the declared type; returns an error string on failure. */
export function coerceParam(param: RecipeParam, raw: ParamValue): { value: ParamValue } | { error: string } {
  switch (param.type) {
    case "string":
      return { value: String(raw) };
    case "number": {
      const n = typeof raw === "number" ? raw : typeof raw === "string" ? parseAmount(raw) : undefined;
      return n !== undefined && Number.isFinite(n) ? { value: n } : { error: "expected a number" };
    }
    case "boolean": {
      if (typeof raw === "boolean") return { value: raw };
      const w = String(raw).trim().toLowerCase();
      if (TRUE_WORDS.has(w)) return { value: true };
      if (FALSE_WORDS.has(w)) return { value: false };
      return { error: "expected true or false" };
    }
    case "email": {
      const s = String(raw).trim();
      return EMAIL.test(s) ? { value: s } : { error: "expected an email address" };
    }
    case "url": {
      const s = String(raw).trim();
      try {
        const u = new URL(s);
        return u.protocol === "http:" || u.protocol === "https:" ? { value: s } : { error: "expected an http(s) URL" };
      } catch {
        return { error: "expected an http(s) URL" };
      }
    }
    case "date": {
      const s = String(raw).trim();
      if (s === "") return { error: "expected a date" };
      if (/^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isNaN(Date.parse(s))) return { error: "expected a valid date" };
      // Free-form dates are kept verbatim: the target app decides the format.
      return { value: s };
    }
  }
}

/** Bind run arguments to a recipe's parameters, applying defaults and type coercion. */
export function bindArgs(recipe: Pick<Recipe, "params">, args: RecipeArgs): BindResult {
  const values: Record<string, ParamValue> = {};
  const errors: ArgError[] = [];
  const declared = new Set(recipe.params.map((p) => p.name));
  for (const p of recipe.params) {
    const raw = Object.hasOwn(args, p.name) ? args[p.name] : p.default;
    if (raw === undefined || (typeof raw === "string" && raw.trim() === "")) {
      if (p.required) errors.push({ param: p.name, code: "missing", message: `Parameter "${p.name}" is required.` });
      continue;
    }
    const c = coerceParam(p, raw);
    if ("error" in c) errors.push({ param: p.name, code: "invalid", message: `Parameter "${p.name}": ${c.error}.` });
    else values[p.name] = c.value;
  }
  const unknown = Object.keys(args).filter((k) => !declared.has(k));
  return { values, errors, unknown };
}

/** Names of all placeholders in a string, in order. */
export function placeholdersIn(text: string): string[] {
  return [...text.matchAll(new RegExp(RECIPE_PLACEHOLDER.source, "g"))].map((m) => m[1] ?? "");
}

/** Substitute placeholders in a string. Unbound placeholders are left in place. */
export function renderTemplate(text: string, values: Record<string, ParamValue>, encode: (v: string) => string = (v) => v): string {
  return text.replace(new RegExp(RECIPE_PLACEHOLDER.source, "g"), (whole, name: string) => {
    const v = values[name];
    return v === undefined ? whole : encode(String(v));
  });
}

/** Every string leaf of a JSON-like value. */
export function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) collectStrings(v, out);
  else if (value !== null && typeof value === "object") for (const v of Object.values(value)) collectStrings(v, out);
  return out;
}

/** Substitute placeholders in the string fields of an action. URLs get query-safe encoding unless the whole URL is one placeholder. */
export function bindAction(action: Action, values: Record<string, ParamValue>): Action {
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === "string") {
      if (action.type === "browser.navigate" && key === "url") {
        return /^\s*\{\{[^}]+\}\}\s*$/.test(v) ? renderTemplate(v, values) : renderTemplate(v, values, encodeURIComponent);
      }
      return renderTemplate(v, values);
    }
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return walk(action) as Action;
}
