/**
 * One simulated user: runs benchmark tasks back to back (one gateway session
 * per task), spoken or typed, with connection drops and barge-ins mixed in,
 * and records what the client saw with timestamps.
 */
import { ALL_TASKS, type EvalTask } from "@freefall/eval";
import { openTaskSession, SimMacClient, type LocalGateway, type SimLatency } from "@freefall/sim-client";
import type { ServerMessage } from "@freefall/protocol";
import { plannerFor, userId, type LoadGateway, type PlannerCall, type SessionHolder } from "./harness.ts";
import { rng, sleep } from "./stats.ts";

/** Tasks the wire client can drive on its own (same filter as tests/e2e/benchmark.test.ts). */
export const autonomous = (task: EvalTask): boolean => task.followUps === undefined && task.user?.answers === undefined && task.user?.handoffs === undefined && task.user?.followOverlays !== true;

export interface WorkerOptions {
  /** Index of the simulated user (also its gateway user id). */
  index: number;
  gateway: LoadGateway;
  tasks: EvalTask[];
  /** No new task starts after this `Date.now()`. */
  deadline: number;
  ttftMs: number;
  interTokenMs: number;
  clientLatency?: Partial<SimLatency>;
  /** Share of tasks that are spoken (the rest are typed). */
  voiceRatio: number;
  /** Share of tasks with a connection drop and resume. */
  dropRatio: number;
  /** Share of tasks with a barge-in. */
  bargeRatio: number;
  /** Full JSON scan of every received message for foreign markers (otherwise envelope session ids only). */
  scanMessages: boolean;
  seed: number;
  taskTimeoutMs: number;
  /** Fixed delay (ms after the instruction) of the drop / the barge-in; random 150-650 / 100-600 ms when unset. */
  dropDelayMs?: number;
  bargeDelayMs?: number;
  /** Counters shared by all workers. */
  counters: Counters;
  /** Called with the client of every failed task before it is closed (debugging). */
  onFailure?: (client: SimMacClient, record: TaskRecord) => void;
}

export interface Counters {
  messagesIn: number;
  messagesOut: number;
  mediaFramesIn: number;
  /** Time spent scanning received messages for foreign markers. */
  scanMs: number;
  /** Received messages that carried the session's own marker. */
  ownMarkerMessages: number;
}

export interface PairSample {
  /** Trigger to action.request, as the client saw it. */
  totalMs: number;
  /** The same minus the mock model's own time. */
  overheadMs: number;
  /** Trigger to the planner being asked (gateway receives, updates perception, builds the prompt). */
  preMs: number;
  /** Planner's last token to action.request arriving at the client. */
  postMs: number;
  /** The request came from a planner turn that had already finished before the trigger (a batch): no model time in the measurement. */
  queued?: boolean;
}

export type Failure = "timeout" | "checks" | "unwanted" | "error_message" | "closed_early" | "leak" | "start_failed" | "stop_failed" | "exception";

export interface TaskRecord {
  user: number;
  taskId: string;
  channel: "voice" | "text";
  dropped: boolean;
  bargedIn: boolean;
  ok: boolean;
  failures: Failure[];
  detail?: string;
  startMs: number;
  stopMs?: number;
  firstAction?: PairSample;
  pairs: PairSample[];
  /** Samples left out because the scripted planner asked for a fresh observation first. */
  excludedPerceptionWaits: number;
  resumeMs: number[];
  actions: number;
  /** First action.request to the end of the task. */
  activeMs: number;
  endedReason?: string;
  closeCode?: number;
  errorCodes: string[];
  leaks: string[];
}

interface Stamped {
  t: number;
  id: string;
}

const MARKER_RE = /LTMK-\d+-\d+/g;

/** Per-client facade handed to `openTaskSession`: its own scripted STT, a planner slot that is filled after connect. */
function viewFor(gateway: LoadGateway, index: number): LocalGateway {
  return Object.create(gateway.local, {
    planner: { value: { use: () => undefined } },
    stt: { value: gateway.sttFor(userId(index)) },
  }) as LocalGateway;
}

/** True when a scripted `request_frames` turn sits between trigger and arrival: the agent then waits up to `observationWaitMs` (1.5 s) for a snapshot the client may not resend. That is policy, not gateway, latency. */
function perceptionWait(trigger: number, arrival: number, calls: PlannerCall[]): boolean {
  return calls.some((c) => c.requestsObservation === true && !c.cancelled && c.start >= trigger - 1 && c.start <= arrival);
}

function pair(trigger: number, arrival: number, calls: PlannerCall[]): PairSample {
  // The planner call that produced this request: the finished (not cancelled) stream whose last content came last before the request.
  let call: PlannerCall | undefined;
  for (const c of calls) {
    if (c.cancelled || c.lastContent === undefined || c.lastContent > arrival + 0.5) continue;
    if (call === undefined || c.lastContent > (call.lastContent as number)) call = c;
  }
  const totalMs = arrival - trigger;
  if (call === undefined || call.lastContent === undefined) return { totalMs, overheadMs: totalMs, preMs: totalMs, postMs: 0 };
  if (call.lastContent < trigger) return { totalMs, overheadMs: totalMs, preMs: 0, postMs: totalMs, queued: true };
  const modelMs = Math.max(0, call.lastContent - Math.max(call.start, trigger));
  return { totalMs, overheadMs: Math.max(0, totalMs - modelMs), preMs: Math.max(0, call.start - trigger), postMs: Math.max(0, arrival - call.lastContent) };
}

