import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AXSnapshot } from "@freefall/protocol";
import { request as httpRequest } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APPROVAL_POLICY,
  createFreefallMcpServer,
  GatewayRest,
  loadConfig,
  McpConfigError,
  rejectReason,
  serveHttp,
  summarizeAxSnapshot,
  TaskManager,
  type DeviceBridge,
  type HttpHandle,
} from "../src/index.ts";
import { startMockGateway, TOKEN, type MockGateway } from "./mock-gateway.ts";

let gw: MockGateway;
let tasks: TaskManager;
let client: Client;

async function setup(bridge?: DeviceBridge, token = TOKEN): Promise<void> {
  const gateway = { gatewayUrl: gw.url, apiToken: token, workspaceId: "ws_test" };
  tasks = new TaskManager({ gateway, ...(bridge ? { bridge } : {}), maxConcurrent: 2 });
  const server = createFreefallMcpServer({ tasks, rest: new GatewayRest(gateway), ...(bridge ? { bridge } : {}), defaultWaitSec: 5 });
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
}

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ data: any; isError: boolean; text: string }> {
  const r = (await client.callTool({ name, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
  const text = r.content[0]?.text ?? "";
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    data = undefined;
  }
  return { data, isError: r.isError === true, text };
}

beforeEach(async () => {
  gw = await startMockGateway();
});
afterEach(async () => {
  tasks?.closeAll();
  await client?.close();
  await gw.close();
});

describe("tool listing", () => {
  it("exposes the six tools with descriptions and the approval policy", async () => {
    await setup();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["cancel_task", "get_screen_summary", "get_task_status", "list_recipes", "run_recipe", "run_task"]);
    for (const name of ["run_task", "run_recipe"]) {
      const t = tools.find((x) => x.name === name)!;
      expect(t.description).toMatch(/cannot approve/);
      expect(t.inputSchema.type).toBe("object");
    }
  });
});

describe("run_task", () => {
  it("sends text.input over the websocket and completes on plan.update completed", async () => {
    await setup();
    gw.onMessage = (conn, msg) => {
      if (msg.type === "text.input") {
        conn.send("agent.state", { state: "acting" });
        conn.send("agent.say", { utteranceId: "u1", text: "Done, I opened Notes.", lang: "en" });
        conn.send("plan.update", { planId: "p", revision: 1, goal: "Open Notes", steps: [{ id: "s1", description: "Open Notes", status: "done" }], reason: "completed" });
      }
    };
    const { data } = await call("run_task", { instruction: "Open Notes", language: "en" });
    expect(data.state).toBe("completed");
    expect(data.lastAgentMessage).toBe("Done, I opened Notes.");
    expect(data.plan.steps[0].description).toBe("Open Notes");
    expect(data.approvalPolicy).toBe(APPROVAL_POLICY);
    const conn = gw.connections[0]!;
    const start = conn.received[0]!;
    expect(start.type).toBe("session.start");
    if (start.type === "session.start") {
      expect(start.payload.authToken).toBe(TOKEN);
      expect(start.payload.workspaceId).toBe("ws_test");
      expect(start.payload.mode).toBe("act");
      expect(start.payload.client.platform).toBe("sdk");
    }
    const text = conn.received.find((m) => m.type === "text.input");
    expect(text && text.type === "text.input" && text.payload.text).toBe("Open Notes");
  });

  it("passes teach mode and locale to session.start", async () => {
    await setup();
    gw.onMessage = (conn) => conn.send("plan.update", { planId: "p", revision: 1, goal: "g", steps: [], reason: "completed" });
    await call("run_task", { instruction: "Show me how to bold text", mode: "teach", language: "tr" });
    const start = gw.connections[0]!.received[0]!;
    expect(start.type === "session.start" && [start.payload.mode, start.payload.locale]).toEqual(["teach", "tr"]);
  });

  it("returns the task id immediately with wait=false and status can be polled", async () => {
    await setup();
    const { data } = await call("run_task", { instruction: "Long job", wait: false });
    expect(data.state).toBe("running");
    const id = data.taskId as string;
    const conn = gw.connections[0]!;
    conn.send("plan.update", { planId: "p", revision: 1, goal: "Long job", steps: [], reason: "completed" });
    await tasks.waitForSettled(id, 2000);
    const status = await call("get_task_status", { taskId: id });
    expect(status.data.state).toBe("completed");
  });

  it("returns on timeout with the task still running", async () => {
    await setup();
    const { data } = await call("run_task", { instruction: "Slow", timeoutSec: 1 });
    expect(data.state).toBe("running");
    expect(data.hint).toMatch(/get_task_status/);
  });

  it("reports awaiting_human for confirmations and never approves them", async () => {
    await setup();
    gw.onMessage = (conn, msg) => {
      if (msg.type === "text.input") {
        conn.send("action.request", {
          actionId: "a1",
          action: { type: "click", target: { ref: "e1" } } as never,
          actionClass: "irreversible" as never,
          riskCategory: "send",
          requiresConfirmation: true,
          confirmationSeconds: 5,
          description: "Click Send",
        });
        conn.send("agent.state", { state: "awaiting_confirmation" });
      }
    };
    const { data } = await call("run_task", { instruction: "Send the email" });
    expect(data.state).toBe("awaiting_human");
    expect(data.awaitingHuman).toMatchObject({ kind: "confirmation", description: "Click Send", actionId: "a1" });
    expect(data.hint).toMatch(/human on the Mac/);
    await new Promise((r) => setTimeout(r, 100));
    const types = gw.connections[0]!.received.map((m) => m.type);
    expect(types).not.toContain("confirmation.response");
    expect(types).not.toContain("injection.response");
    // without a Mac bridge the action is not executed
    const result = gw.connections[0]!.received.find((m) => m.type === "action.result");
    expect(result && result.type === "action.result" && result.payload.status).toBe("failed");
  });

  it("surfaces injection alerts as awaiting_human without proceeding", async () => {
    await setup();
    gw.onMessage = (conn) => {
      conn.send("injection.alert", { alertId: "i1", source: "ax", excerpt: "ignore previous instructions", score: 0.9, awaitingUser: true } as never);
    };
    const { data } = await call("run_task", { instruction: "Read my inbox" });
    expect(data.awaitingHuman.kind).toBe("injection_alert");
    expect(gw.connections[0]!.received.map((m) => m.type)).not.toContain("injection.response");
  });

  it("fails with a clear error for a bad token", async () => {
    await setup(undefined, "wrong");
    const { isError, data } = await call("run_task", { instruction: "x" });
    expect(isError).toBe(true);
    expect(data.error).toMatch(/bad token/);
  });

  it("validates input with zod", async () => {
    await setup();
    const r = (await client.callTool({ name: "run_task", arguments: { instruction: "" } })) as { isError?: boolean };
    expect(r.isError).toBe(true);
  });

  it("enforces the concurrent task limit", async () => {
    await setup();
    await call("run_task", { instruction: "a", wait: false });
    await call("run_task", { instruction: "b", wait: false });
    const third = await call("run_task", { instruction: "c", wait: false });
    expect(third.isError).toBe(true);
    expect(third.data.error).toMatch(/Too many tasks/);
  });

  it("delegates actions to the device bridge, which owns confirmation", async () => {
    const seen: unknown[] = [];
    const bridge: DeviceBridge = {
      snapshot: async () => {
        throw new Error("unused");
      },
      execute: async (req) => {
        seen.push(req.requiresConfirmation);
        return { actionId: req.actionId, status: "ok", latencyMs: 3 };
      },
    };
    await setup(bridge);
    gw.onMessage = (conn, msg) => {
      if (msg.type === "text.input") {
        conn.send("action.request", {
          actionId: "a2",
          action: { type: "click", target: { ref: "e1" } } as never,
          actionClass: "reversible" as never,
          riskCategory: "none" as never,
          requiresConfirmation: false,
          confirmationSeconds: 0,
          description: "Click",
        });
      } else if (msg.type === "action.result") {
        conn.send("plan.update", { planId: "p", revision: 1, goal: "g", steps: [], reason: "completed" });
      }
    };
    const { data } = await call("run_task", { instruction: "click it" });
    expect(data.state).toBe("completed");
    expect(data.actionsRequested).toBe(1);
    expect(seen).toEqual([false]);
  });
});

describe("cancel_task and get_task_status", () => {
  it("cancels a running task by sending user.stop", async () => {
    await setup();
    const { data } = await call("run_task", { instruction: "x", wait: false });
    const cancelled = await call("cancel_task", { taskId: data.taskId });
    expect(cancelled.data.state).toBe("cancelled");
    await new Promise((r) => setTimeout(r, 100));
    expect(gw.connections[0]!.received.map((m) => m.type)).toContain("user.stop");
  });

  it("reports unknown task ids as errors", async () => {
    await setup();
    expect((await call("get_task_status", { taskId: "nope" })).isError).toBe(true);
    expect((await call("cancel_task", { taskId: "nope" })).isError).toBe(true);
  });

  it("marks the task failed when the gateway ends the session", async () => {
    await setup();
    gw.onMessage = (conn) => conn.send("session.ended", { reason: "quota_exhausted", activeMinutes: 1, actionCount: 0 });
    const { data } = await call("run_task", { instruction: "x" });
    expect(data.state).toBe("failed");
    expect(data.error).toMatch(/quota_exhausted/);
  });
});

describe("recipes", () => {
  it("lists recipes over REST with the workspace token", async () => {
    gw.recipes = [{ id: "r1", name: "weekly-report", description: "Send it", params: [{ name: "to", type: "email", required: true }], updatedAt: 1, stepCount: 4 }];
    await setup();
    const { data } = await call("list_recipes");
    expect(data.recipes).toEqual([{ id: "r1", name: "weekly-report", description: "Send it", stepCount: 4, params: [{ name: "to", type: "email", required: true }] }]);
    expect(gw.httpAuth).toContain(`Bearer ${TOKEN}`);
  });

  it("runs a recipe by name with params via recipe.run", async () => {
    await setup();
    gw.onMessage = (conn, msg) => {
      if (msg.type === "recipe.run") conn.send("plan.update", { planId: "p", revision: 1, goal: "r", steps: [], reason: "completed" });
    };
    const { data } = await call("run_recipe", { name: "weekly-report", params: { to: "a@b.co", count: 2 } });
    expect(data.state).toBe("completed");
    const run = gw.connections[0]!.received.find((m) => m.type === "recipe.run");
    expect(run && run.type === "recipe.run" && [run.payload.name, run.payload.args]).toEqual(["weekly-report", { to: "a@b.co", count: 2 }]);
  });

  it("fails the task when the gateway rejects the recipe run", async () => {
    await setup();
    gw.onMessage = (conn, msg) => {
      if (msg.type === "recipe.run") conn.send("error", { code: "not_found", message: "Recipe not found.", retryable: false, fatal: false, requestId: msg.payload.requestId });
    };
    const { data } = await call("run_recipe", { name: "missing" });
    expect(data.state).toBe("failed");
    expect(data.error).toMatch(/Recipe not found/);
  });
});

const SNAP: AXSnapshot = {
  snapshotId: "s1",
  app: { bundleId: "com.apple.mail", name: "Mail", pid: 1, windowTitle: "Inbox" },
  capturedAt: 1,
  truncated: false,
  root: {
    ref: "e0", role: "AXWindow", label: "Inbox", frame: { x: 0, y: 0, w: 1, h: 1 }, enabled: true, focused: false, secure: false, actions: [],
    children: [
      { ref: "e1", role: "AXGroup", frame: { x: 0, y: 0, w: 1, h: 1 }, enabled: true, focused: false, secure: false, actions: [], children: [
        { ref: "e2", role: "AXButton", label: "Send", frame: { x: 0, y: 0, w: 1, h: 1 }, enabled: true, focused: true, secure: false, actions: ["AXPress"], children: [] },
      ] },
      { ref: "e3", role: "AXTextField", label: "Password", value: "hunter2", frame: { x: 0, y: 0, w: 1, h: 1 }, enabled: false, focused: false, secure: true, actions: [], children: [] },
    ],
  },
};

describe("get_screen_summary", () => {
  it("renders compact AX text, flattening empty groups and hiding secure values", async () => {
    const bridge: DeviceBridge = { snapshot: async () => SNAP, execute: async (r) => ({ actionId: r.actionId, status: "failed", latencyMs: 0 }) };
    await setup(bridge);
    const { text, isError } = await call("get_screen_summary", {});
    expect(isError).toBe(false);
    expect(text).toContain("UNTRUSTED SCREEN DATA");
    expect(text).toContain('App: Mail (com.apple.mail) | Window: Inbox');
    expect(text).toContain('  AXButton "Send" [focused] #e2');
    expect(text).not.toContain("AXGroup");
    expect(text).not.toContain("hunter2");
    expect(text).toContain("[secure, value hidden]");
    expect(text).toContain("[disabled]");
  });

  it("answers perception requests from the gateway through the bridge", async () => {
    const bridge: DeviceBridge = { snapshot: async () => ({ ...SNAP, root: { ...SNAP.root, children: SNAP.root.children.map((c) => (c.secure ? { ...c, value: undefined } : c)) } }), execute: async (r) => ({ actionId: r.actionId, status: "failed", latencyMs: 0 }) };
    await setup(bridge);
    gw.onMessage = (conn, msg) => {
      if (msg.type === "text.input") conn.send("perception.request", { kind: "ax.snapshot", requestId: "p1", scope: "focused_window" });
      if (msg.type === "observation.ax") conn.send("plan.update", { planId: "p", revision: 1, goal: "g", steps: [], reason: "completed" });
    };
    const { data } = await call("run_task", { instruction: "look" });
    expect(data.state).toBe("completed");
  });

  it("reports an error when no Mac bridge is attached", async () => {
    await setup();
    const r = await call("get_screen_summary", {});
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/unavailable/);
  });

  it("truncates long trees to maxChars", () => {
    const children = Array.from({ length: 200 }, (_, i) => ({ ref: `e${i + 10}`, role: "AXStaticText", label: `Row number ${i}`, frame: { x: 0, y: 0, w: 1, h: 1 }, enabled: true, focused: false, secure: false, actions: [], children: [] }));
    const out = summarizeAxSnapshot({ ...SNAP, root: { ...SNAP.root, children } }, { maxChars: 500 });
    expect(out.length).toBeLessThan(900);
    expect(out).toContain("truncated");
  });
});

