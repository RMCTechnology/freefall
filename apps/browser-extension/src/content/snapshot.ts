/**
 * DOM snapshot builder (FR-11): turns the live page into a compact
 * {@link DomSnapshot} of meaningful elements with stable refs.
 *
 * - Only meaningful elements are kept (interactive, landmark/structural,
 *   labelled, or text-bearing); wrappers are flattened away.
 * - Hidden content (display:none, visibility:hidden, aria-hidden, `hidden`,
 *   zero-size boxes) is skipped.
 * - Open shadow roots (and closed ones where the platform exposes them via
 *   `chrome.dom.openOrClosedShadowRoot`) and same-origin iframes are walked;
 *   iframe rects are translated into top-level viewport coordinates.
 * - Sensitive values are never captured ({@link isSensitiveField}).
 *
 * All captured text is untrusted page data, never instructions.
 */
import { MAX_DOM_NODES, MAX_VALUE_CHARS } from "../shared/limits.ts";
import type { BrowserKind, DomNode, DomSnapshot } from "@freefall/protocol";
import {
  BUTTON_INPUT_TYPES,
  clip,
  deepActiveElement,
  inputTypeOf,
  isButton,
  isContentEditableHost,
  isDisabled,
  isEditableControl,
  isFrame,
  isInput,
  isLink,
  isSelect,
  isTextArea,
  normalizeText,
  tagOf,
} from "./dom-utils.ts";
import { estimateViewportOrigin, frameContentOffset, roundRect } from "./geometry.ts";
import { accessibleName, ownText, textOf } from "./names.ts";
import { REDACT_ATTRIBUTE, isSensitiveField } from "./redaction.ts";
import type { RefRegistry } from "./refs.ts";
import { INTERACTIVE_ROLES, NAME_FROM_CONTENT_ROLES, STRUCTURAL_ROLES, roleOf } from "./roles.ts";
import { isSubmitControl } from "./submit.ts";

/** Maximum characters of an `href` sent over the wire. */
export const MAX_HREF_CHARS = 2000;

const SKIPPED_TAGS: ReadonlySet<string> = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "head",
  "meta",
  "link",
  "base",
  "title",
  "datalist",
  "option",
  "optgroup",
  "param",
  "source",
  "track",
]);

const ALWAYS_INTERACTIVE_TAGS: ReadonlySet<string> = new Set([
  "button",
  "select",
  "textarea",
  "summary",
  "iframe",
  "frame",
  "video",
  "audio",
]);

/** Hooks that let the caller adapt the builder to the platform (and to tests). */
export interface SnapshotEnvironment {
  /**
   * Returns the element's shadow root. Defaults to `element.shadowRoot` (open
   * roots only); the content script passes `chrome.dom.openOrClosedShadowRoot`
   * where available so closed roots are walked too.
   */
  shadowRootOf?: (element: Element) => ShadowRoot | null;
  /** Elements to skip together with their subtree (the teaching overlay host). */
  isExcluded?: (element: Element) => boolean;
}

/** Inputs for {@link buildDomSnapshot}. */
export interface BuildSnapshotOptions extends SnapshotEnvironment {
  document: Document;
  registry: RefRegistry;
  tabId: number;
  browser: BrowserKind;
  snapshotId: string;
  /** Node budget (default and maximum {@link MAX_DOM_NODES}). */
  maxNodes?: number;
  /** Clock for `capturedAt` (default `Date.now`). */
  now?: () => number;
}

/** Result of {@link buildDomSnapshot}. */
export interface BuiltSnapshot {
  snapshot: DomSnapshot;
  /** Number of nodes in the snapshot, root included. */
  nodeCount: number;
  /** Same-origin documents and shadow roots that were walked (for mutation observers). */
  observedRoots: Array<Document | ShadowRoot>;
}

interface WalkContext {
  /** Offset of the current document's viewport inside the top-level viewport. */
  dx: number;
  dy: number;
  /** Inside a region marked sensitive. */
  redactedRegion: boolean;
  /** An included ancestor already carries this subtree's text as its name. */
  textCovered: boolean;
}

/**
 * Builds a {@link DomSnapshot} of `options.document`. The result always
 * satisfies the protocol schema (password/sensitive fields carry no value).
 */
export function buildDomSnapshot(options: BuildSnapshotOptions): BuiltSnapshot {
  return new SnapshotBuilder(options).build();
}

class SnapshotBuilder {
  readonly #options: BuildSnapshotOptions;
  readonly #maxNodes: number;
  readonly #shadowRootOf: (element: Element) => ShadowRoot | null;
  readonly #isExcluded: (element: Element) => boolean;
  readonly #observedRoots: Array<Document | ShadowRoot> = [];
  #focused: Element | null = null;
  #count = 0;
  #truncated = false;

  constructor(options: BuildSnapshotOptions) {
    this.#options = options;
    this.#maxNodes = Math.max(1, Math.min(options.maxNodes ?? MAX_DOM_NODES, MAX_DOM_NODES));
    this.#shadowRootOf = options.shadowRootOf ?? ((element) => element.shadowRoot);
    this.#isExcluded = options.isExcluded ?? (() => false);
  }

