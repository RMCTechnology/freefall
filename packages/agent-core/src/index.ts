/**
 * @freefall/agent-core
 *
 * The real-time plan/act loop of Freefall: a streaming tool-calling planner,
 * barge-in and takeover handling, and a guarded action pipeline
 * (classify -> hard block -> guard -> confirmation -> dispatch).
 *
 * - {@link AgentRuntime}: the pure, transport-agnostic loop (events in, commands out).
 * - {@link createAgentSession}: the `AgentSession` port for the gateway.
 * - {@link Planner}, {@link ActionGate}: the building blocks, usable on their own.
 */

/** Package identifier, useful for diagnostics and telemetry resource attributes. */
export const PACKAGE_NAME = "@freefall/agent-core" as const;

export * from "./types.ts";
export * from "./i18n.ts";
export * from "./tools.ts";
export * from "./prompt.ts";
export * from "./planner.ts";
export * from "./gate.ts";
export * from "./guard-chat.ts";
export * from "./runtime.ts";
export * from "./session.ts";
