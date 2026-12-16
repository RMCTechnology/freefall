/**
 * Action classification (BRD "Action classes", FR-14).
 *
 * Every action is classed as `read`, `reversible` or `irreversible` and given
 * a {@link RiskCategory}. The classifier is deterministic, synchronous and
 * conservative:
 *
 * - unknown actions are at least `reversible`;
 * - anything that may send, submit, delete, buy, publish or change settings
 *   is `irreversible`, including ambiguous cases (a bare Return with unknown
 *   focus, a script that is not provably read-only);
 * - credential and payment actions carry a {@link HardBlock}.
 *
 * Labels are matched in English and Turkish (see `lexicon.ts`). Labels and
 * context come from the screen and are treated strictly as data.
 */
import type { Action, ActionClass, ActionOf, AppContext, RiskCategory, TargetInfo } from "@freefall/protocol";
import { isBrowserApp, isFinderApp, isMailApp, isMessagingApp, isReturnSafeApp, isSettingsApp, isTerminalApp } from "./apps.ts";
import { findInputHardBlock, hardBlock, isCaptchaText, type HardBlock } from "./hard-blocks.ts";
import {
  AFFIRMATIVE_LABELS,
  CANCEL_WORDS,
  CANCELLABLE_COMMITMENTS,
  DRAFT_OPENER_LABELS,
  LABEL_LEXICON,
  LABEL_RISK_PRIORITY,
  NEGATION_PREFIXES,
  PAYMENT_CONTEXT,
  SAFE_EXACT_LABELS,
  SEARCH_CONTEXT,
  SETTINGS_CONTEXT,
  TRADE_VERBS,
  TRADING_CONTEXT,
  type LabelRisk,
} from "./lexicon.ts";
import { isListLike, isMultilineInput, isPressable, isSearchField, isSubmitControl, isTextInput, isToggle, normalizeRole } from "./roles.ts";
import { classifyScript, classifyUrl } from "./scripts.ts";
import { findPhrase, matchAny, phrases, tokenize } from "./text.ts";

/** What the classifier knows about the surroundings of an action. All fields optional. */
export interface ClassifyContext {
  /** Frontmost app. */
  app?: AppContext | undefined;
  /** Element the action lands on (from `PerceptionStore.describeTarget`). */
  target?: TargetInfo | undefined;
  /** Element holding keyboard focus (for `key` and untargeted `type`); falls back to `target`. */
  focused?: TargetInfo | undefined;
  /** Destination element of a `drag`. */
  dropTarget?: TargetInfo | undefined;
  /**
   * The planner's own description of the step ("Click the Send button").
   * Used as a label of last resort when the target is unknown or unlabelled
   * (icon buttons, coordinate clicks on canvas apps).
   */
  description?: string | undefined;
}

/** Result of {@link classifyAction}. */
export interface ActionClassification {
  actionClass: ActionClass;
  riskCategory: RiskCategory;
  /** Human-readable, content-light explanations of the decision, most important first. */
  reasons: string[];
  /** Stable id of the rule that decided, e.g. `label.send`, `key.cmd_return`. */
  ruleId: string;
  /** Present when the action is hard-blocked (never executed). */
  hardBlock?: HardBlock;
}

const result = (actionClass: ActionClass, riskCategory: RiskCategory, ruleId: string, reason: string): ActionClassification => ({
  actionClass,
  riskCategory,
  ruleId,
  reasons: [reason],
});

const irreversible = (risk: RiskCategory, ruleId: string, reason: string): ActionClassification => result("irreversible", risk, ruleId, reason);
const reversible = (ruleId: string, reason: string): ActionClassification => result("reversible", "none", ruleId, reason);
const read = (ruleId: string, reason: string): ActionClassification => result("read", "none", ruleId, reason);

/* ------------------------------------------------------------------ */
/* Labels                                                              */
/* ------------------------------------------------------------------ */

/** Outcome of classifying a label. */
export interface LabelClassification {
  /** `safe`: the label backs out or is known harmless. `risk`: it commits something. `unknown`: no signal. */
  kind: "safe" | "risk" | "unknown";
  risk?: LabelRisk;
  /** True when the risk is a trade (payment category, trade block). */
  trade?: boolean;
  /** Lexicon phrase that matched (folded form). */
  matched?: string;
}

