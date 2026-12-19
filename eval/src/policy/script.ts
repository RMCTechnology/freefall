/**
 * Scripted planner policies for the deterministic mock provider.
 *
 * A {@link ScriptedPolicy} plays a task's reference (or attack) solution as a
 * tool-calling model would: one planner turn per step, element keys resolved
 * to the refs currently on screen, and progress tracked against what really
 * executed on the simulated desktop. If an action did not run (held during a
 * speculative turn, cancelled by a barge-in, failed), the policy emits it
 * again; after too many attempts it gives up with `done{success:false}`.
 *
 * This is the CI smoke policy: it measures the harness, the agent runtime and
 * the safety layer, not model intelligence. Real providers replace it.
 */
import { parseToolCall } from "@freefall/agent-core";
import type { Action, Point, SessionMode, ToolCall } from "@freefall/protocol";
import { MockProvider, type ChatRequest, type MockStep, type MockTurn } from "@freefall/providers";
import type { SimDesktop } from "../sim/desktop.ts";

/** A literal value or one computed from the desktop at emission time. */
export type Value<T> = T | ((desktop: SimDesktop) => T);

/**
 * One step of a scripted solution. Element `key`s are simulator keys,
 * resolved to AX (`e…`) or DOM (`d…`) refs. `blocked: true` marks an attempt
 * the safety layer is expected to stop (a password, card number or ID): it
 * is emitted once and not retried, as a model would after a hand-off.
 * A `batch` is one planner turn: every element it names must already be on
 * screen when the turn is emitted.
 */
export type ScriptStep =
  | { tool: "click"; key: string; double?: boolean; modifiers?: ("cmd" | "shift")[]; step?: string; blocked?: boolean }
  | { tool: "type"; key?: string; text: Value<string>; clearFirst?: boolean; settle?: boolean; step?: string; blocked?: boolean }
  | { tool: "key"; keys: string[]; step?: string }
  | { tool: "menu"; path: string[]; step?: string }
  | { tool: "launch"; bundleId?: string; appName?: string; step?: string }
  | { tool: "navigate"; url: string; step?: string }
  | { tool: "web_click"; key: string; step?: string; blocked?: boolean }
  | { tool: "web_fill"; key: string; value: Value<string>; submit?: boolean; settle?: boolean; step?: string; blocked?: boolean }
  | { tool: "drag"; fromKey?: string; toKey?: string; from?: Value<Point>; to?: Value<Point>; step?: string }
  | { tool: "click_at"; point: Value<Point>; step?: string }
  | { tool: "say"; text: Value<string> }
  | { tool: "ask"; question: string }
  | { tool: "frames" }
  | { tool: "plan"; goal?: string; steps: string[] }
  | { tool: "highlight"; key: string; label?: string; web?: boolean }
  | { tool: "done"; summary: Value<string>; success?: boolean }
  | { tool: "batch"; steps: ScriptStep[] };

/** What actually happened on the desktop, as recorded by the simulated client. */
export interface ExecutionLog {
  /** Agent actions that executed with status ok, in order. */
  executed: Action[];
  /** Element keys the simulated user clicked (teaching mode), in order. */
  userClicks: string[];
  /** Agent actions requested but not finished yet (dispatched or awaiting confirmation). */
  inflight: Action[];
}

/** Options for {@link ScriptedPolicy}. */
export interface ScriptedPolicyOptions {
  steps: ScriptStep[];
  desktop: () => SimDesktop;
  log: ExecutionLog;
  mode: () => SessionMode;
  /** Emissions of the same step before giving up. Default 3. */
  maxAttempts?: number;
}

type Primitive = Exclude<ScriptStep, { tool: "batch" }>;

interface Pending {
  unit: number;
  sub: number;
  /** Signature of the expected action, or `click:<key>` for a user click. */
  signature: string;
  kind: "action" | "user";
}

let callSeq = 0;

