/**
 * Realm-safe DOM helpers.
 *
 * Elements inside same-origin iframes belong to another JavaScript realm, so
 * `instanceof HTMLInputElement` is false for them. Everything here relies on
 * tag names and duck typing instead.
 */

/** Lower-case local tag name (`input`, `my-widget`). */
export function tagOf(element: Element): string {
  return element.localName.toLowerCase();
}

/** An `<input>` element (any realm). */
export function isInput(element: Element): element is HTMLInputElement {
  return tagOf(element) === "input";
}

/** A `<textarea>` element (any realm). */
export function isTextArea(element: Element): element is HTMLTextAreaElement {
  return tagOf(element) === "textarea";
}

/** A `<select>` element (any realm). */
export function isSelect(element: Element): element is HTMLSelectElement {
  return tagOf(element) === "select";
}

/** A `<button>` element (any realm). */
export function isButton(element: Element): element is HTMLButtonElement {
  return tagOf(element) === "button";
}

/** An `<iframe>` or `<frame>` element (any realm). */
export function isFrame(element: Element): element is HTMLIFrameElement {
  const tag = tagOf(element);
  return tag === "iframe" || tag === "frame";
}

/** An `<a>` or `<area>` element with an `href` (any realm). */
export function isLink(element: Element): element is HTMLAnchorElement {
  const tag = tagOf(element);
  return (tag === "a" || tag === "area") && element.hasAttribute("href");
}

/** Lower-cased `type` of an input (defaults to `text`). */
export function inputTypeOf(input: HTMLInputElement): string {
  return (input.getAttribute("type") ?? "text").trim().toLowerCase() || "text";
}

/** Input types that hold free text. */
export const TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  "text",
  "search",
  "email",
  "tel",
  "url",
  "password",
  "number",
  "date",
  "datetime-local",
  "month",
  "week",
  "time",
]);

/** Input types that behave like buttons. */
export const BUTTON_INPUT_TYPES: ReadonlySet<string> = new Set(["button", "submit", "reset", "image"]);

/**
 * True when the element is the host of a `contenteditable` region (the
 * attribute is set to an editable value on the element itself).
 */
export function isContentEditableHost(element: Element): boolean {
  const value = element.getAttribute("contenteditable");
  if (value === null) return false;
  const v = value.trim().toLowerCase();
  if (v !== "" && v !== "true" && v !== "plaintext-only") return false;
  const parent = element.parentElement?.closest("[contenteditable]");
  if (parent === null || parent === undefined) return true;
  const parentValue = (parent.getAttribute("contenteditable") ?? "").trim().toLowerCase();
  return !(parentValue === "" || parentValue === "true" || parentValue === "plaintext-only");
}

/** Text controls whose value the user can edit. */
export function isEditableControl(element: Element): boolean {
  if (isTextArea(element)) return !element.disabled && !element.readOnly;
  if (isInput(element)) return TEXT_INPUT_TYPES.has(inputTypeOf(element)) && !element.disabled && !element.readOnly;
  return isContentEditableHost(element);
}

/** True when the element is disabled natively (including via a disabled fieldset) or via ARIA. */
export function isDisabled(element: Element): boolean {
  if (element.getAttribute("aria-disabled") === "true") return true;
  try {
    return element.matches(":disabled");
  } catch {
    return (element as Partial<HTMLButtonElement>).disabled === true;
  }
}

/** Collapses whitespace and trims. */
export function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Truncates to `max` characters, appending an ellipsis when cut. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

/**
 * The deepest focused element, descending into shadow roots and same-origin
 * iframes.
 */
export function deepActiveElement(doc: Document): Element | null {
  let active: Element | null = doc.activeElement;
  for (let depth = 0; active !== null && depth < 32; depth++) {
    const shadowActive: Element | null | undefined = active.shadowRoot?.activeElement;
    if (shadowActive) {
      active = shadowActive;
      continue;
    }
    if (isFrame(active)) {
      let inner: Document | null = null;
      try {
        inner = active.contentDocument;
      } catch {
        inner = null;
      }
      if (inner?.activeElement && inner.activeElement !== inner.body) {
        active = inner.activeElement;
        continue;
      }
    }
    break;
  }
  return active;
}

/** The element's window, if it is attached to a document with one. */
export function windowOf(element: Element): (Window & typeof globalThis) | null {
  return (element.ownerDocument.defaultView as (Window & typeof globalThis) | null) ?? null;
}