/** Context for {@link classifyLabel}. */
export interface LabelContext {
  app?: AppContext | undefined;
  /** Text near the element (window title, dialog text, form heading). */
  context?: string | undefined;
  /** Where the element came from. */
  source?: TargetInfo["source"] | undefined;
}

const DONT_SAVE = phrases(["dont save", "do not save", "kaydetme", "kaydetmeyin", "kaydetmeden kapat", "close without saving", "delete anyway", "discard"]);

/** Payment-lexicon phrases that name a trade rather than a payment. */
const TRADE_PHRASE = /\b(?:trade|shares|stock|crypto|bid|emir|emri|hisse|alim|satim|teklif)\b/;

function contextTokens(ctx: LabelContext): string[] {
  const parts = [ctx.context, ctx.app?.name, ctx.app?.windowTitle].filter((p): p is string => p !== undefined && p !== "");
  return tokenize(parts.join(" "));
}

function topRisk(tokens: readonly string[]): { risk: LabelRisk; matched: string } | undefined {
  for (const risk of LABEL_RISK_PRIORITY) {
    const hit = matchAny(tokens, LABEL_LEXICON[risk]);
    if (hit) return { risk, matched: hit.source };
  }
  return undefined;
}

/**
 * Infer what pressing a control with this label does. English and Turkish.
 *
 * Examples: `Send`/`Gönder` -> send; `Delete`/`Sil` -> delete; `Buy now`/
 * `Satın al` -> purchase; `Pay`/`Öde` -> payment; `Publish`/`Yayınla`,
 * `Post`/`Paylaş` -> publish; `Submit`/`Onayla` -> submit; `Cancel`/`İptal`
 * -> safe; `Cancel subscription` -> submit; `OK` in a dialog about deleting
 * -> delete (inherited from context).
 */
export function classifyLabel(label: string | undefined, ctx: LabelContext = {}): LabelClassification {
  if (label === undefined) return { kind: "unknown" };
  const tokens = tokenize(label);
  if (tokens.length === 0) return { kind: "unknown" };
  const joined = tokens.join(" ");
  const ctxTokens = contextTokens(ctx);
  const paymentContext = matchAny(ctxTokens, PAYMENT_CONTEXT) !== undefined;
  const tradingContext = matchAny(ctxTokens, TRADING_CONTEXT) !== undefined;

  // "Don't Save" discards work even though it starts with a negation.
  const dontSave = matchAny(tokens, DONT_SAVE);
  if (dontSave) return { kind: "risk", risk: "delete", matched: dontSave.source };

  // Trades: buy/sell verbs on a trading surface.
  if (tradingContext) {
    const verb = matchAny(tokens, TRADE_VERBS);
    if (verb && !SAFE_EXACT_LABELS.has(joined)) return { kind: "risk", risk: "payment", trade: true, matched: verb.source };
  }

  // Generic affirmatives commit whatever the dialog is about.
  if (AFFIRMATIVE_LABELS.has(joined)) {
    if (paymentContext) return { kind: "risk", risk: "payment", matched: joined };
    const inherited = topRisk(tokenize(ctx.context ?? ""));
    if (inherited) return { kind: "risk", risk: inherited.risk, matched: inherited.matched };
    return { kind: "unknown" };
  }

  if (SAFE_EXACT_LABELS.has(joined)) return { kind: "safe" };

  // "Cancel" backs out, unless it cancels a commitment ("Cancel subscription", "Siparişi iptal et").
  if (tokens.some((t) => CANCEL_WORDS.has(t))) {
    if (matchAny(tokens, CANCELLABLE_COMMITMENTS)) return { kind: "risk", risk: "submit", matched: "cancel commitment" };
    const rest = topRisk(tokens.filter((t) => !CANCEL_WORDS.has(t)));
    if (rest === undefined) return { kind: "safe" };
    return { kind: "risk", risk: rest.risk, matched: rest.matched };
  }
  if (NEGATION_PREFIXES.some((p) => findPhrase(tokens, p) === 0)) return { kind: "safe" };

  // Reply/Forward only open a draft in native mail clients; "Forward" in browser chrome is navigation.
  if (DRAFT_OPENER_LABELS.has(joined)) {
    if (isMailApp(ctx.app)) return { kind: "safe" };
    if (joined === "forward" && isBrowserApp(ctx.app) && ctx.source === "ax") return { kind: "safe" };
  }

  const hit = topRisk(tokens);
  if (hit === undefined) return { kind: "unknown" };

  // A submit/send on a payment surface is a payment ("Gönder" in a transfer form, "Confirm" at checkout).
  if (paymentContext && (hit.risk === "submit" || hit.risk === "send")) {
    return { kind: "risk", risk: "payment", matched: hit.matched };
  }
  if (hit.risk === "payment" && TRADE_PHRASE.test(hit.matched)) return { kind: "risk", risk: "payment", trade: true, matched: hit.matched };
  return { kind: "risk", risk: hit.risk, matched: hit.matched };
}

