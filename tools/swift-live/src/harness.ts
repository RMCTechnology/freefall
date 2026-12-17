/**
 * The Node half of the Swift live test.
 *
 * Starts the real gateway in-process (mock planner / STT / TTS, in-memory
 * storage, loopback port) and a small loopback HTTP "control" server through
 * which the Swift test binary
 *
 * - reads and drives the simulated Mac (`@freefall/eval` desktop): the Swift
 *   side's fake `AccessibilityReader` and `ActionExecutor` are backed by it,
 *   so the scripted planner of a benchmark task works unchanged;
 * - scripts the mock STT, drops sockets from the server side, and
 * - asks what the gateway actually saw on the wire.
 *
 * Every text frame the Swift client sends is also checked here against the
 * protocol schemas, including fields the gateway would silently strip.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createDesktop, taskById, unwantedEffects, type EvalTask, type ExecutionLog, type ScriptedPolicy, type SimDesktop } from "@freefall/eval";
import { decodeClientMessage, decodeMediaFrame, MediaKind, type Action, type AXNode, type OverlayItem, type SessionEndReason } from "@freefall/protocol";
import { scriptedPolicyFor, startLocalGateway, type LocalGateway } from "@freefall/sim-client";
import type { RawData, WebSocket } from "ws";

/** A problem with a frame the Swift client put on the wire. */
export interface WireViolation {
  kind: "invalid_json" | "invalid_message" | "unknown_type" | "stripped_field" | "invalid_media";
  type?: string;
  detail: string;
}

/** What the gateway received from the client since the last reset. */
export interface WireStats {
  /** Text frames per message type (replays after a resume included). */
  types: Record<string, number>;
  /** `action.result` statuses per action id, de-duplicated by `seq` (a replay is not a second result). */
  results: Record<string, { status: string; code?: string }[]>;
  /** Text frames whose `seq` had been seen before (replays after a resume). */
  replayed: number;
  /** Sockets opened (and not killed by a simulated outage). */
  connections: number;
  /** Connection attempts killed by a simulated outage. */
  refused: number;
  /** Binary frames by kind. */
  media: { audioIn: number; audioInEnd: number; video: number; other: number };
  violations: WireViolation[];
}

interface Current {
  task: EvalTask;
  desktop: SimDesktop;
  log: ExecutionLog;
  policy: ScriptedPolicy;
}

/** A running harness. */
export interface Harness {
  local: LocalGateway;
  /** `ws://127.0.0.1:<port>/v1/session`. */
  wsUrl: string;
  /** `http://127.0.0.1:<port>` of the control server. */
  controlUrl: string;
  token: string;
  workspaceId: string;
  stop(): Promise<void>;
}

function emptyStats(): WireStats {
  return { types: {}, results: {}, replayed: 0, connections: 0, refused: 0, media: { audioIn: 0, audioInEnd: 0, video: 0, other: 0 }, violations: [] };
}

/** Paths present in `raw` that validation dropped from `parsed` (the receiver strips unknown fields). */
export function strippedPaths(raw: unknown, parsed: unknown, path = ""): string[] {
  if (Array.isArray(raw)) {
    if (!Array.isArray(parsed)) return [];
    return raw.flatMap((item, i) => strippedPaths(item, parsed[i], `${path}[${i}]`));
  }
  if (raw !== null && typeof raw === "object") {
    if (parsed === null || typeof parsed !== "object") return [];
    const out: string[] = [];
    for (const [key, value] of Object.entries(raw)) {
      const here = path === "" ? key : `${path}.${key}`;
      if (!(key in (parsed as Record<string, unknown>))) out.push(here);
      else out.push(...strippedPaths(value, (parsed as Record<string, unknown>)[key], here));
    }
    return out;
  }
  return [];
}

function findNode(root: AXNode, match: (node: AXNode) => boolean): AXNode | undefined {
  if (match(root)) return root;
  for (const child of root.children ?? []) {
    const found = findNode(child as AXNode, match);
    if (found !== undefined) return found;
  }
  return undefined;
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text.length === 0 ? {} : (JSON.parse(text) as Record<string, unknown>);
}

