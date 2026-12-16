/**
 * ARIA role resolution (explicit `role` first, otherwise the implicit role of
 * the HTML element), plus the role sets that decide what a snapshot keeps.
 */
import { BUTTON_INPUT_TYPES, inputTypeOf, isContentEditableHost, isInput, tagOf } from "./dom-utils.ts";

/** Roles of elements the user can operate. */
export const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "slider",
  "spinbutton",
  "treeitem",
  "gridcell",
  "scrollbar",
]);

/** Landmark and structural roles worth keeping for orientation. */
export const STRUCTURAL_ROLES: ReadonlySet<string> = new Set([
  "banner",
  "navigation",
  "main",
  "complementary",
  "contentinfo",
  "form",
  "region",
  "search",
  "dialog",
  "alertdialog",
  "alert",
  "status",
  "heading",
  "img",
  "table",
  "menu",
  "menubar",
  "tablist",
  "tabpanel",
  "toolbar",
  "tree",
  "grid",
  "progressbar",
  "meter",
  "tooltip",
]);

/** Roles whose accessible name is computed from their content. */
export const NAME_FROM_CONTENT_ROLES: ReadonlySet<string> = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "heading",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "treeitem",
  "cell",
  "gridcell",
  "columnheader",
  "rowheader",
  "tooltip",
  "listitem",
]);

/** The first token of an explicit `role` attribute, lower-cased. */
export function explicitRole(element: Element): string | undefined {
  const raw = element.getAttribute("role");
  if (raw === null) return undefined;
  const first = raw.trim().split(/\s+/)[0]?.toLowerCase();
  return first === undefined || first === "" ? undefined : first;
}

function hasAccessibleNameAttr(element: Element): boolean {
  return (element.getAttribute("aria-label") ?? "").trim() !== "" || element.hasAttribute("aria-labelledby");
}

/** The implicit ARIA role of an HTML element (HTML-AAM, simplified). */
export function implicitRole(element: Element): string | undefined {
  const tag = tagOf(element);
  switch (tag) {
    case "a":
    case "area":
      return element.hasAttribute("href") ? "link" : undefined;
    case "button":
    case "summary":
      return "button";
    case "input": {
      if (!isInput(element)) return undefined;
      const type = inputTypeOf(element);
      if (BUTTON_INPUT_TYPES.has(type)) return "button";
      switch (type) {
        case "checkbox":
          return "checkbox";
        case "radio":
          return "radio";
        case "range":
          return "slider";
        case "number":
          return "spinbutton";
        case "search":
          return element.hasAttribute("list") ? "combobox" : "searchbox";
        case "hidden":
        case "file":
        case "color":
          return undefined;
        default:
          return element.hasAttribute("list") ? "combobox" : "textbox";
      }
    }
    case "select": {
      const multiple = element.hasAttribute("multiple");
      const size = Number(element.getAttribute("size") ?? "0");
      return multiple || size > 1 ? "listbox" : "combobox";
    }
    case "textarea":
      return "textbox";
    case "option":
      return "option";
    case "img":
      return element.getAttribute("alt") === "" ? "presentation" : "img";
    case "svg":
      return hasAccessibleNameAttr(element) ? "img" : undefined;
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return "heading";
    case "nav":
      return "navigation";
    case "main":
      return "main";
    case "aside":
      return "complementary";
    case "header":
      return element.closest("article, aside, main, nav, section") === null ? "banner" : undefined;
    case "footer":
      return element.closest("article, aside, main, nav, section") === null ? "contentinfo" : undefined;
    case "form":
      return hasAccessibleNameAttr(element) || element.hasAttribute("name") ? "form" : undefined;
    case "section":
      return hasAccessibleNameAttr(element) ? "region" : undefined;
    case "search":
      return "search";
    case "dialog":
      return "dialog";
    case "ul":
    case "ol":
    case "menu":
      return "list";
    case "li":
      return "listitem";
    case "table":
      return "table";
    case "tr":
      return "row";
    case "td":
      return "cell";
    case "th":
      return element.getAttribute("scope") === "row" ? "rowheader" : "columnheader";
    case "details":
    case "fieldset":
      return "group";
    case "progress":
      return "progressbar";
    case "meter":
      return "meter";
    case "output":
      return "status";
    case "article":
      return "article";
    case "p":
      return "paragraph";
    default:
      return isContentEditableHost(element) ? "textbox" : undefined;
  }
}

/** Effective role: explicit when present (and not presentational), else implicit. */
export function roleOf(element: Element): string | undefined {
  const explicit = explicitRole(element);
  if (explicit !== undefined && explicit !== "none" && explicit !== "presentation") return explicit;
  if (explicit !== undefined) return undefined;
  const implicit = implicitRole(element);
  return implicit === "presentation" ? undefined : implicit;
}
