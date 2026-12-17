/**
 * Gateway load and latency test.
 *
 *   pnpm --filter @freefall/loadtest loadtest -- --levels 10,50,100,200 --duration 30
 *
 * See tools/loadtest/README.md for the options.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { runLevel, type LevelOptions, type LevelResult } from "./run.ts";
import { renderMarkdown } from "./report.ts";

const { values } = parseArgs({
  options: {
    levels: { type: "string", default: "10,50,100,200" },
    duration: { type: "string", default: "30" },
    ttft: { type: "string", default: "150" },
    "inter-token": { type: "string", default: "8" },
    voice: { type: "string", default: "0.5" },
    drop: { type: "string", default: "0.3" },
    barge: { type: "string", default: "0.2" },
    seed: { type: "string", default: "1" },
    tasks: { type: "string" },
    fast: { type: "boolean", default: false },
    "no-scan": { type: "boolean", default: false },
    "task-timeout": { type: "string", default: "30000" },
    json: { type: "string" },
    md: { type: "string" },
    storage: { type: "string", default: "sqlite" },
    warmup: { type: "string", default: "5" },
    "gc-sample": { type: "string", default: "0" },
    help: { type: "boolean", default: false },
  },
});

if (values.help) {
  console.log("options: --levels 10,50,100,200 --duration S --ttft MS --inter-token MS --voice R --drop R --barge R --seed N --tasks id,id --storage sqlite|memory --fast --no-scan --task-timeout MS --json FILE --md FILE --warmup S --gc-sample S");
  process.exit(0);
}

const fast = values.fast === true;
const base = (clients: number, durationS: number, label?: string): LevelOptions => ({
  clients,
  durationS,
  ttftMs: fast ? 0 : Number(values.ttft),
  interTokenMs: fast ? 0 : Number(values["inter-token"]),
  ...(fast ? { clientLatency: { dispatchMs: 0, settleMs: 0, loadMs: 0, reactionMs: 0 } } : {}),
  voiceRatio: Number(values.voice),
  dropRatio: Number(values.drop),
  bargeRatio: Number(values.barge),
  storage: values.storage === "memory" ? "memory" : "sqlite",
  scanPrompts: values["no-scan"] !== true,
  scanMessages: values["no-scan"] !== true,
  seed: Number(values.seed),
  taskTimeoutMs: Number(values["task-timeout"]),
  gcSampleS: Number(values["gc-sample"]),
  ...(values.tasks !== undefined ? { taskIds: values.tasks.split(",") } : {}),
  ...(label !== undefined ? { label } : {}),
});

const log = (line: string): void => console.error(line);
const results: LevelResult[] = [];
const warmup = Number(values.warmup);
if (warmup > 0) {
  log(`warm-up: 5 clients for ${warmup}s`);
  await runLevel({ ...base(5, warmup), dropRatio: 0, bargeRatio: 0 }, () => undefined);
}
for (const clients of String(values.levels).split(",").map(Number)) {
  log(`level: ${clients} clients for ${values.duration}s (ttft ${base(clients, 1).ttftMs} ms, voice ${values.voice}, drop ${values.drop}, barge ${values.barge})`);
  const result = await runLevel(base(clients, Number(values.duration)), log);
  results.push(result);
  log(`  -> ${result.tasks.ok}/${result.tasks.total} ok, cpu ${result.process.cpuPercentOfCore.toFixed(0)}%, loop-lag p99 ${result.process.loopLagP99Ms.toFixed(1)} ms`);
}
const markdown = renderMarkdown(results);
if (values.json !== undefined) {
  mkdirSync(dirname(values.json), { recursive: true });
  writeFileSync(values.json, JSON.stringify(results, null, 2));
}
if (values.md !== undefined) {
  mkdirSync(dirname(values.md), { recursive: true });
  writeFileSync(values.md, markdown);
}
console.log(markdown);
process.exit(0);
