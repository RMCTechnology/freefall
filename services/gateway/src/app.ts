/**
 * Assembles the gateway: HTTP(S) server, session WebSocket endpoint, REST
 * API, background jobs (telemetry flush, history retention purge) and
 * graceful shutdown.
 */
import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { performance } from "node:perf_hooks";
import { describeConfig, type GatewayConfig } from "./config.ts";
import { createApiRouter, type ApiState } from "./http/api.ts";
import { send } from "./http/router.ts";
import { errorFields } from "./logger.ts";
import { seedDevWorkspace } from "./seed.ts";
import { createServices, type GatewayServices, type ServiceOverrides } from "./services.ts";
import { SessionManager } from "./session-manager.ts";
import { SessionSocketServer } from "./ws-server.ts";

/** A running (or startable) gateway. */
export interface Gateway {
  readonly config: GatewayConfig;
  readonly services: GatewayServices;
  readonly sessions: SessionManager;
  readonly server: Server;
  readonly sockets: SessionSocketServer;
  /** Listen on the configured host/port; resolves with the bound address. */
  start(): Promise<{ host: string; port: number; url: string; wsUrl: string }>;
  /** End all sessions (`server_shutdown`), close sockets, stop jobs and release stores. */
  stop(): Promise<void>;
}

/** Create the gateway (does not listen until {@link Gateway.start}). */
export function createGateway(config: GatewayConfig, overrides: ServiceOverrides = {}): Gateway {
  const services = createServices(config, overrides);
  const { logger, metrics } = services;
  const sessions = new SessionManager();
  const state: ApiState = { shuttingDown: false };
  const sockets = new SessionSocketServer(services, sessions);
  const router = createApiRouter(services, sessions, state);
  metrics.gauge("sessions_active", () => sessions.count("active"));
  metrics.gauge("sessions_suspended", () => sessions.count("suspended"));

  const cors = (req: IncomingMessage): Record<string, string> => {
    const origin = req.headers.origin;
    if (origin === undefined || !config.corsOrigins.includes(origin)) return {};
    return {
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "false",
      "access-control-allow-headers": "authorization, content-type",
      "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "access-control-max-age": "600",
      vary: "Origin",
    };
  };

  // HSTS whenever clients reach us over TLS (directly or via a terminating proxy).
  const hsts: Record<string, string> = config.tlsCertFile !== undefined || config.tlsTerminatedAtProxy ? { "strict-transport-security": "max-age=31536000; includeSubDomains" } : {};

  const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
    const started = performance.now();
    const headers = { ...hsts, ...cors(req) };
    res.on("finish", () => {
      metrics.inc("http_requests_total", { method: req.method ?? "GET", status: `${Math.floor(res.statusCode / 100)}xx` });
      logger.debug("http.request", { method: req.method, status: res.statusCode, durationMs: Math.round(performance.now() - started) });
    });
    if (req.method === "OPTIONS") {
      send(res, { status: 204, headers });
      return;
    }
    router
      .handle(req, res, headers)
      .then((handled) => {
        if (!handled) send(res, { status: 404, json: { error: { code: "not_found", message: "Not found." } }, headers });
      })
      .catch((error: unknown) => {
        logger.error("http.unhandled", errorFields(error));
        if (!res.headersSent) send(res, { status: 500, json: { error: { code: "internal", message: "Internal error." } } });
        else res.destroy();
      });
  };

  const tls = config.tlsCertFile !== undefined && config.tlsKeyFile !== undefined;
  const server: Server = tls
    ? (createHttpsServer({ cert: readFileSync(config.tlsCertFile!), key: readFileSync(config.tlsKeyFile!), minVersion: "TLSv1.3" }, onRequest) as unknown as Server)
    : createHttpServer(onRequest);
  server.on("upgrade", (req, socket, head: Buffer) => {
    if (state.shuttingDown || !sockets.handleUpgrade(req, socket, head)) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
    }
  });

  const jobs: (() => void)[] = [];

  return {
    config,
    services,
    sessions,
    server,
    sockets,

    async start() {
      if (config.devSeed) await seedDevWorkspace(services);
      for (const workspace of await services.workspaces.listWorkspaces()) {
        services.history.retention.setFromPolicy(await services.workspaces.getPolicy(workspace.id));
      }
      jobs.push(
        services.history.startPurgeJob(config.purgeIntervalMs, {
          onResult: (r) => logger.info("history.purged", { workspaces: r.workspaces, sessions: r.sessions, entries: r.entries, auditRecords: r.auditRecords }),
          onError: (e) => logger.warn("history.purge_failed", errorFields(e)),
        }),
      );
      const flush = setInterval(() => {
        services.telemetry.flush().catch((e: unknown) => logger.warn("telemetry.flush_failed", errorFields(e)));
      }, config.telemetryFlushMs);
      flush.unref();
      jobs.push(() => clearInterval(flush));

      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, () => {
          server.off("error", reject);
          resolve();
        });
      });
      const address = server.address() as AddressInfo;
      const host = address.address === "::" || address.address === "0.0.0.0" ? "127.0.0.1" : address.address;
      const scheme = tls ? "https" : "http";
      const url = `${scheme}://${host.includes(":") ? `[${host}]` : host}:${address.port}`;
      logger.info("gateway.listening", { port: address.port, tls, region: config.region, storage: config.storage });
      logger.debug("gateway.config", Object.fromEntries(Object.entries(describeConfig(config)).map(([k, v]) => [k, typeof v === "object" ? JSON.stringify(v) : (v as string)])));
      return { host, port: address.port, url, wsUrl: `${tls ? "wss" : "ws"}://${url.slice(url.indexOf("//") + 2)}/v1/session` };
    },

    async stop() {
      if (state.shuttingDown) return;
      state.shuttingDown = true;
      logger.info("gateway.stopping", { sessions: sessions.count() });
      for (const stopJob of jobs.splice(0)) stopJob();
      await sessions.shutdown();
      await sockets.close();
      await new Promise<void>((resolve) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
      await services.close();
      logger.info("gateway.stopped");
    },
  };
}
