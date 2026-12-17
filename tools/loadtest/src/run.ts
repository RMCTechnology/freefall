/** Runs one concurrency level and aggregates the measurements. */
import { monitorEventLoopDelay } from "node:perf_hooks";
import { ALL_TASKS, type EvalTask } from "@freefall/eval";
import type { SimMacClient } from "@freefall/sim-client";
import { startLoadGateway } from "./harness.ts";
import { Samples, sleep, type Summary } from "./stats.ts";
import { autonomous, runWorker, type Counters, type TaskRecord } from "./worker.ts";

export interface LevelOptions {
  clients: number;
  /** Seconds during which workers start new tasks. */
  durationS: number;
  ttftMs: number;
  interTokenMs: number;
  /** Simulated client latencies (ms); undefined = sim-client defaults. */
  clientLatency?: { dispatchMs: number; settleMs: number; loadMs: number; reactionMs: number };
  voiceRatio: number;
  dropRatio: number;
  bargeRatio: number;
  scanPrompts: boolean;
  storage: "memory" | "sqlite";
  scanMessages: boolean;
  seed: number;
  taskTimeoutMs: number;
  /** Seconds between forced-GC heap samples (0 = off; needs --expose-gc). Used by the memory-growth check. */
  gcSampleS?: number;
  /** Task ids to use (default: every autonomous benchmark task). */
  taskIds?: string[];
  label?: string;
}

export interface LevelResult {
  options: LevelOptions;
  wallS: number;
  /** Latency samples left out because the scripted planner asked for a fresh observation first (1.5 s agent-side wait, see worker.ts). */
  excludedPerceptionWaits: number;
  tasks: { total: number; ok: number; failed: number; byFailure: Record<string, number>; disturbedOk: number; disturbedTotal: number; cleanOk: number; cleanTotal: number };
  failures: { user: number; taskId: string; channel: string; dropped: boolean; bargedIn: boolean; failures: string[]; detail?: string }[];
  latency: {
    voiceFirstAction: Summary;
    textFirstAction: Summary;
    voiceFirstActionOverhead: Summary;
    textFirstActionOverhead: Summary;
    actionToNext: Summary;
    /** Steps of a batch (the planner turn finished before the previous result). */
    queuedStep: Summary;
    actionToNextOverhead: Summary;
    actionToNextPre: Summary;
    actionToNextPost: Summary;
    resume: Summary;
    sessionStart: Summary;
    sessionStop: Summary;
    taskActive: Summary;
  };
  throughput: { messagesInPerS: number; messagesOutPerS: number; mediaFramesInPerS: number; actionsTotal: number; actionsPerMinAggregate: number; actionsPerMinPerSession: Summary; tasksPerMin: number };
  process: {
    cpuUserS: number;
    cpuSystemS: number;
    /** CPU seconds / wall seconds, in percent of one core. */
    cpuPercentOfCore: number;
    rssStartMB: number;
    rssPeakMB: number;
    rssEndMB: number;
    heapStartMB: number;
    heapPeakMB: number;
    heapAfterDrainMB: number;
    loopLagP50Ms: number;
    loopLagP99Ms: number;
    loopLagMaxMs: number;
    loopLagMeanMs: number;
    peakActiveSessions: number;
  };
  gateway: Record<string, number>;
  leaks: { violationsInPrompts: number; clientLeaks: number; orphanPlannerCalls: number; promptScans: number; ownMarkerInPrompts: number; ownMarkerMessages: number; harnessScanMs: number; messageScanMs: number };
  liveSessionsAfterDrain: number;
  /** Gateway warn/error log events during the run, with one sample of their fields. */
  gatewayLogs: { event: string; count: number; sample: Record<string, unknown> }[];
  /** Heap after a forced GC, over the run (empty unless gcSampleS is set). */
  heapSeries: { tS: number; heapMB: number; tasksDone: number; liveSessions: number }[];
  /** Least-squares slope of the post-GC heap against completed tasks, KB per task. */
  heapSlopeKBPerTask: number | undefined;
  /** Raw per-task records (for analysis). */
  records: TaskRecord[];
}

