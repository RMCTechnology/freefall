/**
 * DOM action primitives: click, fill (text, select, checkbox/radio,
 * contenteditable) and scroll-into-view, dispatching the same event sequence
 * a user would produce so framework-controlled inputs (React, Vue, Angular)
 * pick up the change.
 *
 * These functions assume the caller already checked policy (blocklist,
 * sensitive fields, submit classification). They throw {@link DomActionError}
 * with a protocol `ActionErrorCode` on failure.
 */
import type { ActionErrorCode } from "@freefall/protocol";
import {
  TEXT_INPUT_TYPES,
  inputTypeOf,
  isContentEditableHost,
  isDisabled,
  isInput,
  isSelect,
  isTextArea,
  normalizeText,
  tagOf,
  windowOf,
} from "./dom-utils.ts";
import { formOwner } from "./submit.ts";

/** An action failure with a protocol error code. Messages never include page content. */
export class DomActionError extends Error {
  override readonly name = "DomActionError";
  constructor(
    readonly code: ActionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

type DomWindow = Window & typeof globalThis;

function requireWindow(element: Element): DomWindow {
  const win = windowOf(element);
  if (win === null) throw new DomActionError("target_not_found", "element is not attached to a window");
  return win;
}

/** Throws unless `element` can be operated (connected and enabled). */
export function assertActionable(element: Element): void {
  if (!element.isConnected) throw new DomActionError("target_not_found", "element is no longer in the page");
  if (isDisabled(element)) throw new DomActionError("target_disabled", "element is disabled");
}

/** Scrolls the element into the middle of the viewport if any part of it is outside. */
export function scrollIntoViewIfNeeded(element: Element): void {
  const win = windowOf(element);
  if (win === null) return;
  const rect = element.getBoundingClientRect();
  const outside = rect.top < 0 || rect.left < 0 || rect.bottom > win.innerHeight || rect.right > win.innerWidth;
  if (outside && typeof element.scrollIntoView === "function") {
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  }
}

function centerOf(element: Element): { clientX: number; clientY: number } {
  const rect = element.getBoundingClientRect();
  return { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
}

function dispatchPointer(win: DomWindow, element: Element, type: string, init: MouseEventInit): boolean {
  const Ctor = (win.PointerEvent ?? win.MouseEvent) as typeof MouseEvent;
  return element.dispatchEvent(new Ctor(type, { ...init, ...({ pointerId: 1, pointerType: "mouse", isPrimary: true } as object) }));
}

function dispatchMouse(win: DomWindow, element: Element, type: string, init: MouseEventInit): boolean {
  return element.dispatchEvent(new win.MouseEvent(type, init));
}

/**
 * Clicks `element` with a full pointer/mouse sequence at its centre, then
 * triggers activation (`HTMLElement.click()`), which follows links, toggles
 * checkboxes and submits forms exactly like a real click.
 */
export function clickElement(element: Element): void {
  assertActionable(element);
  scrollIntoViewIfNeeded(element);
  const win = requireWindow(element);
  const point = centerOf(element);
  const base: MouseEventInit = { bubbles: true, cancelable: true, composed: true, button: 0, ...point };

  dispatchPointer(win, element, "pointerover", base);
  dispatchMouse(win, element, "mouseover", base);
  dispatchPointer(win, element, "pointermove", base);
  dispatchMouse(win, element, "mousemove", base);
  dispatchPointer(win, element, "pointerdown", { ...base, buttons: 1 });
  const mouseDownAllowed = dispatchMouse(win, element, "mousedown", { ...base, buttons: 1 });
  if (mouseDownAllowed && typeof (element as HTMLElement).focus === "function") {
    (element as HTMLElement).focus({ preventScroll: true });
  }
  dispatchPointer(win, element, "pointerup", base);
  dispatchMouse(win, element, "mouseup", base);
  if (typeof (element as HTMLElement).click === "function") {
    (element as HTMLElement).click();
  } else {
    dispatchMouse(win, element, "click", { ...base, detail: 1 });
  }
}

/**
 * Sets `value` through the prototype's native setter, bypassing instance-level
 * overrides (React's value tracker), so the framework sees the change on the
 * following `input` event.
 */
export function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  let proto: object | null = Object.getPrototypeOf(element);
  while (proto !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    if (descriptor?.set) {
      descriptor.set.call(element, value);
      return;
    }
    proto = Object.getPrototypeOf(proto);
  }
  element.value = value;
}

function fireInput(win: DomWindow, element: Element, data: string | null, inputType = "insertReplacementText"): void {
  const Ctor = win.InputEvent ?? win.Event;
  element.dispatchEvent(new Ctor("input", { bubbles: true, composed: true, cancelable: false, inputType, data } as InputEventInit));
}

function fireChange(win: DomWindow, element: Element): void {
  element.dispatchEvent(new win.Event("change", { bubbles: true }));
}

const TRUE_WORDS = new Set(["true", "on", "yes", "checked", "check", "1", "x", "evet", "açık", "acik", "seçili"]);
const FALSE_WORDS = new Set(["false", "off", "no", "unchecked", "uncheck", "0", "", "hayır", "hayir", "kapalı", "kapali"]);

/** Parses a fill value for a checkbox/radio/switch. */
export function parseCheckedValue(value: string): boolean {
  const v = value.trim().toLowerCase();
  if (TRUE_WORDS.has(v)) return true;
  if (FALSE_WORDS.has(v)) return false;
  throw new DomActionError("invalid_action", "checkbox values must be true/false");
}

/** Finds the `<option>` of a select matching `value` by value, then label, then label prefix. */
export function findOption(select: HTMLSelectElement, value: string): HTMLOptionElement | undefined {
  const options = Array.from(select.options);
  const wanted = normalizeText(value).toLowerCase();
  return (
    options.find((o) => o.value === value) ??
    options.find((o) => normalizeText(o.label || o.text).toLowerCase() === wanted) ??
    options.find((o) => o.value.toLowerCase() === wanted) ??
    (wanted === "" ? undefined : options.find((o) => normalizeText(o.label || o.text).toLowerCase().startsWith(wanted)))
  );
}

/** What kind of control a fill targets. */
export type FillKind = "text" | "select" | "toggle" | "contenteditable";

/** Classifies the fill target, or throws `unsupported` for controls that cannot be filled. */
export function fillKindOf(element: Element): FillKind {
  if (isSelect(element)) return "select";
  if (isTextArea(element)) return "text";
  if (isInput(element)) {
    const type = inputTypeOf(element);
    if (type === "checkbox" || type === "radio") return "toggle";
    if (TEXT_INPUT_TYPES.has(type) || type === "range" || type === "color") return "text";
    throw new DomActionError("unsupported", `cannot fill an input of type ${type}`);
  }
  if (isContentEditableHost(element)) return "contenteditable";
  const role = element.getAttribute("role");
  if (role === "checkbox" || role === "switch" || role === "radio" || role === "menuitemcheckbox") return "toggle";
  throw new DomActionError("unsupported", `cannot fill a ${tagOf(element)} element`);
}

/**
 * Fills `element` with `value`:
 * - text inputs/textarea: focus, native value setter, `input` + `change`;
 * - select: picks the matching option, `input` + `change`;
 * - checkbox/radio/ARIA switch: clicks when the state differs;
 * - contenteditable: selects the content and inserts text (`execCommand`
 *   where supported so rich editors see a real edit).
 */
export function fillElement(element: Element, value: string): FillKind {
  assertActionable(element);
  const kind = fillKindOf(element);
  if ((isInput(element) || isTextArea(element)) && element.readOnly) {
    throw new DomActionError("target_disabled", "element is read-only");
  }
  scrollIntoViewIfNeeded(element);
  const win = requireWindow(element);

  switch (kind) {
    case "text": {
      const field = element as HTMLInputElement | HTMLTextAreaElement;
      field.focus({ preventScroll: true });
      setNativeValue(field, value);
      fireInput(win, field, value);
      fireChange(win, field);
      break;
    }
    case "select": {
      const select = element as HTMLSelectElement;
      const option = findOption(select, value);
      if (option === undefined) throw new DomActionError("target_not_found", "no option matches the requested value");
      select.focus({ preventScroll: true });
      setNativeValue(select, option.value);
      option.selected = true;
      // Browsers fire a plain Event (not InputEvent) for <select>.
      select.dispatchEvent(new win.Event("input", { bubbles: true, composed: true }));
      fireChange(win, select);
      break;
    }
    case "toggle": {
      const desired = parseCheckedValue(value);
      const current = isInput(element) ? element.checked : element.getAttribute("aria-checked") === "true";
      if (current !== desired) {
        if (!desired && isInput(element) && inputTypeOf(element) === "radio") {
          throw new DomActionError("invalid_action", "a radio button cannot be unchecked directly");
        }
        clickElement(element);
      }
      break;
    }
    case "contenteditable": {
      const host = element as HTMLElement;
      host.focus({ preventScroll: true });
      const doc = host.ownerDocument;
      const selection = doc.getSelection();
      selection?.selectAllChildren(host);
      let inserted = false;
      try {
        inserted = typeof doc.execCommand === "function" && doc.execCommand("insertText", false, value);
      } catch {
        inserted = false;
      }
      if (!inserted) {
        host.textContent = value;
        fireInput(win, host, value, "insertText");
      }
      break;
    }
  }
  return kind;
}

/**
 * Presses Enter in `element` (after a fill). If no handler cancels the
 * keydown and the element belongs to a form, the form is submitted with
 * `requestSubmit()` (runs validation and `submit` handlers like a real Enter).
 * Returns true when a form submission was requested.
 */
export function pressEnter(element: Element): boolean {
  const win = requireWindow(element);
  const init: KeyboardEventInit = { key: "Enter", code: "Enter", bubbles: true, cancelable: true, composed: true };
  const notCancelled = element.dispatchEvent(new win.KeyboardEvent("keydown", { ...init, keyCode: 13, which: 13 } as KeyboardEventInit));
  element.dispatchEvent(new win.KeyboardEvent("keypress", { ...init, keyCode: 13, which: 13, charCode: 13 } as KeyboardEventInit));
  let submitted = false;
  if (notCancelled && !isTextArea(element) && !isContentEditableHost(element)) {
    const form = formOwner(element);
    if (form !== null) {
      if (typeof form.requestSubmit === "function") form.requestSubmit();
      else form.submit();
      submitted = true;
    }
  }
  element.dispatchEvent(new win.KeyboardEvent("keyup", { ...init, keyCode: 13, which: 13 } as KeyboardEventInit));
  return submitted;
}
