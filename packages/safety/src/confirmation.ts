/**
 * Confirmation policy engine (FR-14).
 *
 * Decides whether an action needs the confirmation pause, in which mode and
 * for how long, and builds the spoken prompt. Rules:
 *
 * - irreversible actions always confirm; the floor is a
 *   {@link DEFAULT_CONFIRMATION_SECONDS}-second countdown plus a spoken prompt;
 * - workspace policy and per-app rules can only make this stricter (longer
 *   countdown, explicit approval); no configuration can shorten the floor or
 *   switch confirmation off for an irreversible action;
 * - credential and payment actions are hard-blocked: no policy turns them
 *   into something confirmable;
 * - actions whose arguments derive from flagged on-screen text require an
 *   explicit approval, whatever their class.
 */
import {
  DEFAULT_CONFIRMATION_SECONDS,
  isHardBlocked,
  requiresConfirmation,
  type ActionClass,
  type AppContext,
  type ConfirmationMode,
  type Lang,
  type Policy,
  type RiskCategory,
} from "@freefall/protocol";
import { bundleIdMatches } from "./apps.ts";

/** Hard upper bound on a countdown (matches the protocol's policy schema). */
export const MAX_CONFIRMATION_SECONDS = 30;

/** Per-app confirmation rule. Can only add strictness. */
export interface AppConfirmationRule {
  /** Exact bundle id or a prefix pattern ending in `*` (`com.bank.*`). */
  bundleId: string;
  /** Restrict the rule to these risk categories; omitted = every confirmable action in the app. */
  risks?: readonly RiskCategory[];
  /** Minimum mode. `explicit` forces a spoken/clicked "yes". */
  mode?: ConfirmationMode;
  /** Minimum countdown in seconds. */
  seconds?: number;
  /** Also confirm reversible actions in this app (never `read` ones). */
  confirmReversible?: boolean;
}

/** Input to {@link resolveConfirmation}. */
export interface ConfirmationInput {
  actionClass: ActionClass;
  riskCategory: RiskCategory;
  /** Workspace policy; only its `confirmation` part is read. */
  policy?: Pick<Policy, "confirmation"> | undefined;
  app?: AppContext | undefined;
  appRules?: readonly AppConfirmationRule[] | undefined;
  /** The action's arguments derive from text read on screen since the last user instruction. */
  derivedFromScreenText?: boolean | undefined;
  /** That text was flagged by the injection detector. */
  injectionFlagged?: boolean | undefined;
  /** The user's instruction does not clearly ask for this irreversible action. */
  intentUnclear?: boolean | undefined;
}

/** Output of {@link resolveConfirmation}. */
export interface ConfirmationDecision {
  /** True when the confirmation pause is needed. Always false for hard-blocked actions (they never run). */
  required: boolean;
  /** True when the action must not run at all (credential/payment). */
  hardBlocked: boolean;
  mode: ConfirmationMode;
  /** Countdown seconds; 0 when no confirmation is needed. */
  seconds: number;
  /** Why, most important first. */
  reasons: string[];
}

/** The stricter of two modes (`explicit` beats `countdown`). */
export function stricterMode(a: ConfirmationMode, b: ConfirmationMode): ConfirmationMode {
  return a === "explicit" || b === "explicit" ? "explicit" : "countdown";
}

function clampSeconds(seconds: number): number {
  if (!Number.isFinite(seconds)) return DEFAULT_CONFIRMATION_SECONDS;
  return Math.min(MAX_CONFIRMATION_SECONDS, Math.max(DEFAULT_CONFIRMATION_SECONDS, Math.ceil(seconds)));
}

/**
 * Resolve the confirmation behaviour for a classified action.
 *
 * The result is monotone: adding policy overrides, app rules or risk flags
 * can only lengthen the countdown or switch to explicit approval.
 */
