/**
 * Task tracking on top of gateway sessions. Each task owns one gateway session
 * (text-input path). The human on the Mac stays the only approver of
 * irreversible actions: this module never sends `confirmation.response` or
 * `injection.response`, and exposes no API to do so.
 */
import { randomUUID } from "node:crypto";
import type { Locale, ServerMessage, SessionMode } from "@freefall/protocol";
import type { DeviceBridge } from "./bridge.ts";
import { GatewayError, GatewaySession, type GatewayClientOptions } from "./gateway-client.ts";

/** Lifecycle states of a task. */
export type TaskState = "starting" | "running" | "awaiting_human" | "paused" | "completed" | "failed" | "cancelled";

const TERMINAL: ReadonlySet<TaskState> = new Set(["completed", "failed", "cancelled"]);

/** Why a task is blocked on the human. */
export type HumanWait =
  | { kind: "confirmation"; description: string; actionId?: string }
  | { kind: "injection_alert"; excerpt: string }
  | { kind: "handoff"; reason: string }
  | { kind: "user_input"; question?: string };

/** What a task is asked to do. */
export type TaskSpec =
  | { kind: "instruction"; instruction: string }
  | { kind: "recipe"; name: string; args: Record<string, string | number | boolean> };

/** Read-only view returned to MCP callers. */
export interface TaskSnapshot {
  taskId: string;
  kind: TaskSpec["kind"];
  state: TaskState;
  mode: SessionMode;
  startedAt: number;
  updatedAt: number;
  /** Present while a decision only the human on the Mac can make is pending. */
  awaitingHuman?: HumanWait;
  /** Always explains who approves confirmations. */
  approvalPolicy: string;
  plan?: { goal: string; steps: { description: string; status: string }[] };
  lastAgentMessage?: string;
  actionsRequested: number;
  guardVetoes: string[];
  error?: string;
  endReason?: string;
}

/** Fixed statement included in every task result. */
export const APPROVAL_POLICY =
  "Irreversible actions are confirmed only by the human on the Mac. This MCP interface cannot approve, skip or answer confirmations.";

interface TaskRecord {
  id: string;
  spec: TaskSpec;
  mode: SessionMode;
  state: TaskState;
  startedAt: number;
  updatedAt: number;
  session?: GatewaySession;
  wait?: HumanWait;
  plan?: TaskSnapshot["plan"];
  lastSay?: string;
  actions: number;
  vetoes: string[];
  error?: string;
  endReason?: string;
  busySeen: boolean;
  recipeRequestId?: string;
  listeners: Set<() => void>;
}

/** Options for {@link TaskManager}. */
export interface TaskManagerOptions {
  gateway: GatewayClientOptions;
  /** Link to the Mac for screen reads and action execution. Without it the session declares no capabilities. */
  bridge?: DeviceBridge;
  maxConcurrent?: number;
  /** Finished tasks kept for status queries. */
  retention?: number;
  now?: () => number;
}

/** Errors surfaced to tool callers as plain messages. */
export class TaskError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskError";
  }
}

function toSnapshot(t: TaskRecord): TaskSnapshot {
  const s: TaskSnapshot = {
    taskId: t.id,
    kind: t.spec.kind,
    state: t.state,
    mode: t.mode,
    startedAt: t.startedAt,
    updatedAt: t.updatedAt,
    approvalPolicy: APPROVAL_POLICY,
    actionsRequested: t.actions,
    guardVetoes: [...t.vetoes],
  };
  if (t.wait !== undefined) s.awaitingHuman = t.wait;
  if (t.plan !== undefined) s.plan = t.plan;
  if (t.lastSay !== undefined) s.lastAgentMessage = t.lastSay;
  if (t.error !== undefined) s.error = t.error;
  if (t.endReason !== undefined) s.endReason = t.endReason;
  return s;
}

/** Creates, observes and cancels tasks. */
export class TaskManager {
  readonly #o: TaskManagerOptions;
  readonly #tasks = new Map<string, TaskRecord>();

  constructor(options: TaskManagerOptions) {
    this.#o = options;
  }

  #now(): number {
    return (this.#o.now ?? Date.now)();
  }

