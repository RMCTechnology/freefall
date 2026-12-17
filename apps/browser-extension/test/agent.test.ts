// @vitest-environment jsdom
import { DomDiff, DomSnapshot } from "@freefall/protocol";
import type { DomRef } from "@freefall/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ContentAgent } from "../src/content/agent.ts";
import { applyDomChanges } from "../src/content/diff.ts";
import { OVERLAY_HOST_TAG } from "../src/content/overlay.ts";
import type { ContentEvent, ContentRequest, ContentResponse } from "../src/shared/internal.ts";
import { FakeClock } from "./helpers/clock.ts";
import { byName, setBody } from "./helpers/dom.ts";

let agent: ContentAgent;
let events: ContentEvent[];
let clock: FakeClock;
let ids = 0;

function makeAgent(): ContentAgent {
  return new ContentAgent({ document, emit: (e) => events.push(e), clock, newId: () => `snap-${++ids}` });
}

async function snapshot(): Promise<DomSnapshot> {
  const response = await agent.handle({ kind: "snapshot", snapshotId: `snap-${++ids}`, tabId: 4, browser: "chrome" });
  expect(response.ok).toBe(true);
  return (response as Extract<ContentResponse, { ok: true }>).snapshot as DomSnapshot;
}

function actionRequest(action: Extract<ContentRequest, { kind: "action" }>["action"], extra: Partial<Extract<ContentRequest, { kind: "action" }>> = {}): ContentRequest {
  return { kind: "action", actionId: "a1", action, actionClass: "reversible", riskCategory: "none", expectSettle: false, timeoutMs: 10_000, receivedAt: clock.now(), ...extra };
}

async function result(request: ContentRequest) {
  const response = await agent.handle(request);
  expect(response.ok).toBe(true);
  return (response as Extract<ContentResponse, { ok: true }>).result;
}

beforeEach(() => {
  events = [];
  clock = new FakeClock(Date.now());
  setBody("");
  agent = makeAgent();
});

afterEach(() => agent.destroy());

