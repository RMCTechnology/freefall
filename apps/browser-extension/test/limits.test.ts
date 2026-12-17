import * as protocol from "@freefall/protocol";
import { describe, expect, it } from "vitest";
import { buildManifest } from "../src/manifest.ts";
import * as local from "../src/shared/limits.ts";
import { detectBrowserKind } from "../src/shared/browser.ts";
import { DEFAULT_CONFIG, MemoryStore, CONFIG_KEY, loadConfig, parseStoredConfig } from "../src/shared/storage.ts";
import { readFile } from "node:fs/promises";

describe("local protocol mirrors", () => {
  it("match @freefall/protocol", () => {
    expect(local.MAX_DOM_NODES).toBe(protocol.MAX_DOM_NODES);
    expect(local.MAX_VALUE_CHARS).toBe(protocol.MAX_VALUE_CHARS);
    expect(local.SETTLE_QUIET_MS).toBe(protocol.SETTLE_QUIET_MS);
    expect(local.SETTLE_TIMEOUT_MS).toBe(protocol.SETTLE_TIMEOUT_MS);
  });
});

describe("manifest", () => {
  it("is MV3 with least-privilege permissions and a locked-down CSP", () => {
    const m = buildManifest("1.2.3") as Record<string, any>;
    expect(m.manifest_version).toBe(3);
    expect(m.version).toBe("1.2.3");
    expect(m.permissions).toEqual(["nativeMessaging", "storage", "tabs", "scripting", "webRequest", "alarms"]);
    expect(m.permissions).not.toContain("webRequestBlocking");
    expect(m.content_scripts[0].all_frames).toBe(false);
    expect(m.content_security_policy.extension_pages).toContain(`ws://127.0.0.1:${protocol.BRIDGE_PORT}`);
    expect(buildManifest("1.0.0", "safari").browser_specific_settings).toBeDefined();
  });

  it("ships a native host manifest template with the protocol host name", async () => {
    const raw = await readFile(new URL(`../native-host/${protocol.NATIVE_HOST_NAME}.json.template`, import.meta.url), "utf8");
    const host = JSON.parse(raw) as Record<string, unknown>;
    expect(host.name).toBe(protocol.NATIVE_HOST_NAME);
    expect(host.type).toBe("stdio");
    expect(host.allowed_origins).toEqual(["chrome-extension://__EXTENSION_ID__/"]);
  });
});

describe("browser detection and stored config", () => {
  it("detects browsers", () => {
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
    expect(detectBrowserKind({ userAgent: `${mac} Version/17.4 Safari/605.1.15` })).toBe("safari");
    expect(detectBrowserKind({ userAgent: `${mac} Chrome/131.0.0.0 Safari/537.36` })).toBe("chrome");
    expect(detectBrowserKind({ userAgent: `${mac} Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0` })).toBe("edge");
    expect(detectBrowserKind({ userAgent: "x", userAgentData: { brands: [{ brand: "Google Chrome" }] } })).toBe("chrome");
    expect(detectBrowserKind({ userAgent: "curl/8" })).toBe("other");
    // Seen in real headless Chromium (new headless mode): reduced brands and a HeadlessChrome UA.
    const headless = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/158.0.0.0 Safari/537.36`;
    expect(detectBrowserKind({ userAgent: headless, userAgentData: { brands: [{ brand: "Not.A/Brand" }, { brand: "Chromium" }] } })).toBe("chrome");
    expect(detectBrowserKind({ userAgent: headless })).toBe("chrome");
    expect(detectBrowserKind({ userAgent: "x", userAgentData: { brands: [{ brand: "Chromium" }, { brand: "Microsoft Edge" }] } })).toBe("edge");
  });

  it("validates stored policy", async () => {
    const store = new MemoryStore();
    expect(await loadConfig(store)).toEqual(DEFAULT_CONFIG);
    await store.set(CONFIG_KEY, { originBlocklist: ["a.test"], streamDiffs: true, maxNodes: 100 });
    expect(await loadConfig(store)).toEqual({ originBlocklist: ["a.test"], streamDiffs: true, maxNodes: 100 });
    expect(parseStoredConfig({ originBlocklist: [1], streamDiffs: true })).toBeUndefined();
    expect(parseStoredConfig({ originBlocklist: [], streamDiffs: true, maxNodes: 99_999 })).toBeUndefined();
  });
});
