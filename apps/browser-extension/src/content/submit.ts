/**
 * Submit detection. Clicking a submit control or filling a field with
 * `submit: true` may send a form; the snapshot reports such controls with
 * `inputType: "submit"` so the gateway's guard classifies clicks on them as
 * irreversible (`submit` risk), and the executor double-checks at run time.
 */
import { inputTypeOf, isButton, isInput, tagOf } from "./dom-utils.ts";

/** The form that owns `element` (the `form` attribute is honoured), if any. */
export function formOwner(element: Element): HTMLFormElement | null {
  const owner = (element as Partial<HTMLInputElement>).form;
  if (owner !== undefined && owner !== null) return owner;
  const closest = element.closest("form");
  return closest as HTMLFormElement | null;
}

/** True for `<button type=submit>` and `<input type=submit|image>` that belong to a form. */
export function isSubmitControl(element: Element): boolean {
  if (isButton(element)) {
    const type = (element.getAttribute("type") ?? "submit").trim().toLowerCase();
    return (type === "submit" || type === "") && formOwner(element) !== null;
  }
  if (isInput(element)) {
    const type = inputTypeOf(element);
    return (type === "submit" || type === "image") && formOwner(element) !== null;
  }
  return false;
}

/**
 * True for search forms, where submitting only runs a query: `role="search"`
 * (or a `<search>` element) on or around the form, or a form whose only text
 * field is `type="search"`.
 */
export function isSearchForm(form: Element): boolean {
  if (form.closest('[role="search"], search') !== null) return true;
  if (form.querySelector('[role="search"]') !== null) return true;
  const fields = Array.from(form.querySelectorAll("input, textarea")).filter((f) => {
    if (tagOf(f) === "textarea") return true;
    const type = inputTypeOf(f as HTMLInputElement);
    return !["hidden", "submit", "button", "reset", "image", "checkbox", "radio"].includes(type);
  });
  return fields.length > 0 && fields.every((f) => tagOf(f) === "input" && inputTypeOf(f as HTMLInputElement) === "search");
}

/** How an action on an element relates to form submission. */
export type SubmitEffect = "none" | "search" | "submit";

/**
 * Classifies the submit effect of clicking `element`, or of pressing Enter in
 * it after a fill when `pressEnter` is true.
 */
export function submitEffect(element: Element, pressEnter = false): SubmitEffect {
  let form: HTMLFormElement | null = null;
  if (isSubmitControl(element)) form = formOwner(element);
  else if (pressEnter) {
    if (isInput(element) && inputTypeOf(element) === "search") return "search";
    form = formOwner(element);
    // Enter in a field outside a form still triggers page handlers; treat as submit.
    if (form === null) return "submit";
  }
  if (form === null) return "none";
  return isSearchForm(form) ? "search" : "submit";
}
