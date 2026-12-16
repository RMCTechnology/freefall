/**
 * Role vocabulary: maps raw macOS AX roles and DOM tags/roles to short,
 * token-cheap role names, and classifies them (interactive, text input,
 * decorative container, ...). Shared by serialisation, search and scoring.
 */
import type { AXNode, DomNode } from "@freefall/protocol";

/** AX roles whose elements the user can operate. */
const AX_INTERACTIVE_ROLES = new Set([
  "AXButton",
  "AXCheckBox",
  "AXRadioButton",
  "AXPopUpButton",
  "AXMenuButton",
  "AXComboBox",
  "AXTextField",
  "AXTextArea",
  "AXSearchField",
  "AXSecureTextField",
  "AXSlider",
  "AXIncrementor",
  "AXStepper",
  "AXLink",
  "AXMenuItem",
  "AXMenuBarItem",
  "AXTab",
  "AXDisclosureTriangle",
  "AXColorWell",
  "AXDateField",
  "AXTimeField",
  "AXSwitch",
  "AXToggle",
  "AXSegmentedControl",
  "AXDockItem",
  "AXRow",
]);

/** AX roles that accept typed text. */
const AX_TEXT_INPUT_ROLES = new Set(["AXTextField", "AXTextArea", "AXSearchField", "AXSecureTextField", "AXComboBox", "AXDateField", "AXTimeField"]);

/**
 * AX roles that are pure layout. Unlabelled instances are collapsed (their
 * children are promoted) so they cost no tokens.
 */
const AX_LAYOUT_ROLES = new Set([
  "AXGroup",
  "AXSplitGroup",
  "AXLayoutArea",
  "AXLayoutItem",
  "AXUnknown",
  "AXScrollArea",
  "AXGenericElement",
  "AXMatte",
  "AXBrowser",
  "AXColumn",
  "AXRuler",
  "AXRulerMarker",
  "AXDrawer",
  "AXCell",
]);

/** AX roles that never carry information for the planner. */
const AX_DROPPED_ROLES = new Set(["AXSplitter", "AXGrowArea", "AXValueIndicator", "AXScrollBar", "AXHandle"]);

/** AX roles that represent modal or top-level surfaces worth prioritising. */
const AX_SURFACE_ROLES = new Set(["AXSheet", "AXDialog", "AXPopover", "AXMenu"]);

/** AX roles that render text content. */
const AX_TEXT_ROLES = new Set(["AXStaticText", "AXHeading"]);

/** AX roles that are known to be "black boxes" when they have no children (canvas, video, game views). */
const AX_OPAQUE_ROLES = new Set(["AXUnknown", "AXGroup", "AXImage", "AXLayoutArea", "AXScrollArea", "AXWebArea", "AXSplitGroup", "AXGenericElement"]);

/** Hand-picked short names; anything else is the role with `AX` stripped, lower-cased. */
const AX_SHORT_NAMES: Record<string, string> = {
  AXStaticText: "text",
  AXTextField: "textfield",
  AXTextArea: "textarea",
  AXSecureTextField: "securefield",
  AXSearchField: "searchfield",
  AXPopUpButton: "popup",
  AXMenuButton: "menubutton",
  AXComboBox: "combobox",
  AXCheckBox: "checkbox",
  AXRadioButton: "radio",
  AXRadioGroup: "radiogroup",
  AXMenuItem: "menuitem",
  AXMenuBarItem: "menubaritem",
  AXMenuBar: "menubar",
  AXScrollArea: "scrollarea",
  AXSplitGroup: "splitgroup",
  AXTabGroup: "tabgroup",
  AXDisclosureTriangle: "disclosure",
  AXWebArea: "webarea",
  AXProgressIndicator: "progress",
  AXBusyIndicator: "busy",
  AXLevelIndicator: "level",
  AXDateField: "datefield",
  AXTimeField: "timefield",
  AXColorWell: "colorwell",
  AXDockItem: "dockitem",
  AXApplication: "app",
};

