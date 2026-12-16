// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DomActionError,
  clickElement,
  fillElement,
  findOption,
  parseCheckedValue,
  pressEnter,
} from "../src/content/actions.ts";
import { isSearchForm, isSubmitControl, submitEffect } from "../src/content/submit.ts";
import { setBody } from "./helpers/dom.ts";

function record(el: Element, types: string[]): string[] {
  const seen: string[] = [];
  for (const type of types) el.addEventListener(type, (e) => seen.push(`${e.type}${(e as InputEvent).inputType ? `:${(e as InputEvent).inputType}` : ""}`));
  return seen;
}

/** Simulates React's value tracker: an instance-level `value` property that remembers the last value React saw. */
function installReactTracker(input: HTMLInputElement): { tracked: () => string } {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value") as PropertyDescriptor;
  let tracked = input.value;
  Object.defineProperty(input, "value", {
    configurable: true,
    get() {
      return descriptor.get?.call(this);
    },
    set(v: string) {
      tracked = String(v);
      descriptor.set?.call(this, v);
    },
  });
  return { tracked: () => tracked };
}

describe("fillElement", () => {
  beforeEach(() => setBody(""));

  it("fills text inputs with focus, input and change events", () => {
    setBody(`<input id="t" value="old">`);
    const input = document.getElementById("t") as HTMLInputElement;
    const seen = record(input, ["focus", "input", "change"]);
    expect(fillElement(input, "new value")).toBe("text");
    expect(input.value).toBe("new value");
    expect(seen).toEqual(["focus", "input:insertReplacementText", "change"]);
    expect(document.activeElement).toBe(input);
  });

  it("uses the native setter so React-controlled inputs see a change", () => {
    setBody(`<input id="t" value="a">`);
    const input = document.getElementById("t") as HTMLInputElement;
    const tracker = installReactTracker(input);
    let valueAtInput = "";
    let trackedAtInput = "";
    input.addEventListener("input", () => {
      valueAtInput = input.value;
      trackedAtInput = tracker.tracked();
    });
    fillElement(input, "b");
    // React compares the DOM value with its tracker; they must differ for onChange to fire.
    expect(valueAtInput).toBe("b");
    expect(trackedAtInput).toBe("a");
  });

  it("fills textareas and selects by value or label", () => {
    setBody(`<textarea id="ta"></textarea><select id="s"><option value="uk">United Kingdom</option><option value="tr">Türkiye</option></select>`);
    const ta = document.getElementById("ta") as HTMLTextAreaElement;
    fillElement(ta, "line 1\nline 2");
    expect(ta.value).toBe("line 1\nline 2");
    const select = document.getElementById("s") as HTMLSelectElement;
    const seen = record(select, ["input", "change"]);
    expect(fillElement(select, "türkiye")).toBe("select");
    expect(select.value).toBe("tr");
    fillElement(select, "uk");
    expect(select.value).toBe("uk");
    expect(seen).toEqual(["input", "change", "input", "change"]);
    expect(() => fillElement(select, "France")).toThrow(DomActionError);
    expect(findOption(select, "Unit")?.value).toBe("uk");
  });

  it("checks and unchecks checkboxes by clicking only when needed", () => {
    setBody(`<input type="checkbox" id="c"><input type="radio" name="r" id="r1" checked>`);
    const box = document.getElementById("c") as HTMLInputElement;
    const seen = record(box, ["click", "change"]);
    fillElement(box, "true");
    expect(box.checked).toBe(true);
    fillElement(box, "yes");
    expect(seen).toEqual(["click", "change"]);
    fillElement(box, "off");
    expect(box.checked).toBe(false);
    expect(() => fillElement(document.getElementById("r1") as Element, "false")).toThrow(/radio/);
    expect(() => parseCheckedValue("maybe")).toThrow(DomActionError);
  });

  it("fills contenteditable regions", () => {
    setBody(`<div id="e" contenteditable="true">old</div>`);
    const editor = document.getElementById("e") as HTMLElement;
    const seen = record(editor, ["input"]);
    expect(fillElement(editor, "Hello")).toBe("contenteditable");
    expect(editor.textContent).toBe("Hello");
    expect(seen.length).toBeGreaterThan(0);
  });

  it("refuses disabled, read-only and unsupported targets", () => {
    setBody(`<input id="d" disabled><input id="ro" readonly><input id="f" type="file"><fieldset disabled><input id="fs"></fieldset>`);
    const code = (id: string): string | undefined => {
      try {
        fillElement(document.getElementById(id) as Element, "x");
      } catch (error) {
        return (error as DomActionError).code;
      }
      return undefined;
    };
    expect(code("d")).toBe("target_disabled");
    expect(code("ro")).toBe("target_disabled");
    expect(code("f")).toBe("unsupported");
    expect(code("fs")).toBe("target_disabled");
  });
});

