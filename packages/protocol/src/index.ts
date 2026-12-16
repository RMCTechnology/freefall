/**
 * @freefall/protocol: the binding contracts between every Freefall component.
 *
 * - Wire protocol (client <-> gateway WebSocket): `client-messages`, `server-messages`, `envelope`, `binary`, `codec`.
 * - Observation and action models: `observation`, `actions`.
 * - Domain contracts: `workspace` (workspace, policy, seats, usage, audit, history, telemetry), `recipes`.
 * - Browser extension <-> client local bridge: `bridge`.
 * - Gateway HTTP API: `http`.
 * - In-process service interfaces between server packages: `ports`.
 * - Numeric targets from the BRD's NFRs: `limits`.
 *
 * Human-readable spec: docs/CONTRACTS.md. JSON Schema mirror: packages/protocol/schema/.
 */
export * from "./common.ts";
export * from "./observation.ts";
export * from "./actions.ts";
export * from "./workspace.ts";
export * from "./recipes.ts";
export * from "./envelope.ts";
export * from "./client-messages.ts";
export * from "./server-messages.ts";
export * from "./binary.ts";
export * from "./codec.ts";
export * from "./bridge.ts";
export * from "./http.ts";
export * from "./limits.ts";
export * from "./credentials.ts";
export * from "./ports.ts";
export * from "./json-schema.ts";
