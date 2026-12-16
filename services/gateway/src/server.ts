/**
 * Gateway entry point: `tsx src/server.ts` (or `pnpm --filter @freefall/gateway start`).
 * Reads configuration from the environment, listens, and shuts down
 * gracefully on SIGINT / SIGTERM.
 */
import { createGateway } from "./app.ts";
import { ConfigError, loadConfig } from "./config.ts";
import { createLogger, errorFields } from "./logger.ts";

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(2);
    }
    throw error;
  }
  const logger = createLogger({ level: config.logLevel, base: { service: "freefall-gateway", region: config.region } });
  const gateway = createGateway(config, { logger });
  const { url, wsUrl } = await gateway.start();
  logger.info("gateway.ready", { url, wsUrl });

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    logger.info("gateway.signal", { signal });
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    gateway
      .stop()
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        logger.error("gateway.stop_failed", errorFields(error));
        process.exit(1);
      });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("unhandledRejection", (reason) => logger.error("process.unhandled_rejection", errorFields(reason)));
}

main().catch((error: unknown) => {
  process.stderr.write(`gateway failed to start: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
