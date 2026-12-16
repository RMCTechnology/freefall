/**
 * Input model for recipe extraction: the successful action trace of a
 * completed session, as recorded by the agent runtime.
 *
 * The trace carries the element context captured at the time of each action
 * (role, label, ancestor path) so the extractor can build semantic locators
 * without needing the session's accessibility snapshots.
 */
import { z } from "zod";
import { Action, ActionClass, ActionStatus, BundleId, Id, Locale, RiskCategory, Timestamp } from "@freefall/protocol";

/** Element context captured when an action's target was resolved. */
export const TraceElement = z.object({
  source: z.enum(["ax", "dom"]).default("ax"),
  role: z.string().optional(),
  label: z.string().optional(),
  identifier: z.string().optional(),
  /** Ancestor labels/roles from the window (or document) root, outermost first. */
  path: z.array(z.string()).optional(),
  /** Element frame and its window frame, used to derive a relative position hint. */
  frame: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional(),
  windowFrame: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional(),
});
export type TraceElement = z.infer<typeof TraceElement>;

/** One executed step of a session. */
export const TraceStep = z.object({
  action: Action,
  /** Human-readable description of the step (from the plan). */
  description: z.string().max(500).optional(),
  /** App that was frontmost when the action ran. */
  bundleId: BundleId.optional(),
  /** Element context keyed by action target field (`target`, `from`, `to`, `ref`). */
  elements: z.record(z.string(), TraceElement).default({}),
  actionClass: ActionClass,
  riskCategory: RiskCategory,
  status: ActionStatus.default("ok"),
});
export type TraceStep = z.infer<typeof TraceStep>;
export type TraceStepInput = z.input<typeof TraceStep>;

/** A completed session handed to the extractor. */
export const SessionTrace = z.object({
  sessionId: Id,
  workspaceId: Id,
  ownerId: Id,
  /** The user's instruction(s) for the task, in the order spoken. Parameters are mined from these. */
  instructions: z.array(z.string()).min(1),
  locale: Locale.optional(),
  steps: z.array(TraceStep),
  completedAt: Timestamp.optional(),
});
export type SessionTrace = z.infer<typeof SessionTrace>;
export type SessionTraceInput = z.input<typeof SessionTrace>;
