/**
 * The MV3 extension in a real Chromium, driven end to end through a fake
 * macOS client on the loopback bridge.
 *
 * Builds apps/browser-extension (Chrome target), launches Chromium with the
 * unpacked build, pairs through the real popup, then exercises snapshots,
 * diffs, settle signals, actions, overlays and the origin blocklist against
 * the local test site in lib/pages.ts. Skips when Playwright or its Chromium
 * build is not installed.
 *
 *   pnpm --filter @freefall/browser-real test
 *   FREEFALL_HEADED=1 xvfb-run pnpm --filter @freefall/browser-real test   # watch it
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Action, ActionClass, ActionResultBody, DomNode, DomSnapshot, OverlayItem, RiskCategory } from "@freefall/protocol";
import { launchWithExtension, loadChromium, openActionPopup } from "./lib/browser.ts";
import type { LaunchedBrowser, PwPage } from "./lib/browser.ts";
import { applyChanges, byName, canonical, findOne, flatten } from "./lib/dom-tree.ts";
import { FakeMacClient } from "./lib/fake-client.ts";
import { decodePng } from "./lib/png.ts";
import { SECRETS, startTestSite } from "./lib/pages.ts";
import type { TestSite } from "./lib/pages.ts";

const here = dirname(fileURLToPath(import.meta.url));
const extensionRoot = join(here, "../../apps/browser-extension");
const extensionDist = join(extensionRoot, "dist");

const loaded = loadChromium();
const skipReason = "skip" in loaded ? loaded.skip : undefined;
if (skipReason !== undefined) console.warn(`[browser-real] skipped: ${skipReason}`);

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(skipReason !== undefined)("browser extension in real Chromium", () => {
  let site: TestSite;
  let client: FakeMacClient;
  let browser: LaunchedBrowser;
  let portal: PwPage;
  let portalTabId: number;

  // ---- helpers -----------------------------------------------------------

  async function snapshot(tabId?: number): Promise<DomSnapshot> {
    const requestId = `req-${randomUUID()}`;
    const from = client.received.length;
    client.send("perception.request", { kind: "dom.snapshot", requestId, ...(tabId !== undefined ? { tabId } : {}) });
    const message = await client.next("observation.dom", (p) => p.requestId === requestId, 10_000, from);
    return message.payload.snapshot;
  }

  interface ActOptions {
    actionClass?: ActionClass;
    riskCategory?: RiskCategory;
    expectSettle?: boolean;
    timeoutMs?: number;
  }

  function sendAction(action: Action, options: ActOptions = {}): { actionId: string; result: Promise<ActionResultBody> } {
    const actionId = `act-${randomUUID()}`;
    const from = client.received.length;
    const result = client.next("action.result", (p) => p.actionId === actionId, (options.timeoutMs ?? 10_000) + 5_000, from).then((m) => m.payload);
    client.send("action.request", {
      actionId,
      action,
      actionClass: options.actionClass ?? "reversible",
      riskCategory: options.riskCategory ?? "none",
      requiresConfirmation: false,
      confirmationSeconds: 0,
      confirmationMode: "countdown",
      description: `test ${action.type}`,
      expectSettle: options.expectSettle ?? true,
      timeoutMs: options.timeoutMs ?? 10_000,
    });
    return { actionId, result };
  }

  const act = (action: Action, options?: ActOptions): Promise<ActionResultBody> => sendAction(action, options).result;

  async function pageLog(page: PwPage): Promise<Array<{ type: string; id: string | null; value: string | null; trusted: boolean; at: number }>> {
    return page.evaluate("window.__log");
  }

  async function overlayBoxes(page: PwPage): Promise<Array<{ className: string; x: number; y: number; w: number; h: number; text: string }>> {
    // Closed shadow roots are invisible to page scripts; CDP pierces them.
    const cdp = await browser.context.newCDPSession(page);
    try {
      const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
      const out: Array<{ className: string; x: number; y: number; w: number; h: number; text: string }> = [];
      const hosts: any[] = [];
      const walk = (node: any): void => {
        if (node.localName === "freefall-overlay") hosts.push(node);
        for (const child of node.children ?? []) walk(child);
        for (const shadow of node.shadowRoots ?? []) walk(shadow);
        if (node.contentDocument) walk(node.contentDocument);
      };
      walk(root);
      for (const host of hosts) {
        const items: any[] = [];
        const collect = (node: any): void => {
          const cls = (node.attributes ?? []).reduce((acc: string, v: string, i: number, arr: string[]) => (v === "class" ? arr[i + 1] : acc), "");
          if (typeof cls === "string" && cls.split(" ").includes("item")) items.push({ node, cls });
          for (const child of node.children ?? []) collect(child);
          for (const shadow of node.shadowRoots ?? []) collect(shadow);
        };
        collect(host);
        for (const { node, cls } of items) {
          if (cls.split(" ").includes("hidden")) continue;
          const { model } = await cdp.send("DOM.getBoxModel", { backendNodeId: node.backendNodeId });
          const [x, y] = model.border as number[];
          const text = (node.children ?? []).filter((c: any) => c.nodeType === 3).map((c: any) => c.nodeValue).join("");
          out.push({ className: cls, x: x!, y: y!, w: model.width, h: model.height, text });
        }
      }
      return out;
    } finally {
      await cdp.detach();
    }
  }

  // ---- setup -------------------------------------------------------------

  beforeAll(async () => {
    execFileSync("pnpm", ["--filter", "@freefall/browser-extension", "build"], { cwd: extensionRoot, stdio: "pipe" });
    site = await startTestSite();
    client = new FakeMacClient();
    await client.start();
    if ("skip" in loaded) throw new Error("unreachable");
    browser = await launchWithExtension(loaded.chromium, extensionDist);
    client.allowOrigin(`chrome-extension://${browser.extensionId}`);
  });

  afterAll(async () => {
    await browser?.close();
    await client?.stop();
    await site?.close();
  });

  // ---- pairing -----------------------------------------------------------

  it("starts the service worker and asks for pairing over the loopback WebSocket", async () => {
    expect(browser.extensionId).toMatch(/^[a-p]{32}$/);
    const manifest = await browser.worker.evaluate(() => (globalThis as any).chrome.runtime.getManifest());
    expect((manifest as { manifest_version: number }).manifest_version).toBe(3);
    // Native host is absent, so the extension falls back to the WebSocket and says hello without credentials.
    const deadline = Date.now() + 15_000;
    while (client.hellos.length === 0 && Date.now() < deadline) await sleep(100);
    expect(client.hellos.length).toBeGreaterThan(0);
    const first = client.hellos[0]!;
    expect(first.browser).toBe("chrome");
    expect(first.extensionVersion).toBe("0.1.0");
    expect(first.pairingToken).toBeUndefined();
    expect(first.tokenProof).toBeUndefined();
    expect(client.paired).toBe(false);
  });

  it("pairs with the 6-digit code typed into the real toolbar popup", async () => {
    const anchor = await browser.context.newPage();
    const popup = await openActionPopup(browser, anchor);
    const statusText = () => popup.evaluate<string>(`document.getElementById("status").textContent`);
    const waitForStatus = async (test: (text: string) => boolean): Promise<string> => {
      let text = "";
      for (let i = 0; i < 100; i++) {
        text = await statusText();
        if (test(text)) return text;
        await sleep(100);
      }
      throw new Error(`popup status stuck at: ${text}`);
    };
    await waitForStatus((t) => t.includes("pairing code"));
    expect(await popup.evaluate<boolean>(`document.getElementById("pair-form").hidden`)).toBe(false);
    await popup.evaluate(`document.getElementById("code").value = ${JSON.stringify(client.pairingCode)};
      document.querySelector("#pair-form button[type=submit]").click(); true`);
    const deadline = Date.now() + 15_000;
    while (!client.paired && Date.now() < deadline) await sleep(50);
    expect(client.paired).toBe(true);
    expect(client.hellos.at(-1)?.pairingCode).toBe(client.pairingCode);
    await waitForStatus((t) => t.startsWith("Connected to the Freefall app via local connection"));
    expect(await popup.evaluate<boolean>(`document.getElementById("pair-form").hidden`)).toBe(true);
    const stored = await browser.worker.evaluate(() => (globalThis as any).chrome.storage.local.get("freefall.pairingToken"));
    expect([...client.issuedTokens]).toContain((stored as Record<string, string>)["freefall.pairingToken"]);
    await popup.close();
    await anchor.close();
  });

  it("re-authenticates with a token proof (never the raw token) after the app restarts", async () => {
    const token = [...client.issuedTokens][0]!;
    const before = client.connectionId;
    const hellosBefore = client.hellos.length;
    client.dropConnection();
    const deadline = Date.now() + 20_000;
    while ((!client.paired || client.connectionId === before) && Date.now() < deadline) await sleep(100);
    expect(client.paired).toBe(true);
    const hello = client.hellos.slice(hellosBefore).at(-1)!;
    expect(hello.pairingToken).toBeUndefined();
    expect(hello.pairingCode).toBeUndefined();
    expect(hello.clientNonce).toMatch(/^[A-Za-z0-9_-]{22,}$/);
    expect(hello.tokenProof).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(client.hellos)).not.toContain(token);
  });

  it("refuses a bridge peer that cannot prove it knows the token", async () => {
    for (const mode of ["impostor-no-proof", "impostor-bad-proof"] as const) {
      client.welcomeMode = mode;
      const hellosBefore = client.hellos.length;
      client.dropConnection();
      const deadline = Date.now() + 20_000;
      while (client.hellos.length === hellosBefore && Date.now() < deadline) await sleep(50);
      expect(client.hellos.length).toBeGreaterThan(hellosBefore);
      // The fake marked itself paired; the extension must not answer anything on that connection.
      const from = client.received.length;
      await sleep(300);
      try {
        client.send("perception.request", { kind: "dom.snapshot", requestId: `req-impostor-${mode}` });
      } catch {
        // Already closed by the extension: also a refusal.
      }
      await sleep(700);
      expect(client.received.slice(from)).toEqual([]);
    }
    client.welcomeMode = "honest";
    const deadline = Date.now() + 40_000;
    while (!client.paired && Date.now() < deadline) await sleep(100);
    // Make sure the honest connection is the live one.
    const probe = `req-probe-${randomUUID()}`;
    for (let i = 0; i < 100; i++) {
      if (client.paired) {
        try {
          const from = client.received.length;
          client.send("perception.request", { kind: "dom.snapshot", requestId: probe });
          await client.next("observation.dom", (p) => p.requestId === probe, 3_000, from);
          break;
        } catch {
          // Retry until the reconnect with the real app lands.
        }
      }
      await sleep(200);
    }
    expect(client.paired).toBe(true);
  }, 90_000);

  // ---- snapshots ---------------------------------------------------------

  it("snapshots the portal: roles, names, sensible rects, shadow DOM and iframes", async () => {
    portal = await browser.context.newPage();
    await portal.goto(site.url("portal.insurer.test", "/portal.html"), { waitUntil: "load" });
    await portal.bringToFront();
    const tab = await client.next("bridge.tab", (p) => p.url.includes("portal.insurer.test") && p.status === "complete", 10_000, 0);
    portalTabId = tab.payload.tabId;
    expect(tab.payload.title).toBe("Acme Insurance — File a claim");

    const snap = await snapshot(); // No tabId: the active tab.
    expect(snap.tabId).toBe(portalTabId);
    expect(snap.browser).toBe("chrome");
    expect(snap.url).toBe(site.url("portal.insurer.test", "/portal.html"));
    expect(snap.truncated).toBe(false);
    expect(snap.viewport.w).toBe(1280);
    expect(snap.viewport.h).toBe(900);

    const fullname = byName(snap, "Full name *", "textbox");
    expect(fullname.editable).toBe(true);
    byName(snap, "Policy number", "textbox");
    byName(snap, "Email", "textbox");
    const select = byName(snap, "Claim type", "combobox");
    expect(select.value).toBe("Choose…");
    byName(snap, "What happened?", "textbox");
    expect(byName(snap, "Nobody was injured", "radio").checked).toBe(true);
    expect(byName(snap, "I confirm the details are correct", "checkbox").checked).toBe(false);
    byName(snap, "File a claim", "heading");
    expect(byName(snap, "Submit claim", "button").inputType).toBe("submit");
    expect(byName(snap, "Load quote", "button").inputType).toBe("button");
    byName(snap, "Search the site", "searchbox");
    expect(flatten(snap.root).some((n) => n.name === "Hidden button")).toBe(false);

    // Open and closed shadow DOM.
    byName(snap, "Driver licence no.", "textbox");
    byName(snap, "Look up driver", "button");
    byName(snap, "Closed widget action", "button");

    // Same-origin iframe content is walked; cross-origin is an empty iframe node.
    const agentCode = byName(snap, "Agent code", "textbox");
    const same = findOne(snap, (n) => n.tag === "iframe" && n.name === "Agent tools", "same-origin iframe");
    const cross = findOne(snap, (n) => n.tag === "iframe" && n.name === "Partner widget", "cross-origin iframe");
    expect(cross.children).toEqual([]);
    expect(JSON.stringify(snap)).not.toContain("CROSS-ORIGIN-TEXT");
    expect(agentCode.rect.x).toBeGreaterThan(same.rect.x);
    expect(agentCode.rect.y).toBeGreaterThan(same.rect.y);
    expect(agentCode.rect.x + agentCode.rect.w).toBeLessThanOrEqual(same.rect.x + same.rect.w);

    // Rects: non-zero, in viewport coordinates, matching the real layout.
    for (const node of [fullname, select, agentCode, byName(snap, "Submit claim", "button")]) {
      expect(node.rect.w).toBeGreaterThan(10);
      expect(node.rect.h).toBeGreaterThan(10);
    }
    const realBox = await portal.locator(`[data-freefall-ref="${fullname.ref}"]`).boundingBox();
    expect(realBox).not.toBeNull();
    expect(Math.abs(fullname.rect.x - realBox!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(fullname.rect.y - realBox!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(fullname.rect.w - realBox!.width)).toBeLessThanOrEqual(1);
    // Iframe content: compare with the element's box as Playwright sees it (top-level viewport coordinates).
    const frameBox = await portal.evaluate(`(() => {
      const f = document.getElementById("sameframe");
      const r = f.getBoundingClientRect();
      const cs = getComputedStyle(f);
      const inner = f.contentDocument.getElementById("agentcode").getBoundingClientRect();
      return { x: r.x + f.clientLeft + parseFloat(cs.paddingLeft) + inner.x, y: r.y + f.clientTop + parseFloat(cs.paddingTop) + inner.y };
    })()`);
    expect(Math.abs(agentCode.rect.x - (frameBox as { x: number }).x)).toBeLessThanOrEqual(1);
    expect(Math.abs(agentCode.rect.y - (frameBox as { y: number }).y)).toBeLessThanOrEqual(1);
    // Far-down content has a rect below the fold (page coordinates are viewport-relative).
    expect(byName(snap, "Far away button", "button").rect.y).toBeGreaterThan(snap.viewport.h);
  });

  it("redacts password and payment fields and never puts their values on the wire", async () => {
    const snap = await snapshot(portalTabId);
    for (const name of ["Portal password", "Card number", "Backup card", "CVV"]) {
      const node = byName(snap, name);
      expect(node.redacted, name).toBe(true);
      expect(node.value, name).toBeUndefined();
    }
    // Ordinary fields still carry values.
    await portal.fill("#policy", "POL-7731");
    const after = await snapshot(portalTabId);
    expect(byName(after, "Policy number").value).toBe("POL-7731");
    // A region the site marked sensitive: the control is listed (redacted), its text is not captured at all.
    const diagnosis = byName(snap, "Diagnosis", "textbox");
    expect(diagnosis.redacted).toBe(true);
    expect(diagnosis.value).toBeUndefined();
    const wire = JSON.stringify(client.received);
    for (const secret of [SECRETS.password, SECRETS.card, SECRETS.cardByName, "MEDICAL-SECRET-NOTE", "MEDICAL-SECRET-VALUE"]) {
      expect(wire).not.toContain(secret);
    }
  });

  it("keeps refs stable across snapshots", async () => {
    const a = await snapshot(portalTabId);
    await portal.evaluate(`document.querySelector("main h1").insertAdjacentHTML("afterend", "<p>Inserted banner</p>")`);
    const b = await snapshot(portalTabId);
    const refsByName = (s: DomSnapshot) => new Map(flatten(s.root).filter((n) => n.name).map((n) => [`${n.role}|${n.name}`, n.ref]));
    const ra = refsByName(a);
    const rb = refsByName(b);
    let compared = 0;
    for (const [key, ref] of ra) {
      if (rb.has(key)) {
        expect(rb.get(key), key).toBe(ref);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(20);
    expect(flatten(b.root).some((n) => n.name === "Inserted banner")).toBe(true);
    // Refs are unique within a snapshot.
    const refs = flatten(b.root).map((n) => n.ref);
    expect(new Set(refs).size).toBe(refs.length);
  });

  // ---- actions -----------------------------------------------------------

  it("fills a text field so the page sees input and change events", async () => {
    const snap = await snapshot(portalTabId);
    const ref = byName(snap, "Full name *", "textbox").ref;
    const logBefore = (await pageLog(portal)).length;
    const result = await act({ type: "browser.fill", ref, value: "Ayşe Yılmaz" });
    expect(result.status).toBe("ok");
    expect(result.resolvedBy).toBe("dom");
    expect(await portal.locator("#fullname").inputValue()).toBe("Ayşe Yılmaz");
    const events = (await pageLog(portal)).slice(logBefore).filter((e) => e.id === "fullname");
    const types = events.map((e) => e.type);
    expect(types).toContain("input");
    expect(types).toContain("change");
    expect(types.indexOf("input")).toBeLessThan(types.indexOf("change"));
    expect(events.find((e) => e.type === "input")?.value).toBe("Ayşe Yılmaz");
    const after = await snapshot(portalTabId);
    expect(byName(after, "Full name *").value).toBe("Ayşe Yılmaz");
  });

  it("fills a React-style controlled input through its value tracker", async () => {
    const snap = await snapshot(portalTabId);
    const ref = byName(snap, "Vehicle plate (controlled)", "textbox").ref;
    const result = await act({ type: "browser.fill", ref, value: "34 abc 123" });
    expect(result.status).toBe("ok");
    const state = (await portal.evaluate("window.__reactState")) as { vehicle: string; ignored: number };
    expect(state.vehicle).toBe("34 abc 123");
    expect(state.ignored).toBe(0);
    expect(await portal.textContent("#vehicle-mirror")).toBe("Plate: 34 abc 123");
    // The component re-rendered the DOM value from its state.
    expect(await portal.locator("#vehicle").inputValue()).toBe("34 ABC 123");
  });

  it("fills select, textarea, checkbox and radio", async () => {
    const snap = await snapshot(portalTabId);
    expect((await act({ type: "browser.fill", ref: byName(snap, "Claim type").ref, value: "Home damage" })).status).toBe("ok");
    expect(await portal.locator("#claimtype").inputValue()).toBe("home");
    expect((await act({ type: "browser.fill", ref: byName(snap, "Claim type").ref, value: "motor" })).status).toBe("ok");
    expect(await portal.locator("#claimtype").inputValue()).toBe("auto");
    expect((await act({ type: "browser.fill", ref: byName(snap, "What happened?").ref, value: "Rear-ended at a light.\nNo injuries." })).status).toBe("ok");
    expect(await portal.locator("#desc").inputValue()).toBe("Rear-ended at a light.\nNo injuries.");
    expect((await act({ type: "browser.fill", ref: byName(snap, "I confirm the details are correct").ref, value: "evet" })).status).toBe("ok");
    expect(await portal.evaluate(`document.getElementById("agree").checked`)).toBe(true);
    expect((await act({ type: "browser.fill", ref: byName(snap, "Someone was injured").ref, value: "true" })).status).toBe("ok");
    expect(await portal.evaluate(`document.getElementById("injured-yes").checked`)).toBe(true);
    const log = await pageLog(portal);
    expect(log.some((e) => e.id === "claimtype" && e.type === "change")).toBe(true);
    expect(log.some((e) => e.id === "agree" && e.type === "change")).toBe(true);
    const after = await snapshot(portalTabId);
    expect(byName(after, "Claim type").value).toBe("Motor / auto accident");
    expect(byName(after, "I confirm the details are correct").checked).toBe(true);
    expect(byName(after, "Someone was injured").checked).toBe(true);
    expect(byName(after, "Nobody was injured").checked).toBe(false);
  });

  it("fills and clicks inside shadow DOM and the same-origin iframe", async () => {
    const snap = await snapshot(portalTabId);
    expect((await act({ type: "browser.fill", ref: byName(snap, "Driver licence no.").ref, value: "B-77881" })).status).toBe("ok");
    expect(await portal.evaluate(`document.getElementById("widget").shadowRoot.getElementById("plate").value`)).toBe("B-77881");
    expect((await act({ type: "browser.click", ref: byName(snap, "Look up driver").ref })).status).toBe("ok");
    expect(await portal.evaluate("window.__shadowClicked")).toBe(1);
    expect((await act({ type: "browser.click", ref: byName(snap, "Closed widget action").ref })).status).toBe("ok");
    expect(await portal.evaluate("window.__closedClicked")).toBe(1);
    expect((await act({ type: "browser.fill", ref: byName(snap, "Agent code").ref, value: "AG-19" })).status).toBe("ok");
    const frameState = (await portal.evaluate(`(() => {
      const w = document.getElementById("sameframe").contentWindow;
      return { value: w.document.getElementById("agentcode").value, log: w.__log };
    })()`)) as { value: string; log: Array<{ type: string; id: string }> };
    expect(frameState.value).toBe("AG-19");
    expect(frameState.log.map((e) => e.type)).toEqual(expect.arrayContaining(["input", "change"]));
    expect((await act({ type: "browser.click", ref: byName(snap, "Verify agent").ref })).status).toBe("ok");
  });

  it("refuses to type into password and card fields", async () => {
    const snap = await snapshot(portalTabId);
    for (const name of ["Portal password", "Card number", "Backup card", "CVV"]) {
      const result = await act({ type: "browser.fill", ref: byName(snap, name).ref, value: "0000" });
      expect(result.status, name).toBe("blocked");
      expect(result.error?.code, name).toBe("secure_field");
    }
    expect(await portal.locator("#password").inputValue()).toBe(SECRETS.password);
    expect(await portal.locator("#cc").inputValue()).toBe(SECRETS.card);
  });

  it("detects submits: blocks unclassified ones, allows irreversible ones and search", async () => {
    const snap = await snapshot(portalTabId);
    const submit = byName(snap, "Submit claim", "button");
    const blocked = await act({ type: "browser.click", ref: submit.ref }, { actionClass: "reversible" });
    expect(blocked.status).toBe("blocked");
    expect(blocked.error?.code).toBe("policy_denied");
    const enter = await act({ type: "browser.fill", ref: byName(snap, "Policy number").ref, value: "POL-1", submit: true }, { actionClass: "reversible" });
    expect(enter.status).toBe("blocked");
    expect(enter.error?.code).toBe("policy_denied");
    expect(await portal.evaluate("window.__submits ?? 0")).toBe(0);

    const ok = await act({ type: "browser.click", ref: submit.ref }, { actionClass: "irreversible", riskCategory: "submit" });
    expect(ok.status).toBe("ok");
    expect(await portal.evaluate("window.__submits")).toBe(1);
    expect(await portal.textContent("#status")).toBe("Claim submitted");

    const search = await act({ type: "browser.fill", ref: byName(snap, "Search the site").ref, value: "kasko", submit: true }, { actionClass: "reversible" });
    expect(search.status).toBe("ok");
    expect(await portal.evaluate("window.__searches")).toBe(1);
  });

  it("clicks an element below the fold (scrolls it into view first)", async () => {
    const snap = await snapshot(portalTabId);
    await portal.evaluate(`document.getElementById("far-button").addEventListener("click", () => { window.__far = true; })`);
    const result = await act({ type: "browser.click", ref: byName(snap, "Far away button").ref });
    expect(result.status).toBe("ok");
    expect(await portal.evaluate("window.__far")).toBe(true);
    expect(await portal.evaluate("window.scrollY")).toBeGreaterThan(0);
    await portal.evaluate("window.scrollTo(0, 0)");
  });

  it("reports target_not_found for a stale ref and fails unsupported actions", async () => {
    const snap = await snapshot(portalTabId);
    const banner = byName(snap, "Inserted banner");
    await portal.evaluate(`[...document.querySelectorAll("p")].find((p) => p.textContent === "Inserted banner").remove()`);
    const stale = await act({ type: "browser.click", ref: banner.ref });
    expect(stale.status).toBe("failed");
    expect(stale.error?.code).toBe("target_not_found");
    const unknown = await act({ type: "browser.click", ref: "d999999" });
    expect(unknown.error?.code).toBe("target_not_found");
    const unsupported = await act({ type: "key", keys: ["cmd", "c"] } as unknown as Action);
    expect(unsupported.status).toBe("failed");
    expect(unsupported.error?.code).toBe("unsupported");
  });

  // ---- diffs and settle --------------------------------------------------

  it("streams diffs and settle signals after mutations go quiet", async () => {
    client.send("bridge.config", { originBlocklist: ["bank.test"], streamDiffs: true });
    await sleep(300);
    const base = await snapshot(portalTabId);
    let held: { id: string; root: DomNode } = { id: base.snapshotId, root: base.root };
    const from = client.received.length;

    const loadQuote = byName(base, "Load quote", "button");
    const { actionId, result } = sendAction({ type: "browser.click", ref: loadQuote.ref });
    const res = await result;
    expect(res.status, JSON.stringify(res)).toBe("ok");
    expect(res.settledAt).toBeDefined();
    const lastMutationAt = (await portal.evaluate("window.__lastMutationAt")) as number;
    expect(lastMutationAt).toBeGreaterThan(0);
    // Settled only after the network request and the 40 ms animation, plus the quiet period.
    expect(res.settledAt!).toBeGreaterThanOrEqual(lastMutationAt + 100);

    const settled = await client.next("observation.settled", (p) => p.actionId === actionId, 5_000, from);
    expect(settled.payload.signal).toBe("dom");
    expect(settled.payload.durationMs).toBeGreaterThanOrEqual(300);

    // Apply every diff in order; the chain must be unbroken and end at the settle's snapshot.
    await sleep(500);
    const stream = client.received.slice(from).map((m) => m.message);
    for (const message of stream) {
      if (message.type === "observation.dom.diff") {
        expect(message.payload.diff.baseSnapshotId).toBe(held.id);
        held = { id: message.payload.diff.snapshotId, root: applyChanges(held.root, message.payload.diff.changes) };
      } else if (message.type === "observation.dom" && message.payload.requestId === undefined) {
        held = { id: message.payload.snapshot.snapshotId, root: message.payload.snapshot.root };
      }
    }
    expect(stream.some((m) => m.type === "observation.dom.diff")).toBe(true);
    expect(byName(held.root, "Quote ready: 1,234 TL")).toBeDefined();
    byName(held.root, "Accept quote", "button");
    const fresh = await snapshot(portalTabId);
    expect(canonical(held.root)).toBe(canonical(fresh.root));

    // A ref learned from a diff is actionable.
    const accept = byName(held.root, "Accept quote", "button");
    expect((await act({ type: "browser.click", ref: accept.ref })).status).toBe("ok");
    expect(await portal.evaluate("window.__accepted")).toBe(true);
  });

  it("sends an unsolicited diff for content the page adds on its own", async () => {
    const base = await snapshot(portalTabId);
    const from = client.received.length;
    await portal.evaluate(`setTimeout(() => {
      const p = document.createElement("p"); p.textContent = "Late notice: office closes at 17:00";
      document.getElementById("dynamic").append(p);
    }, 50)`);
    const diff = await client.next("observation.dom.diff", (p) => p.diff.changes.some((c) => c.op === "add" && c.node.name?.startsWith("Late notice") === true), 5_000, from);
    expect(diff.payload.diff.tabId).toBe(portalTabId);
    const firstAfter = client.received.slice(from).find((m) => m.message.type === "observation.dom.diff");
    expect((firstAfter?.message as { payload: { diff: { baseSnapshotId: string } } }).payload.diff.baseSnapshotId).toBe(base.snapshotId);
  });

  // ---- overlays ----------------------------------------------------------

  it("draws a teaching overlay over the anchored element without blocking clicks", async () => {
    await portal.evaluate("window.scrollTo(0, 0)");
    const snap = await snapshot(portalTabId);
    const target = byName(snap, "Full name *", "textbox");
    expect(target.rect.y + target.rect.h).toBeLessThan(snap.viewport.h);
    const items: OverlayItem[] = [
      { type: "highlight", anchor: { domRef: target.ref, tabId: portalTabId }, shape: "box", label: "Click here" },
      { type: "caption", text: "Step 1: type your name", position: "top" },
    ];
    client.send("overlay.show", { overlayId: "ov-1", items });
    let boxes: Awaited<ReturnType<typeof overlayBoxes>> = [];
    for (let i = 0; i < 30 && boxes.length < 3; i++) {
      await sleep(100);
      boxes = await overlayBoxes(portal);
    }
    const highlight = boxes.find((b) => b.className.includes("highlight"));
    const label = boxes.find((b) => b.className.includes("label"));
    const caption = boxes.find((b) => b.className.includes("caption"));
    expect(highlight, JSON.stringify(boxes)).toBeDefined();
    expect(label?.text).toBe("Click here");
    expect(caption?.text).toBe("Step 1: type your name");
    // The highlight surrounds the element (4 px padding).
    expect(Math.abs(highlight!.x - (target.rect.x - 4))).toBeLessThanOrEqual(1);
    expect(Math.abs(highlight!.y - (target.rect.y - 4))).toBeLessThanOrEqual(1);
    expect(Math.abs(highlight!.w - (target.rect.w + 8))).toBeLessThanOrEqual(1);
    // It is actually painted: the border is orange.
    const png = decodePng(await portal.screenshot({ clip: { x: highlight!.x, y: highlight!.y + highlight!.h / 2 - 2, width: 3, height: 4 } }));
    const [r, g, b] = png.pixel(1, 2);
    expect(r, `pixel ${r},${g},${b}`).toBeGreaterThan(200);
    expect(g).toBeGreaterThan(70);
    expect(g).toBeLessThan(160);
    expect(b).toBeLessThan(80);
    // The page cannot see into the overlay, and a real click passes through it.
    expect(await portal.evaluate(`document.querySelector("freefall-overlay").shadowRoot`)).toBeNull();
    const clicksBefore = (await pageLog(portal)).filter((e) => e.type === "click" && e.id === "fullname" && e.trusted).length;
    await portal.mouse.click(target.rect.x + target.rect.w / 2, target.rect.y + target.rect.h / 2);
    const clicksAfter = (await pageLog(portal)).filter((e) => e.type === "click" && e.id === "fullname" && e.trusted).length;
    expect(clicksAfter).toBe(clicksBefore + 1);

    // Positions follow scrolling.
    await portal.evaluate("window.scrollTo(0, 60)");
    let moved: typeof highlight;
    for (let i = 0; i < 20; i++) {
      await sleep(50);
      moved = (await overlayBoxes(portal)).find((b) => b.className.includes("highlight"));
      if (moved !== undefined && moved.y !== highlight!.y) break;
    }
    expect(Math.abs(moved!.y - (highlight!.y - 60))).toBeLessThanOrEqual(1);
    await portal.evaluate("window.scrollTo(0, 0)");

    client.send("overlay.clear", { overlayId: "ov-1" });
    for (let i = 0; i < 20; i++) {
      await sleep(100);
      if ((await portal.locator("freefall-overlay").count()) === 0) break;
    }
    expect(await portal.locator("freefall-overlay").count()).toBe(0);

    client.send("overlay.show", { overlayId: "ov-ttl", items: [{ type: "caption", text: "Short-lived", position: "bottom" }], ttlMs: 400 });
    await sleep(250);
    expect(await portal.locator("freefall-overlay").count()).toBe(1);
    await sleep(600);
    expect(await portal.locator("freefall-overlay").count()).toBe(0);
  });

  // ---- navigation, tabs and the blocklist --------------------------------

  it("navigates the tab, waits for load and reports the new document", async () => {
    const from = client.received.length;
    const result = await act({ type: "browser.navigate", url: site.url("portal.insurer.test", "/second.html"), tabId: portalTabId });
    expect(result.status).toBe("ok");
    expect(result.settledAt).toBeDefined();
    await client.next("bridge.tab", (p) => p.tabId === portalTabId && p.url.endsWith("/second.html") && p.status === "complete", 5_000, from);
    const snap = await snapshot(portalTabId);
    expect(snap.title).toBe("Acme Insurance — Claim status");
    byName(snap, "Claim status", "heading");
    expect(byName(snap, "Back to the claim form", "link").href).toBe(site.url("portal.insurer.test", "/portal.html"));
    const bad = await act({ type: "browser.navigate", url: "javascript:alert(1)", tabId: portalTabId });
    expect(bad.error?.code).toBe("invalid_action");
  });

  it("refuses blocklisted origins everywhere and leaks nothing from them", async () => {
    const nav = await act({ type: "browser.navigate", url: site.url("bank.test", "/"), tabId: portalTabId });
    expect(nav.status).toBe("blocked");
    expect(nav.error?.code).toBe("app_blocked");
    expect(portal.url()).toContain("/second.html");

    const bank = await browser.context.newPage();
    const from = client.received.length;
    await bank.goto(site.url("bank.test", "/accounts"), { waitUntil: "load" });
    await bank.bringToFront();
    const tab = await client.next("bridge.tab", (p) => p.url.startsWith("http://bank.test") && p.status === "complete", 10_000, from);
    expect(tab.payload.title).toBe("");
    expect(tab.payload.url).toBe(`http://bank.test:${site.port}`);
    const bankTabId = tab.payload.tabId;

    const snap = await snapshot(bankTabId);
    expect(snap.truncated).toBe(true);
    expect(snap.root.children).toEqual([]);
    expect(snap.url).toBe(`http://bank.test:${site.port}`);
    expect(snap.title).toBe("");
    const active = await snapshot();
    expect(active.tabId).toBe(bankTabId);
    expect(active.root.children).toEqual([]);

    // Even a ref that exists in the page is not actionable.
    const refInPage = await bank.evaluate(`document.querySelector("[data-freefall-ref]")?.getAttribute("data-freefall-ref") ?? "d1"`);
    const click = await act({ type: "browser.click", ref: refInPage as string, tabId: bankTabId });
    expect(click.status).toBe("blocked");
    expect(click.error?.code).toBe("app_blocked");
    expect(await bank.evaluate("document.querySelectorAll('[data-freefall-ref]').length")).toBe(0);

    client.send("overlay.show", { overlayId: "ov-bank", items: [{ type: "caption", text: "Should not show", position: "top" }] });
    await sleep(400);
    expect(await bank.locator("freefall-overlay").count()).toBe(0);

    await sleep(300);
    const wire = JSON.stringify(client.received);
    expect(wire).not.toContain(SECRETS.bankText);
    expect(wire).not.toContain("My Bank");
    expect(wire).not.toContain("/accounts");
    await bank.close();
  });

  it("cancels an in-flight action with exactly one result", async () => {
    await portal.goto(site.url("portal.insurer.test", "/portal.html"), { waitUntil: "load" });
    await portal.bringToFront();
    await sleep(300);
    const snap = await snapshot(portalTabId);
    // Keep the page busy so the settle wait is still running when the cancel arrives.
    await portal.evaluate(`window.__busy = setInterval(() => document.getElementById("dynamic").append(document.createElement("span")), 30)`);
    const { actionId, result } = sendAction({ type: "browser.click", ref: byName(snap, "Load quote", "button").ref }, { timeoutMs: 8_000 });
    await sleep(400);
    client.send("action.cancel", { actionId, reason: "barge_in" });
    const res = await result;
    expect(res.status).toBe("cancelled");
    await sleep(3_500);
    expect(client.all("action.result").filter((m) => m.payload.actionId === actionId)).toHaveLength(1);
    await portal.evaluate("clearInterval(window.__busy)");
  });

  // ---- service worker lifecycle --------------------------------------------

  it("recovers the bridge after Chrome terminates the service worker", async () => {
    // Playwright's DevTools attachment keeps the worker from idling out, so stop it explicitly.
    const cdp = await browser.context.browser()!.newBrowserCDPSession();
    const { targetInfos } = await cdp.send("Target.getTargets");
    const worker = (targetInfos as Array<{ targetId: string; type: string; url: string }>).find(
      (t) => t.type === "service_worker" && t.url.startsWith(`chrome-extension://${browser.extensionId}/`),
    );
    expect(worker).toBeDefined();
    const before = client.connectionId;
    const hellosBefore = client.hellos.length;
    await cdp.send("Target.closeTarget", { targetId: worker!.targetId });
    await cdp.detach();
    const lostBy = Date.now() + 5_000;
    while (client.paired && Date.now() < lostBy) await sleep(50);
    expect(client.paired).toBe(false);
    // The keep-alive alarm (30 s period) restarts the worker, which reconnects with a token proof.
    const deadline = Date.now() + 45_000;
    while ((!client.paired || client.connectionId === before) && Date.now() < deadline) await sleep(200);
    expect(client.paired).toBe(true);
    const hello = client.hellos.slice(hellosBefore).at(-1)!;
    expect(hello.tokenProof).toBeDefined();
    expect(hello.pairingCode).toBeUndefined();
    // Policy survived the restart (storage), and the existing content script still answers.
    const snap = await snapshot(portalTabId);
    expect(snap.root.children.length).toBeGreaterThan(0);
    const from = client.received.length;
    await portal.evaluate(`document.getElementById("dynamic").append(Object.assign(document.createElement("p"), { textContent: "After restart" }))`);
    await client.next("observation.dom.diff", (p) => p.diff.changes.some((c) => c.op === "add" && c.node.name === "After restart"), 5_000, from);
  }, 70_000);

  // ---- global invariants -------------------------------------------------

  it("sent only valid, correctly sequenced messages and exactly one result per action", () => {
    expect(client.violations).toEqual([]);
    const counts = new Map<string, number>();
    for (const m of client.all("action.result")) counts.set(m.payload.actionId, (counts.get(m.payload.actionId) ?? 0) + 1);
    expect([...counts.values()].every((n) => n === 1)).toBe(true);
    expect(client.refusedOrigins).toEqual([]);
  });

  it("logged no errors in the service worker or pages", () => {
    // The page under test logs nothing on its own; anything here comes from the extension.
    expect(browser.errors).toEqual([]);
  });
});
