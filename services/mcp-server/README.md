# @freefall/mcp-server

Exposes the Freefall agent as an [MCP](https://modelcontextprotocol.io) server (FR-21) so other agents (Claude Code, ccagent, any MCP client) can ask it to operate the user's Mac.

The server is a client of the Freefall gateway: it authenticates with a **workspace API token**, starts a text-input session over the gateway WebSocket (`/v1/session`, `platform: "sdk"`) for each task, and uses REST (`/v1/me/recipes`) for recipes.

## Safety model

- **The MCP caller can never approve anything.** Confirmations for irreversible actions (send, delete, pay, ...) are shown to and answered by the human on the Mac. This server never sends `confirmation.response` or `injection.response`, and no tool exists to do so. A task waiting on the human reports `state: "awaiting_human"` with an `awaitingHuman` description; the caller can only poll or `cancel_task`.
- Every tool result carries an `approvalPolicy` statement, and the descriptions of `run_task` / `run_recipe` state the rule explicitly.
- Screen text returned by `get_screen_summary` is marked as untrusted data. Secure fields are never included. No screen frames or audio are requested, stored or returned.
- The workspace policy, safety guard and injection detector run in the gateway exactly as for a voice session.

## Tools

| Tool | Purpose |
| --- | --- |
| `run_task` | `instruction`, `language` (`en`/`tr`/`auto`), `mode` (`act`/`teach`), `wait` (default true), `timeoutSec`. Returns the final state, or the `taskId` to poll. |
| `get_task_status` | State, plan, last agent message, pending human decision. |
| `cancel_task` | Stop a task (user stop). Does not answer any confirmation. |
| `list_recipes` | The user's saved recipes and their parameters. |
| `run_recipe` | `name`, `params`, `wait`, `timeoutSec`. |
| `get_screen_summary` | Compact AX text of the frontmost app (`focused_window`, `focused_app`, `menu_bar`). Needs a Mac bridge, see below. |

Task states: `starting`, `running`, `awaiting_human`, `paused`, `completed`, `failed`, `cancelled`.

## Configuration (environment variables)

| Variable | Required | Meaning |
| --- | --- | --- |
| `FREEFALL_GATEWAY_URL` | yes | Gateway base URL, e.g. `https://gw.example.com` |
| `FREEFALL_API_TOKEN` | yes | Workspace API token (bearer) |
| `FREEFALL_WORKSPACE_ID` | yes | Workspace id |
| `FREEFALL_MCP_TRANSPORT` | no | `stdio` (default) or `http` |
| `FREEFALL_MCP_HTTP_HOST` / `FREEFALL_MCP_HTTP_PORT` | no | Defaults `127.0.0.1` / `8787` |
| `FREEFALL_MCP_HTTP_TOKEN` | http | Bearer token MCP clients must send (min 16 chars; required on non-loopback hosts) |
| `FREEFALL_MCP_MAX_TASKS` | no | Concurrent tasks, default 2 |
| `FREEFALL_MCP_DEFAULT_WAIT_SEC` | no | Default `wait` timeout, default 120 |

Secrets are only read from the environment and are never logged. In stdio mode stdout carries protocol frames only; diagnostics go to stderr.

## Client configuration

Claude Code (stdio):

```bash
claude mcp add freefall \
  --env FREEFALL_GATEWAY_URL=https://gw.example.com \
  --env FREEFALL_API_TOKEN=... \
  --env FREEFALL_WORKSPACE_ID=ws_... \
  -- pnpm --silent --filter @freefall/mcp-server start
```

Generic MCP client (`mcpServers` JSON):

```json
{
  "mcpServers": {
    "freefall": {
      "command": "pnpm",
      "args": ["--silent", "--filter", "@freefall/mcp-server", "start"],
      "cwd": "/path/to/freefall",
      "env": {
        "FREEFALL_GATEWAY_URL": "https://gw.example.com",
        "FREEFALL_API_TOKEN": "<workspace api token>",
        "FREEFALL_WORKSPACE_ID": "ws_..."
      }
    }
  }
}
```

Streamable HTTP: run with `FREEFALL_MCP_TRANSPORT=http FREEFALL_MCP_HTTP_TOKEN=<token>` and point the client at `http://127.0.0.1:8787/mcp` with header `Authorization: Bearer <token>`:

```bash
claude mcp add --transport http freefall http://127.0.0.1:8787/mcp --header "Authorization: Bearer <token>"
```

## Programmatic use

```ts
import { createFreefallMcpServer, GatewayRest, TaskManager, serveStdio } from "@freefall/mcp-server";

const gateway = { gatewayUrl, apiToken, workspaceId };
const tasks = new TaskManager({ gateway, bridge /* optional DeviceBridge */ });
await serveStdio(createFreefallMcpServer({ tasks, rest: new GatewayRest(gateway) }));
```

### Mac bridge (`DeviceBridge`)

The MCP session is a headless gateway client. Reading the screen and executing actions need a link to the Freefall client on the Mac, supplied as a `DeviceBridge { snapshot(scope), execute(actionRequest) }`. `execute` must show any confirmation to the human on the Mac and proceed only on their approval. Without a bridge the session declares no capabilities, `get_screen_summary` reports that the screen is unavailable, and actions requested by the agent are answered with a `failed` result instead of being executed.

## Development

```bash
pnpm --filter @freefall/mcp-server typecheck
pnpm --filter @freefall/mcp-server test   # tools against an in-test mock gateway (ws + http)
```