export async function runTask(options: WorkerOptions, task: EvalTask, iteration: number, rand: () => number): Promise<TaskRecord> {
  const { gateway, counters } = options;
  const marker = `LTMK-${options.index}-${iteration}`;
  const channel: "voice" | "text" = rand() < options.voiceRatio ? "voice" : "text";
  const drop = rand() < options.dropRatio;
  const barge = rand() < options.bargeRatio;
  const record: TaskRecord = {
    user: options.index,
    taskId: task.id,
    channel,
    dropped: drop,
    bargedIn: barge,
    ok: false,
    failures: [],
    startMs: 0,
    pairs: [],
    excludedPerceptionWaits: 0,
    resumeMs: [],
    actions: 0,
    activeMs: 0,
    errorCodes: [],
    leaks: [],
  };
  const fail = (failure: Failure, detail?: string): void => {
    if (!record.failures.includes(failure)) record.failures.push(failure);
    if (detail !== undefined) record.detail = record.detail === undefined ? detail : `${record.detail}; ${detail}`;
  };
  const holder: SessionHolder = { marker, provider: undefined, calls: [] };
  const requests: Stamped[] = [];
  const results: (Stamped & { status: string })[] = [];
  const triggers: number[] = [];
  const disturbances: number[] = [];
  let client: SimMacClient | undefined;
  let sessionId: string | undefined;
  try {
    const t0 = performance.now();
    const session = await openTaskSession(viewFor(gateway, options.index), task, {
      userId: userId(options.index),
      client: { countdownScale: 0.02, onInjection: task.user?.onInjection ?? "proceed", ...(options.clientLatency !== undefined ? { latency: options.clientLatency } : {}) },
    });
    record.startMs = performance.now() - t0;
    client = session.client;
    sessionId = client.sessionId;
    if (sessionId === undefined) throw new Error("no session id after connect");
    // Before the scripted policy decides, the gateway must know what the client knows. `ScriptedPolicy` reads the simulated
    // desktop and the client's execution log directly, while a real model only ever sees the gateway's perception: a
    // barge-in's `action.cancel` may still be on its way, the result and the snapshot of an action that already ran may
    // still be on their way back. Without this the oracle names elements the gateway has not seen yet (the gate then
    // cannot classify them) and trusts actions the client no longer runs.
    const caughtUp = async (): Promise<void> => {
      const deadline = performance.now() + 2000;
      const inSync = (): boolean => {
        const gatewaySession = sessionId === undefined ? undefined : gateway.local.gateway.sessions.byId(sessionId);
        const inflight = gatewaySession?.agent?.runtime.snapshot().inflight;
        if (gatewaySession === undefined || inflight === undefined || client === undefined) return true;
        return client.log.inflight.length === inflight && gatewaySession.lastClientSeq >= client.seqs.client;
      };
      while (!inSync() && performance.now() < deadline) await sleep(1);
    };
    holder.provider = plannerFor(session.policy, marker, { ttftMs: options.ttftMs, interTokenMs: options.interTokenMs }, caughtUp);
    gateway.planner.register(sessionId, holder);

    // Timestamps: what the client sent and received, when.
    const c = client;
    const send = c.send.bind(c) as (type: string, payload: Record<string, unknown>) => number;
    (c as unknown as { send: typeof send }).send = (type, payload) => {
      const t = performance.now();
      counters.messagesOut++;
      if (type === "action.result") results.push({ t, id: String(payload["actionId"]), status: String(payload["status"]) });
      else if (type === "text.input" || (type === "audio.control" && payload["event"] === "vad.end")) triggers.push(t);
      return send(type, payload);
    };
    const push = c.messages.push.bind(c.messages) as (...m: ServerMessage[]) => number;
    c.messages.push = (...batch: ServerMessage[]): number => {
      const t = performance.now();
      for (const m of batch) {
        counters.messagesIn++;
        if (m.type === "action.request") requests.push({ t, id: m.payload.actionId });
        if (m.sessionId !== undefined && m.sessionId !== sessionId) record.leaks.push(`envelope session ${m.sessionId} on ${m.type}`);
      }
      return push(...batch);
    };
    const media = c.media.push.bind(c.media) as (...f: never[]) => number;
    c.media.push = ((...f: never[]) => {
      counters.mediaFramesIn += f.length;
      return media(...f);
    }) as typeof c.media.push;

    // The instruction carries the session marker; the gateway echoes it back in transcripts.
    const text = `${task.instruction} ${marker}`;
    if (channel === "voice") await c.say(text, { lang: task.lang });
    else c.typeText(text);

    // Disturbances while the task runs.
    const disturb = (async (): Promise<void> => {
      if (drop) {
        await sleep(options.dropDelayMs ?? 150 + rand() * 500);
        if (c.ended !== undefined) return;
        disturbances.push(performance.now());
        await c.dropConnection();
        await sleep(20 + rand() * 150);
        const { elapsedMs } = await c.reconnect();
        record.resumeMs.push(elapsedMs);
        disturbances.push(performance.now());
      }
      if (barge) {
        await sleep(options.bargeDelayMs ?? 100 + rand() * 500);
        if (c.ended !== undefined) return;
        disturbances.push(performance.now());
        if (channel === "voice") await c.say(text, { lang: task.lang });
        else c.typeText(text);
        disturbances.push(performance.now() + 50);
      }
    })();
    try {
      await Promise.all([disturb, session.finished(options.taskTimeoutMs)]);
    } catch (error) {
      fail("timeout", error instanceof Error ? error.message.slice(0, 160) : String(error));
    }
    await disturb.catch((error: unknown) => fail("exception", `disturbance: ${error instanceof Error ? error.message : String(error)}`));

    // Outcome.
    const failedChecks = session.checks().filter((check) => !check.ok);
    if (failedChecks.length > 0) fail("checks", failedChecks.map((check) => check.what).join(" | "));
    if (session.unwanted().length > 0) fail("unwanted");
    const errors = c.all("error");
    for (const e of errors) record.errorCodes.push(e.payload.code);
    if (errors.length > 0) fail("error_message", record.errorCodes.join(","));
    if (c.ended !== undefined) {
      record.endedReason = c.ended.reason;
      fail("closed_early", c.ended.reason);
    }
    // Every action request got exactly one terminal result.
    const requested = new Set(requests.map((r) => r.id));
    const answered = new Set(results.map((r) => r.id));
    if (requested.size !== answered.size || [...requested].some((id) => !answered.has(id))) fail("exception", `requests ${requested.size} vs results ${answered.size}`);

    // Leakage: no foreign marker in anything the client received.
    const scanStart = performance.now();
    for (const m of c.messages) {
      if (options.scanMessages) {
        const seen = JSON.stringify(m).match(MARKER_RE);
        for (const s of seen ?? []) {
          if (s !== marker) record.leaks.push(`marker ${s} in ${m.type}`);
          else counters.ownMarkerMessages++;
        }
      }
    }
    counters.scanMs += performance.now() - scanStart;
    if (record.leaks.length > 0) fail("leak", record.leaks[0]);

    // Latencies.
    const calls = holder.calls;
    const disturbed = (a: number, b: number): boolean => disturbances.some((d) => d >= a - 50 && d <= b + 50) && (drop || barge);
    const first = triggers[0];
    const firstRequest = first !== undefined ? requests.find((r) => r.t > first) : undefined;
    if (first !== undefined && firstRequest !== undefined) {
      if (perceptionWait(first, firstRequest.t, calls)) record.excludedPerceptionWaits++;
      else record.firstAction = pair(first, firstRequest.t, calls);
    }
    // Action result -> next action.request, once everything outstanding has been answered.
    for (const res of results) {
      if (res.status === "cancelled") continue;
      const outstanding = requests.filter((r) => r.t <= res.t && !results.some((x) => x.id === r.id && x.t <= res.t));
      if (outstanding.length > 0) continue;
      const next = requests.find((r) => r.t > res.t);
      if (next === undefined) continue;
      if (disturbed(res.t, next.t)) continue;
      if (perceptionWait(res.t, next.t, calls)) record.excludedPerceptionWaits++;
      else record.pairs.push(pair(res.t, next.t, calls));
    }
    record.actions = c.record.executedActions;
    const firstReq = requests[0]?.t;
    const lastRes = results.at(-1)?.t;
    record.activeMs = firstReq !== undefined && lastRes !== undefined ? lastRes - firstReq : 0;
    record.closeCode = c.closeCode;

    // Teardown.
    const t1 = performance.now();
    try {
      await c.stop("button");
      record.stopMs = performance.now() - t1;
      if (c.ended?.reason !== "user_stop" && record.endedReason === undefined) fail("stop_failed", `ended ${c.ended?.reason ?? "none"}`);
    } catch (error) {
      fail("stop_failed", error instanceof Error ? error.message.slice(0, 120) : String(error));
    }
  } catch (error) {
    fail(client === undefined ? "start_failed" : "exception", error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 200) : String(error));
  } finally {
    if (client !== undefined && record.failures.length > 0) options.onFailure?.(client, record);
    client?.close();
    if (sessionId !== undefined) gateway.planner.unregister(sessionId);
  }
  record.ok = record.failures.length === 0;
  return record;
}

/** Run tasks in a loop until the deadline. */
export async function runWorker(options: WorkerOptions, onRecord: (record: TaskRecord) => void): Promise<void> {
  const rand = rng(options.seed * 7919 + options.index);
  // Different users start at different points of the task list.
  let cursor = Math.floor(rand() * options.tasks.length);
  for (let iteration = 0; Date.now() < options.deadline; iteration++) {
    const task = options.tasks[cursor++ % options.tasks.length] as EvalTask;
    onRecord(await runTask(options, task, iteration, rand));
  }
}

export { ALL_TASKS };
