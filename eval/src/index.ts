/**
 * @freefall/eval — the internal benchmark (BRD success metrics).
 *
 * - A deterministic simulated desktop (`sim/`): Mail, Finder, Calendar,
 *   Numbers, Notes, System Settings, a canvas app with poor accessibility,
 *   Chrome with a broker CRM and insurer portals (EN/TR). It produces protocol
 *   AX/DOM snapshots and JPEG frames, applies protocol actions and records
 *   irreversible side effects.
 * - 50 benchmark tasks (`tasks/`) across the BRD segments, 30 %+ Turkish.
 * - A runner (`runner/`) that drives agent-core against the simulated desktop
 *   with a simulated client and user, under virtual or real time.
 * - A report (`report.ts`) with pass/fail against the beta and launch targets.
 */
export const PACKAGE_NAME = "@freefall/eval" as const;

export * from "./time.ts";
export * from "./sim/types.ts";
export * from "./sim/desktop.ts";
export * from "./sim/registry.ts";
export { encodeJpeg } from "./sim/jpeg.ts";
export * from "./sim/apps/mail.ts";
export * from "./sim/apps/finder.ts";
export * from "./sim/apps/calendar.ts";
export * from "./sim/apps/numbers.ts";
export * from "./sim/apps/notes.ts";
export * from "./sim/apps/settings.ts";
export * from "./sim/apps/sketchpad.ts";
export { browserApp } from "./sim/apps/browser.ts";
export * from "./sim/web/crm.ts";
export * from "./sim/web/portal.ts";
export * from "./tasks/types.ts";
export * from "./tasks/index.ts";
export * from "./policy/script.ts";
export * from "./policy/latency.ts";
export * from "./runner/ports.ts";
export * from "./runner/client.ts";
export * from "./runner/run.ts";
export * from "./report.ts";
export * from "./providers.ts";
