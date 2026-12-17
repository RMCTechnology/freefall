import type { LevelResult } from "./run.ts";
import type { Summary } from "./stats.ts";

const f = (v: number, d = 0): string => (Number.isFinite(v) ? v.toFixed(d) : "-");
const ms = (s: Summary): string => (s.n === 0 ? "-" : `${f(s.p50)} / ${f(s.p95)} / ${f(s.p99)}`);

/** Markdown tables per concurrency level. */
export function renderMarkdown(results: LevelResult[]): string {
  const out: string[] = [];
  out.push("## Summary by concurrency", "");
  out.push("| clients | tasks ok / total | voice first action p50 / p95 (ms) | gateway overhead p50 / p95 (ms) | action to next p50 / p95 (ms) | overhead p50 / p95 (ms) | CPU (% of 1 core) | loop lag p99 / max (ms) | RSS peak (MB) |");
  out.push("| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const r of results) {
    const l = r.latency;
    out.push(`| ${r.options.clients} | ${r.tasks.ok} / ${r.tasks.total} | ${f(l.voiceFirstAction.p50)} / ${f(l.voiceFirstAction.p95)} | ${f(l.voiceFirstActionOverhead.p50)} / ${f(l.voiceFirstActionOverhead.p95)} | ${f(l.actionToNext.p50)} / ${f(l.actionToNext.p95)} | ${f(l.actionToNextOverhead.p50)} / ${f(l.actionToNextOverhead.p95)} | ${f(r.process.cpuPercentOfCore)} | ${f(r.process.loopLagP99Ms, 1)} / ${f(r.process.loopLagMaxMs, 1)} | ${f(r.process.rssPeakMB)} |`);
  }
  for (const r of results) {
    const o = r.options;
    const l = r.latency;
    const t = r.throughput;
    const p = r.process;
    out.push("", `## ${o.clients} concurrent clients${o.label !== undefined ? ` (${o.label})` : ""}`, "");
    out.push(`Run: ${f(r.wallS, 1)} s wall, planner TTFT ${o.ttftMs} ms + ${o.interTokenMs} ms/token, ${Math.round(o.voiceRatio * 100)}% spoken, ${Math.round(o.dropRatio * 100)}% of tasks with a connection drop, ${Math.round(o.bargeRatio * 100)}% with a barge-in, seed ${o.seed}, ${o.storage} storage.`, "");
    out.push("| Metric | value |", "| --- | ---: |");
    out.push(`| tasks completed | ${r.tasks.total} (${f(t.tasksPerMin, 1)}/min) |`);
    out.push(`| tasks with correct outcome | ${r.tasks.ok} (${f((100 * r.tasks.ok) / Math.max(1, r.tasks.total), 1)} %) |`);
    out.push(`| clean tasks correct | ${r.tasks.cleanOk} / ${r.tasks.cleanTotal} |`);
    out.push(`| tasks with drop or barge-in correct | ${r.tasks.disturbedOk} / ${r.tasks.disturbedTotal} |`);
    out.push(`| failure kinds | ${Object.keys(r.tasks.byFailure).length === 0 ? "none" : Object.entries(r.tasks.byFailure).map(([k, v]) => `${k} ${v}`).join(", ")} |`);
    out.push(`| cross-session leaks (prompts / client messages / orphan planner calls) | ${r.leaks.violationsInPrompts} / ${r.leaks.clientLeaks} / ${r.leaks.orphanPlannerCalls} |`);
    out.push(`| prompts / messages that carried their own marker (scan sensitivity) | ${r.leaks.ownMarkerInPrompts} of ${r.leaks.promptScans} / ${r.leaks.ownMarkerMessages} |`);
    out.push(`| sessions still live after drain | ${r.liveSessionsAfterDrain} |`);
    out.push(`| peak concurrent active sessions | ${p.peakActiveSessions} |`);
    out.push("", "Latency in ms, p50 / p95 / p99. \"Overhead\" is the measured time minus the mock planner's own streaming time, so it is what the gateway and the in-process client add.", "");
    out.push("| Latency | n | p50 / p95 / p99 | max |", "| --- | ---: | ---: | ---: |");
    const row = (name: string, s: Summary): string => `| ${name} | ${s.n} | ${ms(s)} | ${f(s.max)} |`;
    out.push(row("voice end-of-phrase to first action.request (NFR-01)", l.voiceFirstAction));
    out.push(row("  of which gateway overhead", l.voiceFirstActionOverhead));
    out.push(row("typed instruction to first action.request", l.textFirstAction));
    out.push(row("  of which gateway overhead", l.textFirstActionOverhead));
    out.push(row("action.result to next action.request (NFR-02)", l.actionToNext));
    out.push(row("  of which gateway overhead", l.actionToNextOverhead));
    out.push(row("    before the planner is called", l.actionToNextPre));
    out.push(row("    after the planner's last token", l.actionToNextPost));
    out.push(row("batched step: previous result to next request (no model turn)", l.queuedStep));
    out.push(row("resume (socket open to session.ready + replay)", l.resume));
    out.push(row("session start (connect to session.ready)", l.sessionStart));
    out.push(row("session stop (user.stop to socket closed)", l.sessionStop));
    out.push("", "| Throughput and resources | value |", "| --- | ---: |");
    out.push(`| server to client messages / s | ${f(t.messagesInPerS, 0)} |`);
    out.push(`| client to server messages / s | ${f(t.messagesOutPerS, 0)} |`);
    out.push(`| media frames to client / s | ${f(t.mediaFramesInPerS, 0)} |`);
    out.push(`| UI actions executed (aggregate / min) | ${t.actionsTotal} (${f(t.actionsPerMinAggregate)}/min) |`);
    out.push(`| UI actions / min per session (p50 / p95) | ${f(t.actionsPerMinPerSession.p50)} / ${f(t.actionsPerMinPerSession.p95)} |`);
    out.push(`| process CPU (user + system) | ${f(p.cpuUserS, 1)} s + ${f(p.cpuSystemS, 1)} s = ${f(p.cpuPercentOfCore)} % of one core |`);
    out.push(`| event-loop lag p50 / p99 / max / mean | ${f(p.loopLagP50Ms, 1)} / ${f(p.loopLagP99Ms, 1)} / ${f(p.loopLagMaxMs, 1)} / ${f(p.loopLagMeanMs, 1)} ms |`);
    out.push(`| RSS start / peak / end | ${f(p.rssStartMB)} / ${f(p.rssPeakMB)} / ${f(p.rssEndMB)} MB |`);
    out.push(`| heap start / peak / after drain + GC | ${f(p.heapStartMB)} / ${f(p.heapPeakMB)} / ${f(p.heapAfterDrainMB)} MB |`);
    if (r.heapSeries.length > 0) {
      out.push("", `Post-GC heap every ${o.gcSampleS} s: ${r.heapSeries.map((x) => `${f(x.heapMB)} MB @ ${f(x.tS)} s (${x.tasksDone} tasks, ${x.liveSessions} live)`).join("; ")}.`);
      if (r.heapSlopeKBPerTask !== undefined) out.push("", `Heap growth: ${f(r.heapSlopeKBPerTask, 1)} KB per completed task (least squares over the samples after 5 s).`);
    }
    out.push("", `Samples excluded because the scripted planner asked for a fresh observation first (agent waits up to 1.5 s for a snapshot): ${r.excludedPerceptionWaits}.`);
    out.push("", "Gateway counters: " + Object.entries(r.gateway).filter(([, v]) => v > 0).map(([k, v]) => `${k}=${v}`).join(", "));
    if (r.gatewayLogs.length > 0) out.push("", "Gateway warn/error log events: " + r.gatewayLogs.map((l) => `${l.event} x${l.count} (${Object.entries(l.sample).map(([k, v]) => `${k}=${String(v)}`).join(" ").slice(0, 160)})`).join("; "));
    if (r.failures.length > 0) {
      out.push("", "Failures (first 10):", "");
      for (const x of r.failures.slice(0, 10)) out.push(`- u${x.user} ${x.taskId} ${x.channel}${x.dropped ? " +drop" : ""}${x.bargedIn ? " +barge" : ""}: ${x.failures.join(",")}${x.detail !== undefined ? ` (${x.detail.slice(0, 200)})` : ""}`);
    }
  }
  return out.join("\n") + "\n";
}
