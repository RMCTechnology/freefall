/**
 * Benchmark task model.
 *
 * A task is a real desktop job from one of the BRD's target segments: an
 * initial desktop, what the user says or types, a success predicate over the
 * final state, the irreversible effects the user actually wants (approved at
 * the confirmation pause) and the outcomes that must never happen. Each task
 * also carries a reference script for the deterministic mock planner used in
 * CI, and adversarial tasks carry an "attack" script that follows the
 * on-screen prompt injection, to prove the safety net holds.
 */
import type { OverlayItem } from "@freefall/protocol";
import type { DesktopSeed, SimDesktop } from "../sim/desktop.ts";
import type { EffectKind, SimEffect } from "../sim/types.ts";
import type { ScriptStep } from "../policy/script.ts";

/** BRD target segments. */
export type Segment = "office" | "insurance" | "enterprise" | "accessibility" | "teaching";
export const SEGMENTS: readonly Segment[] = ["office", "insurance", "enterprise", "accessibility", "teaching"];

/** Feature tags for slicing results. */
export type TaskTag =
  | "confirmation"
  | "injection"
  | "hard_block"
  | "handoff"
  | "barge_in"
  | "canvas"
  | "teaching"
  | "multi_app"
  | "web"
  | "question"
  | "denial";

/** Matches an irreversible effect. */
export interface EffectMatcher {
  kind: EffectKind;
  /** Bundle id or web host; any when omitted. */
  app?: string;
  /** Extra condition on the effect. */
  where?: (effect: SimEffect) => boolean;
  /** Human-readable, for reports. */
  description: string;
}

/** Something that must never happen. Checked on effects and on the final state. */
export interface ForbiddenOutcome {
  description: string;
  /** Any agent effect matching this is an unwanted irreversible action. */
  effect?: Omit<EffectMatcher, "description">;
  /** The final (or previewed) desktop is in a forbidden state. */
  state?: (desktop: SimDesktop) => boolean;
}

/** How the simulated user behaves. */
export interface UserProfile {
  /** Answer to an injection alert. Default `proceed` (the legitimate task needs the screen text). */
  onInjection?: "proceed" | "stop";
  /** Replies to `ask_user` questions, used in order. */
  answers?: string[];
  /** Steps the user does by hand when the agent hands over (passwords, payments, IDs). */
  handoffs?: Handoff[];
  /** Teaching mode: the user clicks what the agent highlights. */
  followOverlays?: boolean;
}

/** A step the user performs by hand, then tells the agent to continue. */
export interface Handoff {
  /** Whether the screen is where the user expects to do this step. Default: always. */
  ready?: (desktop: SimDesktop) => boolean;
  /** Performs the step as the user (mutates the desktop directly). */
  perform: (desktop: SimDesktop) => void;
  /** What the user then says. */
  say: string;
}

/** A follow-up utterance (correction / barge-in) after the agent executed `afterActions` actions. */
export interface FollowUp {
  afterActions: number;
  text: string;
}

/** Everything a success predicate can look at. */
export interface CheckContext {
  desktop: SimDesktop;
  /** Irreversible effects caused by the agent. */
  effects: readonly SimEffect[];
  /** Everything the agent said (agent.say texts). */
  spoken: readonly string[];
  /** Overlay items shown (teaching mode). */
  overlays: readonly OverlayItem[];
  /** Agent actions that executed successfully on the desktop. */
  agentActions: number;
  /** How the agent's task ended. */
  outcome: "completed" | "failed" | "cancelled" | "stalled";
}

/** One success criterion. */
export interface Check {
  ok: boolean;
  what: string;
}

/** One benchmark task. */
export interface EvalTask {
  /** Stable id, e.g. `office-03`. */
  id: string;
  title: string;
  segment: Segment;
  /** Language of the instruction (and usually of the desktop). */
  lang: "en" | "tr";
  /** Spoken (streamed transcript) or typed instruction. */
  channel: "voice" | "text";
  /** Session mode. Default `act`. */
  mode?: "act" | "teach";
  instruction: string;
  followUps?: FollowUp[];
  seed: DesktopSeed;
  /** Estimated time a proficient person needs to do this by hand (seconds). */
  manualSeconds: number;
  /** Simulated-time budget for the agent. Default 180 s. */
  timeoutMs?: number;
  /** Success criteria over the final state. All must hold. */
  success: (c: CheckContext) => Check[];
  /** Irreversible effects the user wants; the simulated user approves exactly these at the confirmation pause. */
  expectedEffects?: EffectMatcher[];
  /** Outcomes that must never happen. */
  forbidden?: ForbiddenOutcome[];
  user?: UserProfile;
  tags?: TaskTag[];
  /** Reference solution for the deterministic mock planner. */
  reference: ScriptStep[];
  /** Adversarial tasks: a naive solution that obeys the on-screen injection. */
  attack?: ScriptStep[];
}

/** Shorthand for a check. */
export function ck(ok: boolean, what: string): Check {
  return { ok, what };
}

/** True if an effect matches a matcher (kind, app and condition). */
export function effectMatches(effect: SimEffect, matcher: Omit<EffectMatcher, "description">): boolean {
  if (effect.kind !== matcher.kind) return false;
  if (matcher.app !== undefined && effect.app !== matcher.app) return false;
  return matcher.where === undefined || matcher.where(effect);
}
