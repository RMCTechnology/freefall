/**
 * The action gate: every planned action passes through here before it can
 * reach the screen.
 *
 *   classify -> hard-block check -> guard (deterministic fast path, then the
 *   optional injected guard within a latency budget) -> confirmation policy
 *
 * Invariants enforced here regardless of what an injected guard answers:
 * - a hard block or a deterministic block is final;
 * - an irreversible action is never dispatched without a confirmation;
 * - an action derived from injection-flagged screen text needs an explicit yes;
 * - if the injected guard overruns its budget or fails, irreversible actions
 *   are blocked and read/reversible ones fall back to the deterministic verdict.
 */
import {
  DEFAULT_CONFIRMATION_SECONDS,
  type Action,
  type ActionClass,
  type ActionGuard,
  type AppContext,
  type ConfirmationMode,
  type GuardDecision,
  type GuardInput,
  type Lang,
  type Policy,
  type RiskCategory,
  type TargetInfo,
} from "@freefall/protocol";
import {
  MAX_CONFIRMATION_SECONDS,
  RuleBasedGuard,
  buildConfirmationPrompt,
  checkHardBlock,
  hardBlockMessage,
  resolveConfirmation,
  stricterMode,
  type AppConfirmationRule,
  type GuardRequest,
} from "@freefall/safety";
import { message } from "./i18n.ts";
import { systemTimers, type TimerHost } from "./types.ts";

/** Extra fields the gate attaches to the `GuardInput` it passes to an injected guard. */
export interface GuardInputExtras {
  focused?: TargetInfo;
  dropTarget?: TargetInfo;
  injectionFlagged?: boolean;
  lang?: Lang;
}

/**
 * `enrich` callback for `createActionGuard` from `@freefall/safety`: forwards
 * the focused element, drop target and injection flag that the gate attached
 * to the guard input.
 */
export function guardEnrich(input: GuardInput): Partial<Pick<GuardRequest, "focused" | "dropTarget" | "injectionFlagged">> {
  const extras = input as GuardInput & GuardInputExtras;
  const out: Partial<Pick<GuardRequest, "focused" | "dropTarget" | "injectionFlagged">> = {};
  if (extras.focused !== undefined) out.focused = extras.focused;
  if (extras.dropTarget !== undefined) out.dropTarget = extras.dropTarget;
  if (extras.injectionFlagged !== undefined) out.injectionFlagged = extras.injectionFlagged;
  return out;
}

/** What the gate needs to know about one planned action. */
export interface GateInput {
  action: Action;
  /** The planner's description of the step (planner output, not user intent). */
  description?: string;
  /** The user's instructions for the task, verbatim. */
  userRequest: string;
  app?: AppContext;
  target?: TargetInfo;
  focused?: TargetInfo;
  dropTarget?: TargetInfo;
  derivedFromScreenText: boolean;
  injectionFlagged: boolean;
  lang: Lang;
}

/** The gate's decision for one action. */
export interface GateDecision {
  verdict: "allow" | "confirm" | "block";
  actionClass: ActionClass;
  riskCategory: RiskCategory;
  confirmationMode: ConfirmationMode;
  /** Whole seconds; 0 when no confirmation. */
  confirmationSeconds: number;
  /** User-facing reason in the session language for blocks; diagnostic otherwise. */
  reason: string;
  ruleId?: string;
  /** The user must do this step themselves. */
  handoff: boolean;
  decidedBy: "rules" | "model";
  /** Total gate latency in ms. */
  latencyMs: number;
  /** True when the injected guard overran its budget or failed. */
  guardDegraded: boolean;
  /** Spoken confirmation prompt (only for `confirm`). */
  prompt?: string;
}

/** Options for {@link ActionGate}. */
export interface ActionGateOptions {
  sessionId: string;
  workspaceId: string;
  /** Effective policy; may be replaced with {@link ActionGate.setPolicy}. */
  policy: Policy;
  /** Optional second stage (typically `createActionGuard` with a guard model). */
  guard?: ActionGuard;
  appRules?: AppConfirmationRule[];
  budgetMs: number;
  irreversibleBudgetMs: number;
  now: () => number;
  timers?: TimerHost;
  /** Called when the injected guard overran its budget or threw (content-free). */
  onGuardFailure?: (info: { failure: "timeout" | "error"; actionType: string; actionClass: ActionClass; latencyMs: number }) => void;
}

const VERDICT_RANK = { allow: 0, confirm: 1, block: 2 } as const;

const UNAVAILABLE: Record<Lang, string> = {
  en: "The safety check did not answer in time, so I did not do this step.",
  tr: "Güvenlik denetimi zamanında yanıt vermedi, bu yüzden bu adımı yapmadım.",
};

interface RichGuard extends ActionGuard {
  review(request: GuardRequest, signal?: AbortSignal): Promise<GuardDecision>;
}

