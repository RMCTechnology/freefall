/**
 * Builds the extension into dist/ (or dist-safari/ with `--target safari`):
 * bundles the background worker, content script and popup with esbuild,
 * copies static files and writes manifest.json.
 *
 * Usage: `pnpm --filter @freefall/browser-extension build [--target safari] [--dev]`
 */
import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildManifest } from "../src/manifest.ts";
import type { ManifestTarget } from "../src/manifest.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const target = (argValue("--target") ?? "chrome") as ManifestTarget;
  if (target !== "chrome" && target !== "safari") throw new Error(`unknown target ${target}`);
  const dev = process.argv.includes("--dev");
  const outdir = join(root, target === "chrome" ? "dist" : "dist-safari");
  const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as { version: string };

  await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });

  await build({
    entryPoints: {
      background: join(root, "src/background/main.ts"),
      content: join(root, "src/content/main.ts"),
      popup: join(root, "src/popup/main.ts"),
    },
    outdir,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: target === "safari" ? ["safari17"] : ["chrome116"],
    minify: !dev,
    sourcemap: dev ? "inline" : false,
    legalComments: "none",
    logLevel: "info",
    define: { "process.env.NODE_ENV": JSON.stringify(dev ? "development" : "production") },
  });

  await cp(join(root, "static"), outdir, { recursive: true });
  await writeFile(join(outdir, "manifest.json"), `${JSON.stringify(buildManifest(pkg.version, target), null, 2)}\n`);
  console.log(`Built ${target} extension ${pkg.version} -> ${outdir}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
