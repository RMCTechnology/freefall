/**
 * A tiny HTTP router on `node:http` (no framework dependency): route
 * templates with `:params` (the same syntax as the protocol's `ROUTES`),
 * JSON bodies with a size limit, JSON / text / streamed responses and
 * protocol error bodies (`HttpErrorBody`).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ErrorCode } from "@freefall/protocol";
import { ZodError } from "zod";

/** HTTP methods the router serves. */
export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** A response: JSON body, raw text, or a stream of text chunks. */
export type HttpResult =
  | { status: number; json?: unknown; headers?: Record<string, string> }
  | { status: number; text: string; contentType: string; headers?: Record<string, string> }
  | { status: number; stream: AsyncIterable<string>; contentType: string; headers?: Record<string, string> };

/** Per-request context handed to handlers. */
export interface RouteContext {
  req: IncomingMessage;
  url: URL;
  params: Record<string, string>;
  query: Record<string, string>;
  /** Parse the JSON body (once). Throws {@link HttpError} on bad JSON or oversize bodies. */
  body(): Promise<unknown>;
}

/** A route handler. */
export type RouteHandler = (ctx: RouteContext) => Promise<HttpResult>;

/** An error carrying a protocol error code and HTTP status. */
export class HttpError extends Error {
  override readonly name = "HttpError";
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** HTTP status for a protocol error code. */
export function statusFor(code: ErrorCode): number {
  switch (code) {
    case "unauthorized":
      return 401;
    case "forbidden":
      return 403;
    case "not_found":
    case "workspace_not_found":
      return 404;
    case "quota_exhausted":
      return 402;
    case "rate_limited":
      return 429;
    case "resume_failed":
      return 409;
    case "provider_unavailable":
      return 503;
    case "internal":
      return 500;
    default:
      return 400;
  }
}

interface Route {
  method: HttpMethod;
  template: string;
  regex: RegExp;
  names: string[];
  handler: RouteHandler;
}

function compile(template: string): { regex: RegExp; names: string[] } {
  const names: string[] = [];
  const pattern = template
    .split("/")
    .map((segment) => {
      if (segment.startsWith(":")) {
        names.push(segment.slice(1));
        return "([^/]+)";
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return { regex: new RegExp(`^${pattern}/?$`), names };
}

/** Read a request body up to `limit` bytes. */
export async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > limit) throw new HttpError(413, "bad_request", "Request body too large.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Method + path router. */
export class Router {
  readonly #routes: Route[] = [];

  constructor(private readonly bodyLimit = 1024 * 1024) {}

  /** Register a handler for `method` on a `:param` route template. */
  on(method: HttpMethod, template: string, handler: RouteHandler): this {
    const { regex, names } = compile(template);
    this.#routes.push({ method, template, regex, names, handler });
    return this;
  }

  /** Dispatch a request. Returns false when no route matched the path. */
  async handle(req: IncomingMessage, res: ServerResponse, headers: Record<string, string> = {}): Promise<boolean> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const matching = this.#routes.filter((r) => r.regex.test(url.pathname));
    if (matching.length === 0) return false;
    const route = matching.find((r) => r.method === req.method);
    if (route === undefined) {
      send(res, { status: 405, json: { error: { code: "bad_request", message: "Method not allowed." } }, headers: { ...headers, allow: matching.map((r) => r.method).join(", ") } });
      return true;
    }
    const match = route.regex.exec(url.pathname)!;
    const params: Record<string, string> = {};
    try {
      route.names.forEach((name, i) => {
        params[name] = decodeURIComponent(match[i + 1] ?? "");
      });
    } catch {
      send(res, { status: 400, json: { error: { code: "bad_request", message: "Malformed path." } }, headers });
      return true;
    }
    let parsed: unknown;
    let read = false;
    const ctx: RouteContext = {
      req,
      url,
      params,
      query: Object.fromEntries(url.searchParams.entries()),
      body: async () => {
        if (read) return parsed;
        read = true;
        const text = await readBody(req, this.bodyLimit);
        if (text.trim().length === 0) {
          parsed = undefined;
          return parsed;
        }
        const type = req.headers["content-type"] ?? "";
        if (!/^application\/(.+\+)?json\b/i.test(type)) throw new HttpError(415, "bad_request", "Content-Type must be application/json.");
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new HttpError(400, "bad_request", "Invalid JSON body.");
        }
        return parsed;
      },
    };
    let result: HttpResult;
    try {
      result = await route.handler(ctx);
    } catch (error) {
      result = errorResult(error);
    }
    await sendAsync(res, { ...result, headers: { ...headers, ...result.headers } });
    return true;
  }
}

/** Convert any thrown value into an error response. */
export function errorResult(error: unknown): HttpResult {
  if (error instanceof HttpError) return { status: error.status, json: { error: { code: error.code, message: error.message } } };
  if (error instanceof ZodError) {
    const message = error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "<body>"}: ${i.message}`)
      .join("; ");
    return { status: 400, json: { error: { code: "bad_request", message: `Invalid request: ${message}` } } };
  }
  const code = (error as { code?: unknown } | undefined)?.code;
  if (error instanceof Error && error.name === "AccessError" && typeof code === "string") {
    return { status: statusFor(code as ErrorCode), json: { error: { code, message: error.message } } };
  }
  return { status: 500, json: { error: { code: "internal", message: "Internal error." } }, headers: { "x-freefall-error": error instanceof Error ? error.name : "unknown" } };
}

const SECURITY_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  // The API serves data, never documents: nothing may be framed, scripted or referred.
  "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
};

/** Write a non-streamed response. */
export function send(res: ServerResponse, result: HttpResult): void {
  void sendAsync(res, result);
}

async function sendAsync(res: ServerResponse, result: HttpResult): Promise<void> {
  const headers: Record<string, string> = { ...SECURITY_HEADERS, ...result.headers };
  if ("stream" in result) {
    res.writeHead(result.status, { ...headers, "content-type": result.contentType });
    try {
      for await (const chunk of result.stream) {
        if (!res.write(chunk)) await new Promise<void>((resolve) => res.once("drain", () => resolve()));
      }
    } catch {
      // Headers are already sent: abort so the client sees an incomplete download, not a truncated "success".
      res.destroy();
      return;
    }
    res.end();
    return;
  }
  if ("text" in result) {
    res.writeHead(result.status, { ...headers, "content-type": result.contentType });
    res.end(result.text);
    return;
  }
  if (result.json === undefined || result.status === 204) {
    res.writeHead(result.status, headers);
    res.end();
    return;
  }
  const body = JSON.stringify(result.json);
  res.writeHead(result.status, { ...headers, "content-type": "application/json; charset=utf-8", "content-length": String(Buffer.byteLength(body)) });
  res.end(body);
}
