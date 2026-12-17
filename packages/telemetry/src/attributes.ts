/**
 * Content-free attribute policy (NFR-12): spans may carry only names, durations, ids, enums,
 * numbers, booleans and counts. Free text is rejected by schema: every attribute key must be on
 * the allowlist and its value must satisfy that key's spec. Screen text, transcripts and window
 * titles therefore cannot enter telemetry even by accident.
 */
import { ACTION_TYPES, ActionClass, RiskCategory } from "@freefall/protocol";
import type { Attributes } from "@freefall/protocol";

/** Value spec for one allowlisted attribute key. */
export type AttributeSpec =
  | { readonly kind: "enum"; readonly values: readonly string[] }
  | { readonly kind: "id"; readonly pattern: RegExp }
  | { readonly kind: "number" }
  | { readonly kind: "boolean" };

/** Identifier-like token: no whitespace, bounded length, restricted charset. */
export const ID_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:\-]{0,63}$/;
/** Reverse-DNS style bundle id / provider / model token. */
export const IDENT_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._\-]{0,127}$/;

const e = (values: readonly string[]): AttributeSpec => ({ kind: "enum", values });

/** Allowlist of attribute keys and the shapes their values may take. */
export const ATTRIBUTE_ALLOWLIST: Readonly<Record<string, AttributeSpec>> = {
  app: { kind: "id", pattern: IDENT_TOKEN },
  provider: { kind: "id", pattern: IDENT_TOKEN },
  model: { kind: "id", pattern: IDENT_TOKEN },
  region: e(["uk", "eu", "tr", "us"]),
  plan: e(["personal", "pro", "business", "enterprise"]),
  hosting: e(["cloud", "eu_hosted", "on_prem", "on_device"]),
  locale: e(["en", "tr", "auto"]),
  mode: e(["act", "teach"]),
  actionType: e(ACTION_TYPES as readonly string[]),
  actionClass: e(ActionClass.options),
  riskCategory: e(RiskCategory.options),
  status: e(["ok", "failed", "blocked", "cancelled", "timeout", "error"]),
  verdict: e(["allow", "confirm", "block"]),
  outcome: e(["success", "failure", "aborted", "cancelled", "replanned"]),
  transport: e(["ws", "http", "bridge"]),
  reason: e(["network", "server", "client", "timeout", "user", "policy", "unknown"]),
  errorCode: { kind: "id", pattern: ID_TOKEN },
  attempt: { kind: "number" },
  count: { kind: "number" },
  stepCount: { kind: "number" },
  actionCount: { kind: "number" },
  tokensIn: { kind: "number" },
  tokensOut: { kind: "number" },
  bytes: { kind: "number" },
  resumed: { kind: "boolean" },
  cached: { kind: "boolean" },
  bargeIn: { kind: "boolean" },
  // Attributes the agent runtime puts on its planner, guard and action spans.
  decidedBy: e(["rules", "model"]),
  degraded: { kind: "boolean" },
  speculative: { kind: "boolean" },
  batched: { kind: "boolean" },
  steps: { kind: "number" },
  inputTokens: { kind: "number" },
  outputTokens: { kind: "number" },
  stopReason: e(["end", "tool_use", "max_tokens", "cancelled"]),
  resolvedBy: e(["ref", "fallbackPoint", "point", "dom", "none"]),
  code: { kind: "id", pattern: ID_TOKEN },
  retryable: { kind: "boolean" },
};

/** One rejected attribute. */
export interface AttributeViolation {
  readonly key: string;
  readonly reason: "unknown_key" | "bad_value";
}

/** Thrown by {@link assertContentFree} when free text or unknown keys are supplied. */
export class TelemetryContentError extends Error {
  constructor(readonly violations: readonly AttributeViolation[]) {
    super(`telemetry attributes rejected: ${violations.map((v) => `${v.key} (${v.reason})`).join(", ")}`);
    this.name = "TelemetryContentError";
  }
}

function valueOk(spec: AttributeSpec, value: unknown): boolean {
  switch (spec.kind) {
    case "enum":
      return typeof value === "string" && spec.values.includes(value);
    case "id":
      return typeof value === "string" && spec.pattern.test(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
  }
}

/** Split attributes into the accepted subset and the violations. */
export function filterAttributes(
  attributes: Readonly<Record<string, unknown>> | undefined,
  allowlist: Readonly<Record<string, AttributeSpec>> = ATTRIBUTE_ALLOWLIST,
): { accepted: Attributes; violations: AttributeViolation[] } {
  const accepted: Attributes = {};
  const violations: AttributeViolation[] = [];
  for (const [key, value] of Object.entries(attributes ?? {})) {
    const spec = Object.hasOwn(allowlist, key) ? allowlist[key] : undefined;
    if (!spec) violations.push({ key, reason: "unknown_key" });
    else if (!valueOk(spec, value)) violations.push({ key, reason: "bad_value" });
    else accepted[key] = value as string | number | boolean;
  }
  return { accepted, violations };
}

/** Throw {@link TelemetryContentError} unless every attribute is allowlisted and well-formed. */
export function assertContentFree(
  attributes: Readonly<Record<string, unknown>> | undefined,
  allowlist: Readonly<Record<string, AttributeSpec>> = ATTRIBUTE_ALLOWLIST,
): Attributes {
  const { accepted, violations } = filterAttributes(attributes, allowlist);
  if (violations.length > 0) throw new TelemetryContentError(violations);
  return accepted;
}

/** Span and sub-duration names: lowercase dotted/underscored tokens only. */
export const NAME_TOKEN = /^[a-z][a-z0-9_.]{0,127}$/;
