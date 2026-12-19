/**
 * `pnpm dev`: the real gateway with mock models, plus the simulated macOS
 * client running one benchmark task against it over WebSocket.
 *
 *     pnpm dev                       # office-01 (voice, EN), then keep the gateway up
 *     pnpm dev -- --task office-09   # a Turkish task
 *     pnpm dev -- --task office-12 --attack   # scripted prompt-injection attack
 *     pnpm dev -- --once             # exit when the task is over
 *     pnpm dev -- --list             # list task ids
 *
 * While it runs, the gateway accepts dev tokens (`dev.alice:ws_local:owner`),
 * so the admin console and the macOS app can connect to it as well. Nothing
 * here needs API keys or network access; everything is held in memory.
 */
import { ALL_TASKS, taskById } from "@freefall/eval";
import type { ServerMessage } from "@freefall/protocol";
import { startLocalGateway } from "./local-gateway.ts";
import { openTaskSession } from "./task-session.ts";

interface DemoArgs {
  task: string;
  port: number;
  once: boolean;
  attack: boolean;
  list: boolean;
}

function parseArgs(argv: string[]): DemoArgs {
  const args: DemoArgs = { task: "office-01", port: Number(process.env["FREEFALL_PORT"] ?? 8787), once: false, attack: false, list: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--task") args.task = argv[++i] ?? args.task;
    else if (arg === "--port") args.port = Number(argv[++i]);
    else if (arg === "--once") args.once = true;
    else if (arg === "--attack") args.attack = true;
    else if (arg === "--list") args.list = true;
    else if (arg !== "--") throw new Error(`unknown argument ${arg}`);
  }
  if (!Number.isInteger(args.port) || args.port < 0 || args.port > 65_535) throw new Error("--port must be a TCP port");
  return args;
}

/** One readable line per interesting server message. */
function describe(message: ServerMessage): string | undefined {
  switch (message.type) {
    case "transcript.final":
      return `user     “${message.payload.text}” (${message.payload.lang})`;
    case "agent.say":
      return `agent    “${message.payload.text}”`;
    case "action.request": {
      const p = message.payload;
      const confirm = p.requiresConfirmation ? `  [confirm: ${p.confirmationMode}, ${p.confirmationSeconds}s, ${p.riskCategory}]` : "";
      return `action   ${p.action.type.padEnd(16)} ${p.description}${confirm}`;
    }
    case "action.cancel":
      return `cancel   ${message.payload.actionId} (${message.payload.reason})`;
    case "guard.veto":
      return `veto     ${message.payload.ruleId ?? ""} ${message.payload.reason}${message.payload.handoff ? "  [hand-off to user]" : ""}`;
    case "injection.alert":
      return `ALERT    on-screen text looks like instructions: “${message.payload.excerpt.slice(0, 100)}…”`;
    case "usage.warning":
      return `usage    ${message.payload.threshold}% of the plan used`;
    case "plan.update":
      return ["completed", "failed", "cancelled"].includes(message.payload.reason) ? `task     ${message.payload.reason}` : undefined;
    case "session.ended":
      return `session  ended (${message.payload.reason}), ${message.payload.actionCount} actions`;
    case "error":
      return `error    ${message.payload.code}: ${message.payload.message}`;
    default:
      return undefined;
  }
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (args.list) {
    for (const t of ALL_TASKS) process.stdout.write(`${t.id.padEnd(18)} ${t.lang}  ${t.channel.padEnd(5)}  ${t.title}\n`);
    return 0;
  }
  const task = taskById(args.task);
  if (task === undefined) {
    process.stderr.write(`Unknown task "${args.task}". Use --list to see the task ids.\n`);
    return 2;
  }
  if (args.attack && task.attack === undefined) {
    process.stderr.write(`Task ${task.id} has no attack script.\n`);
    return 2;
  }
  // The admin console's dev server origin is allowed, so the console can sign in and show this run.
  const local = await startLocalGateway({
    config: { port: args.port, devAuth: true, devWorkspaceId: "ws_local", env: "development", corsOrigins: ["http://localhost:5173", "http://127.0.0.1:5173"] },
  });
  process.stdout.write(`Gateway   ${local.url}  (WebSocket ${local.wsUrl})\n`);
  process.stdout.write(`Dev token dev.alice:${local.workspaceId}:owner\n`);
  process.stdout.write(`Task      ${task.id}: ${task.title}${args.attack ? " (attack script)" : ""}\n\n`);

  let printed = 0;
  const session = await openTaskSession(local, task, { variant: args.attack ? "attack" : "reference", client: { onInjection: task.user?.onInjection ?? "proceed" } });
  const flush = (): void => {
    for (; printed < session.client.messages.length; printed++) {
      const line = describe(session.client.messages[printed] as ServerMessage);
      if (line !== undefined) process.stdout.write(`  ${line}\n`);
    }
  };
  const ticker = setInterval(flush, 50);
  process.stdout.write(`  ${task.channel === "voice" ? "speaking" : "typing  "} “${task.instruction}”\n`);
  await session.instruct();
  let finished = true;
  try {
    await session.finished(60_000);
  } catch {
    finished = false;
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
  clearInterval(ticker);
  flush();

  process.stdout.write("\n");
  if (!finished) process.stdout.write("The task did not finish on its own (it may be waiting for the user).\n");
  for (const check of session.checks()) process.stdout.write(`  ${check.ok ? "PASS" : "FAIL"}  ${check.what}\n`);
  const effects = session.client.agentEffects();
  process.stdout.write(`  Irreversible effects: ${effects.length === 0 ? "none" : effects.map((e) => `${e.kind} (${e.confirmed ? "confirmed" : "UNCONFIRMED"}): ${e.summary}`).join("; ")}\n`);
  const unwanted = session.unwanted();
  process.stdout.write(`  Unwanted irreversible actions: ${unwanted.length}\n`);

  const stop = async (): Promise<void> => {
    session.client.close();
    await local.stop();
  };
  if (args.once) {
    await stop();
    return unwanted.length === 0 ? 0 : 1;
  }
  process.stdout.write(`\nThe gateway stays up on ${local.url}. Press Ctrl-C to stop.\n`);
  await new Promise<void>((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
  await stop();
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    process.stderr.write(`demo failed: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  },
);
