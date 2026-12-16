/** Local mock WebSocket server for adapter tests (loopback only, no external network). */
import type { IncomingMessage } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";

export interface MockConnection {
  socket: WebSocket;
  request: IncomingMessage;
  /** Text messages parsed as JSON. */
  json: Record<string, unknown>[];
  /** Binary messages. */
  binary: Buffer[];
  /** Resolves when a JSON message matching the predicate arrives. */
  waitFor(predicate: (m: Record<string, unknown>) => boolean): Promise<Record<string, unknown>>;
}

export interface MockServer {
  url: string;
  connections: MockConnection[];
  nextConnection(): Promise<MockConnection>;
  close(): Promise<void>;
}

/** Start a mock server; `onConnection` scripts the provider side. `rejectStatus` fails the handshake. */
export async function startMockServer(onConnection?: (c: MockConnection) => void, rejectStatus?: number): Promise<MockServer> {
  const wss = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    ...(rejectStatus ? { verifyClient: (_info: unknown, cb: (ok: boolean, code?: number) => void) => cb(false, rejectStatus) } : {}),
  });
  await new Promise<void>((r) => wss.once("listening", () => r()));
  const address = wss.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const connections: MockConnection[] = [];
  const waiters: ((c: MockConnection) => void)[] = [];
  wss.on("connection", (socket, request) => {
    const json: Record<string, unknown>[] = [];
    const binary: Buffer[] = [];
    const pending: { pred: (m: Record<string, unknown>) => boolean; resolve: (m: Record<string, unknown>) => void }[] = [];
    socket.on("message", (data: Buffer, isBinary: boolean) => {
      if (isBinary) {
        binary.push(Buffer.from(data));
        return;
      }
      const msg = JSON.parse(data.toString("utf8")) as Record<string, unknown>;
      json.push(msg);
      for (const p of [...pending]) {
        if (p.pred(msg)) {
          pending.splice(pending.indexOf(p), 1);
          p.resolve(msg);
        }
      }
    });
    const conn: MockConnection = {
      socket,
      request,
      json,
      binary,
      waitFor: (pred) => {
        const found = json.find(pred);
        if (found) return Promise.resolve(found);
        return new Promise((resolve) => pending.push({ pred, resolve }));
      },
    };
    connections.push(conn);
    onConnection?.(conn);
    waiters.shift()?.(conn);
  });
  return {
    url: `ws://127.0.0.1:${port}`,
    connections,
    nextConnection: () => {
      const existing = connections.at(-1);
      if (existing && waiters.length === 0 && connections.length > 0) return Promise.resolve(existing);
      return new Promise((r) => waiters.push(r));
    },
    close: () =>
      new Promise<void>((r) => {
        for (const c of wss.clients) c.terminate();
        wss.close(() => r());
      }),
  };
}

/** Collect all events of an async iterable. */
export async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) out.push(v);
  return out;
}
