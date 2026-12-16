/**
 * @freefall/admin
 *
 * Business admin console (web). The app entry is `src/main.tsx`; this module
 * re-exports the framework-free pieces (API client, policy and usage helpers).
 */
export const PACKAGE_NAME = "@freefall/admin" as const;
export * from "./api/client.ts";
export * from "./lib/policy.ts";
export * from "./lib/usage.ts";
export * from "./lib/residency.ts";
