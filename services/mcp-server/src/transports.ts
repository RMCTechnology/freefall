/** Transports: stdio and streamable HTTP. */
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

/** Serve one MCP server on stdin/stdout. Stdout carries protocol frames only; log to stderr. */
export async function serveStdio(server: McpServer): Promise<void> {
  await server.connect(new StdioServerTransport());
}

/** Options for {@link serveHttp}. */
export interface HttpOptions {
  host: string;
  port: number;
  /** Bearer token MCP clients must present. Strongly recommended; required for non-loopback hosts. */
  token?: string | undefined;
  /** Path of the MCP endpoint, default `/mcp`. */
  path?: string;
  /**
   * Browser origins allowed to call the endpoint. MCP clients are not web
   * pages, so by default any request that carries an `Origin` header is
   * refused (blocks cross-site and DNS-rebinding requests from a browser).
   */
  allowedOrigins?: readonly string[];
  /**
   * Extra `Host` header values accepted. When bound to a loopback address
   * only loopback host names are accepted by default (DNS-rebinding defence).
   */
  allowedHosts?: readonly string[];
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** Host name of a `Host` header value, lower-cased, without the port. */
function hostName(header: string | undefined): string | undefined {
  if (header === undefined || header === "") return undefined;
  try {
    return new URL(`http://${header}`).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * Why a request must be refused before it reaches MCP (security review R-03),
 * or undefined. Exported for tests.
 */
export function rejectReason(req: Pick<IncomingMessage, "headers">, options: Pick<HttpOptions, "host" | "allowedOrigins" | "allowedHosts">): string | undefined {
  const origin = req.headers.origin;
  if (origin !== undefined && !(options.allowedOrigins ?? []).includes(origin)) return "Origin not allowed";
  const host = hostName(req.headers.host);
  const extra = (options.allowedHosts ?? []).map((h) => h.toLowerCase());
  if (host !== undefined && extra.includes(host)) return undefined;
  if (LOOPBACK_HOSTS.has(options.host.toLowerCase())) {
    if (host === undefined || !LOOPBACK_HOSTS.has(host)) return "Host not allowed";
  }
  return undefined;
}

/** Running HTTP endpoint. */
export interface HttpHandle {
  url: string;
  port: number;
  close(): Promise<void>;
}

function tokenOk(header: string | undefined, token: string): boolean {
  const given = Buffer.from((header ?? "").replace(/^Bearer\s+/i, ""));
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}

async function readJson(req: IncomingMessage, limit = 1_000_000): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error("body too large");
    chunks.push(c as Buffer);
  }
  return chunks.length === 0 ? undefined : JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function reply(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

/**
 * Serve MCP over streamable HTTP. A fresh {@link McpServer} (from `factory`) and
 * transport are created per MCP session, so state never leaks between clients.
 */
export async function serveHttp(factory: () => McpServer, options: HttpOptions): Promise<HttpHandle> {
  const path = options.path ?? "/mcp";
  const transports = new Map<string, StreamableHTTPServerTransport>();

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== path) return reply(res, 404, "Not found");
    const refused = rejectReason(req, options);
    if (refused !== undefined) return reply(res, 403, refused);
    if (options.token !== undefined && !tokenOk(req.headers.authorization, options.token)) return reply(res, 401, "Unauthorized");
    const sid = req.headers["mcp-session-id"];
    const sessionId = Array.isArray(sid) ? sid[0] : sid;
    if (req.method === "POST") {
      let body: unknown;
      try {
        body = await readJson(req);
      } catch {
        return reply(res, 400, "Invalid JSON body");
      }
      let transport = sessionId !== undefined ? transports.get(sessionId) : undefined;
      if (transport === undefined) {
        if (sessionId !== undefined) return reply(res, 404, "Unknown session");
        const created = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => void transports.set(id, created),
        });
        created.onclose = () => {
          if (created.sessionId !== undefined) transports.delete(created.sessionId);
        };
        await factory().connect(created);
        transport = created;
      }
      await transport.handleRequest(req, res, body);
    } else if (req.method === "GET" || req.method === "DELETE") {
      const transport = sessionId !== undefined ? transports.get(sessionId) : undefined;
      if (transport === undefined) return reply(res, 400, "Missing or unknown mcp-session-id");
      await transport.handleRequest(req, res);
    } else {
      reply(res, 405, "Method not allowed");
    }
  };

  const http: HttpServer = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) reply(res, 500, "Internal error");
      else res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(options.port, options.host, resolve);
  });
  const port = (http.address() as AddressInfo).port;
  const hostPart = options.host.includes(":") ? `[${options.host}]` : options.host;
  return {
    url: `http://${hostPart}:${port}${path}`,
    port,
    close: async () => {
      await Promise.all([...transports.values()].map((t) => t.close().catch(() => undefined)));
      await new Promise<void>((resolve) => {
        http.close(() => resolve());
        http.closeAllConnections();
      });
    },
  };
}
