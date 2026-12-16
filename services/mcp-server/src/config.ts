/** Environment-driven configuration for the MCP server. Secrets come from env vars only. */
import { z } from "zod";

/** Environment variable names read by {@link loadConfig}. */
export const ENV = {
  gatewayUrl: "FREEFALL_GATEWAY_URL",
  apiToken: "FREEFALL_API_TOKEN",
  workspaceId: "FREEFALL_WORKSPACE_ID",
  transport: "FREEFALL_MCP_TRANSPORT",
  httpHost: "FREEFALL_MCP_HTTP_HOST",
  httpPort: "FREEFALL_MCP_HTTP_PORT",
  httpToken: "FREEFALL_MCP_HTTP_TOKEN",
  maxConcurrentTasks: "FREEFALL_MCP_MAX_TASKS",
  defaultWaitSec: "FREEFALL_MCP_DEFAULT_WAIT_SEC",
} as const;

const ConfigSchema = z.object({
  gatewayUrl: z.url(),
  apiToken: z.string().min(1),
  workspaceId: z.string().min(1).max(128),
  transport: z.enum(["stdio", "http"]).default("stdio"),
  httpHost: z.string().default("127.0.0.1"),
  httpPort: z.coerce.number().int().min(0).max(65535).default(8787),
  /** Bearer token required from MCP clients on the HTTP transport. Required when binding a non-loopback host. */
  httpToken: z.string().min(16).optional(),
  maxConcurrentTasks: z.coerce.number().int().min(1).max(10).default(2),
  defaultWaitSec: z.coerce.number().int().min(0).max(600).default(120),
});

/** Validated server configuration. */
export type McpServerConfig = z.infer<typeof ConfigSchema>;

/** Raised for missing or invalid configuration; the message never contains secret values. */
export class McpConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpConfigError";
  }
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/** Parse configuration from an environment map (defaults to `process.env`). */
export function loadConfig(env: Record<string, string | undefined> = process.env): McpServerConfig {
  const raw = {
    gatewayUrl: env[ENV.gatewayUrl],
    apiToken: env[ENV.apiToken],
    workspaceId: env[ENV.workspaceId],
    transport: env[ENV.transport],
    httpHost: env[ENV.httpHost],
    httpPort: env[ENV.httpPort],
    httpToken: env[ENV.httpToken] || undefined,
    maxConcurrentTasks: env[ENV.maxConcurrentTasks],
    defaultWaitSec: env[ENV.defaultWaitSec],
  };
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const names = parsed.error.issues.map((i) => String(i.path[0]) + ": " + i.message).join("; ");
    throw new McpConfigError(`Invalid configuration (${names}). Required: ${ENV.gatewayUrl}, ${ENV.apiToken}, ${ENV.workspaceId}.`);
  }
  const cfg = parsed.data;
  if (cfg.transport === "http" && !LOOPBACK.has(cfg.httpHost) && cfg.httpToken === undefined) {
    throw new McpConfigError(`${ENV.httpToken} (min 16 chars) is required when ${ENV.httpHost} is not a loopback address.`);
  }
  return cfg;
}