describe("clickElement", () => {
  it("dispatches a realistic pointer/mouse sequence and activates the element", () => {
    setBody(`<button id="b" data-rect="20,30,100,40">Go</button>`);
    const button = document.getElementById("b") as HTMLButtonElement;
    const seen = record(button, ["pointerdown", "mousedown", "focus", "pointerup", "mouseup", "click"]);
    let clientX = 0;
    button.addEventListener("mousedown", (e) => {
      clientX = e.clientX;
    });
    clickElement(button);
    expect(seen).toEqual(["pointerdown", "mousedown", "focus", "pointerup", "mouseup", "click"]);
    expect(clientX).toBe(70);
  });

  it("does not move focus when mousedown is cancelled", () => {
    setBody(`<button id="b">Go</button>`);
    const button = document.getElementById("b") as HTMLButtonElement;
    button.addEventListener("mousedown", (e) => e.preventDefault());
    clickElement(button);
    expect(document.activeElement).not.toBe(button);
  });

  it("scrolls offscreen targets into view first", () => {
    setBody(`<button id="b" data-rect="10,5000,100,20">Far</button>`);
    const button = document.getElementById("b") as HTMLButtonElement;
    const scroll = vi.fn();
    button.scrollIntoView = scroll;
    clickElement(button);
    expect(scroll).toHaveBeenCalledWith({ block: "center", inline: "center", behavior: "instant" });
  });

  it("fails on disabled or detached elements", () => {
    setBody(`<button id="b" disabled>Go</button>`);
    expect(() => clickElement(document.getElementById("b") as Element)).toThrow(/disabled/);
    const detached = document.createElement("button");
    expect(() => clickElement(detached)).toThrow(DomActionError);
  });
});

describe("submit detection", () => {
  it("classifies submit controls, search forms and Enter presses", () => {
    setBody(`
      <form id="f"><input id="name"><button id="save">Save</button><button id="prev" type="button">Preview</button></form>
      <form id="s" role="search"><input id="q"><button id="go">Go</button></form>
      <form id="s2"><input id="q2" type="search"><input type="submit" id="go2"></form>
      <input id="loose"><button id="free">Free</button>
    `);
    const el = (id: string): Element => document.getElementById(id) as Element;
    expect(isSubmitControl(el("save"))).toBe(true);
    expect(isSubmitControl(el("prev"))).toBe(false);
    expect(isSubmitControl(el("free"))).toBe(false);
    expect(isSearchForm(el("s"))).toBe(true);
    expect(isSearchForm(el("s2"))).toBe(true);
    expect(isSearchForm(el("f"))).toBe(false);
    expect(submitEffect(el("save"))).toBe("submit");
    expect(submitEffect(el("go"))).toBe("search");
    expect(submitEffect(el("go2"))).toBe("search");
    expect(submitEffect(el("name"))).toBe("none");
    expect(submitEffect(el("name"), true)).toBe("submit");
    expect(submitEffect(el("q"), true)).toBe("search");
    expect(submitEffect(el("loose"), true)).toBe("submit");
    expect(submitEffect(el("prev"))).toBe("none");
  });

  it("pressEnter submits the owning form via requestSubmit unless keydown is cancelled", () => {
    setBody(`<form id="f"><input id="q"></form><form id="g"><input id="r"></form>`);
    const submitted: string[] = [];
    for (const id of ["f", "g"]) {
      document.getElementById(id)?.addEventListener("submit", (e) => {
        e.preventDefault();
        submitted.push(id);
      });
    }
    expect(pressEnter(document.getElementById("q") as Element)).toBe(true);
    const r = document.getElementById("r") as HTMLInputElement;
    r.addEventListener("keydown", (e) => e.preventDefault());
    expect(pressEnter(r)).toBe(false);
    expect(submitted).toEqual(["f"]);
  });
});
