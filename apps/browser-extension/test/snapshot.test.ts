// @vitest-environment jsdom
import { DomSnapshot } from "@freefall/protocol";
import { beforeEach, describe, expect, it } from "vitest";
import { REF_ATTRIBUTE, RefRegistry } from "../src/content/refs.ts";
import { byName, find, flatten, installLayout, setBody, snap } from "./helpers/dom.ts";

describe("buildDomSnapshot", () => {
  beforeEach(() => setBody(""));

  it("produces a schema-valid snapshot with viewport and metadata", () => {
    document.title = "Quote form";
    setBody(`<main><h1>New quote</h1><a href="/help">Help</a><button>Go</button></main>`);
    const { snapshot, nodeCount } = snap();
    expect(DomSnapshot.safeParse(snapshot).success).toBe(true);
    expect(snapshot.title).toBe("Quote form");
    expect(snapshot.tabId).toBe(7);
    expect(snapshot.browser).toBe("chrome");
    expect(snapshot.capturedAt).toBe(1_000);
    expect(snapshot.truncated).toBe(false);
    expect(snapshot.root.tag).toBe("body");
    expect(nodeCount).toBe(flatten(snapshot.root).length);
    const main = find(snapshot.root, (n) => n.role === "main");
    expect(main?.children.map((c) => c.role)).toEqual(["heading", "link", "button"]);
    expect(byName(snapshot.root, "Help")?.href).toMatch(/\/help$/);
  });

  it("computes accessible names from aria, labels, alt and content", () => {
    setBody(`
      <span id="lbl">Policy number</span>
      <input id="a" aria-labelledby="lbl">
      <label for="b">Email address</label><input id="b" type="email">
      <label>Surname <input id="c"></label>
      <input id="d" aria-label="Postcode">
      <input id="e" placeholder="Search docs" type="search">
      <img src="x.png" alt="Company logo">
      <button><img src="i.png" alt="Close"></button>
      <a href="/x"> Read <b>more</b> </a>
      <input type="submit">
      <label>Country <select id="f"><option>UK</option><option selected>Turkey</option></select></label>
    `);
    const { snapshot } = snap();
    const names = flatten(snapshot.root).map((n) => n.name);
    expect(names).toEqual(
      expect.arrayContaining(["Policy number", "Email address", "Surname", "Postcode", "Search docs", "Company logo", "Close", "Read more", "Submit", "Country"]),
    );
    expect(byName(snapshot.root, "Country")?.value).toBe("Turkey");
    expect(byName(snapshot.root, "Search docs")?.role).toBe("searchbox");
    expect(byName(snapshot.root, "Company logo")?.role).toBe("img");
  });

  it("skips hidden content and zero-size boxes but keeps visible children", () => {
    setBody(`
      <div style="display:none"><button>Hidden 1</button></div>
      <div hidden><button>Hidden 2</button></div>
      <div aria-hidden="true"><button>Hidden 3</button></div>
      <button style="visibility:hidden">Hidden 4</button>
      <div data-rect="0,0,0,0" tabindex="0">Zero size</div>
      <div data-rect="0,0,0,0"><button>Visible child</button></div>
      <input type="hidden" name="csrf" value="tok">
      <script>var secret = 1;</script>
    `);
    const { snapshot } = snap();
    const names = flatten(snapshot.root).map((n) => n.name);
    expect(names).not.toContain("Hidden 1");
    expect(names).not.toContain("Hidden 2");
    expect(names).not.toContain("Hidden 3");
    expect(names).not.toContain("Hidden 4");
    expect(names).not.toContain("Zero size");
    expect(names).toContain("Visible child");
    expect(JSON.stringify(snapshot)).not.toContain("tok");
    expect(JSON.stringify(snapshot)).not.toContain("secret");
  });

  it("always redacts passwords, payment cards, one-time codes and marked regions", () => {
    setBody(`
      <input type="password" aria-label="Password" value="hunter2">
      <input autocomplete="cc-number" aria-label="Card" value="4111111111111111">
      <input autocomplete="billing cc-csc" aria-label="CVC" value="123">
      <input name="cardnumber" aria-label="Number on card" value="5555444433331111">
      <label>Kart numarası <input value="4000123412341234"></label>
      <input autocomplete="one-time-code" aria-label="Code" value="998877">
      <div data-freefall-redact><input aria-label="Balance" value="£12,345"><p>Account 12345678</p></div>
      <input aria-label="City" value="London">
    `);
    const { snapshot } = snap();
    const json = JSON.stringify(snapshot);
    for (const secret of ["hunter2", "4111111111111111", "123\"", "5555444433331111", "4000123412341234", "998877", "12,345", "12345678"]) {
      expect(json).not.toContain(secret);
    }
    expect(byName(snapshot.root, "Password")).toMatchObject({ inputType: "password", redacted: true });
    expect(byName(snapshot.root, "Password")?.value).toBeUndefined();
    expect(byName(snapshot.root, "Card")?.redacted).toBe(true);
    expect(byName(snapshot.root, "Balance")?.redacted).toBe(true);
    expect(byName(snapshot.root, "City")?.value).toBe("London");
    expect(DomSnapshot.safeParse(snapshot).success).toBe(true);
  });

  it("keeps refs stable across snapshots and DOM changes", () => {
    setBody(`<button id="one">One</button><button id="two">Two</button>`);
    const registry = new RefRegistry();
    const first = snap(registry).snapshot;
    const one = byName(first.root, "One")?.ref;
    const two = byName(first.root, "Two")?.ref;
    expect(document.getElementById("one")?.getAttribute(REF_ATTRIBUTE)).toBe(one);

    const inserted = document.createElement("button");
    inserted.textContent = "Zero";
    document.body.prepend(inserted);
    document.getElementById("two")?.remove();
    const second = snap(registry).snapshot;
    expect(byName(second.root, "One")?.ref).toBe(one);
    const zero = byName(second.root, "Zero")?.ref;
    expect(zero).not.toBe(one);
    expect(zero).not.toBe(two);
    expect(registry.resolve(one as string)).toBe(document.getElementById("one"));
    expect(registry.resolve(two as string)).toBeUndefined();
  });

  it("adopts refs left by a previous content-script instance and rejects cloned duplicates", () => {
    setBody(`<button id="a">A</button>`);
    const firstRef = byName(snap(new RefRegistry()).snapshot.root, "A")?.ref;
    const clone = document.getElementById("a")?.cloneNode(true) as HTMLElement;
    clone.id = "b";
    clone.textContent = "B";
    document.body.append(clone);
    const registry = new RefRegistry();
    registry.reserveExisting(document);
    const snapshot = snap(registry).snapshot;
    expect(byName(snapshot.root, "A")?.ref).toBe(firstRef);
    expect(byName(snapshot.root, "B")?.ref).not.toBe(firstRef);
  });

  it("walks open shadow roots (with slots) and closed ones via the accessor", () => {
    setBody(`<x-card id="host"><span slot="title">Slotted title</span></x-card><x-closed id="closed"></x-closed>`);
    const host = document.getElementById("host") as HTMLElement;
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `<h2><slot name="title"></slot></h2><button>Shadow action</button>`;
    const closedHost = document.getElementById("closed") as HTMLElement;
    const closed = closedHost.attachShadow({ mode: "closed" });
    closed.innerHTML = `<button>Closed action</button>`;

    const withoutAccessor = flatten(snap().snapshot.root).map((n) => n.name);
    expect(withoutAccessor).toContain("Shadow action");
    expect(withoutAccessor).toContain("Slotted title");
    expect(withoutAccessor).not.toContain("Closed action");

    const accessor = (el: Element): ShadowRoot | null => (el === closedHost ? closed : el.shadowRoot);
    const withAccessor = flatten(snap(new RefRegistry(), { shadowRootOf: accessor }).snapshot.root).map((n) => n.name);
    expect(withAccessor).toContain("Closed action");
  });

  it("walks same-origin iframes and offsets their rects", () => {
    setBody(`<iframe title="Embedded form" data-rect="100,200,400,300"></iframe>`);
    const frame = document.querySelector("iframe") as HTMLIFrameElement;
    const inner = frame.contentDocument as Document;
    installLayout(frame.contentWindow as Window & typeof globalThis);
    inner.body.innerHTML = `<button data-rect="5,6,50,20">Inner button</button>`;
    const { snapshot } = snap();
    const iframeNode = find(snapshot.root, (n) => n.tag === "iframe");
    expect(iframeNode?.name).toBe("Embedded form");
    const button = byName(snapshot.root, "Inner button");
    expect(button?.rect).toEqual({ x: 105, y: 206, w: 50, h: 20 });
    expect(iframeNode?.children).toContainEqual(button);
  });

  it("marks submit controls, states, focus and editability", () => {
    setBody(`
      <form><input aria-label="Name"><button>Save</button><button type="button">Preview</button><input type="submit" value="Send"></form>
      <button>Outside form</button>
      <input type="checkbox" aria-label="Agree" checked>
      <div role="switch" aria-checked="false" aria-label="Wifi" tabindex="0"></div>
      <button disabled>Disabled</button>
      <div contenteditable="true" aria-label="Notes">Hello <b>there</b></div>
      <input aria-label="Read only" readonly value="x">
    `);
    (document.querySelector('input[aria-label="Name"]') as HTMLInputElement).focus();
    const { snapshot } = snap();
    expect(byName(snapshot.root, "Save")?.inputType).toBe("submit");
    expect(byName(snapshot.root, "Send")?.inputType).toBe("submit");
    expect(byName(snapshot.root, "Preview")?.inputType).toBe("button");
    expect(byName(snapshot.root, "Outside form")?.inputType).toBe("button");
    expect(byName(snapshot.root, "Agree")?.checked).toBe(true);
    expect(byName(snapshot.root, "Wifi")).toMatchObject({ role: "switch", checked: false });
    expect(byName(snapshot.root, "Disabled")?.disabled).toBe(true);
    expect(byName(snapshot.root, "Notes")).toMatchObject({ editable: true, value: "Hello there" });
    expect(byName(snapshot.root, "Name")).toMatchObject({ focused: true, editable: true, value: "" });
    expect(byName(snapshot.root, "Read only")?.editable).toBeUndefined();
  });

  it("keeps text-bearing elements once, without duplicating nested text", () => {
    setBody(`<article><p>Hello <b>bold</b> world</p><ul><li>First</li><li>Second <a href="#">link</a></li></ul></article>`);
    const { snapshot } = snap();
    const texts = flatten(snapshot.root).filter((n) => n.name !== undefined).map((n) => n.name);
    expect(texts).toEqual(["Hello bold world", "First", "Second link", "link"]);
  });

  it("truncates at the node budget", () => {
    setBody(Array.from({ length: 50 }, (_, i) => `<button>B${i}</button>`).join(""));
    const { snapshot, nodeCount } = snap(new RefRegistry(), { maxNodes: 10 });
    expect(snapshot.truncated).toBe(true);
    expect(nodeCount).toBe(10);
    expect(snapshot.root.children).toHaveLength(9);
  });

  it("drops script URLs from links", () => {
    setBody(`<a href="javascript:alert(1)">Bad</a><a href="https://example.com/a">Good</a>`);
    const { snapshot } = snap();
    expect(byName(snapshot.root, "Bad")?.href).toBeUndefined();
    expect(byName(snapshot.root, "Good")?.href).toBe("https://example.com/a");
  });
});
