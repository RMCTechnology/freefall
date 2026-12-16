/**
 * Predicates over {@link TargetInfo}: what kind of element an action lands on.
 * Works for AX roles (`AXButton`, `AXTextField`), ARIA roles and HTML tag
 * names, since perception may report any of them.
 */
import type { TargetInfo } from "@freefall/protocol";
import { SEARCH_CONTEXT } from "./lexicon.ts";
import { matchAny, tokenize } from "./text.ts";

/** Lower-case role without the `AX` prefix (`AXTextField` -> `textfield`). */
export function normalizeRole(role: string | undefined): string {
  if (role === undefined) return "";
  return role.trim().replace(/^AX/, "").toLowerCase().replace(/[\s_\-]/g, "");
}

const TEXT_INPUT_ROLES = new Set(["textfield", "textarea", "securetextfield", "searchfield", "combobox", "textbox", "searchbox", "input", "contenteditable", "spinbutton"]);
const MULTILINE_ROLES = new Set(["textarea"]);
const TEXT_INPUT_TYPES = new Set(["text", "search", "email", "url", "tel", "number", "password", "textarea", "date", "datetime-local", "month", "time", "week"]);
const TOGGLE_ROLES = new Set([
  "checkbox",
  "switch",
  "toggle",
  "radiobutton",
  "radio",
  "popupbutton",
  "slider",
  "menuitemcheckbox",
  "menuitemradio",
  "incrementor",
  "stepper",
  "colorwell",
  "disclosuretriangle",
  "select",
  "listbox",
  "option",
  "segmentedcontrol",
]);
const TOGGLE_INPUT_TYPES = new Set(["checkbox", "radio", "range", "color"]);
const LIST_ROLES = new Set(["list", "table", "outline", "row", "cell", "grid", "gridcell", "browser", "collection", "tree", "treeitem", "listitem", "scrollarea", "group", "window", "webarea"]);
const PRESSABLE_ROLES = new Set(["button", "link", "menuitem", "menubaritem", "menubutton", "tab", "radiobutton", "image", "toolbarbutton", "dockitem", "a", "summary"]);

/** True if the target is a secure (password) field. */
export function isSecureField(target: TargetInfo | undefined): boolean {
  if (target === undefined) return false;
  if (target.secure === true) return true;
  if ((target.inputType ?? "").toLowerCase() === "password") return true;
  return normalizeRole(target.role) === "securetextfield";
}

/** True if the target accepts typed text. */
export function isTextInput(target: TargetInfo | undefined): boolean {
  if (target === undefined) return false;
  const role = normalizeRole(target.role);
  if (TEXT_INPUT_ROLES.has(role)) {
    // An <input type=submit|button|checkbox> is not a text input.
    const type = (target.inputType ?? "").toLowerCase();
    return type === "" || TEXT_INPUT_TYPES.has(type);
  }
  if (role === "" && target.inputType !== undefined) return TEXT_INPUT_TYPES.has(target.inputType.toLowerCase());
  return false;
}

/** True if the target is a multi-line text area (Return inserts a newline). */
export function isMultilineInput(target: TargetInfo | undefined): boolean {
  if (target === undefined) return false;
  return MULTILINE_ROLES.has(normalizeRole(target.role)) || (target.inputType ?? "").toLowerCase() === "textarea";
}

/** True if the target is a search or address field (Return only searches or navigates). */
export function isSearchField(target: TargetInfo | undefined): boolean {
  if (target === undefined) return false;
  const role = normalizeRole(target.role);
  const type = (target.inputType ?? "").toLowerCase();
  if (role === "searchfield" || role === "searchbox" || type === "search" || type === "url") return true;
  if (!isTextInput(target) && role !== "") return false;
  return target.label !== undefined && matchAny(tokenize(target.label), SEARCH_CONTEXT) !== undefined;
}

/** True if the target is a toggle-like control (checkbox, switch, radio, popup, slider). */
export function isToggle(target: TargetInfo | undefined): boolean {
  if (target === undefined) return false;
  return TOGGLE_ROLES.has(normalizeRole(target.role)) || TOGGLE_INPUT_TYPES.has((target.inputType ?? "").toLowerCase());
}

/** True if the target is a list-like container or item (Return opens, Delete removes). */
export function isListLike(target: TargetInfo | undefined): boolean {
  return target !== undefined && LIST_ROLES.has(normalizeRole(target.role));
}

/** True if the target is known to be a pressable control (button, link, menu item). */
export function isPressable(target: TargetInfo | undefined): boolean {
  if (target === undefined) return false;
  const type = (target.inputType ?? "").toLowerCase();
  return PRESSABLE_ROLES.has(normalizeRole(target.role)) || type === "submit" || type === "button" || type === "image" || type === "reset";
}

/** True if the target is an HTML submit control. */
export function isSubmitControl(target: TargetInfo | undefined): boolean {
  return target !== undefined && (target.inputType ?? "").toLowerCase() === "submit";
}