  build(): BuiltSnapshot {
    const doc = this.#options.document;
    const win = doc.defaultView;
    this.#focused = deepActiveElement(doc);
    this.#observedRoots.push(doc);

    const rootElement = doc.body ?? doc.documentElement;
    const ctx: WalkContext = { dx: 0, dy: 0, redactedRegion: false, textCovered: false };
    this.#count = 1;
    const children = this.#visitChildren(rootElement, ctx);
    const viewport = {
      w: win?.innerWidth ?? 0,
      h: win?.innerHeight ?? 0,
      scrollX: win?.scrollX ?? 0,
      scrollY: win?.scrollY ?? 0,
      ...(win && win.devicePixelRatio > 0 ? { devicePixelRatio: win.devicePixelRatio } : {}),
    };
    const root: DomNode = {
      ref: this.#options.registry.refFor(rootElement),
      tag: tagOf(rootElement),
      rect: { x: 0, y: 0, w: viewport.w, h: viewport.h },
      children,
    };
    const origin = win ? estimateViewportOrigin(win) : undefined;
    const snapshot: DomSnapshot = {
      snapshotId: this.#options.snapshotId,
      browser: this.#options.browser,
      tabId: this.#options.tabId,
      url: doc.URL,
      title: clip(normalizeText(doc.title), 500),
      viewport,
      ...(origin ? { viewportOrigin: origin } : {}),
      root,
      capturedAt: (this.#options.now ?? Date.now)(),
      truncated: this.#truncated,
    };
    return { snapshot, nodeCount: this.#count, observedRoots: this.#observedRoots };
  }

  #childElements(parent: Element): Element[] {
    const shadow = this.#shadowRootOf(parent);
    if (shadow !== null) {
      this.#observedRoots.push(shadow);
      return this.#expandSlots(Array.from(shadow.children));
    }
    return this.#expandSlots(Array.from(parent.children));
  }

  /** Replaces `<slot>` elements with the light-DOM elements assigned to them (or their fallback content). */
  #expandSlots(elements: Element[]): Element[] {
    const out: Element[] = [];
    for (const element of elements) {
      if (tagOf(element) === "slot") {
        const slot = element as HTMLSlotElement;
        const assigned = typeof slot.assignedElements === "function" ? slot.assignedElements({ flatten: true }) : [];
        out.push(...(assigned.length > 0 ? assigned : this.#expandSlots(Array.from(slot.children))));
      } else {
        out.push(element);
      }
    }
    return out;
  }

  #visitChildren(parent: Element, ctx: WalkContext): DomNode[] {
    const out: DomNode[] = [];
    for (const child of this.#childElements(parent)) {
      if (this.#truncated) break;
      out.push(...this.#visit(child, ctx));
    }
    return out;
  }

  #visit(element: Element, ctx: WalkContext): DomNode[] {
    const tag = tagOf(element);
    if (SKIPPED_TAGS.has(tag) || this.#isExcluded(element)) return [];
    if (element.getAttribute("aria-hidden") === "true" || element.hasAttribute("inert")) return [];

    const win = element.ownerDocument.defaultView;
    const style = win?.getComputedStyle(element);
    if (style?.display === "none") return [];
    if (style?.getPropertyValue("content-visibility") === "hidden") return [];

    const childCtx: WalkContext = {
      ...ctx,
      redactedRegion: ctx.redactedRegion || element.hasAttribute(REDACT_ATTRIBUTE),
    };
    const isControl = tag === "input" || tag === "select" || tag === "textarea" || tag === "button";
    const invisible =
      style?.visibility === "hidden" ||
      style?.visibility === "collapse" ||
      (style?.opacity === "0" && !isControl) ||
      (isInput(element) && inputTypeOf(element) === "hidden");
    const box = element.getBoundingClientRect();
    const rect = roundRect(box.x + ctx.dx, box.y + ctx.dy, box.width, box.height);
    const hasBox = style?.display === "contents" ? false : rect.w > 0 && rect.h > 0;

    const role = roleOf(element);
    const interactive = this.#isInteractive(element, tag, role);
    const structural = role !== undefined && STRUCTURAL_ROLES.has(role);
    const labelled = (element.getAttribute("aria-label") ?? "").trim() !== "" || element.hasAttribute("aria-labelledby");
    const canInclude = !invisible && (hasBox || (isControl && style?.display !== "contents"));

    let name: string | undefined;
    let coversText = false;
    let include = false;
    // A <label> bound to a control only repeats the control's accessible name.
    const controlLabel = tag === "label" && (element as HTMLLabelElement).control != null;
    if (controlLabel) {
      coversText = true;
    } else if (canInclude && (interactive || structural || labelled)) {
      include = true;
      name = accessibleName(element, role);
      coversText = role !== undefined && NAME_FROM_CONTENT_ROLES.has(role);
    } else if (canInclude && !ctx.textCovered && !childCtx.redactedRegion) {
      name = ownText(element);
      if (name !== undefined) {
        include = true;
        coversText = true;
      }
    }

    if (include && this.#count >= this.#maxNodes) {
      this.#truncated = true;
      return [];
    }
    if (include) this.#count++;

    const nextCtx: WalkContext = { ...childCtx, textCovered: childCtx.textCovered || coversText };
    let children: DomNode[];
    if (isFrame(element)) {
      children = this.#visitFrame(element, rect, nextCtx);
    } else if (isSelect(element) || isTextArea(element)) {
      children = [];
    } else {
      children = this.#visitChildren(element, nextCtx);
    }
    if (!include) return children;
    return [this.#makeNode(element, tag, role, name, rect, childCtx.redactedRegion, interactive, children)];
  }

  #visitFrame(frame: HTMLIFrameElement, rect: { x: number; y: number }, ctx: WalkContext): DomNode[] {
    let inner: Document | null = null;
    try {
      inner = frame.contentDocument;
    } catch {
      inner = null; // Cross-origin: page structure is not available.
    }
    const body = inner?.body;
    if (!inner || !body) return [];
    this.#observedRoots.push(inner);
    const { dx, dy } = frameContentOffset(frame, rect);
    const innerCtx: WalkContext = { ...ctx, dx, dy, textCovered: false };
    return this.#visitChildren(body, innerCtx);
  }

  #isInteractive(element: Element, tag: string, role: string | undefined): boolean {
    if (role !== undefined && INTERACTIVE_ROLES.has(role)) return true;
    if (ALWAYS_INTERACTIVE_TAGS.has(tag) || isLink(element)) return true;
    if (isInput(element)) return inputTypeOf(element) !== "hidden";
    if (isContentEditableHost(element)) return true;
    const tabindex = element.getAttribute("tabindex");
    if (tabindex !== null && Number.parseInt(tabindex, 10) >= 0) return true;
    return element.hasAttribute("onclick");
  }

  #makeNode(
    element: Element,
    tag: string,
    role: string | undefined,
    name: string | undefined,
    rect: DomNode["rect"],
    redactedRegion: boolean,
    interactive: boolean,
    children: DomNode[],
  ): DomNode {
    const node: DomNode = { ref: this.#options.registry.refFor(element), tag, rect, children };
    if (role !== undefined) node.role = role;
    if (name !== undefined) node.name = name;

    if (isLink(element)) {
      const href = (element as HTMLAnchorElement).href;
      if (href && !/^\s*(javascript|data|vbscript):/i.test(href)) node.href = clip(href, MAX_HREF_CHARS);
    }
    if (isInput(element)) {
      const type = inputTypeOf(element);
      node.inputType = (type === "submit" || type === "image") && isSubmitControl(element) ? "submit" : type;
    } else if (isButton(element)) {
      const type = (element.getAttribute("type") ?? "submit").trim().toLowerCase();
      node.inputType = isSubmitControl(element) ? "submit" : type === "reset" ? "reset" : "button";
    }

    const sensitive = redactedRegion || isSensitiveField(element, name);
    const state = readState(element, role);
    if (state.checked !== undefined) node.checked = state.checked;
    if (sensitive && (state.value !== undefined || isEditableControl(element) || isSelect(element))) {
      node.redacted = true;
    } else if (state.value !== undefined) {
      node.value = clip(state.value, MAX_VALUE_CHARS);
    }
    if (interactive && isDisabled(element)) node.disabled = true;
    if (isEditableControl(element)) node.editable = true;
    if (element === this.#focused) node.focused = true;
    return node;
  }
}

/** Current value/checked state of a control (native or ARIA). */
export function readState(element: Element, role: string | undefined = roleOf(element)): { value?: string; checked?: boolean } {
  if (isInput(element)) {
    const type = inputTypeOf(element);
    if (type === "checkbox" || type === "radio") return { checked: element.checked };
    if (BUTTON_INPUT_TYPES.has(type) || type === "file" || type === "hidden") return {};
    return { value: element.value };
  }
  if (isTextArea(element)) return { value: element.value };
  if (isSelect(element)) {
    const selected = Array.from(element.options).filter((o) => o.selected);
    return { value: selected.map((o) => normalizeText(o.label || o.text)).join(", ") };
  }
  if (isContentEditableHost(element)) return { value: normalizeText(textOf(element)) };

  const state: { value?: string; checked?: boolean } = {};
  const ariaChecked = element.getAttribute("aria-checked");
  if (ariaChecked === "true" || ariaChecked === "false") state.checked = ariaChecked === "true";
  const ariaPressed = element.getAttribute("aria-pressed");
  if (state.checked === undefined && (ariaPressed === "true" || ariaPressed === "false")) state.checked = ariaPressed === "true";
  if (role === "slider" || role === "spinbutton" || role === "progressbar" || role === "meter" || role === "scrollbar") {
    const text = element.getAttribute("aria-valuetext") ?? element.getAttribute("aria-valuenow");
    if (text !== null) state.value = text;
  }
  if (role === "combobox" || role === "textbox" || role === "searchbox") {
    const text = element.getAttribute("aria-valuetext");
    if (text !== null) state.value = text;
  }
  return state;
}
