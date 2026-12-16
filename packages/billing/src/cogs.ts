import type { LlmUsage } from "@freefall/protocol";
import { PLANS } from "./plans.ts";
import type { BillingAccount } from "./plans.ts";
import { periodSubscriptionRevenuePence } from "./plans.ts";

/** Margin targets from the BRD success metrics and unit economics. */
export const MARGIN_TARGETS = {
  /** Gross margin per hour of use, beta (month 6). */
  betaGrossMargin: 0.4,
  /** Gross margin per hour of use, launch (month 12). */
  launchGrossMargin: 0.6,
  /** Target cost of goods per active hour on blended traffic, pence. */
  maxCogsPerActiveHourPence: 80,
} as const;

/** Costs are stored as integer micro-pence (1e-6 pence) to avoid float drift. */
export const MICRO_PENCE = 1_000_000;

/** Convert pence to integer micro-pence. */
export function toMicroPence(pence: number): number {
  return Math.round(pence * MICRO_PENCE);
}

/** Price of an LLM model, pence per million tokens. */
export interface LlmRate {
  inputPer1MPence: number;
  outputPer1MPence: number;
  /** Defaults to the input rate when omitted. */
  cachedInputPer1MPence?: number;
}

/** Provider price list. Supplied by configuration; never hard-code real vendor prices in logic. */
export interface RateCard {
  llm: Readonly<Record<string, LlmRate>>;
  /** Used when a model is not in `llm`. */
  defaultLlm: LlmRate;
  /** Speech-to-text, pence per audio minute. */
  sttPerMinutePence: number;
  /** Text-to-speech, pence per 1000 characters. */
  ttsPer1kCharsPence: number;
  /** Vision inputs, pence per frame (0 when frames are not used). */
  visionPerFramePence: number;
}

/** A provider usage event reported by a session. */
export type CostEvent =
  | { kind: "llm"; sessionId: string; workspaceId: string; userId: string; at: number; model: string; usage: LlmUsage }
  | { kind: "stt"; sessionId: string; workspaceId: string; userId: string; at: number; audioMs: number }
  | { kind: "tts"; sessionId: string; workspaceId: string; userId: string; at: number; characters: number }
  | { kind: "vision"; sessionId: string; workspaceId: string; userId: string; at: number; frames: number }
  /** Pre-priced cost (e.g. a hosted-model invoice line). */
  | { kind: "raw"; sessionId: string; workspaceId: string; userId: string; at: number; pence: number };

/** Price a provider usage event in micro-pence. */
export function priceCostEvent(event: CostEvent, rates: RateCard): number {
  switch (event.kind) {
    case "llm": {
      const rate = rates.llm[event.model] ?? rates.defaultLlm;
      const cached = Math.min(event.usage.cachedInputTokens ?? 0, event.usage.inputTokens);
      const fresh = event.usage.inputTokens - cached;
      const pence =
        (fresh * rate.inputPer1MPence + cached * (rate.cachedInputPer1MPence ?? rate.inputPer1MPence) + event.usage.outputTokens * rate.outputPer1MPence) /
        1_000_000;
      return toMicroPence(pence);
    }
    case "stt":
      return toMicroPence((event.audioMs / 60_000) * rates.sttPerMinutePence);
    case "tts":
      return toMicroPence((event.characters / 1000) * rates.ttsPer1kCharsPence);
    case "vision":
      return toMicroPence(event.frames * rates.visionPerFramePence);
    case "raw":
      return toMicroPence(event.pence);
  }
}

/** Input for a margin report. */
export interface MarginInput {
  account: BillingAccount;
  /** Billed active minutes in the period. */
  activeMinutes: number;
  /** Cost of goods in the period, micro-pence. */
  cogsMicroPence: number;
}

/** Gross margin report against BRD targets. */
export interface MarginReport {
  plan: BillingAccount["plan"];
  activeHours: number;
  revenuePence: number;
  cogsPence: number;
  grossProfitPence: number;
  cogsPerActiveHourPence: number;
  revenuePerActiveHourPence: number;
  /** (revenue - cogs) / revenue, as a fraction; undefined when revenue is 0. */
  grossMargin: number | undefined;
  meetsBeta: boolean;
  meetsLaunch: boolean;
  meetsCogsTarget: boolean;
}

/**
 * Gross margin for a period. Revenue is the subscription fee (per billed seat)
 * plus usage-based revenue for the developer plan. Per-hour figures divide by
 * active hours; with zero usage per-hour values are 0 and cogs target is met.
 */
export function marginReport(input: MarginInput): MarginReport {
  const { account } = input;
  const plan = PLANS[account.plan];
  const activeHours = input.activeMinutes / 60;
  const usageRevenue = (plan.pricePerActiveMinutePence ?? 0) * input.activeMinutes;
  const revenuePence = periodSubscriptionRevenuePence(account) + usageRevenue;
  const cogsPence = input.cogsMicroPence / MICRO_PENCE;
  const grossMargin = revenuePence > 0 ? (revenuePence - cogsPence) / revenuePence : undefined;
  const cogsPerHour = activeHours > 0 ? cogsPence / activeHours : 0;
  return {
    plan: account.plan,
    activeHours,
    revenuePence,
    cogsPence,
    grossProfitPence: revenuePence - cogsPence,
    cogsPerActiveHourPence: cogsPerHour,
    revenuePerActiveHourPence: activeHours > 0 ? revenuePence / activeHours : 0,
    grossMargin,
    meetsBeta: grossMargin !== undefined && grossMargin >= MARGIN_TARGETS.betaGrossMargin,
    meetsLaunch: grossMargin !== undefined && grossMargin >= MARGIN_TARGETS.launchGrossMargin,
    meetsCogsTarget: cogsPerHour <= MARGIN_TARGETS.maxCogsPerActiveHourPence,
  };
}

/**
 * Gross margin per active hour if a seat consumed its full allowance, given a
 * COGS per hour. Useful for pricing what-ifs. Undefined for usage/contract plans.
 */
export function marginAtFullUtilisation(planId: BillingAccount["plan"], cogsPerActiveHourPence: number): number | undefined {
  const plan = PLANS[planId];
  if (plan.includedMinutesPerSeat === 0 || plan.pricePerSeatPence === 0) return undefined;
  const revenuePerHour = plan.pricePerSeatPence / (plan.includedMinutesPerSeat / 60);
  return (revenuePerHour - cogsPerActiveHourPence) / revenuePerHour;
}