describe("ContentAgent", () => {
  it("snapshots the page with stable refs and acts on them", async () => {
    setBody(`<form><label>Name <input id="n"></label><button type="button" id="b">Check</button></form>`);
    const snap = await snapshot();
    expect(DomSnapshot.safeParse(snap).success).toBe(true);
    const name = byName(snap.root, "Name");
    const check = byName(snap.root, "Check");
    let clicked = false;
    document.getElementById("b")?.addEventListener("click", () => (clicked = true));

    const fill = await result(actionRequest({ type: "browser.fill", ref: name?.ref as DomRef, value: "Ada" }));
    expect(fill).toMatchObject({ actionId: "a1", status: "ok", resolvedBy: "dom" });
    expect((document.getElementById("n") as HTMLInputElement).value).toBe("Ada");

    const click = await result(actionRequest({ type: "browser.click", ref: check?.ref as DomRef }));
    expect(click?.status).toBe("ok");
    expect(clicked).toBe(true);

    const again = await snapshot();
    expect(byName(again.root, "Name")?.ref).toBe(name?.ref);
    expect(byName(again.root, "Name")?.value).toBe("Ada");
  });

  it("reports unknown refs as target_not_found", async () => {
    const r = await result(actionRequest({ type: "browser.click", ref: "d999" }));
    expect(r).toMatchObject({ status: "failed", error: { code: "target_not_found" }, resolvedBy: "none" });
  });

  it("never types into sensitive fields", async () => {
    setBody(`<input type="password" aria-label="Password"><input autocomplete="cc-number" aria-label="Card">`);
    const snap = await snapshot();
    for (const label of ["Password", "Card"]) {
      const r = await result(actionRequest({ type: "browser.fill", ref: byName(snap.root, label)?.ref as DomRef, value: "secret" }));
      expect(r).toMatchObject({ status: "blocked", error: { code: "secure_field" } });
    }
    expect((document.querySelector("input") as HTMLInputElement).value).toBe("");
  });

  it("refuses submit-like actions that were not classified irreversible, but allows search", async () => {
    setBody(`
      <form id="f"><input aria-label="Message"><button>Send</button></form>
      <form role="search"><input aria-label="Query"><button>Search</button></form>`);
    const submitted: string[] = [];
    document.querySelectorAll("form").forEach((form) =>
      form.addEventListener("submit", (e) => {
        e.preventDefault();
        submitted.push(form.id || "search");
      }),
    );
    const snap = await snapshot();
    const send = byName(snap.root, "Send")?.ref as DomRef;
    const message = byName(snap.root, "Message")?.ref as DomRef;

    expect(await result(actionRequest({ type: "browser.click", ref: send }))).toMatchObject({ status: "blocked", error: { code: "policy_denied" } });
    expect(await result(actionRequest({ type: "browser.fill", ref: message, value: "hi", submit: true }))).toMatchObject({ status: "blocked" });
    expect(submitted).toEqual([]);

    expect(await result(actionRequest({ type: "browser.click", ref: send }, { actionClass: "irreversible", riskCategory: "send" }))).toMatchObject({ status: "ok" });
    expect(await result(actionRequest({ type: "browser.fill", ref: byName(snap.root, "Query")?.ref as DomRef, value: "x", submit: true }))).toMatchObject({ status: "ok" });
    expect(submitted).toEqual(["f", "search"]);
  });

  it("refuses to snapshot, act or draw on blocklisted origins", async () => {
    setBody(`<button>Pay</button>`);
    const snap = await snapshot();
    await agent.handle({ kind: "config", originBlocklist: [new URL(document.URL).hostname], streamDiffs: false });
    expect(agent.blocked).toBe(true);
    expect(await agent.handle({ kind: "snapshot", snapshotId: "x", tabId: 4, browser: "chrome" })).toMatchObject({ ok: false, code: "app_blocked" });
    expect(await result(actionRequest({ type: "browser.click", ref: byName(snap.root, "Pay")?.ref as DomRef }))).toMatchObject({
      status: "blocked",
      error: { code: "app_blocked" },
    });
    expect(await agent.handle({ kind: "overlay.show", overlayId: "o", items: [{ type: "caption", text: "Hi", position: "top" }] })).toMatchObject({ ok: false });
  });

  it("waits for the page to settle after an action", async () => {
    setBody(`<button type="button" id="b">Load</button>`);
    const snap = await snapshot();
    const pending = agent.handle(actionRequest({ type: "browser.click", ref: byName(snap.root, "Load")?.ref as DomRef }, { expectSettle: true }));
    await Promise.resolve();
    agent.settle.noteNetwork(1);
    clock.advance(500);
    agent.settle.noteNetwork(0);
    clock.advance(200);
    const response = (await pending) as Extract<ContentResponse, { ok: true }>;
    expect(response.result?.status).toBe("ok");
    expect(response.result?.settledAt).toBeGreaterThan(response.result?.latencyMs ?? 0);
    expect(events).toContainEqual(expect.objectContaining({ kind: "settled", signal: "dom", actionId: "a1" }));
  });

  it("cancels an in-flight settle wait", async () => {
    setBody(`<button type="button">Go</button>`);
    const snap = await snapshot();
    agent.settle.noteNetwork(1);
    const pending = agent.handle(actionRequest({ type: "browser.click", ref: byName(snap.root, "Go")?.ref as DomRef }, { expectSettle: true }));
    await Promise.resolve();
    await agent.handle({ kind: "cancel", actionId: "a1" });
    const response = (await pending) as Extract<ContentResponse, { ok: true }>;
    expect(response.result).toMatchObject({ status: "cancelled", error: { code: "user_denied" } });
  });

  it("streams incremental diffs after mutations settle", async () => {
    setBody(`<ul><li>One</li></ul><button>Keep</button>`);
    await agent.handle({ kind: "config", originBlocklist: [], streamDiffs: true });
    const base = await snapshot();
    const li = document.createElement("li");
    li.textContent = "Two";
    document.querySelector("ul")?.append(li);
    document.querySelector("button")?.setAttribute("aria-label", "Keep it");
    await new Promise((resolve) => setTimeout(resolve, 0)); // MutationObserver delivery
    clock.advance(200);
    await Promise.resolve();
    await Promise.resolve();
    const diffEvent = events.find((e) => e.kind === "dom.diff") as Extract<ContentEvent, { kind: "dom.diff" }> | undefined;
    expect(diffEvent).toBeDefined();
    const diff = diffEvent?.diff as DomDiff;
    expect(DomDiff.safeParse(diff).success).toBe(true);
    expect(diff.baseSnapshotId).toBe(base.snapshotId);
    const applied = applyDomChanges(base.root, diff.changes);
    expect(byName(applied, "Two")).toBeDefined();
    expect(byName(applied, "Keep it")?.ref).toBe(byName(base.root, "Keep")?.ref);
  });

  it("streams diffs and reports settled actions on http:// pages, where crypto.randomUUID does not exist", async () => {
    // Found in real Chromium: content scripts on insecure origins have no crypto.randomUUID, which made every
    // settled action with streamDiffs report failed/internal although the click had happened.
    Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true, writable: true });
    try {
      agent.destroy();
      agent = new ContentAgent({ document, emit: (e) => events.push(e), clock }); // default snapshot ids
      setBody(`<button type="button" id="b">Load</button><ul></ul>`);
      await agent.handle({ kind: "config", originBlocklist: [], streamDiffs: true });
      const snap = await snapshot();
      document.getElementById("b")?.addEventListener("click", () => {
        const li = document.createElement("li");
        li.textContent = "Loaded";
        document.querySelector("ul")?.append(li);
      });
      const pending = agent.handle(actionRequest({ type: "browser.click", ref: byName(snap.root, "Load")?.ref as DomRef }, { expectSettle: true }));
      await new Promise((resolve) => setTimeout(resolve, 0)); // MutationObserver delivery
      clock.advance(500);
      const response = (await pending) as Extract<ContentResponse, { ok: true }>;
      expect(response.result).toMatchObject({ status: "ok" });
      const diff = events.find((e) => e.kind === "dom.diff") as Extract<ContentEvent, { kind: "dom.diff" }> | undefined;
      expect(diff?.diff.snapshotId).toMatch(/^dom-[0-9a-f]{32}$/);
      expect(byName(applyDomChanges(snap.root, diff?.diff.changes ?? []), "Loaded")).toBeDefined();
      expect(events).toContainEqual(expect.objectContaining({ kind: "settled", actionId: "a1", snapshotId: diff?.diff.snapshotId }));
    } finally {
      delete (crypto as { randomUUID?: unknown }).randomUUID;
    }
    expect(typeof crypto.randomUUID).toBe("function");
  });

  it("renders teaching overlays in a closed shadow root without triggering activity", async () => {
    setBody(`<button id="b" data-rect="50,60,80,30">Settings</button>`);
    const snap = await snapshot();
    const ref = byName(snap.root, "Settings")?.ref as DomRef;
    const before = agent.tracker.lastActivityAt;
    agent.tracker.markClean();
    const response = await agent.handle({
      kind: "overlay.show",
      overlayId: "o1",
      items: [
        { type: "highlight", anchor: { domRef: ref }, shape: "box", label: "Click here" },
        { type: "pointer", anchor: { domRef: ref } },
        { type: "caption", text: "Open settings", position: "near", anchor: { domRef: ref } },
        { type: "highlight", anchor: { ref: "e1" }, shape: "box" },
      ],
    });
    expect(response).toEqual({ ok: true, rendered: 3 });
    const host = document.querySelector(OVERLAY_HOST_TAG) as HTMLElement;
    expect(host).not.toBeNull();
    expect(host.shadowRoot).toBeNull(); // closed
    expect(agent.overlay.isOverlayNode(host)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(agent.tracker.dirty).toBe(false);
    expect(agent.tracker.lastActivityAt).toBe(before);

    const snapWithOverlay = await snapshot();
    expect(JSON.stringify(snapWithOverlay)).not.toContain("Click here");

    await agent.handle({ kind: "overlay.clear" });
    expect(document.querySelector(OVERLAY_HOST_TAG)).toBeNull();
  });

  it("answers pings and network updates", async () => {
    expect(await agent.handle({ kind: "ping" })).toEqual({ ok: true });
    expect(await agent.handle({ kind: "network", inflight: 3 })).toEqual({ ok: true });
    expect(agent.settle.inflight).toBe(3);
  });
});
