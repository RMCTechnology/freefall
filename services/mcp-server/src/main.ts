/** Entry point: `tsx src/main.ts` (stdio by default, `FREEFALL_MCP_TRANSPORT=http` for streamable HTTP). */
import { GatewayRest } from "./gateway-client.ts";
import { loadConfig, McpConfigError } from "./config.ts";
import { TaskManager } from "./tasks.ts";
import { createFreefallMcpServer } from "./tools.ts";
import { serveHttp, serveStdio } from "./transports.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  const gateway = { gatewayUrl: config.gatewayUrl, apiToken: config.apiToken, workspaceId: config.workspaceId };
  const tasks = new TaskManager({ gateway, maxConcurrent: config.maxConcurrentTasks });
  const rest = new GatewayRest(gateway);
  const build = () => createFreefallMcpServer({ tasks, rest, defaultWaitSec: config.defaultWaitSec });
  const shutdown = (): void => {
    tasks.closeAll();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  if (config.transport === "http") {
    const handle = await serveHttp(build, { host: config.httpHost, port: config.httpPort, token: config.httpToken });
    process.stderr.write(`freefall-mcp listening on ${handle.url}\n`);
  } else {
    await serveStdio(build());
    process.stderr.write("freefall-mcp ready on stdio\n");
  }
}

main().catch((e: unknown) => {
  process.stderr.write(`freefall-mcp: ${e instanceof McpConfigError || e instanceof Error ? e.message : "fatal error"}\n`);
  process.exit(1);
});
