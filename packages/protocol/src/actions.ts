/**
 * Action model: what the agent asks the client to do, and how it went.
 *
 * Actions address elements by reference first and coordinates second (FR-09).
 * Every action carries an {@link ActionClass} and a {@link RiskCategory}
 * assigned server-side by the safety layer before it is sent.
 */
import { z } from "zod";
import { AxRef, BundleId, DomRef, DurationMs, Id, Point, Timestamp } from "./common.ts";

/** Upper bound on characters typed by one `type` action. */
export const MAX_TYPE_TEXT_CHARS = 10_000;
/** Upper bound on a `wait` action. */
export const MAX_WAIT_MS = 30_000;

/**
 * Where an action lands. Exactly one of three shapes:
 * - `{ ref }`: an AX element (preferred);
 * - `{ point }`: global display coordinates (fallback for canvas apps);
 * - `{ ref, fallbackPoint }`: an AX element, with coordinates to use if the
 *   ref can no longer be resolved.
 */
export const Target = z.union([
  z.strictObject({ ref: AxRef, fallbackPoint: Point }),
  z.strictObject({ ref: AxRef }),
  z.strictObject({ point: Point }),
]).meta({ id: "Target" });
export type Target = z.infer<typeof Target>;

/** Modifier key names. */
export const MODIFIER_KEYS = ["cmd", "ctrl", "alt", "shift", "fn"] as const;
/** Named non-character keys. Single printable characters are also valid key names. */
export const NAMED_KEYS = [
  "return",
  "enter",
  "tab",
  "space",
  "escape",
  "delete",
  "forwarddelete",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "pageup",
  "pagedown",
  "capslock",
  "f1",
  "f2",
  "f3",
  "f4",
  "f5",
  "f6",
  "f7",
  "f8",
  "f9",
  "f10",
  "f11",
  "f12",
  "f13",
  "f14",
  "f15",
  "f16",
  "f17",
  "f18",
  "f19",
  "f20",
] as const;

const namedKeySet = new Set<string>([...MODIFIER_KEYS, ...NAMED_KEYS]);

/**
 * A key name: a modifier (`cmd`, `ctrl`, `alt` = option, `shift`, `fn`), a
 * named key from {@link NAMED_KEYS}, or exactly one printable character
 * (lower-case letters for letter keys, e.g. `["cmd","s"]`).
 */
export const KeyName = z
  .string()
  .refine((k) => namedKeySet.has(k) || (Array.from(k).length === 1 && k.trim().length === 1), {
    message: "key must be a modifier, a named key or a single printable character",
  });
export type KeyName = z.infer<typeof KeyName>;

/** Mouse button. */
export const MouseButton = z.enum(["left", "right", "middle"]);
export type MouseButton = z.infer<typeof MouseButton>;

/** Click an element or point. */
export const ClickAction = z.object({
  type: z.literal("click"),
  target: Target,
  button: MouseButton.default("left"),
  clickCount: z.number().int().min(1).max(3).default(1),
  /** Modifiers held during the click, e.g. `["cmd"]`. */
  modifiers: z.array(KeyName).optional(),
});

/** Type text, optionally focusing a target and clearing it first. */
export const TypeAction = z.object({
  type: z.literal("type"),
  target: Target.optional(),
  text: z.string().max(MAX_TYPE_TEXT_CHARS),
  clearFirst: z.boolean().default(false),
});

/** Press one key chord: keys go down in order and up in reverse order. */
export const KeyAction = z.object({
  type: z.literal("key"),
  keys: z.array(KeyName).min(1).max(6),
  /** Press the chord this many times (e.g. arrow navigation). */
  repeat: z.number().int().min(1).max(50).optional(),
});

/** Scroll by points; positive `dy` moves the content towards its end (down), positive `dx` right. */
export const ScrollAction = z.object({
  type: z.literal("scroll"),
  target: Target.optional(),
  dx: z.number().default(0),
  dy: z.number().default(0),
});

/** Press at `from`, move to `to`, release. */
export const DragAction = z.object({
  type: z.literal("drag"),
  from: Target,
  to: Target,
  durationMs: z.number().int().min(0).max(5000).optional(),
});

/** Select a menu-bar item by title path, e.g. `["File", "Export…", "PDF"]`. */
export const MenuAction = z.object({
  type: z.literal("menu"),
  path: z.array(z.string().min(1)).min(1).max(8),
  /** App whose menu bar to use; defaults to the frontmost app. */
  bundleId: BundleId.optional(),
});

/** Launch or activate an application by bundle id (preferred) or display name. */
export const LaunchAction = z
  .object({
    type: z.literal("launch"),
    bundleId: BundleId.optional(),
    appName: z.string().min(1).optional(),
  })
  .refine((a) => a.bundleId !== undefined || a.appName !== undefined, {
    message: "launch requires bundleId or appName",
  });

/** Script language for {@link ScriptAction}. `shortcut`: source is a Shortcuts name; `url`: source is a URL to open. */
export const ScriptLanguage = z.enum(["applescript", "jxa", "shortcut", "url"]);
export type ScriptLanguage = z.infer<typeof ScriptLanguage>;

/** Script-level action (FR-10). Subject to workspace policy `allowScripts`. */
export const ScriptAction = z.object({
  type: z.literal("script"),
  language: ScriptLanguage,
  source: z.string().min(1).max(20_000),
  /** Optional text input passed to a Shortcut. */
  input: z.string().optional(),
});

/** Sleep for a fixed time. Prefer `settle`. */
export const WaitAction = z.object({
  type: z.literal("wait"),
  ms: z.number().int().min(0).max(MAX_WAIT_MS),
});

