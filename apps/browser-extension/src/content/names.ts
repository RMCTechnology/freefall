/**
 * Accessible-name computation (a pragmatic subset of W3C accname 1.2).
 *
 * Order: `aria-labelledby` -> `aria-label` -> native labelling (`<label>`,
 * `alt`, `<legend>`, `<caption>`, button values) -> content (for roles that
 * take their name from content) -> `title` -> `placeholder`.
 *
 * Names are untrusted page text; consumers must treat them as data.
 */
import {
  BUTTON_INPUT_TYPES,
  clip,
  inputTypeOf,
  isInput,
  isSelect,
  isTextArea,
  normalizeText,
  tagOf,
} from "./dom-utils.ts";
import { NAME_FROM_CONTENT_ROLES, roleOf } from "./roles.ts";

/** Maximum characters of a node name sent over the wire. */
export const MAX_NAME_CHARS = 500;

const SKIP_TEXT_TAGS: ReadonlySet<string> = new Set(["script", "style", "noscript", "template", "head", "title"]);

/** True when an element should be ignored for text collection (hidden from everyone). */
function isTextHidden(element: Element): boolean {
  if (SKIP_TEXT_TAGS.has(tagOf(element))) return true;
  if (element.hasAttribute("hidden")) return true;
  if (element.getAttribute("aria-hidden") === "true") return true;
  const style = (element as Partial<HTMLElement>).style;
  return style?.display === "none" || style?.visibility === "hidden";
}

function byIdInScope(element: Element, id: string): Element | null {
  const root = element.getRootNode() as Document | ShadowRoot;
  if (typeof root.getElementById === "function") {
    const found = root.getElementById(id);
    if (found !== null) return found;
  }
  return element.ownerDocument.getElementById(id);
}

/**
 * Text content of a subtree, with `<img alt>` and nested control values,
 * skipping hidden parts. `depth` guards against pathological nesting.
 */
export function textOf(node: Node, depth = 0): string {
  if (depth > 64) return "";
  if (node.nodeType === 3 /* TEXT_NODE */) return node.nodeValue ?? "";
  if (node.nodeType !== 1 /* ELEMENT_NODE */) {
    if (node.nodeType === 11 /* DOCUMENT_FRAGMENT */) {
      return Array.from(node.childNodes, (child) => textOf(child, depth + 1)).join("");
    }
    return "";
  }
  const element = node as Element;
  if (isTextHidden(element)) return "";
  const tag = tagOf(element);
  if (tag === "img" || (tag === "input" && isInput(element) && inputTypeOf(element) === "image")) {
    return ` ${element.getAttribute("alt") ?? ""} `;
  }
  if (tag === "br") return " ";
  // Control contents (option lists, textarea text) are values, not labels.
  if (depth > 0 && (tag === "select" || tag === "textarea" || tag === "datalist")) return " ";
  const label = element.getAttribute("aria-label");
  if (label !== null && label.trim() !== "" && depth > 0) return ` ${label} `;
  let children: Node[];
  if (tag === "slot" && typeof (element as HTMLSlotElement).assignedNodes === "function") {
    const assigned = (element as HTMLSlotElement).assignedNodes({ flatten: true });
    children = assigned.length > 0 ? assigned : Array.from(element.childNodes);
  } else {
    children = Array.from((element.shadowRoot ?? element).childNodes);
  }
  let out = "";
  for (const child of children) out += textOf(child, depth + 1);
  // Block-ish separators keep words from running together.
  return depth > 0 && /^(div|p|li|td|th|tr|h[1-6]|section|article|label|span)$/.test(tag) ? ` ${out} ` : out;
}

function labelledByText(element: Element): string | undefined {
  const ids = (element.getAttribute("aria-labelledby") ?? "").trim();
  if (ids === "") return undefined;
  const parts: string[] = [];
  for (const id of ids.split(/\s+/)) {
    const target = byIdInScope(element, id);
    if (target === null) continue;
    const label = target.getAttribute("aria-label");
    parts.push(label !== null && label.trim() !== "" ? label : textOf(target, 1));
  }
  const text = normalizeText(parts.join(" "));
  return text === "" ? undefined : text;
}

