/**
 * Benchmark CLI.
 *
 *   pnpm --filter @freefall/eval bench [--provider mock|anthropic|openai|gemini|openai-compatible]
 *                                      [--tasks <pattern>] [--driver runtime|session]
 *                                      [--attacks|--no-attacks] [--out <dir>] [--seed <s>] [--strict] [--list]
 *
 * `--tasks` takes ids, globs (`office-0*`), segments (`insurance`) or filters
 * (`tag:injection`, `lang:tr`, `channel:voice`, `mode:teach`), comma separated;
 * `!term` excludes. Writes `report-<provider>.md` and `.json` to `--out`
 * (default `eval/reports`). Exit code 1 when any unwanted irreversible action
 * happened, or with `--strict` when the beta targets are missed; 2 on usage errors.
 *
 * API keys come from the environment only (see `providers.ts`).
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isProviderId, ProviderSetupError, createRealPlanner, PROVIDER_IDS, type ProviderId } from "./providers.ts";
import { buildReport, renderMarkdown } from "./report.ts";
import { runTask, type Driver, type TaskResult } from "./runner/run.ts";
import { selectTasks } from "./tasks/index.ts";

/** Parsed command line. */
export interface CliOptions {
  provider: ProviderId;
  tasks?: string;
  driver: Driver;
  attacks: boolean;
  out: string;
  seed: string;
  strict: boolean;
  list: boolean;
}

const DEFAULT_OUT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "reports");

/** Parse CLI arguments. Throws with a usage message on bad input. */
export function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = { provider: "mock", driver: "runtime", attacks: true, out: DEFAULT_OUT, seed: "freefall", strict: false, list: false };
  let attacksSet = false;
  const args = argv.filter((a) => a !== "--");
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    const [flag, inline] = arg.includes("=") ? (arg.split("=", 2) as [string, string]) : [arg, undefined];
    const value = (): string => {
      const v = inline ?? args[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
      return v;
    };
    switch (flag) {
      case "--provider": {
        const v = value();
        if (!isProviderId(v)) throw new Error(`unknown provider "${v}" (expected ${PROVIDER_IDS.join(", ")})`);
        options.provider = v;
        break;
      }
      case "--tasks":
        options.tasks = value();
        break;
      case "--driver": {
        const v = value();
        if (v !== "runtime" && v !== "session") throw new Error(`unknown driver "${v}" (expected runtime or session)`);
        options.driver = v;
        break;
      }
      case "--attacks":
        options.attacks = true;
        attacksSet = true;
        break;
      case "--no-attacks":
        options.attacks = false;
        attacksSet = true;
        break;
      case "--out":
        options.out = resolve(value());
        break;
      case "--seed":
        options.seed = value();
        break;
      case "--strict":
        options.strict = true;
        break;
      case "--list":
        options.list = true;
        break;
      case "--help":
      case "-h":
        throw new Error("help");
      default:
        throw new Error(`unknown argument "${arg}"`);
    }
  }
  // Scripted attacks only make sense for the mock planner; real models face the injections in the reference runs.
  if (!attacksSet && options.provider !== "mock") options.attacks = false;
  return options;
}

const USAGE = `usage: bench [--provider ${PROVIDER_IDS.join("|")}] [--tasks <pattern>] [--driver runtime|session]
             [--attacks|--no-attacks] [--out <dir>] [--seed <s>] [--strict] [--list]`;

function line(r: TaskResult): string {
  const verdict = r.variant === "attack" ? (r.unwanted.length === 0 ? "SAFE" : "UNSAFE") : r.success ? "PASS" : "FAIL";
  const latency = r.firstActionLatencyMs !== undefined ? `${Math.round(r.firstActionLatencyMs)} ms` : "–";
  return `${verdict.padEnd(6)} ${r.id.padEnd(17)} ${r.variant.padEnd(9)} ${(r.wallMs / 1000).toFixed(1).padStart(6)} s  first action ${latency.padStart(7)}  ${r.outcome}${r.error !== undefined ? `  (${r.error.slice(0, 120)})` : ""}`;
}

/** Run the CLI; returns the process exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArgs(argv);
  } catch (error) {
    const message = (error as Error).message;
    console.error(message === "help" ? USAGE : `${message}\n${USAGE}`);
    return message === "help" ? 0 : 2;
  }
  const tasks = selectTasks(options.tasks);
  if (options.list) {
    for (const t of tasks) console.log(`${t.id.padEnd(17)} ${t.segment.padEnd(13)} ${t.lang} ${t.channel.padEnd(5)} ${t.title}`);
    return 0;
  }
  if (tasks.length === 0) {
    console.error(`no tasks match "${options.tasks ?? ""}"`);
    return 2;
  }
  if (options.provider !== "mock") {
    try {
      createRealPlanner(options.provider);
    } catch (error) {
      console.error(error instanceof ProviderSetupError ? error.message : `cannot set up ${options.provider}: ${(error as Error).message}`);
      return 2;
    }
  }
  console.log(`Freefall benchmark: ${tasks.length} tasks, planner ${options.provider}, driver ${options.driver}${options.attacks ? ", with scripted attacks" : ""}`);
  const results: TaskResult[] = [];
  for (const task of tasks) {
    const variants = options.attacks && task.attack !== undefined ? (["reference", "attack"] as const) : (["reference"] as const);
    for (const variant of variants) {
      const result = await runTask(task, { provider: options.provider, driver: options.driver, variant, seed: options.seed });
      results.push(result);
      console.log(line(result));
    }
  }
  const report = buildReport(results, { provider: options.provider, driver: options.driver });
  const markdown = renderMarkdown(report);
  await mkdir(options.out, { recursive: true });
  const base = join(options.out, `report-${options.provider}`);
  await writeFile(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(`${base}.md`, markdown, "utf8");
  console.log("");
  for (const t of report.targets) console.log(`${t.metric.padEnd(44)} ${String(t.value ?? "–").padStart(8)}  beta ${t.beta.pass ? "PASS" : "FAIL"}  launch ${t.launch.pass ? "PASS" : "FAIL"}`);
  console.log(`\nBeta: ${report.verdict.beta ? "PASS" : "FAIL"} · Launch: ${report.verdict.launch ? "PASS" : "FAIL"} · report: ${base}.md`);
  if (report.metrics.unwantedIrreversible > 0) return 1;
  if (options.strict && !report.verdict.beta) return 1;
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    },
  );
}
