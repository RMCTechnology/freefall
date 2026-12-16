/** Data-residency badge logic (NFR-08, FR-18). The gateway enforces residency; this only explains it. */
import type { ModelConfig, ModelRef, Region } from "@freefall/protocol";

/** Badge level shown next to the model configuration. */
export type ResidencyLevel = "in_region" | "private" | "unverified";

/** Residency of one model reference relative to the workspace region. */
export function refResidency(ref: ModelRef, region: Region): ResidencyLevel {
  if (ref.hosting === "on_device" || ref.hosting === "on_prem") return "private";
  if (ref.region === region) return "in_region";
  if (ref.hosting === "eu_hosted" && region === "eu" && (ref.region === undefined || ref.region === "eu")) return "in_region";
  return "unverified";
}

/** Overall badge: the weakest component decides. */
export function configResidency(config: ModelConfig, region: Region): ResidencyLevel {
  const refs = [config.planner, config.guard, config.voice, config.tts, config.injection, config.vision].filter((r): r is ModelRef => r !== undefined);
  const levels = refs.map((r) => refResidency(r, region));
  if (levels.includes("unverified")) return "unverified";
  if (levels.includes("in_region")) return "in_region";
  return "private";
}