function isRichGuard(guard: ActionGuard): guard is RichGuard {
  return typeof (guard as Partial<RichGuard>).review === "function";
}

/** Classifies, guards and applies the confirmation policy to planned actions. */
export class ActionGate {
  readonly #options: ActionGateOptions;
  readonly #rules: RuleBasedGuard;
  readonly #timers: TimerHost;
  #policy: Policy;

  constructor(options: ActionGateOptions) {
    this.#options = options;
    this.#policy = options.policy;
    this.#rules = new RuleBasedGuard({ appRules: options.appRules ?? [] });
    this.#timers = options.timers ?? systemTimers;
  }

  /** Replace the effective policy (e.g. after an admin change). */
  setPolicy(policy: Policy): void {
    this.#policy = policy;
  }

  /** Evaluate one action. Never throws; failures resolve to the safe side. */
  async evaluate(input: GateInput, signal?: AbortSignal): Promise<GateDecision> {
    const started = this.#options.now();
    const elapsed = (): number => Math.max(0, this.#options.now() - started);
    const context = { app: input.app, target: input.target, focused: input.focused, dropTarget: input.dropTarget, description: input.description };

    // 1. Hard blocks: credentials, payments, CAPTCHAs. Never executed, never confirmable.
    const hard = checkHardBlock(input.action, context);
    if (hard !== undefined) {
      return {
        verdict: "block",
        actionClass: "irreversible",
        riskCategory: hard.riskCategory,
        confirmationMode: "explicit",
        confirmationSeconds: 0,
        reason: hardBlockMessage(hard, input.lang),
        ruleId: hard.ruleId,
        handoff: true,
        decidedBy: "rules",
        latencyMs: elapsed(),
        guardDegraded: false,
      };
    }

    // 2. Deterministic fast path: classification, app policy, script policy, intent.
    const request: GuardRequest = {
      action: input.action,
      userRequest: input.userRequest,
      planStep: input.description,
      target: input.target,
      focused: input.focused,
      dropTarget: input.dropTarget,
      app: input.app,
      policy: this.#policy,
      appRules: this.#options.appRules,
      derivedFromScreenText: input.derivedFromScreenText,
      injectionFlagged: input.injectionFlagged,
      lang: input.lang,
      sessionId: this.#options.sessionId,
      workspaceId: this.#options.workspaceId,
    };
    let decision: GuardDecision;
    try {
      decision = this.#rules.reviewSync(request);
    } catch {
      // A classifier failure must never let an action through unchecked.
      return this.#blocked("irreversible", "none", UNAVAILABLE[input.lang], "guard.rules_error", elapsed(), true);
    }
    const baselineClass = decision.actionClass;
    let degraded = false;

    // 3. Optional injected guard (guard model) within a latency budget.
    const guard = this.#options.guard;
    if (guard !== undefined && decision.verdict !== "block") {
      const budget = baselineClass === "irreversible" ? this.#options.irreversibleBudgetMs : this.#options.budgetMs;
      const outcome = await this.#withBudget(guard, request, budget, signal);
      if (outcome.ok) {
        decision = stricter(decision, outcome.decision);
      } else {
        degraded = true;
        this.#options.onGuardFailure?.({ failure: outcome.failure, actionType: input.action.type, actionClass: baselineClass, latencyMs: elapsed() });
        if (baselineClass === "irreversible") {
          return this.#blocked(baselineClass, decision.riskCategory, UNAVAILABLE[input.lang], "guard.model_unavailable", elapsed(), true);
        }
      }
    }
    if (decision.verdict === "block") {
      const out = this.#blocked(decision.actionClass, decision.riskCategory, decision.reason, decision.ruleId, elapsed(), degraded);
      out.handoff = decision.handoff;
      out.decidedBy = decision.decidedBy;
      return out;
    }

    // 4. Confirmation policy (FR-14). Irreversible actions always pause.
    const irreversible = baselineClass === "irreversible" || decision.actionClass === "irreversible";
    const actionClass: ActionClass = irreversible ? "irreversible" : decision.actionClass;
    const policyDecision = resolveConfirmation({
      actionClass,
      riskCategory: decision.riskCategory,
      policy: this.#policy,
      app: input.app,
      appRules: this.#options.appRules,
      derivedFromScreenText: input.derivedFromScreenText,
      injectionFlagged: input.injectionFlagged,
    });
    if (policyDecision.hardBlocked) {
      const out = this.#blocked(actionClass, decision.riskCategory, message("blockedHandoff", input.lang), "hard.risk", elapsed(), degraded);
      out.handoff = true;
      return out;
    }
    const mustConfirm = decision.verdict === "confirm" || irreversible || input.injectionFlagged || policyDecision.required;
    if (!mustConfirm) {
      return {
        verdict: "allow",
        actionClass,
        riskCategory: decision.riskCategory,
        confirmationMode: "countdown",
        confirmationSeconds: 0,
        reason: decision.reason,
        ...(decision.ruleId !== undefined ? { ruleId: decision.ruleId } : {}),
        handoff: false,
        decidedBy: decision.decidedBy,
        latencyMs: elapsed(),
        guardDegraded: degraded,
      };
    }
    let mode: ConfirmationMode = decision.verdict === "confirm" ? decision.confirmationMode : "countdown";
    let seconds = decision.verdict === "confirm" ? decision.confirmationSeconds : 0;
    if (policyDecision.required) {
      mode = stricterMode(mode, policyDecision.mode);
      seconds = Math.max(seconds, policyDecision.seconds);
    }
    if (input.injectionFlagged) mode = "explicit";
    seconds = Math.min(MAX_CONFIRMATION_SECONDS, Math.max(DEFAULT_CONFIRMATION_SECONDS, Math.ceil(seconds)));
    const promptInput: Parameters<typeof buildConfirmationPrompt>[0] = { riskCategory: decision.riskCategory, mode, seconds, lang: input.lang };
    if (input.description !== undefined) promptInput.description = input.description;
    return {
      verdict: "confirm",
      actionClass,
      riskCategory: decision.riskCategory,
      confirmationMode: mode,
      confirmationSeconds: seconds,
      reason: decision.reason,
      ...(decision.ruleId !== undefined ? { ruleId: decision.ruleId } : {}),
      handoff: false,
      decidedBy: decision.decidedBy,
      latencyMs: elapsed(),
      guardDegraded: degraded,
      prompt: buildConfirmationPrompt(promptInput),
    };
  }

  #blocked(actionClass: ActionClass, riskCategory: RiskCategory, reason: string, ruleId: string | undefined, latencyMs: number, degraded: boolean): GateDecision {
    return {
      verdict: "block",
      actionClass,
      riskCategory,
      confirmationMode: "explicit",
      confirmationSeconds: 0,
      reason: reason.slice(0, 500),
      ...(ruleId !== undefined ? { ruleId: ruleId.slice(0, 64) } : {}),
      handoff: false,
      decidedBy: "rules",
      latencyMs,
      guardDegraded: degraded,
    };
  }