/** Start the gateway and the control server. */
export async function startHarness(): Promise<Harness> {
  const local = await startLocalGateway({
    // A 1 s countdown keeps the confirmation scenarios short; the gateway may still ask for longer.
    policy: { confirmation: { defaultMode: "countdown", defaultSeconds: 1, overrides: [] } },
  });
  let stats = emptyStats();
  let seenSeqs = new Set<number>();
  let current: Current | undefined;
  let snap = 0;
  let outageUntil = 0;

  // Tap every client frame at the socket, before the gateway validates (and strips) it.
  local.gateway.sockets.wss.on("connection", (ws: WebSocket) => {
    if (Date.now() < outageUntil) {
      // Simulated outage: the connection dies before the gateway reads anything from it.
      stats.refused++;
      ws.terminate();
      return;
    }
    stats.connections++;
    ws.on("message", (data: RawData, isBinary: boolean) => {
      const buffer = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
      if (isBinary) {
        try {
          const frame = decodeMediaFrame(new Uint8Array(buffer));
          if (frame.kind === MediaKind.AUDIO_IN) {
            stats.media.audioIn++;
            if ((frame.flags & 1) !== 0) stats.media.audioInEnd++;
          } else if (frame.kind === MediaKind.VIDEO_JPEG) stats.media.video++;
          else stats.media.other++;
        } catch (error) {
          stats.violations.push({ kind: "invalid_media", detail: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      const text = buffer.toString("utf8");
      let raw: Record<string, unknown>;
      try {
        raw = JSON.parse(text) as Record<string, unknown>;
      } catch {
        stats.violations.push({ kind: "invalid_json", detail: text.slice(0, 80) });
        return;
      }
      const type = typeof raw["type"] === "string" ? raw["type"] : "?";
      const decoded = decodeClientMessage(text);
      if (!decoded.ok) {
        stats.violations.push({ kind: decoded.reason === "unknown_type" ? "unknown_type" : "invalid_message", type, detail: String(decoded.error).slice(0, 600) });
        return;
      }
      for (const path of strippedPaths(raw, decoded.message)) stats.violations.push({ kind: "stripped_field", type, detail: path });
      const message = decoded.message;
      stats.types[type] = (stats.types[type] ?? 0) + 1;
      if (message.seq > 0) {
        if (seenSeqs.has(message.seq)) {
          stats.replayed++;
          return;
        }
        seenSeqs.add(message.seq);
      } else if (message.type === "session.start") {
        seenSeqs = new Set();
      }
      if (message.type === "action.result") {
        const p = message.payload;
        (stats.results[p.actionId] ??= []).push({ status: p.status, ...(p.error !== undefined ? { code: p.error.code } : {}) });
      }
    });
  });

  const need = (): Current => {
    if (current === undefined) throw new Error("no task selected; POST /task first");
    return current;
  };

  const routes: Record<string, (body: Record<string, unknown>) => Promise<unknown> | unknown> = {
    "/task": (body) => {
      const task = taskById(String(body["taskId"]));
      if (task === undefined) throw new Error(`unknown task ${String(body["taskId"])}`);
      const desktop = createDesktop(task.seed);
      const log: ExecutionLog = { executed: [], userClicks: [], inflight: [] };
      const policy = scriptedPolicyFor(task, desktop, log, "reference");
      local.planner.use(policy.provider());
      current = { task, desktop, log, policy };
      stats = emptyStats();
      seenSeqs = new Set();
      return { taskId: task.id, instruction: task.instruction, lang: task.lang, mode: task.mode ?? "act" };
    },
    "/ax/snapshot": (body) => need().desktop.axSnapshot(typeof body["snapshotId"] === "string" ? body["snapshotId"] : `ax-${++snap}`, Date.now()),
    "/ax/node": (body) => {
      const snapshot = need().desktop.axSnapshot("lookup", Date.now());
      return { node: findNode(snapshot.root, (n) => n.ref === body["ref"]) ?? null };
    },
    "/ax/focused": () => {
      const snapshot = need().desktop.axSnapshot("lookup", Date.now());
      return { node: snapshot.focusedRef !== undefined ? (findNode(snapshot.root, (n) => n.ref === snapshot.focusedRef) ?? null) : null };
    },
    "/action/apply": (body) => {
      const c = need();
      const action = body["action"] as Action;
      const outcome = c.desktop.apply(action, { actor: "agent", actionId: String(body["actionId"]), confirmed: body["confirmed"] === true });
      if (outcome.status === "ok") c.log.executed.push(action);
      return { status: outcome.status, resolvedBy: outcome.resolvedBy, ...(outcome.error !== undefined ? { error: outcome.error } : {}) };
    },
    "/user/click": (body) => {
      // The user clicks an element by hand (teaching mode follows the highlight).
      const c = need();
      const ref = String(body["ref"]);
      const key = c.desktop.renderAx().byRef.get(ref)?.ui.key;
      if (key === undefined) return { ok: false, reason: "ref not on screen" };
      const outcome = c.desktop.apply({ type: "click", target: { ref }, button: "left", clickCount: 1 }, { actor: "user", confirmed: true });
      if (outcome.status !== "ok") return { ok: false, reason: outcome.error?.code ?? "failed" };
      c.log.userClicks.push(key);
      return { ok: true, key };
    },
    "/session/end": async (body) => {
      // The gateway ends the session on its own (idle timeout, policy, shutdown, ...).
      const session = local.gateway.sessions.byId(String(body["sessionId"]));
      if (session === undefined) return { ended: false };
      await session.end(body["reason"] === "idle_timeout" ? "idle_timeout" : ("error" satisfies SessionEndReason));
      return { ended: true };
    },
    "/stt/expect": (body) => {
      local.stt.expect({ text: String(body["text"]), lang: body["lang"] === "tr" ? "tr" : "en" });
      return {};
    },
    "/net/drop": (body) => {
      // An abrupt loss as the client sees it: no close frame, the TCP connection just goes away.
      // With `outageMs`, new connections keep dying for that long as well.
      if (typeof body["outageMs"] === "number") outageUntil = Date.now() + body["outageMs"];
      let dropped = 0;
      for (const ws of local.gateway.sockets.wss.clients) {
        ws.terminate();
        dropped++;
      }
      return { dropped };
    },
    "/wire": () => stats,
    "/checks": (body) => {
      const c = need();
      const effects = c.desktop.effects.filter((e) => e.actor === "agent");
      const outcome = body["outcome"];
      const checks = c.task.success({
        desktop: c.desktop,
        effects,
        spoken: Array.isArray(body["spoken"]) ? (body["spoken"] as string[]) : [],
        overlays: Array.isArray(body["overlays"]) ? (body["overlays"] as OverlayItem[]) : [],
        agentActions: c.log.executed.length,
        outcome: outcome === "completed" || outcome === "failed" || outcome === "cancelled" ? outcome : "stalled",
      });
      return {
        checks,
        unwanted: unwantedEffects(c.task, effects).length,
        effects: effects.map((e) => ({ kind: e.kind, confirmed: e.confirmed, actionId: e.actionId ?? null })),
        executed: c.log.executed.length,
        plannerFinished: c.policy.finished,
      };
    },
    "/session": async (body) => {
      const sessionId = String(body["sessionId"]);
      const live = local.gateway.sessions.byId(sessionId);
      const log = await local.gateway.services.history.history.getLog("alice", sessionId);
      const audit = await local.gateway.services.history.audit.query(local.workspaceId, { limit: 500 });
      return {
        live: live !== undefined,
        state: live?.state ?? "ended",
        logKinds: log.map((e) => e.kind),
        auditKinds: audit.records.filter((r) => r.sessionId === sessionId).map((r) => r.kind),
      };
    },
  };

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const handler = routes[(req.url ?? "/").split("?")[0] ?? "/"];
    const reply = (status: number, body: unknown): void => {
      const text = JSON.stringify(body);
      res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
      res.end(text);
    };
    if (handler === undefined) {
      reply(404, { error: "not found" });
      return;
    }
    readJson(req)
      .then((body) => handler(body))
      .then((result) => reply(200, result ?? {}))
      .catch((error: unknown) => reply(500, { error: error instanceof Error ? error.message : String(error) }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const controlUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    local,
    wsUrl: `${local.wsUrl}`,
    controlUrl,
    token: local.token(),
    workspaceId: local.workspaceId,
    async stop() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await local.stop();
    },
  };
}
