/**
 * `pnpm --filter @freefall/swift-live test`
 *
 * Starts the gateway + control server (see `harness.ts`), builds and runs the
 * Swift test binary (`swift run SwiftLive`) against them, and exits with its
 * exit code. `--serve` only starts the servers and prints how to connect, for
 * running the Swift side by hand; `--filter a,b` is passed through.
 */
import { spawn, spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startHarness } from "./harness.ts";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const serve = argv.includes("--serve");
const filterIndex = argv.indexOf("--filter");
const filter = filterIndex >= 0 ? (argv[filterIndex + 1] ?? "") : (process.env["SWIFT_LIVE_FILTER"] ?? "");

function run(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: packageDir, env, stdio: "inherit" });
    child.on("error", fail);
    child.on("exit", (code, signal) => done(code ?? (signal !== null ? 128 : 1)));
  });
}

const harness = await startHarness();
const wsUrl = harness.wsUrl.endsWith("/v1/session") ? harness.wsUrl : `${harness.wsUrl}/v1/session`;
const env: NodeJS.ProcessEnv = {
  ...process.env,
  FREEFALL_LIVE_WS_URL: wsUrl,
  FREEFALL_LIVE_CONTROL_URL: harness.controlUrl,
  FREEFALL_LIVE_TOKEN: harness.token,
  FREEFALL_LIVE_WORKSPACE: harness.workspaceId,
  FREEFALL_LIVE_FILTER: filter,
  // Loopback must never go through a proxy.
  NO_PROXY: [process.env["NO_PROXY"], "127.0.0.1", "localhost"].filter(Boolean).join(","),
  no_proxy: [process.env["no_proxy"], "127.0.0.1", "localhost"].filter(Boolean).join(","),
};

if (serve) {
  console.log(`gateway  ${wsUrl}`);
  console.log(`control  ${harness.controlUrl}`);
  console.log("run the Swift side with:");
  console.log(
    `  FREEFALL_LIVE_WS_URL=${wsUrl} FREEFALL_LIVE_CONTROL_URL=${harness.controlUrl} FREEFALL_LIVE_TOKEN=${harness.token} FREEFALL_LIVE_WORKSPACE=${harness.workspaceId} swift run SwiftLive`,
  );
  await new Promise<void>((done) => process.once("SIGINT", () => done()));
  await harness.stop();
  process.exit(0);
}

// Without a Swift toolchain there is nothing to run. That is a skip (so `pnpm -r test` works on such a
// machine) unless the caller says the run is required.
if (spawnSync("swift", ["--version"], { stdio: "ignore" }).error !== undefined) {
  await harness.stop();
  const required = process.env["SWIFT_LIVE_REQUIRED"] === "1";
  console.error(`swift-live: ${required ? "FAIL" : "SKIPPED"} - no \`swift\` toolchain on PATH (set SWIFT_LIVE_REQUIRED=1 to make this a failure)`);
  process.exit(required ? 1 : 0);
}

let code = 1;
try {
  code = await run("swift", ["build", "--product", "SwiftLive"], env);
  if (code !== 0) console.error(`swift build failed (exit ${code})`);
  else {
    code = await run("swift", ["run", "--skip-build", "SwiftLive"], env);
    console.log(code === 0 ? "swift-live: PASS" : `swift-live: FAIL (exit ${code})`);
  }
} finally {
  await harness.stop();
}
process.exit(code);
