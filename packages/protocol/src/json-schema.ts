/**
 * JSON Schema export of the protocol, consumed by the Swift client and the
 * browser extension to mirror the contracts. Generated files live in
 * `packages/protocol/schema/` (run `pnpm --filter @freefall/protocol schema`).
 */
import { z } from "zod";
import { Action, Target } from "./actions.ts";
import { ClientToExtensionMessage, ExtensionToClientMessage } from "./bridge.ts";
import { ClientMessage } from "./client-messages.ts";
import { AXDiff, AXSnapshot, DomSnapshot, FrameMeta } from "./observation.ts";
import { Recipe } from "./recipes.ts";
import { ServerMessage } from "./server-messages.ts";
import { AuditRecord, Policy, Seat, SessionLogEntry, TelemetrySpan, UsageSummary, Workspace } from "./workspace.ts";

/** Schemas exported to `schema/<name>.json`. */
export const JSON_SCHEMA_EXPORTS = {
  "client-message": ClientMessage,
  "server-message": ServerMessage,
  "extension-to-client-message": ExtensionToClientMessage,
  "client-to-extension-message": ClientToExtensionMessage,
  action: Action,
  target: Target,
  "ax-snapshot": AXSnapshot,
  "ax-diff": AXDiff,
  "dom-snapshot": DomSnapshot,
  "frame-meta": FrameMeta,
  workspace: Workspace,
  policy: Policy,
  seat: Seat,
  "usage-summary": UsageSummary,
  "audit-record": AuditRecord,
  "session-log-entry": SessionLogEntry,
  recipe: Recipe,
  "telemetry-span": TelemetrySpan,
} as const satisfies Record<string, z.ZodType>;

export type JsonSchemaName = keyof typeof JSON_SCHEMA_EXPORTS;

/**
 * Produce the JSON Schema (draft 2020-12) for one exported contract.
 * Uses the *input* view: fields with defaults are optional, as a sender may omit them.
 */
export function toJsonSchema(name: JsonSchemaName): Record<string, unknown> {
  const schema = z.toJSONSchema(JSON_SCHEMA_EXPORTS[name], {
    target: "draft-2020-12",
    io: "input",
    unrepresentable: "any",
  }) as Record<string, unknown>;
  return {
    $id: `https://schemas.freefall.rmc.technology/protocol/${name}.json`,
    title: name,
    ...schema,
  };
}
