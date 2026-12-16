/**
 * Manifest V3 definition, generated into dist/manifest.json by the build.
 *
 * Permissions (least privilege, each with a reason):
 * - `nativeMessaging`: preferred transport to the macOS app;
 * - `storage`: pairing token and browser policy;
 * - `tabs`: tab URLs/titles for `bridge.tab` and blocklist checks;
 * - `scripting`: inject the content script into tabs opened before install;
 * - `webRequest`: observe (never block) requests for network-idle settle detection;
 * - `alarms`: wake the service worker to keep the bridge connected;
 * - host permissions for http/https pages: read page structure and act on it.
 */
import { BRIDGE_PORT } from "@freefall/protocol";

/** Build target. Safari uses the same manifest, converted by `safari-web-extension-converter`. */
export type ManifestTarget = "chrome" | "safari";

/** Returns the manifest object for `target`. */
export function buildManifest(version: string, target: ManifestTarget = "chrome"): Record<string, unknown> {
  const manifest: Record<string, unknown> = {
    manifest_version: 3,
    name: "Freefall",
    short_name: "Freefall",
    version,
    description: "Lets the Freefall voice assistant read page structure and act on web pages when you ask it to.",
    background: { service_worker: "background.js" },
    content_scripts: [
      {
        matches: ["http://*/*", "https://*/*"],
        js: ["content.js"],
        run_at: "document_idle",
        all_frames: false,
      },
    ],
    permissions: ["nativeMessaging", "storage", "tabs", "scripting", "webRequest", "alarms"],
    host_permissions: ["http://*/*", "https://*/*"],
    action: { default_title: "Freefall", default_popup: "popup.html" },
    content_security_policy: {
      extension_pages: `script-src 'self'; object-src 'self'; connect-src 'self' ws://127.0.0.1:${BRIDGE_PORT}`,
    },
  };
  if (target === "chrome") manifest.minimum_chrome_version = "116";
  if (target === "safari") {
    manifest.browser_specific_settings = { safari: { strict_min_version: "17.0" } };
  }
  return manifest;
}