/** Subroles that refine the rendered role name. */
const AX_SUBROLE_NAMES: Record<string, string> = {
  AXSecureTextField: "securefield",
  AXSearchField: "searchfield",
  AXSwitch: "switch",
  AXToggle: "toggle",
  AXTabButton: "tab",
  AXCloseButton: "closebutton",
  AXMinimizeButton: "minimizebutton",
  AXZoomButton: "zoombutton",
  AXFullScreenButton: "fullscreenbutton",
  AXSortButton: "sortbutton",
  AXDialog: "dialog",
  AXSystemDialog: "dialog",
  AXFloatingWindow: "panel",
  AXContentList: "list",
  AXDefinitionList: "list",
};

const shortNameCache = new Map<string, string>();

/** Short, lower-case role name for rendering, e.g. `AXButton` → `button`. */
export function axShortRole(role: string, subrole?: string): string {
  if (subrole !== undefined) {
    const s = AX_SUBROLE_NAMES[subrole];
    if (s !== undefined) return s;
  }
  let cached = shortNameCache.get(role);
  if (cached === undefined) {
    cached = AX_SHORT_NAMES[role] ?? (role.startsWith("AX") ? role.slice(2) : role).toLowerCase();
    shortNameCache.set(role, cached);
  }
  return cached;
}

/** True when the node is a control the user can operate (by role or by exposing AXPress). */
export function isAxInteractive(node: Pick<AXNode, "role" | "actions">): boolean {
  if (AX_INTERACTIVE_ROLES.has(node.role)) return true;
  for (const a of node.actions) if (a === "AXPress" || a === "AXConfirm" || a === "AXPick" || a === "AXIncrement") return true;
  return false;
}

/** True when the node accepts typed text. */
export function isAxTextInput(node: Pick<AXNode, "role" | "subrole">): boolean {
  return AX_TEXT_INPUT_ROLES.has(node.role) || node.subrole === "AXSecureTextField" || node.subrole === "AXSearchField";
}

/** True for layout-only roles that can be collapsed when unlabelled. */
export function isAxLayoutRole(role: string): boolean {
  return AX_LAYOUT_ROLES.has(role);
}

/** True for roles that are always dropped (scroll bars, splitters, ...). */
export function isAxDroppedRole(role: string): boolean {
  return AX_DROPPED_ROLES.has(role);
}

/** True for modal or floating surfaces (sheets, dialogs, popovers, open menus). */
export function isAxSurface(node: Pick<AXNode, "role" | "subrole">): boolean {
  return AX_SURFACE_ROLES.has(node.role) || node.subrole === "AXDialog" || node.subrole === "AXSystemDialog";
}

/** True for text-content roles. */
export function isAxTextRole(role: string): boolean {
  return AX_TEXT_ROLES.has(role);
}

/** True for roles that, as childless leaves, hide their content from AX (canvas-like). */
export function isAxOpaqueRole(role: string): boolean {
  return AX_OPAQUE_ROLES.has(role);
}

/** True for loading indicators (used as a "busy" settle signal). */
export function isBusyIndicatorRole(role: string): boolean {
  return role === "AXBusyIndicator" || role === "AXProgressIndicator";
}

/** True for window-level roles. */
export function isAxWindowRole(role: string): boolean {
  return role === "AXWindow" || role === "AXSheet" || role === "AXDialog";
}

/* ------------------------------------------------------------------ */
/* DOM                                                                 */
/* ------------------------------------------------------------------ */