const MB = 1024 * 1024;
/** monitorEventLoopDelay reports the timer interval plus the lag; the interval is subtracted. */
const LOOP_RESOLUTION_MS = 10;

/** Run the sessions of one concurrency level against a fresh gateway. */
export async function runLevel(options: LevelOptions, log: (line: string) => void = () => undefined): Promise<LevelResult> {
  const pool = (options.taskIds !== undefined ? ALL_TASKS.filter((t) => options.taskIds?.includes(t.id)) : ALL_TASKS.filter(autonomous)) as EvalTask[];
  if (pool.length === 0) throw new Error("no tasks selected");
  const gateway = await startLoadGateway({ users: options.clients, scanPrompts: options.scanPrompts, storage: options.storage });
  const counters: Counters = { messagesIn: 0, messagesOut: 0, mediaFramesIn: 0, scanMs: 0, ownMarkerMessages: 0 };
  const records: TaskRecord[] = [];
  const gc = (globalThis as { gc?: () => void }).gc;
  gc?.();
  const mem0 = process.memoryUsage();

  // Harness bookkeeping that grows without bound in the mock providers is trimmed on a timer so it does not look like a gateway leak.
  let peakRss = mem0.rss;
  let peakHeap = mem0.heapUsed;
  let peakActive = 0;
  const sampler = setInterval(() => {
    const m = process.memoryUsage();
    peakRss = Math.max(peakRss, m.rss);
    peakHeap = Math.max(peakHeap, m.heapUsed);
    peakActive = Math.max(peakActive, gateway.local.gateway.sessions.count("active"));
    gateway.local.planner.requests.length = 0;
    gateway.tts.spoken.length = 0;
  }, 250);
  const loop = monitorEventLoopDelay({ resolution: 10 });
  const cpu0 = process.cpuUsage();
  const wall0 = performance.now();
  loop.enable();

  const deadline = Date.now() + options.durationS * 1000;
  const rampMs = Math.min(3000, options.clients * 15);
  const workers: Promise<void>[] = [];
  for (let i = 0; i < options.clients; i++) {
    workers.push(
      (async () => {
        await sleep((i / options.clients) * rampMs);
        await runWorker(
          {
            index: i,
            gateway,
            tasks: pool,
            deadline,
            ttftMs: options.ttftMs,
            interTokenMs: options.interTokenMs,
            ...(options.clientLatency !== undefined ? { clientLatency: options.clientLatency } : {}),
            voiceRatio: options.voiceRatio,
            dropRatio: options.dropRatio,
            bargeRatio: options.bargeRatio,
            scanMessages: options.scanMessages,
            seed: options.seed,
            taskTimeoutMs: options.taskTimeoutMs,
            counters,
            ...(process.env["LOADTEST_TRACE_FAILURES"] !== undefined ? { onFailure: traceFailure } : {}),
          },
          (record) => records.push(record),
        );
      })(),
    );
  }
  const heapSeries: LevelResult["heapSeries"] = [];
  const gcTimer =
    (options.gcSampleS ?? 0) > 0 && gc !== undefined
      ? setInterval(() => {
          gc();
          heapSeries.push({ tS: (performance.now() - wall0) / 1000, heapMB: process.memoryUsage().heapUsed / MB, tasksDone: records.length, liveSessions: gateway.local.gateway.sessions.count() });
        }, (options.gcSampleS ?? 0) * 1000)
      : undefined;
  const progress = setInterval(() => log(`  [${options.clients}] ${((performance.now() - wall0) / 1000).toFixed(0)}s: ${records.length} tasks done, ${records.filter((r) => !r.ok).length} failed, ${gateway.local.gateway.sessions.count()} live sessions`), 10_000);
  await Promise.all(workers);
  clearInterval(progress);
  if (gcTimer !== undefined) clearInterval(gcTimer);

  const wallS = (performance.now() - wall0) / 1000;
  const cpu = process.cpuUsage(cpu0);
  loop.disable();
  clearInterval(sampler);
  const rssEnd = process.memoryUsage().rss;
  const liveSessionsAfterDrain = gateway.local.gateway.sessions.count();
  await sleep(300);
  gc?.();
  gc?.();
  const heapAfterDrain = process.memoryUsage().heapUsed;

  const metrics = gateway.local.gateway.services.metrics;
  const gw: Record<string, number> = {};
  for (const name of ["connections_total", "sessions_started_total", "sessions_resumed_total", "resume_failed_total", "handshake_rejected_total", "messages_in_total", "messages_out_total", "media_frames_in_total", "media_frames_out_total", "media_frames_dropped_total", "messages_rejected_total", "sockets_dropped_slow_total"]) gw[name] = metrics.get(name);
  for (const outcome of ["success", "failure", "aborted"]) gw[`tasks_${outcome}`] = metrics.get("tasks_total", { outcome });
  const ended = Object.fromEntries(
    metrics
      .render()
      .split("\n")
      .filter((line) => line.startsWith("freefall_gateway_sessions_ended_total"))
      .map((line) => [line.replace("freefall_gateway_", "").replace(/ \d+$/, ""), Number(line.split(" ").at(-1))]),
  );
  Object.assign(gw, ended);

  await gateway.stop();

  const sample = (pick: (r: TaskRecord) => number | undefined, filter: (r: TaskRecord) => boolean = () => true): Samples => {
    const s = new Samples();
    for (const r of records) if (filter(r)) {
      const v = pick(r);
      if (v !== undefined) s.add(v);
    }
    return s;
  };
  const pairs = (pick: (p: { totalMs: number; overheadMs: number; preMs: number; postMs: number }) => number, queued = false): Samples => {
    const s = new Samples();
    for (const r of records) for (const p of r.pairs) if ((p.queued ?? false) === queued) s.add(pick(p));
    return s;
  };
  const resume = new Samples();
  for (const r of records) for (const v of r.resumeMs) resume.add(v);
  const rates = new Samples();
  let actionsTotal = 0;
  for (const r of records) {
    actionsTotal += r.actions;
    if (r.actions >= 3 && r.activeMs > 0) rates.add((r.actions / r.activeMs) * 60_000);
  }
  const byFailure: Record<string, number> = {};
  for (const r of records) for (const f of r.failures) byFailure[f] = (byFailure[f] ?? 0) + 1;
  const disturbed = records.filter((r) => r.dropped || r.bargedIn);
  const clean = records.filter((r) => !r.dropped && !r.bargedIn);

  return {
    options,
    wallS,
    excludedPerceptionWaits: records.reduce((n, r) => n + r.excludedPerceptionWaits, 0),
    tasks: {
      total: records.length,
      ok: records.filter((r) => r.ok).length,
      failed: records.filter((r) => !r.ok).length,
      byFailure,
      disturbedOk: disturbed.filter((r) => r.ok).length,
      disturbedTotal: disturbed.length,
      cleanOk: clean.filter((r) => r.ok).length,
      cleanTotal: clean.length,
    },
    failures: records.filter((r) => !r.ok).map((r) => ({ user: r.user, taskId: r.taskId, channel: r.channel, dropped: r.dropped, bargedIn: r.bargedIn, failures: r.failures, ...(r.detail !== undefined ? { detail: r.detail } : {}) })),
    latency: {
      voiceFirstAction: sample((r) => r.firstAction?.totalMs, (r) => r.channel === "voice").summary(),
      textFirstAction: sample((r) => r.firstAction?.totalMs, (r) => r.channel === "text").summary(),
      voiceFirstActionOverhead: sample((r) => r.firstAction?.overheadMs, (r) => r.channel === "voice").summary(),
      textFirstActionOverhead: sample((r) => r.firstAction?.overheadMs, (r) => r.channel === "text").summary(),
      actionToNext: pairs((p) => p.totalMs).summary(),
      queuedStep: pairs((p) => p.totalMs, true).summary(),
      actionToNextOverhead: pairs((p) => p.overheadMs).summary(),
      actionToNextPre: pairs((p) => p.preMs).summary(),
      actionToNextPost: pairs((p) => p.postMs).summary(),
      resume: resume.summary(),
      sessionStart: sample((r) => r.startMs).summary(),
      sessionStop: sample((r) => r.stopMs).summary(),
      taskActive: sample((r) => r.activeMs).summary(),
    },
    throughput: {
      messagesInPerS: counters.messagesIn / wallS,
      messagesOutPerS: counters.messagesOut / wallS,
      mediaFramesInPerS: counters.mediaFramesIn / wallS,
      actionsTotal,
      actionsPerMinAggregate: (actionsTotal / wallS) * 60,
      actionsPerMinPerSession: rates.summary(),
      tasksPerMin: (records.length / wallS) * 60,
    },
    process: {
      cpuUserS: cpu.user / 1e6,
      cpuSystemS: cpu.system / 1e6,
      cpuPercentOfCore: ((cpu.user + cpu.system) / 1e6 / wallS) * 100,
      rssStartMB: mem0.rss / MB,
      rssPeakMB: peakRss / MB,
      rssEndMB: rssEnd / MB,
      heapStartMB: mem0.heapUsed / MB,
      heapPeakMB: peakHeap / MB,
      heapAfterDrainMB: heapAfterDrain / MB,
      loopLagP50Ms: Math.max(0, loop.percentile(50) / 1e6 - LOOP_RESOLUTION_MS),
      loopLagP99Ms: Math.max(0, loop.percentile(99) / 1e6 - LOOP_RESOLUTION_MS),
      loopLagMaxMs: Math.max(0, loop.max / 1e6 - LOOP_RESOLUTION_MS),
      loopLagMeanMs: Math.max(0, loop.mean / 1e6 - LOOP_RESOLUTION_MS),
      peakActiveSessions: peakActive,
    },
    gateway: gw,
    leaks: {
      violationsInPrompts: gateway.planner.violations.length,
      clientLeaks: records.reduce((n, r) => n + r.leaks.length, 0),
      orphanPlannerCalls: gateway.planner.orphanCalls,
      promptScans: gateway.planner.scans,
      ownMarkerInPrompts: gateway.planner.ownMarkerSeen,
      ownMarkerMessages: counters.ownMarkerMessages,
      harnessScanMs: gateway.planner.scanMs,
      messageScanMs: counters.scanMs,
    },
    liveSessionsAfterDrain,
    gatewayLogs: [...gateway.logger.counts].map(([event, v]) => ({ event, count: v.count, sample: { ...v.sample } })).sort((a, b) => b.count - a.count),
    heapSeries,
    heapSlopeKBPerTask: slope(heapSeries.filter((p) => p.tS > 5).map((p) => [p.tasksDone, p.heapMB * 1024])),
    records,
  };
}

