/**
 * @freefall/safety
 *
 * The release-gating safety layer (BRD "Safety, control and compliance",
 * FR-14): action classes, hard blocks, the confirmation policy engine, the
 * real-time guard (rules + guard model) and the prompt-injection defence,
 * plus redaction helpers used server-side as defence in depth.
 *
 * Entry points for agent-core and the gateway:
 * - {@link createActionGuard}: the `ActionGuard` port (`AgentDependencies.guard`);
 * - {@link createInjectionDetector}: the `InjectionDetector` port (`AgentDependencies.injection`);
 * - {@link classifyAction}, {@link checkHardBlock}, {@link resolveConfirmation},
 *   {@link buildConfirmationPrompt}: the building blocks, usable on their own;
 * - {@link wrapScreenText} / {@link SCREEN_TEXT_PREAMBLE}: quote screen text as data in prompts;
 * - {@link redact}, {@link redactDeep}: mask secrets before logging.
 *
 * Everything here treats text read from the screen strictly as data.
 */

/** Package identifier, useful for diagnostics and telemetry resource attributes. */
export const PACKAGE_NAME = "@freefall/safety" as const;

export * from "./text.ts";
export * from "./validators.ts";
export * from "./lexicon.ts";
export * from "./apps.ts";
export * from "./roles.ts";
export * from "./hard-blocks.ts";
export * from "./scripts.ts";
export * from "./classify.ts";
export * from "./confirmation.ts";
export * from "./intent.ts";
export * from "./injection.ts";
export * from "./redact.ts";
export * from "./guard.ts";