  /** Start a task and resolve once the gateway session is established. */
  async start(spec: TaskSpec, mode: SessionMode, locale: Locale): Promise<TaskSnapshot> {
    const active = [...this.#tasks.values()].filter((t) => !TERMINAL.has(t.state)).length;
    if (active >= (this.#o.maxConcurrent ?? 2)) {
      throw new TaskError(`Too many tasks are running (limit ${this.#o.maxConcurrent ?? 2}). Cancel one or wait for it to finish.`);
    }
    const task: TaskRecord = {
      id: `task_${randomUUID()}`,
      spec,
      mode,
      state: "starting",
      startedAt: this.#now(),
      updatedAt: this.#now(),
      actions: 0,
      vetoes: [],
      busySeen: false,
      listeners: new Set(),
    };
    this.#tasks.set(task.id, task);
    const bridge = this.#o.bridge;
    try {
      task.session = await GatewaySession.open(
        this.#o.gateway,
        {
          mode,
          locale,
          capabilities: {
            accessibility: bridge !== undefined,
            screenRecording: false,
            microphone: false,
            browserExtension: { available: false, browsers: [] },
            axDiff: false,
            audioOutput: false,
            overlays: false,
            scripts: false,
            maxFps: 2,
          },
        },
        { onMessage: (m) => this.#onMessage(task, m), onClose: (code, reason) => this.#onClose(task, code, reason) },
      );
      if (spec.kind === "instruction") {
        task.session.send("text.input", { utteranceId: `utt_${randomUUID()}`, text: spec.instruction });
      } else {
        task.recipeRequestId = `req_${randomUUID()}`;
        task.session.send("recipe.run", { requestId: task.recipeRequestId, name: spec.name, args: spec.args });
      }
      this.#set(task, "running");
    } catch (e) {
      this.#finish(task, "failed", e instanceof Error ? e.message : String(e));
      throw e instanceof GatewayError ? new TaskError(e.message) : e;
    }
    this.#prune();
    return toSnapshot(task);
  }

  /** Current snapshot, or undefined for an unknown id. */
  status(taskId: string): TaskSnapshot | undefined {
    const t = this.#tasks.get(taskId);
    return t === undefined ? undefined : toSnapshot(t);
  }

  /** All known tasks, newest first. */
  list(): TaskSnapshot[] {
    return [...this.#tasks.values()].sort((a, b) => b.startedAt - a.startedAt).map(toSnapshot);
  }

  /**
   * Resolve when the task finishes, needs the human, or `timeoutMs` elapses
   * (whichever is first) with the latest snapshot.
   */
  waitForSettled(taskId: string, timeoutMs: number, signal?: AbortSignal): Promise<TaskSnapshot | undefined> {
    const t = this.#tasks.get(taskId);
    if (t === undefined) return Promise.resolve(undefined);
    const settled = (): boolean => TERMINAL.has(t.state) || t.state === "awaiting_human";
    if (settled() || timeoutMs <= 0) return Promise.resolve(toSnapshot(t));
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        t.listeners.delete(check);
        signal?.removeEventListener("abort", done);
        resolve(toSnapshot(t));
      };
      const check = (): void => {
        if (settled()) done();
      };
      const timer = setTimeout(done, timeoutMs);
      t.listeners.add(check);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  /** Cancel a task (ends the gateway session as a user stop). Finished tasks are returned unchanged. */
  cancel(taskId: string): TaskSnapshot | undefined {
    const t = this.#tasks.get(taskId);
    if (t === undefined) return undefined;
    if (TERMINAL.has(t.state)) return toSnapshot(t);
    try {
      t.session?.send("user.stop", { source: "menu", at: this.#now() });
    } catch {
      // socket already gone; the state change below is enough
    }
    this.#finish(t, "cancelled", undefined, "user_stop");
    return toSnapshot(t);
  }

  /** Cancel every active task and close sockets (shutdown). */
  closeAll(): void {
    for (const t of this.#tasks.values()) {
      if (!TERMINAL.has(t.state)) this.cancel(t.id);
    }
  }

  #set(t: TaskRecord, state: TaskState): void {
    if (TERMINAL.has(t.state)) return;
    t.state = state;
    if (state !== "awaiting_human") delete t.wait;
    t.updatedAt = this.#now();
    for (const l of [...t.listeners]) l();
  }

  #wait(t: TaskRecord, wait: HumanWait): void {
    if (TERMINAL.has(t.state)) return;
    t.wait = wait;
    this.#set(t, "awaiting_human");
    t.wait = wait;
  }

  #finish(t: TaskRecord, state: "completed" | "failed" | "cancelled", error?: string, endReason?: string): void {
    if (TERMINAL.has(t.state)) return;
    if (error !== undefined) t.error = error;
    if (endReason !== undefined) t.endReason = endReason;
    this.#set(t, state);
    delete t.wait;
    const s = t.session;
    if (s !== undefined && !s.closed) {
      if (state === "completed") {
        try {
          s.send("user.stop", { source: "menu", at: this.#now() });
        } catch {
          // ignore
        }
      }
      s.close();
    }
  }

  #prune(): void {
    const keep = this.#o.retention ?? 100;
    const done = [...this.#tasks.values()].filter((t) => TERMINAL.has(t.state)).sort((a, b) => a.updatedAt - b.updatedAt);
    for (const t of done.slice(0, Math.max(0, done.length - keep))) this.#tasks.delete(t.id);
  }

  #onClose(t: TaskRecord, code: number, reason: string): void {
    if (TERMINAL.has(t.state)) return;
    this.#finish(t, "failed", `Gateway connection closed (${code}${reason !== "" ? `: ${reason.slice(0, 120)}` : ""}).`);
  }

  #onMessage(t: TaskRecord, m: ServerMessage): void {
    t.updatedAt = this.#now();
    switch (m.type) {
      case "agent.say":
        t.lastSay = m.payload.text;
        break;
      case "agent.state": {
        const v = m.payload.state;
        if (v === "awaiting_confirmation") {
          this.#wait(t, { kind: "confirmation", description: t.wait?.kind === "confirmation" ? t.wait.description : "Confirmation pending on the Mac." });
        } else if (v === "awaiting_user") {
          this.#wait(t, t.wait ?? { kind: "user_input", ...(t.lastSay !== undefined ? { question: t.lastSay } : {}) });
        } else if (v === "paused") {
          this.#set(t, "paused");
        } else if (v === "idle") {
          if (t.busySeen && t.state !== "awaiting_human") this.#finish(t, "completed");
        } else {
          t.busySeen = true;
          if (t.state === "awaiting_human" || t.state === "paused") this.#set(t, "running");
        }
        break;
      }
      case "plan.update": {
        t.plan = { goal: m.payload.goal, steps: m.payload.steps.map((s) => ({ description: s.description, status: s.status })) };
        const r = m.payload.reason;
        if (r === "completed") this.#finish(t, "completed");
        else if (r === "failed") this.#finish(t, "failed", "The agent could not complete the task.");
        else if (r === "cancelled") this.#finish(t, "cancelled");
        break;
      }
      case "action.request":
        t.actions += 1;
        if (m.payload.requiresConfirmation) {
          this.#wait(t, { kind: "confirmation", description: m.payload.description, actionId: m.payload.actionId });
        }
        void this.#execute(t, m.payload);
        break;
      case "guard.veto":
        t.vetoes.push(m.payload.reason);
        if (m.payload.handoff) this.#wait(t, { kind: "handoff", reason: m.payload.reason });
        break;
      case "injection.alert":
        // Never proceed automatically: only the human on the Mac decides.
        this.#wait(t, { kind: "injection_alert", excerpt: m.payload.excerpt });
        break;
      case "perception.request":
        void this.#perceive(t, m.payload);
        break;
      case "session.ended":
        t.endReason = m.payload.reason;
        if (m.payload.reason === "user_stop") this.#finish(t, "cancelled", undefined, m.payload.reason);
        else this.#finish(t, "failed", `Session ended: ${m.payload.reason}.`, m.payload.reason);
        break;
      case "error":
        if (m.payload.fatal || (t.recipeRequestId !== undefined && m.payload.requestId === t.recipeRequestId)) {
          this.#finish(t, "failed", `${m.payload.code}: ${m.payload.message}`);
        }
        break;
      default:
        break;
    }
  }

  async #execute(t: TaskRecord, req: Extract<ServerMessage, { type: "action.request" }>["payload"]): Promise<void> {
    const started = this.#now();
    const bridge = this.#o.bridge;
    const session = t.session;
    if (session === undefined) return;
    let result;
    if (bridge === undefined) {
      result = {
        actionId: req.actionId,
        status: "failed" as const,
        error: { code: "permission_denied" as const, message: "No Mac bridge is attached to this MCP server; the action was not executed." },
        latencyMs: 0,
      };
    } else {
      try {
        result = await bridge.execute(req);
      } catch (e) {
        result = {
          actionId: req.actionId,
          status: "failed" as const,
          error: { code: "internal" as const, message: e instanceof Error ? e.message.slice(0, 400) : "bridge error" },
          latencyMs: this.#now() - started,
        };
      }
    }
    if (t.state === "awaiting_human" && t.wait?.kind === "confirmation") this.#set(t, "running");
    try {
      if (!session.closed) session.send("action.result", result);
    } catch {
      // session gone
    }
  }

  async #perceive(t: TaskRecord, req: Extract<ServerMessage, { type: "perception.request" }>["payload"]): Promise<void> {
    const bridge = this.#o.bridge;
    if (req.kind !== "ax.snapshot" || bridge === undefined || t.session === undefined) return;
    try {
      const snapshot = await bridge.snapshot(req.scope);
      if (!t.session.closed) t.session.send("observation.ax", { kind: "snapshot", snapshot, requestId: req.requestId });
    } catch {
      // the gateway re-requests or the agent proceeds without perception
    }
  }
}
