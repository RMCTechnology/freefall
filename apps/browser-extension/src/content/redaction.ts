/**
 * On-device redaction (NFR-07). Values of sensitive fields never leave the
 * page: password inputs, payment-card inputs (`autocomplete="cc-*"`), one-time
 * codes and anything inside a region the site or user marked sensitive.
 */
import { inputTypeOf, isInput, tagOf } from "./dom-utils.ts";

/** Attribute that marks an element and its subtree as sensitive. */
export const REDACT_ATTRIBUTE = "data-freefall-redact";

const SENSITIVE_AUTOCOMPLETE = /^(cc-|current-password$|new-password$|one-time-code$)/;

/**
 * Field-name hints that indicate secrets or payment/identity numbers, in
 * English and Turkish (`id`, `name`, `aria-label`, `placeholder`, label text).
 */
const SENSITIVE_HINT =
  /(passw(or)?d|passcode|\bpin\b|parola|[sş]ifre|card.?(number|no\b|num)|cc.?(num|number)|\bcvv|\bcvc|\bcsc\b|security.?code|kart.?(numaras|no\b)|g[uü]venlik.?kodu|\biban\b|account.?number|routing.?number|sort.?code|\bssn\b|social.?security|tc.?kimlik|\btckn\b)/i;

/** True when the element is inside a region marked with {@link REDACT_ATTRIBUTE}. */
export function isInRedactedRegion(element: Element): boolean {
  return element.closest(`[${REDACT_ATTRIBUTE}]`) !== null;
}

function hintText(element: Element): string {
  return [
    element.getAttribute("id"),
    element.getAttribute("name"),
    element.getAttribute("aria-label"),
    element.getAttribute("placeholder"),
    element.getAttribute("data-testid"),
  ]
    .filter((v): v is string => v !== null)
    .join(" ");
}

function autocompleteTokens(element: Element): string[] {
  return (element.getAttribute("autocomplete") ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * True when the element's value must never be captured or typed by the agent:
 * password inputs, payment-card fields, one-time codes, fields whose name says
 * they hold secrets or card/bank/identity numbers, and marked regions.
 *
 * `labelText` (the computed accessible name) is checked too, so
 * `<label>Card number</label><input>` is caught.
 */
export function isSensitiveField(element: Element, labelText?: string): boolean {
  const tag = tagOf(element);
  if (isInput(element) && inputTypeOf(element) === "password") return true;
  if (isInRedactedRegion(element)) return true;
  if (autocompleteTokens(element).some((token) => SENSITIVE_AUTOCOMPLETE.test(token))) return true;
  const isField = tag === "input" || tag === "textarea" || tag === "select" || element.hasAttribute("contenteditable");
  if (!isField) return false;
  if (isInput(element)) {
    const type = inputTypeOf(element);
    if (type === "checkbox" || type === "radio" || type === "submit" || type === "button" || type === "reset") return false;
  }
  return SENSITIVE_HINT.test(hintText(element)) || (labelText !== undefined && SENSITIVE_HINT.test(labelText));
}