const DOM_INTERACTIVE_TAGS = new Set(["a", "button", "input", "select", "textarea", "option", "summary", "details", "label"]);
const DOM_INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "combobox",
  "textbox",
  "searchbox",
  "slider",
  "spinbutton",
  "listbox",
  "treeitem",
  "gridcell",
]);
const DOM_LAYOUT_TAGS = new Set(["div", "span", "section", "article", "header", "footer", "aside", "body", "html", "fieldset", "ul", "ol", "li", "tbody", "thead", "tr", "td", "th", "table", "figure", "picture", "svg", "g", "path", "i", "b", "strong", "em", "small", "font", "center", "#document"]);
const DOM_LANDMARK_TAGS = new Set(["form", "dialog", "nav", "main"]);
const DOM_LANDMARK_ROLES = new Set(["form", "dialog", "alertdialog", "navigation", "main", "alert", "banner", "search", "tablist", "menu", "listbox", "region"]);
const DOM_TEXT_INPUT_TYPES = new Set(["", "text", "email", "tel", "url", "search", "number", "password", "date", "datetime-local", "month", "week", "time"]);

/** Short role name for a DOM node: ARIA role first, then tag/input type. */
export function domShortRole(node: Pick<DomNode, "tag" | "role" | "inputType">): string {
  const tag = node.tag.toLowerCase();
  const role = node.role?.toLowerCase();
  if (role !== undefined && role !== "" && role !== "generic" && role !== "presentation" && role !== "none") {
    if (role === "heading" && /^h[1-6]$/.test(tag)) return `heading${tag.slice(1)}`;
    return role;
  }
  switch (tag) {
    case "a":
      return "link";
    case "button":
      return "button";
    case "select":
      return "select";
    case "textarea":
      return "textarea";
    case "img":
      return "img";
    case "input": {
      const t = (node.inputType ?? "text").toLowerCase();
      if (t === "checkbox" || t === "radio") return t;
      if (t === "submit" || t === "button" || t === "reset" || t === "image") return "button";
      if (t === "range") return "slider";
      if (t === "file") return "filepicker";
      return `input[${t}]`;
    }
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return `heading${tag.slice(1)}`;
    default:
      return tag;
  }
}

/** True when the DOM node is a control the user can operate. */
export function isDomInteractive(node: Pick<DomNode, "tag" | "role" | "editable" | "href">): boolean {
  const tag = node.tag.toLowerCase();
  if (tag === "label") return false;
  if (DOM_INTERACTIVE_TAGS.has(tag)) return tag !== "a" || node.href !== undefined || node.role !== undefined;
  if (node.role !== undefined && DOM_INTERACTIVE_ROLES.has(node.role.toLowerCase())) return true;
  return node.editable === true;
}

/** True when the DOM node accepts typed text. */
export function isDomTextInput(node: Pick<DomNode, "tag" | "role" | "inputType" | "editable">): boolean {
  const tag = node.tag.toLowerCase();
  if (tag === "textarea") return true;
  if (tag === "input") return DOM_TEXT_INPUT_TYPES.has((node.inputType ?? "").toLowerCase());
  const role = node.role?.toLowerCase();
  return role === "textbox" || role === "searchbox" || role === "combobox" || node.editable === true;
}

/** True for layout-only DOM nodes (collapsed when unnamed). */
export function isDomLayout(node: Pick<DomNode, "tag" | "role">): boolean {
  const role = node.role?.toLowerCase();
  if (role !== undefined && role !== "" && role !== "generic" && role !== "presentation" && role !== "none") return false;
  return DOM_LAYOUT_TAGS.has(node.tag.toLowerCase());
}

/** True for structural landmarks kept even without a name (forms, dialogs, navigation). */
export function isDomLandmark(node: Pick<DomNode, "tag" | "role">): boolean {
  return DOM_LANDMARK_TAGS.has(node.tag.toLowerCase()) || (node.role !== undefined && DOM_LANDMARK_ROLES.has(node.role.toLowerCase()));
}

/** True for modal DOM surfaces. */
export function isDomSurface(node: Pick<DomNode, "tag" | "role">): boolean {
  const role = node.role?.toLowerCase();
  return node.tag.toLowerCase() === "dialog" || role === "dialog" || role === "alertdialog" || role === "alert";
}