function fromLabelRisk(label: LabelClassification, rulePrefix: string, what: string): ActionClassification {
  const risk = label.risk!;
  const c = irreversible(risk, `${rulePrefix}.${label.trade ? "trade" : risk}`, `${what} matches "${label.matched ?? risk}" (${label.trade ? "trade" : risk})`);
  if (risk === "payment") c.hardBlock = hardBlock(label.trade ? "trade" : "payment");
  return c;
}

/* ------------------------------------------------------------------ */
/* Per-action rules                                                    */
/* ------------------------------------------------------------------ */

function isSettingsSurface(ctx: ClassifyContext): boolean {
  if (isSettingsApp(ctx.app)) return true;
  const tokens = tokenize([ctx.target?.context, ctx.app?.windowTitle].filter(Boolean).join(" "));
  return matchAny(tokens, SETTINGS_CONTEXT) !== undefined;
}

const CONTENT_ROLES = new Set(["row", "cell", "statictext", "text", "heading", "paragraph", "listitem", "article", "gridcell", "treeitem", "p", "li", "td", "tr", "h1", "h2", "h3"]);

/**
 * True if a labelled target is content (an email row, a paragraph, a long
 * link) rather than a command. Content labels are attacker-controlled and
 * arbitrary, so their words say nothing about what a click does: clicking a
 * message whose subject is "Delete your account" only opens it.
 */
function looksLikeContent(target: TargetInfo): boolean {
  const role = normalizeRole(target.role);
  const length = tokenize(target.label ?? "").length;
  if (role === "button" || role === "menuitem" || role === "menubutton" || isSubmitControl(target)) return false;
  if (CONTENT_ROLES.has(role)) return length > 4;
  if (role === "link" || role === "a") return length > 6;
  return length > 8;
}

/** Classify a press (click, Return/Space on a focused control) on `target`. */
function classifyPress(target: TargetInfo | undefined, ctx: ClassifyContext, rulePrefix: string): ActionClassification {
  const labelCtx: LabelContext = { app: ctx.app, context: target?.context, source: target?.source };
  const hasLabel = target?.label !== undefined && target.label.trim() !== "";

  if (target !== undefined && isTextInput(target)) {
    return reversible(`${rulePrefix}.focus_field`, "focuses a text field");
  }

  if (hasLabel && looksLikeContent(target!)) {
    return reversible(`${rulePrefix}.content`, "target is a content item (row, text or long link), not a command");
  }

  if (hasLabel) {
    const label = classifyLabel(target!.label, labelCtx);
    if (label.kind === "risk") return fromLabelRisk(label, `${rulePrefix}.label`, "target label");
    if (target !== undefined && isToggle(target) && isSettingsSurface(ctx)) {
      return irreversible("settings_change", `${rulePrefix}.settings_toggle`, "changes a control on a settings surface");
    }
    if (isSubmitControl(target)) {
      if (matchAny(tokenize(target!.label ?? ""), SEARCH_CONTEXT)) return reversible(`${rulePrefix}.search_submit`, "submits a search");
      if (label.kind !== "safe") return irreversible("submit", `${rulePrefix}.submit_control`, "presses a form submit control");
    }
    return reversible(`${rulePrefix}.plain`, label.kind === "safe" ? "target label is a known safe control" : "no risky semantics in target label");
  }

  // No usable label: fall back to structure, then to the planner's description.
  if (target !== undefined && isToggle(target) && isSettingsSurface(ctx)) {
    return irreversible("settings_change", `${rulePrefix}.settings_toggle`, "changes a control on a settings surface");
  }
  if (isSubmitControl(target)) return irreversible("submit", `${rulePrefix}.submit_control`, "presses a form submit control");
  if (ctx.description !== undefined) {
    const label = classifyLabel(ctx.description, labelCtx);
    if (label.kind === "risk") return fromLabelRisk(label, `${rulePrefix}.description`, "step description");
  }
  return reversible(`${rulePrefix}.unlabelled`, target === undefined ? "target unknown; treated as reversible" : "unlabelled target; treated as reversible");
}

