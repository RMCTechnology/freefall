/**
 * Policy merge (docs/CONTRACTS.md section 8): the workspace policy set by an
 * admin is combined with the user's local app policy from `session.start`;
 * the stricter rule always wins.
 */
import type { AppPolicySnapshot, ClientCapabilities, EffectivePolicy, Policy } from "@freefall/protocol";

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * Merge a workspace policy with the client's app policy.
 *
 * - allowlist: intersection when both are non-empty, else the non-empty one
 *   (an empty intersection means "nothing allowed", which is kept as a
 *   single impossible entry so it is not mistaken for "no allowlist");
 * - blocklist: union;
 * - booleans: AND (script actions also need the client's `scripts`
 *   capability; frame streaming needs Screen Recording);
 * - confirmation and retention: the workspace setting (the client sends none).
 */
export function mergePolicy(workspace: Policy, local: AppPolicySnapshot, capabilities?: Pick<ClientCapabilities, "scripts" | "screenRecording">): Policy {
  const wsAllow = workspace.appAllowlist;
  const localAllow = local.appAllowlist ?? [];
  let allow: string[];
  if (wsAllow.length > 0 && localAllow.length > 0) {
    const set = new Set(localAllow);
    allow = wsAllow.filter((b) => set.has(b));
    if (allow.length === 0) allow = [NOTHING_ALLOWED];
  } else {
    allow = wsAllow.length > 0 ? [...wsAllow] : [...localAllow];
  }
  return {
    ...workspace,
    appAllowlist: unique(allow),
    appBlocklist: unique([...workspace.appBlocklist, ...(local.appBlocklist ?? [])]),
    allowScripts: workspace.allowScripts && (capabilities?.scripts ?? true),
    allowFrameStreaming: workspace.allowFrameStreaming && (capabilities?.screenRecording ?? true),
    confirmation: structuredClone(workspace.confirmation),
    retention: { ...workspace.retention },
  };
}

/**
 * Placeholder bundle id used when two non-empty allowlists do not overlap:
 * a non-empty allowlist that matches no real app, so nothing may be controlled.
 */
export const NOTHING_ALLOWED = "freefall.none";

/** The part of a merged policy the client enforces locally (`session.ready.policy`). */
export function effectivePolicy(policy: Policy): EffectivePolicy {
  return {
    appAllowlist: [...policy.appAllowlist],
    appBlocklist: [...policy.appBlocklist],
    allowScripts: policy.allowScripts,
    allowFrameStreaming: policy.allowFrameStreaming,
  };
}
