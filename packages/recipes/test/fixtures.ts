import type { SessionTraceInput } from "../src/index.ts";

const win = { x: 0, y: 0, w: 1000, h: 800 };

/** "Copy client data from the insurer portal into the CRM" (Turkish customer name, English instruction). */
export function insurerToCrmTrace(): SessionTraceInput {
  return {
    sessionId: "sess-1",
    workspaceId: "ws-1",
    ownerId: "user-1",
    locale: "en",
    instructions: ["Copy client data for Ayşe Yılmaz, policy AB-1234567, from the insurer portal into the CRM and send the summary to ayse@example.com on 15 March 2025"],
    steps: [
      { action: { type: "launch", bundleId: "com.apple.Safari" }, actionClass: "reversible", riskCategory: "none" },
      {
        action: { type: "browser.navigate", url: "https://portal.insurer.example/search?policy=AB-1234567" },
        actionClass: "reversible",
        riskCategory: "none",
        bundleId: "com.apple.Safari",
      },
      {
        action: { type: "browser.fill", ref: "d12", value: "AB-1234567" },
        bundleId: "com.apple.Safari",
        elements: { ref: { source: "dom", role: "textbox", label: "Policy number", path: ["Search"] } },
        actionClass: "reversible",
        riskCategory: "none",
      },
      // A failed attempt must not be recorded.
      { action: { type: "click", target: { ref: "e99" } }, status: "failed", actionClass: "reversible", riskCategory: "none" },
      {
        action: { type: "browser.click", ref: "d20" },
        bundleId: "com.apple.Safari",
        description: "Open the client row for Ayşe Yılmaz",
        elements: { ref: { source: "dom", role: "row", label: "Ayşe Yılmaz", path: ["Results", "Table"] } },
        actionClass: "reversible",
        riskCategory: "none",
      },
      { action: { type: "key", keys: ["cmd", "a"] }, actionClass: "reversible", riskCategory: "none" },
      { action: { type: "key", keys: ["cmd", "c"] }, actionClass: "reversible", riskCategory: "none" },
      { action: { type: "launch", appName: "CRM", bundleId: "com.example.crm" }, actionClass: "reversible", riskCategory: "none" },
      {
        action: { type: "click", target: { ref: "e41", fallbackPoint: { x: 300, y: 200 } } },
        bundleId: "com.example.crm",
        elements: { target: { source: "ax", role: "AXButton", label: "New Contact", path: ["Toolbar"], frame: { x: 100, y: 40, w: 100, h: 30 }, windowFrame: win } },
        actionClass: "reversible",
        riskCategory: "none",
      },
      {
        action: { type: "type", target: { ref: "e52" }, text: "Ayşe Yılmaz" },
        bundleId: "com.example.crm",
        elements: { target: { source: "ax", role: "AXTextField", label: "Client Name", path: ["Form"] } },
        actionClass: "reversible",
        riskCategory: "none",
      },
      {
        action: { type: "type", target: { ref: "e53" }, text: "AB-1234567" },
        bundleId: "com.example.crm",
        elements: { target: { source: "ax", role: "AXTextField", label: "Policy Number", path: ["Form"] } },
        actionClass: "reversible",
        riskCategory: "none",
      },
      {
        action: { type: "type", target: { ref: "e54" }, text: "ayse@example.com" },
        bundleId: "com.example.crm",
        elements: { target: { source: "ax", role: "AXTextField", label: "Email", path: ["Form"] } },
        actionClass: "reversible",
        riskCategory: "none",
      },
      {
        action: { type: "type", target: { ref: "e55" }, text: "Renewal due 15 March 2025" },
        bundleId: "com.example.crm",
        elements: { target: { source: "ax", role: "AXTextField", label: "Notes", path: ["Form"] } },
        actionClass: "reversible",
        riskCategory: "none",
      },
      {
        action: { type: "click", target: { ref: "e60" } },
        bundleId: "com.example.crm",
        description: "Click Send summary",
        elements: { target: { source: "ax", role: "AXButton", label: "Send summary", path: ["Form"] } },
        actionClass: "irreversible",
        riskCategory: "send",
      },
    ],
  };
}

/** "File invoice PDF into folder". */
export function invoiceTrace(): SessionTraceInput {
  return {
    sessionId: "sess-2",
    workspaceId: "ws-1",
    ownerId: "user-1",
    locale: "en",
    instructions: ['File invoice INV-20240315 PDF into the folder "Accounting 2024", amount €1,250.50'],
    steps: [
      { action: { type: "launch", bundleId: "com.apple.finder" }, actionClass: "reversible", riskCategory: "none" },
      {
        action: { type: "type", target: { ref: "e5" }, text: "INV-20240315", clearFirst: true },
        bundleId: "com.apple.finder",
        elements: { target: { source: "ax", role: "AXSearchField", label: "Search", path: ["Toolbar"] } },
        actionClass: "reversible",
        riskCategory: "none",
      },
      {
        action: { type: "drag", from: { ref: "e10" }, to: { ref: "e22" } },
        bundleId: "com.apple.finder",
        elements: {
          from: { source: "ax", role: "AXRow", label: "INV-20240315.pdf", path: ["List"] },
          to: { source: "ax", role: "AXRow", label: "Accounting 2024", path: ["Sidebar"] },
        },
        actionClass: "reversible",
        riskCategory: "none",
      },
      {
        action: { type: "type", text: "Accounting 2024 €1,250.50" },
        bundleId: "com.apple.finder",
        actionClass: "reversible",
        riskCategory: "none",
      },
    ],
  };
}