const MODIFIER_ORDER = ["cmd", "ctrl", "alt", "shift", "fn"] as const;

/** Canonical chord, e.g. `cmd+shift+delete`. `enter` is normalised to `return`. */
export function canonicalChord(keys: readonly string[]): { mods: Set<string>; mains: string[]; chord: string } {
  const lower = keys.map((k) => {
    const key = k.toLowerCase();
    if (key === "enter") return "return";
    if (key === "option" || key === "opt") return "alt";
    if (key === "command" || key === "meta") return "cmd";
    if (key === "control") return "ctrl";
    if (key === "backspace") return "delete";
    if (key === "esc") return "escape";
    return key;
  });
  const mods = new Set(lower.filter((k) => (MODIFIER_ORDER as readonly string[]).includes(k)));
  const mains = lower.filter((k) => !mods.has(k));
  const chord = [...MODIFIER_ORDER.filter((m) => mods.has(m)), ...mains].join("+");
  return { mods, mains, chord };
}

function classifyReturn(mods: Set<string>, ctx: ClassifyContext): ActionClassification {
  const focus = ctx.focused ?? ctx.target;
  const committing = mods.has("cmd") || mods.has("ctrl");

  if (committing) {
    if (isMailApp(ctx.app) || isMessagingApp(ctx.app)) return irreversible("send", "key.cmd_return", "cmd/ctrl+Return sends the message");
    return irreversible("submit", "key.cmd_return", "cmd/ctrl+Return commits the current form or message");
  }
  if (mods.has("shift") || mods.has("alt")) {
    return reversible("key.soft_return", "shift/option+Return inserts a line break");
  }

  // Bare Return.
  if (focus !== undefined && !isTextInput(focus) && (isPressable(focus) || isToggle(focus))) {
    return classifyPress(focus, ctx, "key.return_press");
  }
  if (isTerminalApp(ctx.app)) return irreversible("submit", "key.return_terminal", "Return runs a command in a terminal");
  if (isSearchField(focus)) return reversible("key.return_search", "Return in a search or address field");
  if (isMessagingApp(ctx.app)) return irreversible("send", "key.return_messaging", "Return sends the message in a chat app");
  if (isReturnSafeApp(ctx.app)) return reversible("key.return_safe_app", "Return does not commit anything external in this app");
  if (focus !== undefined && isMultilineInput(focus)) return reversible("key.return_newline", "Return inserts a newline in a text area");
  if (isMailApp(ctx.app) && focus !== undefined && isTextInput(focus)) return reversible("key.return_mail_field", "Return moves between compose fields");
  if (focus !== undefined && isTextInput(focus)) {
    const payment = matchAny(tokenize([focus.context, ctx.app?.windowTitle].filter(Boolean).join(" ")), PAYMENT_CONTEXT);
    if (payment) {
      const c = irreversible("payment", "key.return_payment_form", "Return submits a payment form");
      c.hardBlock = hardBlock("payment");
      return c;
    }
    return irreversible("submit", "key.return_form", "Return submits the enclosing form");
  }
  if (focus !== undefined && isListLike(focus)) return reversible("key.return_list", "Return opens or edits the selected item");
  return irreversible("submit", "key.return_unknown", "Return with unknown focus may send or submit");
}

