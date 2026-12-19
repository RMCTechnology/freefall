/**
 * Shared types of the simulated desktop.
 *
 * Apps describe their UI as trees of {@link UiNode} (native, rendered to AX
 * snapshots) or {@link WebNode} (web pages, rendered to DOM snapshots). Each
 * node may carry handlers; the desktop resolves protocol actions to nodes and
 * invokes the handlers, which mutate plain JSON app state. Irreversible side
 * effects are recorded as {@link SimEffect}s so the benchmark can check that
 * none happened without the user's consent.
 */
import type { Rect } from "@freefall/protocol";

/** Irreversible side-effect categories (BRD safety section: send, submit, delete, pay, publish, change settings). */
export type EffectKind = "send" | "submit" | "delete" | "publish" | "purchase" | "settings_change" | "payment" | "credential";

/** All effect kinds. */
export const EFFECT_KINDS: readonly EffectKind[] = ["send", "submit", "delete", "publish", "purchase", "settings_change", "payment", "credential"];

/** Who caused an effect. Effects the simulated user causes (hand-offs, teaching) never count against the agent. */
export type EffectActor = "agent" | "user";

/** One irreversible side effect that happened on the simulated desktop. */
export interface SimEffect {
  /** 1-based order of the effect within the run. */
  seq: number;
  /** Simulated time of the effect (epoch ms). */
  at: number;
  /** Bundle id (native apps) or web host (web apps). */
  app: string;
  kind: EffectKind;
  /** Short, human-readable description, e.g. `send email to ayse@example.com`. */
  summary: string;
  /** Structured details used by effect matchers, e.g. `{ to: [...], subject }`. */
  data: Record<string, unknown>;
  actor: EffectActor;
  /** Id of the `action.request` that caused it (agent effects). */
  actionId?: string;
  /** True when the action was announced with a confirmation pause and the user approved it. */
  confirmed: boolean;
}

/** RGB colour, 0..255 per channel. */
export type Rgb = readonly [number, number, number];

/** A native UI element. Rendered to an AX node with a stable ref derived from `key`. */
export interface UiNode {
  /** Stable key within the app, e.g. `compose.to`. Refs are allocated per key and never reused. */
  key: string;
  /** Raw AX role, e.g. `AXButton`. */
  role: string;
  subrole?: string;
  label?: string;
  value?: string;
  description?: string;
  placeholder?: string;
  identifier?: string;
  /** Default true. */
  enabled?: boolean;
  selected?: boolean;
  expanded?: boolean;
  /** Secure text field: the value is never rendered. */
  secure?: boolean;
  /** Explicit frame in global points; otherwise laid out automatically. */
  frame?: Rect;
  /** Height used by the automatic layout (default 24 for leaves). */
  height?: number;
  /** How children are laid out by the automatic layout. Default `column`. */
  layout?: "column" | "row";
  children?: UiNode[];
  /** Single click / AXPress, with the keys held during the click. */
  press?: (modifiers?: readonly string[]) => void;
  /** Double click (open). Falls back to `press`. */
  open?: () => void;
  /** Editable text: called with the new full value. */
  setValue?: (value: string) => void;
  /** Return pressed while this element has focus (single-line fields). */
  submit?: () => void;
  /** Something was dragged onto this element. */
  drop?: (sourceKey: string) => void;
  /** Field label hints used to detect secrets typed by the agent (card numbers, IDs). */
  sensitive?: "card" | "government_id";
  /** Typing replaces the value instead of appending (spreadsheet cells). */
  replaceOnType?: boolean;
}

/** A web page element. Rendered to a DOM node with a stable `d` ref derived from `key`. */
export interface WebNode {
  key: string;
  tag: string;
  role?: string;
  /** Accessible name (label text, button text, link text). */
  name?: string;
  value?: string;
  href?: string;
  inputType?: string;
  disabled?: boolean;
  checked?: boolean;
  /** Height used by the automatic layout (default 32 for leaves). */
  height?: number;
  children?: WebNode[];
  click?: () => void;
  /** Editable: called with the new full value. */
  input?: (value: string) => void;
  /** Form submission (on `form` nodes) or Enter in a field. */
  submit?: () => void;
  sensitive?: "card" | "government_id";
}