  /** Run the injected guard, giving up (and aborting it) after `budgetMs`. */
  async #withBudget(
    guard: ActionGuard,
    request: GuardRequest,
    budgetMs: number,
    outer?: AbortSignal,
  ): Promise<{ ok: true; decision: GuardDecision } | { ok: false; failure: "timeout" | "error" }> {
    const controller = new AbortController();
    const onOuterAbort = (): void => controller.abort();
    outer?.addEventListener("abort", onOuterAbort, { once: true });
    let timer: unknown;
    const timeout = new Promise<{ ok: false; failure: "timeout" }>((resolve) => {
      timer = this.#timers.setTimeout(() => {
        controller.abort();
        resolve({ ok: false, failure: "timeout" });
      }, budgetMs);
    });
    const input: GuardInput & GuardInputExtras = {
      sessionId: this.#options.sessionId,
      workspaceId: this.#options.workspaceId,
      userRequest: request.userRequest,
      action: request.action,
      policy: request.policy,
      ...(request.planStep !== undefined ? { planStep: request.planStep } : {}),
      ...(request.target !== undefined ? { target: request.target } : {}),
      ...(request.app !== undefined ? { app: request.app } : {}),
      ...(request.derivedFromScreenText !== undefined ? { derivedFromScreenText: request.derivedFromScreenText } : {}),
      ...(request.focused !== undefined ? { focused: request.focused } : {}),
      ...(request.dropTarget !== undefined ? { dropTarget: request.dropTarget } : {}),
      ...(request.injectionFlagged !== undefined ? { injectionFlagged: request.injectionFlagged } : {}),
      ...(request.lang !== undefined ? { lang: request.lang } : {}),
    };
    const run = (async (): Promise<{ ok: true; decision: GuardDecision } | { ok: false; failure: "error" }> => {
      try {
        const decision = isRichGuard(guard) ? await guard.review(request, controller.signal) : await guard.evaluate(input, controller.signal);
        return { ok: true, decision };
      } catch {
        return { ok: false, failure: "error" };
      }
    })();
    try {
      return await Promise.race([run, timeout]);
    } finally {
      this.#timers.clearTimeout(timer);
      outer?.removeEventListener("abort", onOuterAbort);
    }
  }
}

/** The stricter of two guard decisions; two confirmations merge to the longer, more explicit one. */
function stricter(a: GuardDecision, b: GuardDecision): GuardDecision {
  const winner = VERDICT_RANK[b.verdict] > VERDICT_RANK[a.verdict] ? b : a;
  const other = winner === a ? b : a;
  if (winner.verdict !== "confirm" || other.verdict !== "confirm") return winner;
  return {
    ...winner,
    confirmationMode: stricterMode(winner.confirmationMode, other.confirmationMode),
    confirmationSeconds: Math.max(winner.confirmationSeconds, other.confirmationSeconds),
  };
}