function classifyDeleteKey(mods: Set<string>, ctx: ClassifyContext): ActionClassification {
  const focus = ctx.focused ?? ctx.target;
  const textFocus = focus !== undefined && isTextInput(focus);
  if (mods.has("cmd") && (mods.has("shift") || mods.has("alt"))) {
    return irreversible("delete", "key.cmd_shift_delete", "empties the Trash, deletes immediately or clears data");
  }
  if (mods.has("cmd")) {
    if (isFinderApp(ctx.app) && !textFocus) return irreversible("delete", "key.cmd_delete", "cmd+Delete moves the selection to the Trash");
    if (textFocus) return reversible("key.cmd_delete_text", "cmd+Delete deletes text to the start of the line");
    return irreversible("delete", "key.cmd_delete", "cmd+Delete deletes the selection");
  }
  if (textFocus) return reversible("key.delete_text", "Delete edits text");
  return irreversible("delete", "key.delete_selection", "Delete outside a text field may delete the selected item");
}

function classifyKey(action: ActionOf<"key">, ctx: ClassifyContext): ActionClassification {
  const { mods, mains, chord } = canonicalChord(action.keys);
  if (mains.includes("return")) return classifyReturn(mods, ctx);
  if (mains.includes("delete") || mains.includes("forwarddelete")) return classifyDeleteKey(mods, ctx);

  const focus = ctx.focused ?? ctx.target;
  if (mains.includes("space") && mods.size === 0 && focus !== undefined && !isTextInput(focus) && (isPressable(focus) || isToggle(focus))) {
    return classifyPress(focus, ctx, "key.space_press");
  }
  if (chord === "cmd+shift+d" && isMailApp(ctx.app)) return irreversible("send", "key.mail_send", "cmd+shift+D sends the message in Mail");
  if (chord === "cmd+shift+q" || chord === "cmd+alt+shift+q") {
    return irreversible("settings_change", "key.logout", "logs the user out and closes all apps");
  }
  if (chord === "cmd+ctrl+alt+eject" || chord === "cmd+ctrl+eject" || chord === "cmd+alt+ctrl+power") {
    return irreversible("settings_change", "key.shutdown", "restarts or shuts down the computer");
  }
  if (chord === "cmd+alt+shift+escape") return irreversible("delete", "key.force_quit", "force-quits the frontmost app");
  return reversible("key.plain", "key press without send/delete semantics");
}

function classifyTypedNewline(ctx: ClassifyContext): ActionClassification | undefined {
  const field = ctx.target ?? ctx.focused;
  if (isTerminalApp(ctx.app)) return irreversible("submit", "type.newline_terminal", "typed newline runs a command in a terminal");
  if (isSearchField(field)) return undefined;
  if (isMessagingApp(ctx.app)) return irreversible("send", "type.newline_messaging", "typed newline sends the message in a chat app");
  if (field !== undefined && isMultilineInput(field)) return undefined;
  if (isReturnSafeApp(ctx.app)) return undefined;
  if (isMailApp(ctx.app) && field !== undefined && isTextInput(field)) return undefined;
  return irreversible("submit", "type.newline_submit", "typed newline may submit the form or send the message");
}

function classifyDrag(ctx: ClassifyContext): ActionClassification {
  const drop = ctx.dropTarget;
  if (drop?.label !== undefined) {
    const tokens = tokenize(drop.label);
    const trash = matchAny(tokens, phrases(["trash", "bin", "recycle bin", "cop sepeti", "cop kutusu", "cop"]));
    if (trash) return irreversible("delete", "drag.to_trash", "drags the item to the Trash");
  }
  if (ctx.description !== undefined) {
    const label = classifyLabel(ctx.description, { app: ctx.app });
    if (label.kind === "risk" && label.risk === "delete") return irreversible("delete", "drag.description", "step description says the drag deletes");
  }
  return reversible("drag.plain", "drag and drop");
}