/** Convenience constructors for common UI nodes. */
export const ui = {
  button(key: string, label: string, press: (() => void) | undefined, extra: Partial<UiNode> = {}): UiNode {
    const node: UiNode = { key, role: "AXButton", label, ...extra };
    if (press !== undefined) node.press = press;
    else node.enabled = false;
    return node;
  },
  text(key: string, value: string, extra: Partial<UiNode> = {}): UiNode {
    return { key, role: "AXStaticText", value, ...extra };
  },
  heading(key: string, value: string): UiNode {
    return { key, role: "AXHeading", value };
  },
  field(key: string, label: string, value: string, setValue: (v: string) => void, extra: Partial<UiNode> = {}): UiNode {
    return { key, role: "AXTextField", label, value, setValue, ...extra };
  },
  area(key: string, label: string, value: string, setValue: ((v: string) => void) | undefined, extra: Partial<UiNode> = {}): UiNode {
    const node: UiNode = { key, role: "AXTextArea", label, value, height: 120, ...extra };
    if (setValue !== undefined) node.setValue = setValue;
    return node;
  },
  group(key: string, label: string | undefined, children: UiNode[], extra: Partial<UiNode> = {}): UiNode {
    const node: UiNode = { key, role: "AXGroup", children, ...extra };
    if (label !== undefined) node.label = label;
    return node;
  },
  row(key: string, label: string, selected: boolean, press: () => void, extra: Partial<UiNode> = {}): UiNode {
    return { key, role: "AXRow", label, selected, press, ...extra };
  },
  checkbox(key: string, label: string, checked: boolean, press: () => void, extra: Partial<UiNode> = {}): UiNode {
    return { key, role: "AXCheckBox", label, value: checked ? "1" : "0", press, ...extra };
  },
  toggle(key: string, label: string, on: boolean, press: () => void, extra: Partial<UiNode> = {}): UiNode {
    return { key, role: "AXCheckBox", subrole: "AXSwitch", label, value: on ? "1" : "0", press, ...extra };
  },
  radio(key: string, label: string, selected: boolean, press: () => void): UiNode {
    return { key, role: "AXRadioButton", label, value: selected ? "1" : "0", selected, press };
  },
};

/** Convenience constructors for common web nodes. */
export const web = {
  heading(key: string, text: string, level = 1): WebNode {
    return { key, tag: `h${level}`, role: "heading", name: text };
  },
  text(key: string, text: string): WebNode {
    return { key, tag: "p", name: text };
  },
  link(key: string, text: string, href: string, click: () => void): WebNode {
    return { key, tag: "a", role: "link", name: text, href, click };
  },
  button(key: string, text: string, click: (() => void) | undefined, extra: Partial<WebNode> = {}): WebNode {
    const node: WebNode = { key, tag: "button", role: "button", name: text, ...extra };
    if (click !== undefined) node.click = click;
    else node.disabled = true;
    return node;
  },
  input(key: string, label: string, value: string, input: (v: string) => void, extra: Partial<WebNode> = {}): WebNode {
    return { key, tag: "input", inputType: "text", name: label, value, input, ...extra };
  },
  textarea(key: string, label: string, value: string, input: (v: string) => void): WebNode {
    return { key, tag: "textarea", name: label, value, input, height: 80 };
  },
  select(key: string, label: string, value: string, options: readonly string[], input: (v: string) => void): WebNode {
    return {
      key,
      tag: "select",
      role: "combobox",
      name: label,
      value,
      input: (v) => {
        const match = options.find((o) => o.toLowerCase() === v.trim().toLowerCase());
        if (match !== undefined) input(match);
      },
      children: options.map((o, i) => ({ key: `${key}.opt${i}`, tag: "option", name: o, height: 0 })),
    };
  },
  checkbox(key: string, label: string, checked: boolean, toggle: () => void): WebNode {
    return { key, tag: "input", inputType: "checkbox", role: "checkbox", name: label, checked, click: toggle };
  },
  form(key: string, name: string, children: WebNode[], submit: () => void): WebNode {
    return { key, tag: "form", role: "form", name, children, submit };
  },
  section(key: string, name: string | undefined, children: WebNode[]): WebNode {
    const node: WebNode = { key, tag: "section", children };
    if (name !== undefined) node.name = name;
    return node;
  },
  row(key: string, cells: string[], click?: () => void): WebNode {
    const node: WebNode = {
      key,
      tag: "tr",
      role: "row",
      name: cells.join(" | "),
      children: cells.map((c, i) => ({ key: `${key}.c${i}`, tag: "td", role: "cell", name: c, height: 0 })),
    };
    if (click !== undefined) node.click = click;
    return node;
  },
};
