/**
 * Data-residency enforcement (NFR-08).
 *
 * A workspace that requires residency (by default: UK or EU region on the
 * Business or Enterprise plan) may only use model endpoints that process data
 * in an allowed region, on the customer's premises, or on the user's device.
 * Global vendor endpoints never qualify, whatever region a `ModelRef` claims.
 */
import type { ModelRef, PlanTier, Region, Workspace } from "@freefall/protocol";
import { ResidencyViolationError } from "./errors.ts";

/** Workspace fields residency depends on. */
export type ResidencyWorkspace = Pick<Workspace, "region" | "plan">;

/** Options controlling residency decisions. */
export interface ResidencyOptions {
  /**
   * Decide whether a workspace requires in-region processing.
   * Default: region is `uk` or `eu` and plan is `business` or `enterprise`.
   */
  requires?: (workspace: ResidencyWorkspace) => boolean;
  /**
   * For each workspace region, the model regions that satisfy residency.
   * Default: uk -> [uk, eu] (UK adequacy for the EEA), eu -> [eu], tr -> [tr], us -> [us].
   */
  allowedModelRegions?: Partial<Record<Region, Region[]>>;
  /** Hostnames of global (non-residency) endpoints. Defaults to `GLOBAL_ENDPOINT_HOSTS`. */
  globalHosts?: readonly string[];
}

/** Vendor endpoints that route traffic globally and never satisfy residency. */
export const GLOBAL_ENDPOINT_HOSTS: readonly string[] = [
  "api.anthropic.com",
  "api.openai.com",
  "generativelanguage.googleapis.com",
];

/** Default endpoints (and their processing region) used when a `ModelRef` sets no endpoint. */
export const PROVIDER_DEFAULT_ENDPOINTS: Readonly<Record<string, { url: string; region: Region | "global" }>> = {
  anthropic: { url: "https://api.anthropic.com", region: "global" },
  openai: { url: "https://api.openai.com/v1", region: "global" },
  google: { url: "https://generativelanguage.googleapis.com/v1beta", region: "global" },
  mistral: { url: "https://api.mistral.ai/v1", region: "eu" },
};

const DEFAULT_ALLOWED: Record<Region, Region[]> = { uk: ["uk", "eu"], eu: ["eu"], tr: ["tr"], us: ["us"] };
const RESIDENCY_PLANS: readonly PlanTier[] = ["business", "enterprise"];

/** Providers that run in-process and never send data anywhere. */
const IN_PROCESS_PROVIDERS = new Set(["mock"]);

/** Default rule: UK/EU Business and Enterprise workspaces require residency. */
export function defaultRequiresResidency(workspace: ResidencyWorkspace): boolean {
  return (workspace.region === "uk" || workspace.region === "eu") && RESIDENCY_PLANS.includes(workspace.plan);
}

/** Result of a residency check. */
export type ResidencyCheck = { ok: true } | { ok: false; reason: string };

/** Check one model reference against a workspace region (assuming residency is required). */
export function checkResidency(ref: ModelRef, workspaceRegion: Region, options: ResidencyOptions = {}): ResidencyCheck {
  if (IN_PROCESS_PROVIDERS.has(ref.provider)) return { ok: true };
  if (ref.hosting === "on_device") return { ok: true };
  const allowed = options.allowedModelRegions?.[workspaceRegion] ?? DEFAULT_ALLOWED[workspaceRegion];
  const globalHosts = options.globalHosts ?? GLOBAL_ENDPOINT_HOSTS;
  const fallback = PROVIDER_DEFAULT_ENDPOINTS[ref.provider];
  const url = ref.endpoint ?? fallback?.url;
  if (!url) return { ok: false, reason: `${ref.provider}/${ref.model} has no endpoint` };
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return { ok: false, reason: `${ref.provider}/${ref.model} has an invalid endpoint` };
  }
  if (globalHosts.includes(host)) {
    return { ok: false, reason: `${ref.provider}/${ref.model} uses global endpoint ${host}` };
  }
  if (ref.hosting === "on_prem") {
    // Customer-operated: acceptable unless it declares a disallowed region.
    if (ref.region && !allowed.includes(ref.region)) {
      return { ok: false, reason: `${ref.provider}/${ref.model} is on-prem in region ${ref.region}, not allowed for ${workspaceRegion}` };
    }
    return { ok: true };
  }
  const region = ref.endpoint ? ref.region : (ref.region ?? fallback?.region);
  if (!region || region === "global") {
    return { ok: false, reason: `${ref.provider}/${ref.model} does not declare a processing region` };
  }
  if (!allowed.includes(region)) {
    return { ok: false, reason: `${ref.provider}/${ref.model} processes data in ${region}, not allowed for ${workspaceRegion}` };
  }
  return { ok: true };
}

/** Residency policy bound to a set of options. */
export class ResidencyPolicy {
  readonly #options: ResidencyOptions;

  constructor(options: ResidencyOptions = {}) {
    this.#options = options;
  }

  /** Does this workspace require in-region processing? */
  requires(workspace: ResidencyWorkspace): boolean {
    return (this.#options.requires ?? defaultRequiresResidency)(workspace);
  }

  /** Check a model for a workspace; always ok when residency is not required. */
  check(ref: ModelRef, workspace: ResidencyWorkspace): ResidencyCheck {
    if (!this.requires(workspace)) return { ok: true };
    return checkResidency(ref, workspace.region, this.#options);
  }

  /** Throw `ResidencyViolationError` if the model is not allowed for the workspace. */
  assert(ref: ModelRef, workspace: ResidencyWorkspace): void {
    const result = this.check(ref, workspace);
    if (!result.ok) throw new ResidencyViolationError(`data residency violation: ${result.reason}`, ref.provider);
  }
}
