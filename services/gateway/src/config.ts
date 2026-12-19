/**
 * Gateway configuration, read from environment variables and validated with
 * zod. Secrets (JWT keys, provider API keys, operator tokens) only ever come
 * from the environment; they are never logged (see `describeConfig`).
 */
import { readFileSync } from "node:fs";
import { Region, RESUME_WINDOW_MS, IDLE_TIMEOUT_MS } from "@freefall/protocol";
import { z } from "zod";

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === "boolean" ? v : ["1", "true", "yes", "on"].includes(v.trim().toLowerCase())));

const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

/** Validated gateway configuration. */
export const GatewayConfigSchema = z
  .object({
    /** `production` disables dev auth and requires TLS or an explicit proxy-termination flag. */
    env: z.enum(["development", "test", "production"]).default("development"),
    host: z.string().min(1).default("0.0.0.0"),
    /** TCP port; 0 picks an ephemeral port (tests). */
    port: int(0, 65_535).default(8080),
    /** Region this deployment processes data in (NFR-08). */
    region: Region.default("eu"),
    /** Refuse sessions and admin calls for workspaces homed in another region. */
    enforceRegion: bool.default(true),
    logLevel: z.enum(["debug", "info", "warn", "error", "silent"]).default("info"),

    /** `sqlite` (default) persists to `dataDir`; `memory` keeps everything in process memory. */
    storage: z.enum(["sqlite", "memory"]).default("sqlite"),
    dataDir: z.string().min(1).default("./data"),

    /** TLS (NFR-09). When both are set the gateway serves HTTPS/WSS with TLS 1.3 only. */
    tlsCertFile: z.string().optional(),
    tlsKeyFile: z.string().optional(),
    /** Set when a reverse proxy terminates TLS in front of the gateway. */
    tlsTerminatedAtProxy: bool.default(false),

    /** HS256 shared secret for bearer tokens. */
    jwtHs256Secret: z.string().min(32, "JWT HS256 secret must be at least 32 characters").optional(),
    /** RS256 public key (PEM). */
    jwtRs256PublicKey: z.string().optional(),
    jwtIssuer: z.string().optional(),
    jwtAudience: z.string().optional(),
    /** Accept `dev.<userId>[:<workspaceId>[:<role>]]` tokens (never in production). */
    devAuth: bool.default(false),
    /** Workspace used for dev tokens on routes without a workspace in the path. */
    devWorkspaceId: z.string().min(1).default("ws_demo"),
    /** Seed a demo workspace with mock providers on startup (development only). */
    devSeed: bool.default(false),
    /** Bearer token for operator-only routes (workspace provisioning). */
    operatorToken: z.string().min(16).optional(),
    /** Bearer token required by `GET /metrics` when set. */
    metricsToken: z.string().min(8).optional(),
    /** Browser origins allowed to call the HTTP API (comma-separated), e.g. the admin console. */
    corsOrigins: z
      .union([z.array(z.string()), z.string()])
      .transform((v) => (Array.isArray(v) ? v : v.split(",")).map((o) => o.trim()).filter((o) => o.length > 0))
      .default([]),

    /**
     * `output_config.effort` for every Anthropic model that takes one (planner, guard, vision).
     * On the 50-task benchmark with Claude Sonnet 5.5, `medium` had the same task success as the
     * API's default `high` (49/50) and about a fifth less voice-to-first-action latency (p50 1,034 to 839 ms).
     */
    anthropicEffort: z.enum(["low", "medium", "high", "xhigh", "max"]).default("medium"),

    resumeWindowMs: int(1_000, 600_000).default(RESUME_WINDOW_MS),
    idleTimeoutMs: int(10_000, 24 * 3_600_000).default(IDLE_TIMEOUT_MS),
    pingIntervalMs: int(1_000, 120_000).default(10_000),
    handshakeTimeoutMs: int(500, 60_000).default(10_000),
    /** Concurrent sessions per user; the oldest is ended with `replaced` when exceeded. */
    maxSessionsPerUser: int(1, 100).default(1),
    /** Replay buffer capacity per session (outbound JSON messages kept until acknowledged). */
    replayBufferSize: int(64, 100_000).default(2_048),
    /** Max JSON/binary WebSocket message size accepted. */
    maxMessageBytes: int(64 * 1024, 64 * 1024 * 1024).default(8 * 1024 * 1024),
    /** Outbound buffered bytes above which agent audio frames are dropped (backpressure). */
    mediaHighWaterBytes: int(16 * 1024, 64 * 1024 * 1024).default(512 * 1024),
    /** Outbound buffered bytes above which the socket is considered stuck and dropped (resumable). */
    socketHardLimitBytes: int(64 * 1024, 512 * 1024 * 1024).default(16 * 1024 * 1024),
    /** Inbound JSON messages per second per session before `rate_limited`. */
    maxInboundMessagesPerSecond: int(1, 100_000).default(400),
    /** Interval for flushing active minutes to billing (FR-19). */
    meteringFlushMs: int(1_000, 600_000).default(30_000),

    /** Optional OTLP/HTTP JSON endpoint for traces and metrics. */
    otlpEndpoint: z.url().optional(),
    /** Optional JSON Lines telemetry file. */
    telemetryFile: z.string().optional(),
    /** Telemetry flush interval. */
    telemetryFlushMs: int(1_000, 3_600_000).default(15_000),
    /** History retention purge interval. */
    purgeIntervalMs: int(60_000, 7 * 24 * 3_600_000).default(3_600_000),
  })
  .superRefine((c, ctx) => {
    if ((c.tlsCertFile === undefined) !== (c.tlsKeyFile === undefined)) {
      ctx.addIssue({ code: "custom", message: "FREEFALL_TLS_CERT_FILE and FREEFALL_TLS_KEY_FILE must be set together", path: ["tlsCertFile"] });
    }
    if (c.env === "production") {
      if (c.devAuth) ctx.addIssue({ code: "custom", message: "dev auth cannot be enabled in production", path: ["devAuth"] });
      if (c.devSeed) ctx.addIssue({ code: "custom", message: "dev seed cannot be enabled in production", path: ["devSeed"] });
      if (c.tlsCertFile === undefined && !c.tlsTerminatedAtProxy) {
        ctx.addIssue({ code: "custom", message: "production requires TLS files or FREEFALL_TLS_TERMINATED_AT_PROXY=true", path: ["tlsCertFile"] });
      }
    }
    if (c.jwtHs256Secret === undefined && c.jwtRs256PublicKey === undefined && !c.devAuth) {
      ctx.addIssue({ code: "custom", message: "configure FREEFALL_JWT_HS256_SECRET, FREEFALL_JWT_RS256_PUBLIC_KEY(_FILE) or FREEFALL_DEV_AUTH", path: ["jwtHs256Secret"] });
    }
  });

