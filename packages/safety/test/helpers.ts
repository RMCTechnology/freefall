import type { Action, ActionInput, AppContext, Policy, TargetInfo } from "@freefall/protocol";
import { Action as ActionSchema } from "@freefall/protocol";
import { fixturePolicy } from "@freefall/protocol/fixtures";

/** Parse an action input through the protocol schema (applies defaults). */
export function act(input: ActionInput): Action {
  return ActionSchema.parse(input);
}

export const click = (): Action => act({ type: "click", target: { ref: "e1" } });
export const key = (...keys: string[]): Action => act({ type: "key", keys });
export const typeText = (text: string): Action => act({ type: "type", text });

export const app = (bundleId: string, name = bundleId.split(".").pop() ?? bundleId, windowTitle?: string): AppContext => ({
  bundleId,
  name,
  pid: 100,
  ...(windowTitle !== undefined ? { windowTitle } : {}),
});

export const MAIL = app("com.apple.mail", "Mail");
export const SAFARI = app("com.apple.Safari", "Safari");
export const FINDER = app("com.apple.finder", "Finder");
export const SLACK = app("com.tinyspeck.slackmacgap", "Slack");
export const TERMINAL = app("com.apple.Terminal", "Terminal");
export const SETTINGS = app("com.apple.systempreferences", "System Settings");
export const NOTES = app("com.apple.Notes", "Notes");

export const button = (label: string, context?: string): TargetInfo => ({ source: "ax", role: "AXButton", label, ...(context !== undefined ? { context } : {}) });
export const domButton = (label: string, context?: string): TargetInfo => ({ source: "dom", role: "button", label, ...(context !== undefined ? { context } : {}) });
export const textField = (label?: string, extra: Partial<TargetInfo> = {}): TargetInfo => ({ source: "ax", role: "AXTextField", ...(label !== undefined ? { label } : {}), ...extra });
export const textArea = (label?: string): TargetInfo => ({ source: "ax", role: "AXTextArea", ...(label !== undefined ? { label } : {}) });

/** Policy with no blocklist and default confirmation settings. */
export function openPolicy(overrides: Partial<Policy> = {}): Policy {
  return { ...fixturePolicy(), appBlocklist: [], confirmation: { defaultMode: "countdown", defaultSeconds: 3, overrides: [] }, ...overrides };
}
