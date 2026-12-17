/**
 * Summarise V8 `.cpuprofile` files written by `node --cpu-prof`: self time by
 * package, by side (gateway vs simulated clients and harness) and the top
 * functions.
 *
 *   pnpm exec tsx tools/loadtest/src/profile-summary.ts /tmp/prof/*.cpuprofile
 */
import { readFileSync } from "node:fs";

interface CallFrame {
  functionName: string;
  url: string;
  lineNumber: number;
}
interface Node {
  id: number;
  callFrame: CallFrame;
  children?: number[];
}
interface Profile {
  nodes: Node[];
  samples: number[];
  timeDeltas: number[];
}

const SERVER = ["services/gateway/", "packages/agent-core/", "packages/voice/", "packages/safety/", "packages/billing/", "packages/history/", "packages/recipes/", "packages/telemetry/", "packages/providers/src/router", "packages/providers/src/registry", "packages/providers/src/health", "packages/providers/src/bridge"];
const CLIENT = ["tools/sim-client/", "tools/loadtest/", "eval/src/"];

function bucket(url: string, name: string): string {
  if (url === "") return name.startsWith("(") ? name : "(native)";
  if (url.startsWith("node:")) return "node internals";
  const m = /\/(services|packages|tools|eval|apps)\/([^/]+)\//.exec(url);
  if (m !== null && !url.includes("/node_modules/")) return m[1] === "eval" ? "eval (simulated Mac, scripted policy)" : `${m[1]}/${m[2]}`;
  const nm = /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/.exec(url);
  if (nm !== null) return `node_modules/${nm[1]}`;
  return "other";
}

function summarise(file: string): void {
  const profile = JSON.parse(readFileSync(file, "utf8")) as Profile;
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map<number, number>();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const self = new Map<number, number>();
  for (let i = 0; i < profile.samples.length; i++) self.set(profile.samples[i] as number, (self.get(profile.samples[i] as number) ?? 0) + (profile.timeDeltas[i] ?? 0));
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  const idle = [...self].filter(([id]) => byId.get(id)?.callFrame.functionName === "(idle)").reduce((a, [, v]) => a + v, 0);
  const busy = total - idle;

  const sideOf = new Map<number, string>();
  const side = (id: number): string => {
    const cached = sideOf.get(id);
    if (cached !== undefined) return cached;
    let found = "unattributed (node internals, GC, I/O)";
    let sawClient = false;
    for (let cur: number | undefined = id; cur !== undefined; cur = parent.get(cur)) {
      const url = byId.get(cur)?.callFrame.url ?? "";
      if (SERVER.some((s) => url.includes(s)) && !url.includes("/node_modules/")) {
        found = "gateway side (gateway, agent-core, voice, safety, billing, router)";
        sawClient = false;
        break;
      }
      if (CLIENT.some((s) => url.includes(s)) && !url.includes("/node_modules/")) sawClient = true;
    }
    if (sawClient) found = "simulated clients + harness (sim-client, eval, loadtest)";
    sideOf.set(id, found);
    return found;
  };

  const pkg = new Map<string, number>();
  const sides = new Map<string, number>();
  const fns = new Map<string, number>();
  for (const [id, t] of self) {
    const n = byId.get(id);
    if (n === undefined || n.callFrame.functionName === "(idle)") continue;
    const b = bucket(n.callFrame.url, n.callFrame.functionName);
    pkg.set(b, (pkg.get(b) ?? 0) + t);
    const s = n.callFrame.functionName.startsWith("(") && n.callFrame.url === "" ? "unattributed (node internals, GC, I/O)" : side(id);
    sides.set(s, (sides.get(s) ?? 0) + t);
    const key = `${n.callFrame.functionName || "(anonymous)"}  ${n.callFrame.url.replace(/^.*\/(services|packages|tools|eval|node_modules)\//, "$1/")}:${n.callFrame.lineNumber + 1}`;
    fns.set(key, (fns.get(key) ?? 0) + t);
  }
  const pct = (v: number): string => `${((100 * v) / busy).toFixed(1)} %`;
  console.log(`\n# ${file}\nsampled ${(total / 1e6).toFixed(1)} s, busy ${(busy / 1e6).toFixed(1)} s (${((100 * busy) / total).toFixed(0)} % of wall)\n`);
  console.log("| Side | self time | share of busy |\n| --- | ---: | ---: |");
  for (const [k, v] of [...sides].sort((a, b) => b[1] - a[1])) console.log(`| ${k} | ${(v / 1e6).toFixed(2)} s | ${pct(v)} |`);
  console.log("\n| Package | self time | share of busy |\n| --- | ---: | ---: |");
  for (const [k, v] of [...pkg].sort((a, b) => b[1] - a[1]).slice(0, 16)) console.log(`| ${k} | ${(v / 1e6).toFixed(2)} s | ${pct(v)} |`);
  console.log("\n| Top functions (self) | self time | share of busy |\n| --- | ---: | ---: |");
  for (const [k, v] of [...fns].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(`| ${k} | ${(v / 1e6).toFixed(2)} s | ${pct(v)} |`);
}

for (const file of process.argv.slice(2)) summarise(file);