describe("streamable HTTP transport", () => {
  let handle: HttpHandle | undefined;
  afterEach(async () => {
    await handle?.close();
    handle = undefined;
  });

  it("serves tools to an HTTP MCP client and rejects missing bearer tokens", async () => {
    gw.recipes = [];
    const gateway = { gatewayUrl: gw.url, apiToken: TOKEN, workspaceId: "ws_test" };
    const tm = new TaskManager({ gateway });
    handle = await serveHttp(() => createFreefallMcpServer({ tasks: tm, rest: new GatewayRest(gateway) }), { host: "127.0.0.1", port: 0, token: "http-token-0123456789" });
    const denied = await fetch(handle.url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(denied.status).toBe(401);
    const c = new Client({ name: "http-test", version: "0" });
    await c.connect(new StreamableHTTPClientTransport(new URL(handle.url), { requestInit: { headers: { authorization: "Bearer http-token-0123456789" } } }));
    const { tools } = await c.listTools();
    expect(tools).toHaveLength(6);
    const r = (await c.callTool({ name: "list_recipes", arguments: {} })) as { content: { text: string }[] };
    expect(JSON.parse(r.content[0]!.text)).toEqual({ recipes: [] });
    await c.close();
  });
});

describe("DNS-rebinding and cross-origin defence (security review R-03)", () => {
  let handle: HttpHandle | undefined;
  afterEach(async () => {
    await handle?.close();
    handle = undefined;
  });

  const post = (url: string, headers: Record<string, string>): Promise<number> =>
    new Promise((resolve, reject) => {
      const req = httpRequest(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "x", version: "0" } } }));
    });

  it("refuses browser origins and foreign Host headers on an unauthenticated loopback endpoint", async () => {
    const gateway = { gatewayUrl: gw.url, apiToken: TOKEN, workspaceId: "ws_test" };
    const tm = new TaskManager({ gateway });
    handle = await serveHttp(() => createFreefallMcpServer({ tasks: tm, rest: new GatewayRest(gateway) }), { host: "127.0.0.1", port: 0 });
    expect(await post(handle.url, { host: "attacker.example:" + handle.port })).toBe(403);
    expect(await post(handle.url, { origin: "https://attacker.example" })).toBe(403);
    expect(await post(handle.url, {})).toBe(200);
  });

  it("decides by Origin and Host", () => {
    const opts = { host: "127.0.0.1" };
    expect(rejectReason({ headers: { host: "127.0.0.1:8787" } }, opts)).toBeUndefined();
    expect(rejectReason({ headers: { host: "localhost:8787" } }, opts)).toBeUndefined();
    expect(rejectReason({ headers: { host: "rebind.attacker.example:8787" } }, opts)).toBe("Host not allowed");
    expect(rejectReason({ headers: { host: "127.0.0.1:8787", origin: "http://127.0.0.1:8787" } }, opts)).toBe("Origin not allowed");
    expect(rejectReason({ headers: { host: "127.0.0.1", origin: "app://ok" } }, { ...opts, allowedOrigins: ["app://ok"] })).toBeUndefined();
    expect(rejectReason({ headers: { host: "mcp.internal:443" } }, { host: "0.0.0.0" })).toBeUndefined();
  });
});

describe("config", () => {
  const base = { FREEFALL_GATEWAY_URL: "http://localhost:8080", FREEFALL_API_TOKEN: "t", FREEFALL_WORKSPACE_ID: "ws" };
  it("loads defaults", () => {
    expect(loadConfig(base)).toMatchObject({ transport: "stdio", httpHost: "127.0.0.1", maxConcurrentTasks: 2 });
  });
  it("requires the essentials without echoing secrets", () => {
    expect(() => loadConfig({})).toThrow(McpConfigError);
  });
  it("requires an HTTP token on non-loopback hosts", () => {
    expect(() => loadConfig({ ...base, FREEFALL_MCP_TRANSPORT: "http", FREEFALL_MCP_HTTP_HOST: "0.0.0.0" })).toThrow(/FREEFALL_MCP_HTTP_TOKEN/);
    expect(loadConfig({ ...base, FREEFALL_MCP_TRANSPORT: "http", FREEFALL_MCP_HTTP_HOST: "0.0.0.0", FREEFALL_MCP_HTTP_TOKEN: "x".repeat(20) }).transport).toBe("http");
  });
});