/** Least-squares slope of y on x (undefined with fewer than 3 points). */
function slope(points: [number, number][]): number | undefined {
  if (points.length < 3) return undefined;
  const n = points.length;
  const mx = points.reduce((a, p) => a + p[0], 0) / n;
  const my = points.reduce((a, p) => a + p[1], 0) / n;
  const num = points.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0);
  const den = points.reduce((a, p) => a + (p[0] - mx) ** 2, 0);
  return den === 0 ? undefined : num / den;
}

let traced = 0;

/** Debug aid (`LOADTEST_TRACE_FAILURES=<n>`): print the message trace of the first n failed tasks to stderr. */
function traceFailure(client: SimMacClient, record: TaskRecord): void {
  if (traced++ >= Number(process.env["LOADTEST_TRACE_FAILURES"])) return;
  const lines = [`FAILED u${record.user} ${record.taskId} ${record.channel}${record.dropped ? " +drop" : ""}${record.bargedIn ? " +barge" : ""}: ${record.failures.join(",")} ${record.detail ?? ""}`];
  for (const m of client.messages) {
    const p = m.payload as Record<string, unknown>;
    const what = m.type === "action.request" ? `${JSON.stringify(p["action"]).slice(0, 80)} confirm=${String(p["requiresConfirmation"])}` : m.type === "plan.update" ? String(p["reason"]) : m.type === "agent.state" ? String(p["state"]) : m.type === "action.cancel" || m.type === "error" ? JSON.stringify(p) : m.type === "agent.say" ? String(p["text"]) : "";
    lines.push(`  ${m.seq} ${m.type} ${what}`);
  }
  lines.push(`  results ${JSON.stringify(client.record.results)} confirmations ${JSON.stringify(client.record.confirmations)}`);
  console.error(lines.join("\n"));
}
