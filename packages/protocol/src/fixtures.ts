/**
 * Realistic, valid sample objects for tests across the monorepo.
 * Import from `@freefall/protocol/fixtures`. Not for production code paths.
 */
import type { AppContext, AXNode, AXSnapshot, DomSnapshot, FrameMeta } from "./observation.ts";
import type { Policy, Workspace } from "./workspace.ts";
import type { ClientPayloadInput } from "./client-messages.ts";

/** Fixed timestamp used by fixtures (2026-12-16T10:00:00Z). */
export const FIXTURE_NOW = 1_797_415_200_000;

/** Mail app context. */
export const fixtureMailApp: AppContext = {
  bundleId: "com.apple.mail",
  name: "Mail",
  pid: 4242,
  windowTitle: "New Message",
};

function node(partial: Partial<AXNode> & Pick<AXNode, "ref" | "role">): AXNode {
  return {
    frame: { x: 0, y: 0, w: 100, h: 24 },
    enabled: true,
    focused: false,
    secure: false,
    actions: [],
    children: [],
    ...partial,
  };
}

/** A compose window: To field, Subject field, body, Send button, and a secure field. */
export function fixtureAxSnapshot(): AXSnapshot {
  return {
    snapshotId: "ax-1",
    app: fixtureMailApp,
    focusedRef: "e3",
    capturedAt: FIXTURE_NOW,
    truncated: false,
    nodeCount: 7,
    root: node({
      ref: "e1",
      role: "AXWindow",
      label: "New Message",
      frame: { x: 200, y: 100, w: 800, h: 600 },
      children: [
        node({ ref: "e2", role: "AXTextField", label: "To:", frame: { x: 260, y: 160, w: 700, h: 22 }, actions: ["AXConfirm"] }),
        node({ ref: "e3", role: "AXTextField", label: "Subject:", value: "", focused: true, frame: { x: 260, y: 190, w: 700, h: 22 } }),
        node({ ref: "e4", role: "AXTextArea", label: "Message body", value: "Hi team,", frame: { x: 210, y: 230, w: 780, h: 420 } }),
        node({ ref: "e5", role: "AXButton", label: "Send", frame: { x: 220, y: 120, w: 40, h: 28 }, actions: ["AXPress"] }),
        node({ ref: "e6", role: "AXTextField", subrole: "AXSecureTextField", label: "Password", secure: true }),
        node({
          ref: "e7",
          role: "AXGroup",
          children: [],
          description: "toolbar",
        }),
      ],
    }),
  };
}

/** A login page snapshot from the browser extension (password redacted). */
export function fixtureDomSnapshot(): DomSnapshot {
  return {
    snapshotId: "dom-1",
    browser: "chrome",
    tabId: 17,
    url: "https://portal.example-insurer.co.uk/quotes/new",
    title: "New quote",
    viewport: { w: 1280, h: 800, scrollX: 0, scrollY: 0, devicePixelRatio: 2 },
    capturedAt: FIXTURE_NOW,
    truncated: false,
    root: {
      ref: "d1",
      tag: "body",
      rect: { x: 0, y: 0, w: 1280, h: 800 },
      children: [
        { ref: "d2", tag: "input", inputType: "text", name: "Policy number", value: "", rect: { x: 100, y: 100, w: 300, h: 32 }, editable: true, children: [] },
        { ref: "d3", tag: "input", inputType: "password", name: "Password", redacted: true, rect: { x: 100, y: 150, w: 300, h: 32 }, editable: true, children: [] },
        { ref: "d4", tag: "button", role: "button", name: "Get quote", rect: { x: 100, y: 200, w: 120, h: 36 }, children: [] },
      ],
    },
  };
}

/** Frame metadata for a 1440x900 capture at scale 1. */
export function fixtureFrameMeta(frameSeq = 0): FrameMeta {
  return {
    frameSeq,
    capturedAt: FIXTURE_NOW,
    width: 1440,
    height: 900,
    scale: 1,
    displayId: 1,
    region: { x: 0, y: 0, w: 1440, h: 900 },
    maskedRegions: [],
    byteLength: 85_000,
    changeRatio: 0.12,
  };
}

/** A business workspace in the UK region with mock planner/voice and an EU-hosted guard. */
export function fixtureWorkspace(): Workspace {
  return {
    id: "ws_demo",
    name: "Demo Insurance Agency",
    plan: "business",
    region: "uk",
    defaultLocale: "auto",
    createdAt: FIXTURE_NOW,
    updatedAt: FIXTURE_NOW,
    modelConfig: {
      planner: { provider: "mock", model: "mock-planner", hosting: "cloud" },
      guard: { provider: "openai-compatible", model: "guard-small", hosting: "eu_hosted", endpoint: "https://llm.eu.example.com/v1", region: "eu" },
      voice: { provider: "mock", model: "mock-voice", hosting: "cloud" },
    },
  };
}

/** Policy with a password-manager blocklist and default confirmation rules. */
export function fixturePolicy(): Policy {
  return {
    workspaceId: "ws_demo",
    appAllowlist: [],
    appBlocklist: ["com.1password.1password", "com.apple.keychainaccess"],
    confirmation: { defaultMode: "countdown", defaultSeconds: 3, overrides: [{ riskCategory: "delete", mode: "explicit", seconds: 5 }] },
    allowScripts: true,
    allowFrameStreaming: true,
    retention: { historyDays: 30, auditDays: 365 },
    updatedAt: FIXTURE_NOW,
  };
}

/** A valid `session.start` payload (input shape). */
export function fixtureSessionStartPayload(): ClientPayloadInput<"session.start"> {
  return {
    authToken: "dev.test-token",
    workspaceId: "ws_demo",
    locale: "auto",
    client: { platform: "macos", appVersion: "0.1.0", osVersion: "14.6", display: { w: 1440, h: 900, scale: 2 } },
    capabilities: {
      accessibility: true,
      screenRecording: true,
      microphone: true,
      browserExtension: { available: true, browsers: ["chrome"] },
    },
    appPolicy: { appBlocklist: ["com.1password.1password"] },
  };
}
