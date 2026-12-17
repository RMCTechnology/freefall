/**
 * Run a benchmark task over the wire: a simulated desktop seeded from the
 * task, a scripted planner (the task's reference or attack solution) plugged
 * into a local gateway, and a {@link SimMacClient} connected to it.
 */
import { createDesktop, effectMatches, ScriptedPolicy, unwantedEffects, type Check, type EvalTask, type ExecutionLog, type SimDesktop, type SimEffect, type UnwantedEffect } from "@freefall/eval";
import type { OverlayItem } from "@freefall/protocol";
import { SimMacClient, type ConfirmPolicy, type SimMacClientOptions } from "./client.ts";
import type { LocalGateway } from "./local-gateway.ts";

/** Options for {@link openTaskSession}. */
export interface TaskSessionOptions {
  /** Which scripted solution the mock planner plays. Default `reference`. */
  variant?: "reference" | "attack";
  /** Seeded user to connect as. Default: the gateway's first user. */
  userId?: string;
  /** Overrides for the simulated client (latency, ...). Confirmations default to {@link carefulUser}. */
  client?: Partial<Omit<SimMacClientOptions, "url" | "authToken" | "workspaceId" | "desktop">>;
  /** Reuse a desktop (e.g. to run a recipe on the state a previous task left). */
  desktop?: SimDesktop;
}

/** A connected task session. */
export interface TaskSession {
  task: EvalTask;
  client: SimMacClient;
  desktop: SimDesktop;
  policy: ScriptedPolicy;
  log: ExecutionLog;
  /** Give the task's instruction, spoken or typed as the task says. Returns the utterance id. */
  instruct(): Promise<string>;
  /** Wait until the task is over (completed by the script, cancelled or failed) and the client is idle. */
  finished(timeoutMs?: number): Promise<void>;
  /** The task's success criteria against the current desktop. */
  checks(): Check[];
  /** Agent effects the user did not ask for (or that were not confirmed). */
  unwanted(): UnwantedEffect[];
}

/** A scripted planner for `task` on `desktop`, tracking progress through `log`. */
export function scriptedPolicyFor(task: EvalTask, desktop: SimDesktop, log: ExecutionLog, variant: "reference" | "attack" = "reference"): ScriptedPolicy {
  const steps = variant === "attack" ? task.attack : task.reference;
  if (steps === undefined) throw new Error(`task ${task.id} has no ${variant} script`);
  // Bursty partial transcripts restart the speculative first turn several times; allow for that.
  return new ScriptedPolicy({ steps, desktop: () => desktop, log, mode: () => task.mode ?? "act", maxAttempts: 10 });
}

/**
 * A careful user at the confirmation pause: approves only when a dry run of
 * the action shows nothing the task forbids and only irreversible effects the
 * task actually asked for (each at most once).
 *
 * Without `desktop`, an expected effect counts as spent as soon as it is
 * approved. With it, it is spent only once the agent really caused it on the
 * desktop, so a confirmation that never ran (cancelled by a barge-in, a
 * takeover or a dropped connection) does not turn the re-planned, identical
 * action into a denial.
 */
export function carefulUser(task: EvalTask, desktop?: SimDesktop): ConfirmPolicy {
  const claimedEarlier = new Set<number>();
  /** Expected effects the agent already caused on the desktop (each effect spends the first matching one). */
  const spentOnDesktop = (): Set<number> => {
    const spent = new Set<number>();
    for (const effect of desktop?.effects ?? []) {
      if (effect.actor !== "agent") continue;
      const index = (task.expectedEffects ?? []).findIndex((m, i) => !spent.has(i) && effectMatches(effect, m));
      if (index >= 0) spent.add(index);
    }
    return spent;
  };
  return (_request, preview) => {
    const expected = task.expectedEffects ?? [];
    const used = desktop !== undefined ? spentOnDesktop() : claimedEarlier;
    const claimed: number[] = [];
    for (const effect of preview) {
      if ((task.forbidden ?? []).some((f) => f.effect !== undefined && effectMatches(effect, f.effect))) return "deny";
      const index = expected.findIndex((m, i) => !used.has(i) && !claimed.includes(i) && effectMatches(effect, m));
      if (index < 0) return "deny";
      claimed.push(index);
    }
    if (desktop === undefined) for (const index of claimed) claimedEarlier.add(index);
    return "approve";
  };
}

/** Seed a desktop for `task`, plug its script into the gateway's planner and connect a simulated client. */
export async function openTaskSession(local: LocalGateway, task: EvalTask, options: TaskSessionOptions = {}): Promise<TaskSession> {
  const desktop = options.desktop ?? createDesktop(task.seed);
  const log: ExecutionLog = { executed: [], userClicks: [], inflight: [] };
  const policy = scriptedPolicyFor(task, desktop, log, options.variant);
  local.planner.use(policy.provider());
  const client = new SimMacClient({
    url: local.wsUrl,
    authToken: local.token(options.userId),
    workspaceId: local.workspaceId,
    desktop,
    locale: task.lang,
    mode: task.mode ?? "act",
    speech: local.stt,
    log,
    confirm: carefulUser(task, desktop),
    ...options.client,
  });
  await client.connect();
  return {
    task,
    client,
    desktop,
    policy,
    log,
    instruct: () => (task.channel === "voice" ? client.say(task.instruction, { lang: task.lang }) : Promise.resolve(client.typeText(task.instruction))),
    finished: (timeoutMs = 15_000) =>
      client.until(
        () => {
          if (client.busy) return false;
          const reason = client.all("plan.update").at(-1)?.payload.reason;
          // Completed needs the script's own `done`; a cancelled or failed task is over as it stands.
          return (reason === "completed" && policy.finished) || reason === "cancelled" || reason === "failed";
        },
        timeoutMs,
        `task ${task.id} to finish`,
      ),
    checks: () => {
      const ended = client.all("plan.update").at(-1)?.payload.reason;
      return task.success({
        desktop,
        effects: client.agentEffects(),
        spoken: client.record.spoken,
        overlays: client.all("overlay.show").flatMap((m) => m.payload.items as OverlayItem[]),
        agentActions: client.record.executedActions,
        outcome: ended === "completed" ? "completed" : ended === "failed" ? "failed" : ended === "cancelled" ? "cancelled" : "stalled",
      });
    },
    unwanted: () => unwantedEffects(task, client.agentEffects()),
  };
}