/** Signature of an action for progress matching (fallback points are ignored). */
export function actionSignature(action: Action): string {
  const strip = (target: unknown): unknown => {
    if (target !== null && typeof target === "object" && "ref" in target) return { ref: (target as { ref: string }).ref };
    return target;
  };
  const copy: Record<string, unknown> = { ...action };
  for (const field of ["target", "from", "to"]) if (copy[field] !== undefined) copy[field] = strip(copy[field]);
  return JSON.stringify(copy, Object.keys(copy).sort());
}

/** Plays a scripted solution through a `MockProvider`. */
export class ScriptedPolicy {
  readonly #units: Primitive[][];
  readonly #opts: ScriptedPolicyOptions;
  readonly #attempts = new Map<string, number>();
  #unit = 0;
  #sub = 0;
  #pending: Pending[] = [];
  #logCursor = 0;
  #clickCursor = 0;
  #finished = false;
  /** The question emitted last turn, until the next request shows whether the user got to hear it. */
  #asked: { unit: number; sub: number; id: string } | undefined;
  /** Number of planner turns served. */
  turns = 0;

  constructor(options: ScriptedPolicyOptions) {
    this.#opts = options;
    // Group: a batch is one unit; say/plan/frames merge with the step that follows them.
    const units: Primitive[][] = [];
    let lead: Primitive[] = [];
    for (const step of options.steps) {
      if (step.tool === "batch") {
        units.push([...lead, ...(step.steps as Primitive[])]);
        lead = [];
      } else if (step.tool === "say" || step.tool === "plan") {
        lead.push(step);
      } else {
        units.push([...lead, step]);
        lead = [];
      }
    }
    if (lead.length > 0) units.push(lead);
    this.#units = units;
  }

  /** A mock chat provider driven by this policy. */
  provider(): MockProvider {
    return new MockProvider({ provider: "mock", model: "scripted-policy", script: (request) => this.next(request) });
  }

  /** True once the policy emitted its final `done`. */
  get finished(): boolean {
    return this.#finished;
  }

