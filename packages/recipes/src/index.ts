/**
 * @freefall/recipes (FR-16)
 *
 * Save a completed task as a parameterised recipe and run it again by name:
 * trace extraction, parameter binding, replay planning with selector
 * re-resolution and planner fallback, validation, import/export, storage and
 * plan entitlement.
 */

/** Package identifier, useful for diagnostics and telemetry resource attributes. */
export const PACKAGE_NAME = "@freefall/recipes" as const;

export * from "./trace.ts";
export * from "./entities.ts";
export * from "./extract.ts";
export * from "./risk.ts";
export * from "./template.ts";
export * from "./validate.ts";
export * from "./match.ts";
export * from "./plan.ts";
export * from "./resolver.ts";
export * from "./store.ts";
export * from "./sqlite-store.ts";
export * from "./service.ts";
export { fold } from "./text.ts";