/** Wait until the screen has settled (FR-08), up to `timeoutMs`. */
export const SettleAction = z.object({
  type: z.literal("settle"),
  timeoutMs: z.number().int().min(0).max(MAX_WAIT_MS).optional(),
});

/** Navigate a tab (or a new tab) to a URL via the browser extension. */
export const BrowserNavigateAction = z.object({
  type: z.literal("browser.navigate"),
  url: z.string().min(1),
  tabId: z.number().int().optional(),
  newTab: z.boolean().optional(),
});

/** Click a DOM element via the browser extension. */
export const BrowserClickAction = z.object({
  type: z.literal("browser.click"),
  ref: DomRef,
  tabId: z.number().int().optional(),
});

/** Fill a DOM input/textarea/select/contenteditable via the browser extension. */
export const BrowserFillAction = z.object({
  type: z.literal("browser.fill"),
  ref: DomRef,
  value: z.string().max(MAX_TYPE_TEXT_CHARS),
  tabId: z.number().int().optional(),
  /** Press Enter / submit the enclosing form after filling. Treated as `submit` risk. */
  submit: z.boolean().optional(),
});

/** Discriminated union of every action the client can execute (discriminator: `type`). */
export const Action = z.discriminatedUnion("type", [
  ClickAction,
  TypeAction,
  KeyAction,
  ScrollAction,
  DragAction,
  MenuAction,
  LaunchAction,
  ScriptAction,
  WaitAction,
  SettleAction,
  BrowserNavigateAction,
  BrowserClickAction,
  BrowserFillAction,
]).meta({ id: "Action" });
export type Action = z.infer<typeof Action>;
/** Input shape of {@link Action} (defaults not yet applied). */
export type ActionInput = z.input<typeof Action>;
/** Action `type` discriminator values. */
export type ActionType = Action["type"];
/** Narrow {@link Action} by its `type`. */
export type ActionOf<T extends ActionType> = Extract<Action, { type: T }>;

/** All action type names. */
export const ACTION_TYPES = [
  "click",
  "type",
  "key",
  "scroll",
  "drag",
  "menu",
  "launch",
  "script",
  "wait",
  "settle",
  "browser.navigate",
  "browser.click",
  "browser.fill",
] as const satisfies readonly ActionType[];

/** Reversibility class of an action (safety section of the BRD). */
export const ActionClass = z.enum(["read", "reversible", "irreversible"]);
export type ActionClass = z.infer<typeof ActionClass>;

/** What kind of consequence an action has. */
export const RiskCategory = z.enum([
  "none",
  "send",
  "submit",
  "delete",
  "purchase",
  "publish",
  "settings_change",
  "credential",
  "payment",
]);
export type RiskCategory = z.infer<typeof RiskCategory>;

/** Risk categories that always trigger the confirmation pause (FR-14). */
export const CONFIRMATION_RISKS = [
  "send",
  "submit",
  "delete",
  "purchase",
  "publish",
  "settings_change",
] as const satisfies readonly RiskCategory[];

/**
 * Risk categories that are hard-blocked: the agent never performs them and
 * hands control to the user instead (passwords, card/bank numbers, payments).
 */
export const HARD_BLOCKED_RISKS = ["credential", "payment"] as const satisfies readonly RiskCategory[];

/** Default confirmation countdown in seconds (FR-14). */
export const DEFAULT_CONFIRMATION_SECONDS = 3;

/**
 * How a confirmation resolves:
 * - `countdown`: the action proceeds when the countdown elapses unless the user objects;
 * - `explicit`: the action proceeds only on an explicit approval (voice, click or key).
 */
export const ConfirmationMode = z.enum(["countdown", "explicit"]);
export type ConfirmationMode = z.infer<typeof ConfirmationMode>;

/** True if the risk category requires a confirmation pause. */
export function requiresConfirmation(risk: RiskCategory): boolean {
  return (CONFIRMATION_RISKS as readonly string[]).includes(risk);
}

/** True if the risk category is hard-blocked. */
export function isHardBlocked(risk: RiskCategory): boolean {
  return (HARD_BLOCKED_RISKS as readonly string[]).includes(risk);
}

/** Terminal status of an action. */
export const ActionStatus = z.enum(["ok", "failed", "blocked", "cancelled", "timeout"]);
export type ActionStatus = z.infer<typeof ActionStatus>;

/** Machine-readable failure reasons for {@link ActionError}. */
export const ActionErrorCode = z.enum([
  "target_not_found",
  "target_disabled",
  "target_offscreen",
  "secure_field",
  "app_blocked",
  "app_not_found",
  "menu_not_found",
  "permission_denied",
  "policy_denied",
  "user_takeover",
  "user_denied",
  "settle_timeout",
  "script_error",
  "extension_unavailable",
  "unsupported",
  "invalid_action",
  "internal",
]);
export type ActionErrorCode = z.infer<typeof ActionErrorCode>;

/** Error detail for non-`ok` action results. Must not contain screen content. */
export const ActionError = z.object({
  code: ActionErrorCode,
  message: z.string().max(500),
});
export type ActionError = z.infer<typeof ActionError>;

/** Shared shape of an action result (also embedded in `action.result`). */
export const ActionResultBody = z.object({
  actionId: Id,
  status: ActionStatus,
  error: ActionError.optional(),
  /** Time from receipt of `action.request` (or confirmation) to input dispatched. */
  latencyMs: DurationMs,
  /** When the screen settled after the action, if settle detection ran. */
  settledAt: Timestamp.optional(),
  /** How the target was resolved: by ref, by fallback point or by point. */
  resolvedBy: z.enum(["ref", "fallbackPoint", "point", "dom", "none"]).optional(),
});
export type ActionResultBody = z.infer<typeof ActionResultBody>;