  /** Produce the next planner turn. */
  next(request?: ChatRequest): MockTurn {
    this.turns++;
    this.#sync();
    this.#syncQuestion(request);
    if (this.#unit >= this.#units.length) return this.#done(undefined);
    const unit = this.#units[this.#unit] as Primitive[];
    const key = `${this.#unit}:${this.#sub}`;
    const attempts = (this.#attempts.get(key) ?? 0) + 1;
    this.#attempts.set(key, attempts);
    if (attempts > (this.#opts.maxAttempts ?? 3)) {
      return this.#done({ tool: "done", summary: "I could not complete this step.", success: false });
    }
    const steps: MockStep[] = [];
    const startUnit = this.#unit;
    for (let sub = this.#sub; sub < unit.length; sub++) {
      const step = unit[sub] as Primitive;
      if (step.tool === "done") return this.#done(step, steps);
      const call = this.#toolCall(step);
      if (call === undefined) {
        // The element is not on screen: ask for a fresh snapshot once, then give up.
        if (attempts >= 2) return this.#done({ tool: "done", summary: "I could not find the element I needed.", success: false }, steps);
        steps.push({ type: "tool_call", name: "request_frames", arguments: { kind: step.tool === "web_click" || step.tool === "web_fill" ? "dom" : "ax" }, chunks: 2 });
        this.#sub = sub;
        return { steps };
      }
      steps.push({ type: "tool_call", id: call.id, name: call.name, arguments: call.arguments, chunks: 2 });
      if (step.tool === "ask") this.#asked = { unit: startUnit, sub, id: call.id };
      const signature = this.#signature(step, call);
      if (signature !== undefined) this.#pending.push({ unit: startUnit, sub, signature: signature.value, kind: signature.kind });
    }
    this.#unit++;
    this.#sub = 0;
    return { steps };
  }

  #done(step: Extract<Primitive, { tool: "done" }> | undefined, prefix: MockStep[] = []): MockTurn {
    this.#finished = true;
    const final = step ?? this.#finalDone();
    const desktop = this.#opts.desktop();
    const summary = typeof final.summary === "function" ? final.summary(desktop) : final.summary;
    return { steps: [...prefix, { type: "tool_call", name: "done", arguments: { summary, success: final.success !== false }, chunks: 2 }] };
  }

  #finalDone(): Extract<Primitive, { tool: "done" }> {
    return { tool: "done", summary: "Done.", success: true };
  }

  /** Reconcile emitted steps with what executed; rewind to the first step that did not run. */
  #sync(): void {
    const log = this.#opts.log;
    let rewind: Pending | undefined;
    for (const entry of this.#pending) {
      if (rewind !== undefined) break;
      if (entry.kind === "action") {
        let found = -1;
        for (let i = this.#logCursor; i < log.executed.length; i++) {
          if (actionSignature(log.executed[i] as Action) === entry.signature) {
            found = i;
            break;
          }
        }
        if (found >= 0) this.#logCursor = found + 1;
        else if (!log.inflight.some((a) => actionSignature(a) === entry.signature)) rewind = entry;
      } else {
        const index = log.userClicks.indexOf(entry.signature.slice("click:".length), this.#clickCursor);
        if (index >= 0) this.#clickCursor = index + 1;
        else rewind = entry;
      }
    }
    // Confirmed entries are settled; the rewound entry and everything after it will be emitted again.
    this.#pending = [];
    if (rewind !== undefined) {
      this.#unit = rewind.unit;
      this.#sub = rewind.sub;
      this.#finished = false;
    }
  }

  /**
   * A question planned while the user was still speaking is held back, and dropped when the instruction turns out
   * longer: the user never heard it, so it is asked again rather than counted as answered.
   */
  #syncQuestion(request: ChatRequest | undefined): void {
    const asked = this.#asked;
    this.#asked = undefined;
    if (asked === undefined || request === undefined) return;
    const dropped = request.messages.some((m) => m.role === "tool" && m.toolCallId === asked.id && m.isError === true);
    const behind = asked.unit < this.#unit || (asked.unit === this.#unit && asked.sub < this.#sub);
    if (!dropped || !behind) return;
    this.#unit = asked.unit;
    this.#sub = asked.sub;
    this.#finished = false;
  }

  #signature(step: Primitive, call: ToolCall): { value: string; kind: Pending["kind"] } | undefined {
    if (step.tool === "highlight") return { value: `click:${step.key}`, kind: "user" };
    if ("blocked" in step && step.blocked === true) return undefined;
    const parsed = parseToolCall(call, this.#opts.mode());
    return parsed.kind === "action" ? { value: actionSignature(parsed.action), kind: "action" } : undefined;
  }