export function resolveConfirmation(input: ConfirmationInput): ConfirmationDecision {
  const { actionClass, riskCategory } = input;
  const reasons: string[] = [];

  if (isHardBlocked(riskCategory)) {
    return {
      required: false,
      hardBlocked: true,
      mode: "explicit",
      seconds: 0,
      reasons: [`${riskCategory} actions are never executed; control goes back to the user`],
    };
  }

  const matchingRules = (input.appRules ?? []).filter(
    (r) => input.app !== undefined && bundleIdMatches(r.bundleId, input.app.bundleId) && (r.risks === undefined || r.risks.includes(riskCategory)),
  );

  let required = false;
  if (actionClass === "irreversible") {
    required = true;
    reasons.push("irreversible actions always pause for confirmation");
  } else if (requiresConfirmation(riskCategory)) {
    // Defence in depth: a confirmable risk category confirms even if the class was mislabelled.
    required = true;
    reasons.push(`risk category "${riskCategory}" always pauses for confirmation`);
  }

  let mode: ConfirmationMode = "countdown";
  let seconds = DEFAULT_CONFIRMATION_SECONDS;

  if (input.injectionFlagged === true && actionClass !== "read") {
    required = true;
    mode = "explicit";
    reasons.push("the action uses on-screen text that was flagged as a possible prompt injection");
  } else if (input.derivedFromScreenText === true && actionClass === "irreversible") {
    mode = "explicit";
    reasons.push("an irreversible action derived from on-screen text needs an explicit yes");
  }
  if (input.intentUnclear === true && actionClass === "irreversible") {
    mode = "explicit";
    reasons.push("the instruction does not clearly ask for this irreversible action");
  }
  if (actionClass === "reversible" && matchingRules.some((r) => r.confirmReversible === true)) {
    required = true;
    reasons.push("app rule confirms reversible actions in this app");
  }

  if (!required) {
    return { required: false, hardBlocked: false, mode: "countdown", seconds: 0, reasons: ["no confirmation needed"] };
  }

  const confirmation = input.policy?.confirmation;
  if (confirmation !== undefined) {
    mode = stricterMode(mode, confirmation.defaultMode);
    seconds = Math.max(seconds, confirmation.defaultSeconds);
    for (const override of confirmation.overrides) {
      if (override.riskCategory !== riskCategory) continue;
      mode = stricterMode(mode, override.mode);
      seconds = Math.max(seconds, override.seconds);
      reasons.push(`workspace override for "${riskCategory}"`);
    }
  }
  for (const rule of matchingRules) {
    if (rule.mode !== undefined) mode = stricterMode(mode, rule.mode);
    if (rule.seconds !== undefined) seconds = Math.max(seconds, rule.seconds);
    if (rule.mode !== undefined || rule.seconds !== undefined) reasons.push(`app rule for ${rule.bundleId}`);
  }

  return { required: true, hardBlocked: false, mode, seconds: clampSeconds(seconds), reasons };
}

/**
 * Sanitise a workspace confirmation policy so it cannot weaken the floor:
 * seconds are raised to at least {@link DEFAULT_CONFIRMATION_SECONDS} and
 * overrides for hard-blocked categories (which cannot be confirmed at all)
 * are dropped. Returns the sanitised policy and what was changed.
 */
export function sanitizeConfirmationPolicy(confirmation: Policy["confirmation"]): { confirmation: Policy["confirmation"]; adjustments: string[] } {
  const adjustments: string[] = [];
  const defaultSeconds = clampSeconds(confirmation.defaultSeconds);
  if (defaultSeconds !== confirmation.defaultSeconds) adjustments.push(`defaultSeconds raised from ${confirmation.defaultSeconds} to ${defaultSeconds}`);
  const overrides = [];
  for (const o of confirmation.overrides) {
    if (isHardBlocked(o.riskCategory)) {
      adjustments.push(`override for "${o.riskCategory}" dropped: hard-blocked actions cannot be made confirmable`);
      continue;
    }
    const seconds = clampSeconds(o.seconds);
    if (seconds !== o.seconds) adjustments.push(`override for "${o.riskCategory}" raised from ${o.seconds} to ${seconds} seconds`);
    overrides.push({ ...o, seconds });
  }
  return { confirmation: { defaultMode: confirmation.defaultMode, defaultSeconds, overrides }, adjustments };
}

const RISK_PHRASES: Readonly<Record<RiskCategory, Record<Lang, string>>> = {
  none: { en: "do this", tr: "bunu yapmak" },
  send: { en: "send this", tr: "bunu göndermek" },
  submit: { en: "submit this", tr: "bunu onaylayıp göndermek" },
  delete: { en: "delete this", tr: "bunu silmek" },
  purchase: { en: "make this purchase", tr: "bu satın alma işlemini yapmak" },
  publish: { en: "publish this", tr: "bunu yayınlamak" },
  settings_change: { en: "change this setting", tr: "bu ayarı değiştirmek" },
  credential: { en: "enter credentials", tr: "kimlik bilgisi girmek" },
  payment: { en: "make this payment", tr: "bu ödemeyi yapmak" },
};

/** Options for {@link buildConfirmationPrompt}. */
export interface ConfirmationPromptInput {
  riskCategory: RiskCategory;
  mode: ConfirmationMode;
  seconds: number;
  lang: Lang;
  /** Short planner-written description of the step; spoken verbatim when given (never screen text). */
  description?: string | undefined;
}

/**
 * Build the spoken confirmation prompt (FR-14: countdown plus spoken prompt).
 * Countdown mode tells the user how to stop; explicit mode asks for a yes.
 */
export function buildConfirmationPrompt(input: ConfirmationPromptInput): string {
  const what = RISK_PHRASES[input.riskCategory][input.lang];
  const detail = input.description !== undefined && input.description.trim() !== "" ? input.description.trim().replace(/[.!?]+$/, "") : undefined;
  if (input.lang === "tr") {
    const head = detail !== undefined ? `Şunu yapmak üzereyim: ${detail}.` : `Şimdi ${what} üzereyim.`;
    return input.mode === "explicit"
      ? `${head} Devam etmem için "evet" deyin, iptal için "hayır".`
      : `${head} ${input.seconds} saniye içinde devam edeceğim; durdurmak için "dur" deyin.`;
  }
  const head = detail !== undefined ? `I'm about to: ${detail}.` : `I'm about to ${what}.`;
  return input.mode === "explicit"
    ? `${head} Say "yes" to go ahead or "no" to cancel.`
    : `${head} Going ahead in ${input.seconds} seconds; say "stop" to cancel.`;
}