export type GatewayConfig = z.infer<typeof GatewayConfigSchema>;
export type GatewayConfigInput = z.input<typeof GatewayConfigSchema>;

/** Environment variable name for each config key. */
export const CONFIG_ENV: Readonly<Record<keyof GatewayConfig, string>> = {
  env: "NODE_ENV",
  host: "HOST",
  port: "PORT",
  region: "FREEFALL_REGION",
  enforceRegion: "FREEFALL_ENFORCE_REGION",
  logLevel: "LOG_LEVEL",
  storage: "FREEFALL_STORAGE",
  dataDir: "FREEFALL_DATA_DIR",
  tlsCertFile: "FREEFALL_TLS_CERT_FILE",
  tlsKeyFile: "FREEFALL_TLS_KEY_FILE",
  tlsTerminatedAtProxy: "FREEFALL_TLS_TERMINATED_AT_PROXY",
  jwtHs256Secret: "FREEFALL_JWT_HS256_SECRET",
  jwtRs256PublicKey: "FREEFALL_JWT_RS256_PUBLIC_KEY",
  jwtIssuer: "FREEFALL_JWT_ISSUER",
  jwtAudience: "FREEFALL_JWT_AUDIENCE",
  devAuth: "FREEFALL_DEV_AUTH",
  devWorkspaceId: "FREEFALL_DEV_WORKSPACE_ID",
  devSeed: "FREEFALL_DEV_SEED",
  operatorToken: "FREEFALL_OPERATOR_TOKEN",
  metricsToken: "FREEFALL_METRICS_TOKEN",
  corsOrigins: "FREEFALL_CORS_ORIGINS",
  anthropicEffort: "FREEFALL_ANTHROPIC_EFFORT",
  resumeWindowMs: "FREEFALL_RESUME_WINDOW_MS",
  idleTimeoutMs: "FREEFALL_IDLE_TIMEOUT_MS",
  pingIntervalMs: "FREEFALL_PING_INTERVAL_MS",
  handshakeTimeoutMs: "FREEFALL_HANDSHAKE_TIMEOUT_MS",
  maxSessionsPerUser: "FREEFALL_MAX_SESSIONS_PER_USER",
  replayBufferSize: "FREEFALL_REPLAY_BUFFER_SIZE",
  maxMessageBytes: "FREEFALL_MAX_MESSAGE_BYTES",
  mediaHighWaterBytes: "FREEFALL_MEDIA_HIGH_WATER_BYTES",
  socketHardLimitBytes: "FREEFALL_SOCKET_HARD_LIMIT_BYTES",
  maxInboundMessagesPerSecond: "FREEFALL_MAX_INBOUND_PER_SECOND",
  meteringFlushMs: "FREEFALL_METERING_FLUSH_MS",
  otlpEndpoint: "FREEFALL_OTLP_ENDPOINT",
  telemetryFile: "FREEFALL_TELEMETRY_FILE",
  telemetryFlushMs: "FREEFALL_TELEMETRY_FLUSH_MS",
  purgeIntervalMs: "FREEFALL_PURGE_INTERVAL_MS",
};

