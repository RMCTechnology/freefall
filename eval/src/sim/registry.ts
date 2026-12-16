/**
 * The default set of simulated apps and web apps, and a desktop factory.
 */
import type { Clock } from "@freefall/protocol";
import { browserApp } from "./apps/browser.ts";
import { calendarApp } from "./apps/calendar.ts";
import { finderApp } from "./apps/finder.ts";
import { mailApp } from "./apps/mail.ts";
import { notesApp } from "./apps/notes.ts";
import { numbersApp } from "./apps/numbers.ts";
import { settingsApp } from "./apps/settings.ts";
import { sketchpadApp } from "./apps/sketchpad.ts";
import { SimDesktop, type AppRegistry, type DesktopSeed, type NativeAppDef, type WebAppDef } from "./desktop.ts";
import { crmEn, crmTr } from "./web/crm.ts";
import { portalEn, portalTr } from "./web/portal.ts";

const NATIVE = [finderApp, mailApp, calendarApp, numbersApp, notesApp, settingsApp, sketchpadApp, browserApp] as unknown as NativeAppDef<never>[];
const WEB = [crmEn, crmTr, portalEn, portalTr] as unknown as WebAppDef<never>[];

/** Every simulated app: Finder, Mail, Calendar, Numbers, Notes, System Settings, Sketchpad (canvas), Chrome, two CRMs and two insurer portals. */
export const DEFAULT_REGISTRY: AppRegistry = {
  native: new Map(NATIVE.map((app) => [app.bundleId, app])),
  web: new Map(WEB.map((app) => [app.host, app])),
};

/** Create a simulated desktop from a seed with the default apps. */
export function createDesktop(seed: DesktopSeed, clock: Clock = { now: () => Date.now() }, registry: AppRegistry = DEFAULT_REGISTRY): SimDesktop {
  return SimDesktop.create(registry, structuredClone(seed), () => clock.now());
}
