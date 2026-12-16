/**
 * @freefall/mcp-server: exposes the Freefall agent as an MCP server (FR-21).
 * Run with `pnpm --filter @freefall/mcp-server start`.
 */
export const PACKAGE_NAME = "@freefall/mcp-server" as const;
export { ENV, loadConfig, McpConfigError, type McpServerConfig } from "./config.ts";
export { type DeviceBridge, type ActionRequestPayload, type SnapshotScope } from "./bridge.ts";
export { GatewayError, GatewayRest, GatewaySession, type GatewayClientOptions } from "./gateway-client.ts";
export { APPROVAL_POLICY, TaskError, TaskManager, type HumanWait, type TaskManagerOptions, type TaskSnapshot, type TaskSpec, type TaskState } from "./tasks.ts";
export { summarizeAxSnapshot, UNTRUSTED_SCREEN_NOTICE, type SummaryOptions } from "./screen.ts";
export { createFreefallMcpServer, type McpDeps } from "./tools.ts";
export { rejectReason, serveHttp, serveStdio, type HttpHandle, type HttpOptions } from "./transports.ts";