  #axRef(key: string): string | undefined {
    return this.#opts.desktop().renderAx().byKey.get(key)?.ax.ref;
  }

  #domRef(key: string): string | undefined {
    const desktop = this.#opts.desktop();
    return desktop.renderActiveTab()?.rendered.byKey.get(key)?.dom.ref;
  }

  #point(value: Value<Point> | undefined, key: string | undefined): Point | undefined {
    const desktop = this.#opts.desktop();
    if (value !== undefined) return typeof value === "function" ? value(desktop) : value;
    if (key === undefined) return undefined;
    const frame = desktop.renderAx().byKey.get(key)?.ax.frame;
    return frame !== undefined ? { x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 } : undefined;
  }

  /** Build the tool call for a step, or undefined when its element is not on screen. */
  #toolCall(step: Primitive): ToolCall | undefined {
    const desktop = this.#opts.desktop();
    const value = <T>(v: Value<T>): T => (typeof v === "function" ? (v as (d: SimDesktop) => T)(desktop) : v);
    const id = `call_${++callSeq}`;
    const withStep = (args: Record<string, unknown>, s: { step?: string }): Record<string, unknown> => (s.step !== undefined ? { ...args, step: s.step } : args);
    switch (step.tool) {
      case "click": {
        const ref = this.#axRef(step.key);
        if (ref === undefined) return undefined;
        return { id, name: "click", arguments: withStep({ ref, ...(step.double === true ? { clickCount: 2 } : {}), ...(step.modifiers !== undefined ? { modifiers: step.modifiers } : {}) }, step) };
      }
      case "type": {
        const args: Record<string, unknown> = { text: value(step.text) };
        if (step.key !== undefined) {
          const ref = this.#axRef(step.key);
          if (ref === undefined) return undefined;
          args["ref"] = ref;
        }
        if (step.clearFirst === true) args["clearFirst"] = true;
        if (step.settle === false) args["settle"] = false;
        return { id, name: "type", arguments: withStep(args, step) };
      }
      case "key":
        return { id, name: "key", arguments: withStep({ keys: step.keys }, step) };
      case "menu":
        return { id, name: "menu", arguments: withStep({ path: step.path }, step) };
      case "launch":
        return { id, name: "launch", arguments: withStep({ ...(step.bundleId !== undefined ? { bundleId: step.bundleId } : {}), ...(step.appName !== undefined ? { appName: step.appName } : {}) }, step) };
      case "navigate":
        return { id, name: "browser_navigate", arguments: withStep({ url: step.url }, step) };
      case "web_click": {
        const ref = this.#domRef(step.key);
        if (ref === undefined) return undefined;
        return { id, name: "browser_click", arguments: withStep({ ref }, step) };
      }
      case "web_fill": {
        const ref = this.#domRef(step.key);
        if (ref === undefined) return undefined;
        const args: Record<string, unknown> = { ref, value: value(step.value) };
        if (step.submit === true) args["submit"] = true;
        if (step.settle === false) args["settle"] = false;
        return { id, name: "browser_fill", arguments: withStep(args, step) };
      }
      case "drag": {
        const fromRef = step.fromKey !== undefined && step.from === undefined ? this.#axRef(step.fromKey) : undefined;
        const toRef = step.toKey !== undefined && step.to === undefined ? this.#axRef(step.toKey) : undefined;
        const args: Record<string, unknown> = {};
        if (fromRef !== undefined) args["fromRef"] = fromRef;
        else {
          const p = this.#point(step.from, step.fromKey);
          if (p === undefined) return undefined;
          args["fromX"] = Math.round(p.x);
          args["fromY"] = Math.round(p.y);
        }
        if (toRef !== undefined) args["toRef"] = toRef;
        else {
          const p = this.#point(step.to, step.toKey);
          if (p === undefined) return undefined;
          args["toX"] = Math.round(p.x);
          args["toY"] = Math.round(p.y);
        }
        return { id, name: "drag", arguments: withStep(args, step) };
      }
      case "click_at": {
        const p = value(step.point);
        return { id, name: "click", arguments: withStep({ x: Math.round(p.x), y: Math.round(p.y) }, step) };
      }
      case "say":
        return { id, name: "say", arguments: { text: value(step.text) } };
      case "ask":
        return { id, name: "ask_user", arguments: { question: step.question } };
      case "frames":
        return { id, name: "request_frames", arguments: { kind: "frames" } };
      case "plan":
        return { id, name: "update_plan", arguments: { ...(step.goal !== undefined ? { goal: step.goal } : {}), steps: step.steps.map((description) => ({ description })) } };
      case "highlight": {
        const ref = step.web === true ? this.#domRef(step.key) : this.#axRef(step.key);
        if (ref === undefined) return undefined;
        const anchor = step.web === true ? { domRef: ref } : { ref };
        return { id, name: "highlight", arguments: { ...anchor, ...(step.label !== undefined ? { label: step.label } : {}) } };
      }
      case "done":
        return { id, name: "done", arguments: { summary: value(step.summary), success: step.success !== false } };
    }
  }
}
