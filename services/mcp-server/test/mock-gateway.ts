/** In-test mock gateway: HTTP recipes endpoint plus a scripted WebSocket session endpoint. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { decodeClientMessage, makeServerMessage, SeqCounter, type ClientMessage, type ServerMessageType, type ServerPayloadInput } from "@freefall/protocol";
import { WebSocketServer, type WebSocket } from "ws";

export interface MockConn {
  ws: WebSocket;
  received: ClientMessage[];
  send<T extends ServerMessageType>(type: T, payload: ServerPayloadInput<T>): void;
}

export interface MockGateway {
  url: string;
  token: string;
  connections: MockConn[];
  httpAuth: (string | undefined)[];
  /** Called for every client message after the handshake. */
  onMessage: (conn: MockConn, msg: ClientMessage) => void;
  recipes: unknown[];
  close(): Promise<void>;
}

export const TOKEN = "ws-api-token-for-tests";

export async function startMockGateway(): Promise<MockGateway> {
  const http: Server = createServer((req, res) => {
    gw.httpAuth.push(req.headers.authorization);
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "unauthorized", message: "bad token" } }));
      return;
    }
    if (req.url === "/v1/me/recipes") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ recipes: gw.recipes }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "not_found", message: "nope" } }));
  });
  const wss = new WebSocketServer({ server: http, path: "/v1/session" });
  const gw: MockGateway = {
    url: "",
    token: TOKEN,
    connections: [],
    httpAuth: [],
    onMessage: () => undefined,
    recipes: [],
    close: async () => {
      for (const c of wss.clients) c.terminate();
      wss.close();
      await new Promise<void>((r) => http.close(() => r()));
    },
  };
  wss.on("connection", (ws) => {
    const seq = new SeqCounter();
    const conn: MockConn = {
      ws,
      received: [],
      send: (type, payload) => ws.send(JSON.stringify(makeServerMessage(type, payload, { seq: seq.next() }))),
    };
    gw.connections.push(conn);
    ws.on("message", (data) => {
      const d = decodeClientMessage(data.toString());
      if (!d.ok) return;
      const msg = d.message;
      conn.received.push(msg);
      if (msg.type === "session.start") {
        if (msg.payload.authToken !== TOKEN) {
          conn.send("error", { code: "unauthorized", message: "bad token", retryable: false, fatal: true });
          ws.close(4003);
          return;
        }
        conn.send("session.ready", {
          sessionId: `sess_${gw.connections.length}`,
          resumeToken: "r",
          resumed: false,
          lastClientSeq: 0,
          limits: {
            minFps: 2,
            maxFps: 10,
            maxVideoKbps: 2000,
            maxBinaryFrameBytes: 1_000_000,
            maxActionsPerMinute: 60,
            resumeWindowMs: 5000,
            audioIn: { encoding: "pcm16le", sampleRate: 16000, channels: 1 },
            audioOut: { encoding: "pcm16le", sampleRate: 24000, channels: 1 },
          },
          plan: { tier: "business", minutesUsed: 0, minutesIncluded: 100, percentUsed: 0 },
          policy: { appAllowlist: [], appBlocklist: [], allowScripts: false, allowFrameStreaming: false },
          mode: msg.payload.mode,
          locale: msg.payload.locale,
        });
        return;
      }
      gw.onMessage(conn, msg);
    });
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  gw.url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  return gw;
}