/* ------------------------------------------------------------------ */
/* Query role synonyms (EN/TR)                                         */
/* ------------------------------------------------------------------ */

/**
 * Spoken/written role words (normalised, EN and TR) mapped to the short
 * role names produced by {@link axShortRole} / {@link domShortRole}.
 */
const ROLE_SYNONYMS: Record<string, readonly string[]> = {
  button: ["button", "menubutton", "popup", "closebutton", "sortbutton", "tab"],
  btn: ["button"],
  buton: ["button", "menubutton", "popup"],
  dugme: ["button", "menubutton", "popup"],
  field: ["textfield", "textarea", "searchfield", "securefield", "combobox", "input", "textbox", "searchbox", "datefield"],
  textfield: ["textfield", "searchfield", "securefield", "input", "textbox"],
  input: ["textfield", "textarea", "searchfield", "securefield", "combobox", "input", "textbox", "searchbox"],
  textbox: ["textfield", "textarea", "input", "textbox"],
  box: ["textfield", "textarea", "input", "textbox", "checkbox", "combobox"],
  alan: ["textfield", "textarea", "searchfield", "securefield", "combobox", "input", "textbox"],
  kutu: ["textfield", "textarea", "input", "textbox", "checkbox", "combobox"],
  kutusu: ["textfield", "textarea", "input", "textbox", "checkbox", "combobox"],
  search: ["searchfield", "searchbox", "input"],
  arama: ["searchfield", "searchbox", "input"],
  link: ["link"],
  baglanti: ["link"],
  checkbox: ["checkbox", "switch", "toggle"],
  onay: ["checkbox", "switch", "toggle"],
  radio: ["radio"],
  menu: ["menuitem", "menubaritem", "menubutton", "menu", "popup"],
  menuitem: ["menuitem"],
  tab: ["tab", "radio"],
  sekme: ["tab", "radio"],
  dropdown: ["popup", "combobox", "select", "menubutton"],
  select: ["popup", "combobox", "select"],
  liste: ["list", "popup", "select", "listbox", "outline", "table"],
  list: ["list", "listbox", "outline", "table"],
  row: ["row", "cell"],
  satir: ["row", "cell"],
  image: ["image", "img"],
  resim: ["image", "img"],
  heading: ["heading", "heading1", "heading2", "heading3", "heading4", "heading5", "heading6"],
  baslik: ["heading", "heading1", "heading2", "heading3", "heading4", "heading5", "heading6", "window"],
  window: ["window", "sheet", "dialog"],
  pencere: ["window", "sheet", "dialog"],
  text: ["text", "textarea"],
  metin: ["text", "textarea", "textfield"],
  slider: ["slider"],
  icon: ["image", "img", "button"],
  simge: ["image", "img", "button"],
  switch: ["switch", "toggle", "checkbox"],
};

/**
 * Expand a role word from a query ("button", "düğme", "AXButton",
 * "text field") into the set of short role names it may refer to.
 * Unknown words are returned as-is (normalised, no spaces).
 */
export function expandRoleQuery(role: string): Set<string> {
  const raw = role.trim();
  if (raw.startsWith("AX")) return new Set([axShortRole(raw)]);
  const norm = raw
    .replace(/[İIı]/g, "i")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "");
  const out = new Set<string>([norm]);
  const syn = ROLE_SYNONYMS[norm];
  if (syn !== undefined) for (const s of syn) out.add(s);
  // "text field" → "textfield"; "input[email]" style DOM roles match "input".
  return out;
}

/** True when a rendered short role satisfies a set from {@link expandRoleQuery}. */
export function roleMatches(shortRole: string, wanted: ReadonlySet<string>): boolean {
  if (wanted.has(shortRole)) return true;
  const bracket = shortRole.indexOf("[");
  if (bracket > 0 && wanted.has(shortRole.slice(0, bracket))) return true;
  if (shortRole.startsWith("heading") && wanted.has("heading")) return true;
  return false;
}
