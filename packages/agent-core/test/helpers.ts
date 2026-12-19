import { createPerceptionStore, type MemoryPerceptionStore } from "@freefall/perception";
import type { ActionGuard, ActionResultBody, AXNode, AXSnapshot, InjectionDetector, Policy, SessionMode } from "@freefall/protocol";
import { fixtureAxSnapshot, fixturePolicy } from "@freefall/protocol/fixtures";
import { MockProvider, type MockStep, type MockTurn } from "@freefall/providers";
import { vi } from "vitest";
import { AgentRuntime, type AgentCommand, type AgentCommandOf, type AgentCommandType, type AgentConfig, type AgentSpan, type AuditEvent, type HistoryRecord, type LocalTime, type TaskEndInfo } from "../src/index.ts";

export interface Harness {
  runtime: AgentRuntime;
  provider: MockProvider;
  perception: MemoryPerceptionStore;
  commands: { at: number; command: AgentCommand }[];
  spans: AgentSpan[];
  history: HistoryRecord[];
  audits: AuditEvent[];
  ended: TaskEndInfo[];
  activeChanges: boolean[];
  errors: { where: string; error: unknown }[];
  /** Payloads of all commands of a type, in order. */
  of<T extends AgentCommandType>(type: T): AgentCommandOf<T>["payload"][];
  /** Timestamp of the n-th command of a type. */
  timeOf(type: AgentCommandType, index?: number): number;
  requests(): AgentCommandOf<"action.request">["payload"][];
  /** Report a result for an action (default: the latest request, status ok). */
  result(partial?: Partial<ActionResultBody>): void;
  types(): string[];
}

export interface HarnessOptions {
  script?: MockTurn[] | ((request: unknown, index: number) => MockTurn);
  firstTokenLatencyMs?: number;
  whenExhausted?: "repeat" | "empty";
  mode?: SessionMode;
  guard?: ActionGuard;
  injection?: InjectionDetector;
  policy?: Policy;
  config?: Partial<AgentConfig>;
  locale?: "en" | "tr" | "auto";
  snapshot?: AXSnapshot | null;
  localTime?: () => LocalTime;
}

export function call(name: string, args: Record<string, unknown> = {}): MockStep {
  return { type: "tool_call", name, arguments: args, chunks: 2 };
}

export function turn(...steps: MockStep[]): MockTurn {
  return { steps };
}

export function setup(options: HarnessOptions = {}): Harness {
  const perception = createPerceptionStore();
  if (options.snapshot !== null) perception.applyAx({ kind: "snapshot", snapshot: options.snapshot ?? fixtureAxSnapshot() });
  const provider = new MockProvider({
    script: (options.script ?? []) as MockTurn[],
    firstTokenLatencyMs: options.firstTokenLatencyMs ?? 0,
    ...(options.whenExhausted !== undefined ? { whenExhausted: options.whenExhausted } : {}),
  });
  const h: Partial<Harness> = { provider, perception, commands: [], spans: [], history: [], audits: [], ended: [], activeChanges: [], errors: [] };
  const runtime = new AgentRuntime({
    sessionId: "sess-1",
    workspaceId: "ws_demo",
    planner: provider,
    perception,
    policy: options.policy ?? fixturePolicy(),
    clock: { now: () => Date.now() },
    ...(options.guard !== undefined ? { guard: options.guard } : {}),
    ...(options.injection !== undefined ? { injection: options.injection } : {}),
    ...(options.mode !== undefined ? { mode: options.mode } : {}),
    ...(options.locale !== undefined ? { locale: options.locale } : {}),
    ...(options.config !== undefined ? { config: options.config } : {}),
    ...(options.localTime !== undefined ? { localTime: options.localTime } : {}),
    hooks: {
      telemetry: { span: (s) => void h.spans!.push(s) },
      history: { record: (r) => void h.history!.push(r) },
      audit: { audit: (a) => void h.audits!.push(a) },
      metering: { onActiveChange: (active) => void h.activeChanges!.push(active) },
      onTaskEnd: (info) => void h.ended!.push(info),
      onError: (where, error) => void h.errors!.push({ where, error }),
    },
  });
  runtime.onCommand((command) => h.commands!.push({ at: Date.now(), command }));
  h.runtime = runtime;
  h.of = (type) => h.commands!.filter((c) => c.command.type === type).map((c) => c.command.payload) as never;
  h.timeOf = (type, index = 0) => {
    const found = h.commands!.filter((c) => c.command.type === type)[index];
    if (found === undefined) throw new Error(`no ${type} #${index}`);
    return found.at;
  };
  h.requests = () => h.of!("action.request");
  h.result = (partial = {}) => {
    const latest = h.requests!().at(-1);
    const actionId = partial.actionId ?? latest?.actionId;
    if (actionId === undefined) throw new Error("no action.request to answer");
    runtime.handle({ type: "action.result", payload: { actionId, status: "ok", latencyMs: 12, resolvedBy: "ref", ...partial } });
  };
  h.types = () => h.commands!.map((c) => c.command.type);
  return h as Harness;
}

/** Advance fake time and let all pending promise chains run. */
export async function tick(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await vi.advanceTimersByTimeAsync(0);
}

export function say(h: Harness, text: string, id = `u-${Math.random().toString(36).slice(2, 8)}`): void {
  h.runtime.handle({ type: "text.input", utteranceId: id, text });
}

/** The mail fixture plus one extra static text node. */
export function snapshotWithText(text: string, snapshotId = "ax-2"): AXSnapshot {
  const snapshot = fixtureAxSnapshot();
  const extra: AXNode = { ref: "e20", role: "AXStaticText", value: text, frame: { x: 220, y: 300, w: 600, h: 40 }, enabled: true, focused: false, secure: false, actions: [], children: [] };
  snapshot.snapshotId = snapshotId;
  snapshot.root.children.push(extra);
  return snapshot;
}

/** Text of every message in a planner request, for assertions. */
export function requestText(request: { system?: string; messages: { content: unknown }[] }): string {
  return request.messages
    .map((m) => (typeof m.content === "string" ? m.content : (m.content as { type: string; text?: string }[]).map((p) => p.text ?? "").join("\n")))
    .join("\n---\n");
}