function classifyMenu(action: ActionOf<"menu">, ctx: ClassifyContext): ActionClassification {
  const path = action.path;
  const candidates = path.length > 1 ? path.slice(1) : path;
  const labelCtx: LabelContext = { app: ctx.app, context: path.join(" > "), source: "ax" };
  // The last element is the item actually chosen; a "safe" verdict there wins over its parents.
  const last = classifyLabel(candidates[candidates.length - 1], { ...labelCtx, context: undefined });
  if (last.kind === "safe") return reversible("menu.safe", "menu item is a known safe command");
  let best: LabelClassification | undefined;
  for (const item of candidates) {
    const c = item === candidates[candidates.length - 1] ? last : classifyLabel(item, { ...labelCtx, context: undefined });
    if (c.kind !== "risk") continue;
    if (best === undefined || LABEL_RISK_PRIORITY.indexOf(c.risk!) < LABEL_RISK_PRIORITY.indexOf(best.risk!)) best = c;
  }
  if (best) return fromLabelRisk(best, "menu", "menu path");
  return reversible("menu.plain", "menu command without send/delete semantics");
}

/**
 * Classify one action.
 *
 * @param action  The proposed action (already validated against the protocol schema).
 * @param context What is known about the target, focus and app. Missing
 *                information never makes the result less strict.
 */
export function classifyAction(action: Action, context: ClassifyContext = {}): ActionClassification {
  const inputBlock = findInputHardBlock(action, context);
  if (inputBlock) {
    const c = irreversible(inputBlock.riskCategory, inputBlock.ruleId, inputBlock.reason);
    c.hardBlock = inputBlock;
    return c;
  }

  switch (action.type) {
    case "scroll":
      return read("scroll", "scrolling only changes the view");
    case "wait":
    case "settle":
      return read(action.type, "waiting does not change anything");
    case "click":
      return classifyPress(context.target, context, "click");
    case "browser.click":
      return classifyPress(context.target, context, "browser_click");
    case "type": {
      if (/[\r\n]/.test(action.text)) {
        const newline = classifyTypedNewline(context);
        if (newline) return newline;
      }
      return reversible("type.plain", "typing text is undoable");
    }
    case "browser.fill": {
      if (action.submit === true) {
        if (isSearchField(context.target)) return reversible("browser_fill.search_submit", "submits a search");
        const payment = matchAny(tokenize(context.target?.context ?? ""), PAYMENT_CONTEXT);
        if (payment) {
          const c = irreversible("payment", "browser_fill.payment_submit", "submits a payment form");
          c.hardBlock = hardBlock("payment");
          return c;
        }
        return irreversible("submit", "browser_fill.submit", "fills and submits a form");
      }
      if (context.target !== undefined && isToggle(context.target) && isSettingsSurface(context)) {
        return irreversible("settings_change", "browser_fill.settings", "changes a control on a settings surface");
      }
      return reversible("browser_fill.plain", "filling a field is undoable");
    }
    case "key":
      return classifyKey(action, context);
    case "drag":
      return classifyDrag(context);
    case "menu":
      return classifyMenu(action, context);
    case "launch":
      return reversible("launch", "launching or activating an app");
    case "script": {
      const s = classifyScript(action);
      const c = result(s.actionClass, s.riskCategory, s.ruleId, s.reason);
      if (s.riskCategory === "payment") c.hardBlock = hardBlock("payment");
      if (s.riskCategory === "credential") c.hardBlock = hardBlock("credential_app");
      return c;
    }
    case "browser.navigate": {
      const u = classifyUrl(action.url);
      const c = result(u.actionClass, u.riskCategory, u.ruleId.replace(/^url\./, "navigate."), u.reason);
      if (u.riskCategory === "payment") c.hardBlock = hardBlock("payment");
      return c;
    }
    default: {
      // Unknown action types (future protocol versions) are never treated as harmless.
      const unknown: { type: string } = action;
      return irreversible("submit", "unknown_action", `unknown action type "${unknown.type}"`);
    }
  }
}

/** The hard block for an action, if any (shorthand for `classifyAction(...).hardBlock`). */
export function checkHardBlock(action: Action, context: ClassifyContext = {}): HardBlock | undefined {
  return classifyAction(action, context).hardBlock;
}

/** True when a CAPTCHA is visible in the given text (re-exported convenience for perception/agent-core). */
export function mentionsCaptcha(text: string | undefined): boolean {
  return isCaptchaText(text);
}