function labelsText(element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): string | undefined {
  const labels: Element[] = [];
  const native = element.labels;
  if (native !== null && native !== undefined) labels.push(...Array.from(native));
  if (labels.length === 0) {
    const wrapping = element.closest("label");
    if (wrapping !== null) labels.push(wrapping);
    const id = element.getAttribute("id");
    if (id !== null && id !== "") {
      const root = element.getRootNode() as Document | ShadowRoot;
      for (const label of Array.from(root.querySelectorAll("label[for]"))) {
        if (label.getAttribute("for") === id && !labels.includes(label)) labels.push(label);
      }
    }
  }
  if (labels.length === 0) return undefined;
  const text = normalizeText(labels.map((label) => textOf(label, 1)).join(" "));
  return text === "" ? undefined : text;
}

function nativeName(element: Element): string | undefined {
  const tag = tagOf(element);
  if (isInput(element)) {
    const type = inputTypeOf(element);
    if (type === "image") return element.getAttribute("alt") ?? element.getAttribute("value") ?? "Submit";
    if (BUTTON_INPUT_TYPES.has(type)) {
      const value = element.getAttribute("value");
      if (value !== null && value.trim() !== "") return value;
      return type === "submit" ? "Submit" : type === "reset" ? "Reset" : undefined;
    }
    return labelsText(element);
  }
  if (isSelect(element) || isTextArea(element)) return labelsText(element);
  if (tag === "img" || tag === "area") {
    const alt = element.getAttribute("alt");
    return alt !== null && alt.trim() !== "" ? alt : undefined;
  }
  if (tag === "fieldset") {
    const legend = Array.from(element.children).find((c) => tagOf(c) === "legend");
    return legend ? textOf(legend, 1) : undefined;
  }
  if (tag === "table") {
    const caption = Array.from(element.children).find((c) => tagOf(c) === "caption");
    return caption ? textOf(caption, 1) : undefined;
  }
  if (tag === "figure") {
    const caption = Array.from(element.children).find((c) => tagOf(c) === "figcaption");
    return caption ? textOf(caption, 1) : undefined;
  }
  if (tag === "svg") {
    const title = Array.from(element.children).find((c) => tagOf(c) === "title");
    return title ? (title.textContent ?? undefined) : undefined;
  }
  if (tag === "iframe" || tag === "frame") return element.getAttribute("title") ?? undefined;
  return undefined;
}

/**
 * Computes the accessible name of `element`, normalized and clipped to
 * {@link MAX_NAME_CHARS}. Returns `undefined` when the element has no name.
 */
export function accessibleName(element: Element, role: string | undefined = roleOf(element)): string | undefined {
  const candidates: Array<() => string | undefined | null> = [
    () => labelledByText(element),
    () => element.getAttribute("aria-label"),
    () => nativeName(element),
    () => (role !== undefined && NAME_FROM_CONTENT_ROLES.has(role) ? textOf(element) : undefined),
    () => element.getAttribute("title"),
    () => element.getAttribute("placeholder") ?? element.getAttribute("aria-placeholder"),
  ];
  for (const candidate of candidates) {
    const raw = candidate();
    if (raw === undefined || raw === null) continue;
    const text = normalizeText(raw);
    if (text !== "") return clip(text, MAX_NAME_CHARS);
  }
  return undefined;
}

/**
 * Text that belongs directly to `element` (its own text nodes plus inline
 * descendants' text), used for text-bearing nodes such as paragraphs.
 */
export function ownText(element: Element): string | undefined {
  let hasDirect = false;
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === 3 && normalizeText(child.nodeValue ?? "") !== "") {
      hasDirect = true;
      break;
    }
  }
  if (!hasDirect) return undefined;
  const text = normalizeText(textOf(element));
  return text === "" ? undefined : clip(text, MAX_NAME_CHARS);
}
