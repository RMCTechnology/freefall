/**
 * Pure policy helpers. The gateway merges policies so the stricter rule wins;
 * the console mirrors that so an admin cannot save a confirmation override that
 * is weaker than the workspace default (FR-14, FR-20).
 */
import { BundleId, DEFAULT_CONFIRMATION_SECONDS, type ConfirmationMode, type ConfirmationOverride, type Policy } from "@freefall/protocol";

/** Confirmation settings as edited in the form. */
export interface ConfirmationSettings {
  defaultMode: ConfirmationMode;
  defaultSeconds: number;
  overrides: ConfirmationOverride[];
}

/** Whether `mode`/`seconds` is at least as strict as the baseline. Explicit approval beats any countdown; longer countdowns are stricter. */
export function isAtLeastAsStrict(mode: ConfirmationMode, seconds: number, baseline: { mode: ConfirmationMode; seconds: number }): boolean {
  if (baseline.mode === "explicit") return mode === "explicit";
  if (mode === "explicit") return true;
  return seconds >= baseline.seconds;
}

/** Validation problems, as i18n keys plus parameters. */
export interface PolicyIssue {
  key: "confirm.defaultTooLax" | "confirm.overrideTooLax" | "confirm.duplicateRisk" | "apps.overlap";
  params?: Record<string, string | number>;
}

/** Check a confirmation configuration; an empty result means it is acceptable. */
export function validateConfirmation(c: ConfirmationSettings): PolicyIssue[] {
  const issues: PolicyIssue[] = [];
  if (c.defaultMode === "countdown" && c.defaultSeconds < DEFAULT_CONFIRMATION_SECONDS) {
    issues.push({ key: "confirm.defaultTooLax", params: { seconds: DEFAULT_CONFIRMATION_SECONDS } });
  }
  const seen = new Set<string>();
  for (const o of c.overrides) {
    if (seen.has(o.riskCategory)) issues.push({ key: "confirm.duplicateRisk", params: { risk: o.riskCategory } });
    seen.add(o.riskCategory);
    if (!isAtLeastAsStrict(o.mode, o.seconds, { mode: c.defaultMode, seconds: c.defaultSeconds })) {
      issues.push({ key: "confirm.overrideTooLax", params: { risk: o.riskCategory } });
    }
  }
  return issues;
}

/** Bundle IDs present in both lists (a blocked app can never be allowed). */
export function listOverlap(allow: readonly string[], block: readonly string[]): string[] {
  const b = new Set(block.map((x) => x.toLowerCase()));
  return allow.filter((x) => b.has(x.toLowerCase()));
}

/** Result of parsing one bundle-ID input value. */
export type BundleParse = { ok: true; value: string } | { ok: false };

/** Parse and normalise a bundle identifier typed by an admin. */
export function parseBundleId(raw: string): BundleParse {
  const value = raw.trim();
  const r = BundleId.safeParse(value);
  return r.success ? { ok: true, value: r.data } : { ok: false };
}

/** Policy fields the form edits (everything except server-set metadata). */
export type PolicyDraft = Omit<Policy, "workspaceId" | "updatedAt" | "updatedBy">;

/** Strip server-set metadata from a fetched policy. */
export function toDraft(policy: Policy): PolicyDraft {
  const { workspaceId: _w, updatedAt: _u, updatedBy: _b, ...rest } = policy;
  return structuredClone(rest);
}

/** Validate a whole draft. */
export function validateDraft(draft: PolicyDraft): PolicyIssue[] {
  const issues = validateConfirmation(draft.confirmation);
  const overlap = listOverlap(draft.appAllowlist, draft.appBlocklist);
  if (overlap.length > 0) issues.push({ key: "apps.overlap", params: { apps: overlap.join(", ") } });
  return issues;
}