/** Thrown when the environment does not describe a valid configuration. */
export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

/**
 * Build the configuration from an environment map (default `process.env`).
 * `FREEFALL_JWT_RS256_PUBLIC_KEY_FILE` is read from disk when the inline key is absent.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env, overrides: Partial<GatewayConfigInput> = {}): GatewayConfig {
  const raw: Record<string, unknown> = {};
  for (const [key, name] of Object.entries(CONFIG_ENV)) {
    const value = env[name];
    if (value !== undefined && value !== "") raw[key] = value;
  }
  const keyFile = env["FREEFALL_JWT_RS256_PUBLIC_KEY_FILE"];
  if (raw["jwtRs256PublicKey"] === undefined && keyFile) {
    try {
      raw["jwtRs256PublicKey"] = readFileSync(keyFile, "utf8");
    } catch (error) {
      throw new ConfigError(`cannot read FREEFALL_JWT_RS256_PUBLIC_KEY_FILE: ${(error as Error).message}`);
    }
  }
  return parseConfig({ ...raw, ...overrides });
}

/** Validate a configuration object (applies defaults). */
export function parseConfig(input: Partial<GatewayConfigInput> | Record<string, unknown>): GatewayConfig {
  const parsed = GatewayConfigSchema.safeParse(input);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => {
      const key = String(i.path[0] ?? "");
      const name = (CONFIG_ENV as Record<string, string>)[key] ?? key;
      return `${name}: ${i.message}`;
    });
    throw new ConfigError(`invalid gateway configuration: ${issues.join("; ")}`);
  }
  return parsed.data;
}

/** A log-safe view of the configuration: secrets are reduced to "set"/"unset". */
export function describeConfig(config: GatewayConfig): Record<string, unknown> {
  const secret = (v: string | undefined) => (v === undefined ? "unset" : "set");
  return {
    ...config,
    jwtHs256Secret: secret(config.jwtHs256Secret),
    jwtRs256PublicKey: secret(config.jwtRs256PublicKey),
    operatorToken: secret(config.operatorToken),
    metricsToken: secret(config.metricsToken),
  };
}
