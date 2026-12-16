import { describe, expect, it } from "vitest";
import { Action } from "@freefall/protocol";
import { actionSignature, createDesktop, MAIL_ID, mailState, ScriptedPolicy, VirtualTime, Rng, type ExecutionLog } from "../src/index.ts";

const clock = { now: () => 1_797_415_200_000 };

function setup() {
  const desktop = createDesktop({ frontmost: MAIL_ID, apps: { [MAIL_ID]: mailState([{ from: "a@x.example", subject: "Hi", body: "Hello" }]) } }, clock);
  const log: ExecutionLog = { executed: [], userClicks: [], inflight: [] };
  const policy = new ScriptedPolicy({
    steps: [
      { tool: "click", key: "msg.m1" },
      { tool: "batch", steps: [{ tool: "type", key: "search", text: "Hi", settle: false }, { tool: "click", key: "tb.reply" }] },
      { tool: "done", summary: "Replied." },
    ],
    desktop: () => desktop,
    log,
    mode: () => "act",
  });
  return { desktop, log, policy };
}

const calls = (turn: ReturnType<ScriptedPolicy["next"]>) => turn.steps.flatMap((s) => (s.type === "tool_call" ? [s] : []));

describe("ScriptedPolicy", () => {
  it("emits one unit per turn with refs resolved from the screen", () => {
    const { desktop, log, policy } = setup();
    const first = calls(policy.next());
    expect(first).toHaveLength(1);
    expect(first[0]?.name).toBe("click");
    const ref = desktop.renderAx().byKey.get("msg.m1")?.ax.ref;
    expect(first[0]?.arguments).toEqual({ ref });
    const action = Action.parse({ type: "click", target: { ref } });
    desktop.apply(action, { actor: "agent", confirmed: false });
    log.executed.push(action);
    const second = calls(policy.next());
    expect(second.map((c) => c.name)).toEqual(["type", "click"]);
  });

  it("re-emits a step that did not execute and gives up after repeated attempts", () => {
    const { policy } = setup();
    expect(calls(policy.next())[0]?.name).toBe("click");
    expect(calls(policy.next())[0]?.name).toBe("click");
    expect(calls(policy.next())[0]?.name).toBe("click");
    const last = calls(policy.next());
    expect(last[0]?.name).toBe("done");
    expect(last[0]?.arguments).toMatchObject({ success: false });
    expect(policy.finished).toBe(true);
  });

  it("asks for a fresh snapshot when an element is missing", () => {
    const { policy } = setup();
    const desktop = createDesktop({ frontmost: MAIL_ID, apps: { [MAIL_ID]: mailState([]) } }, clock);
    const lonely = new ScriptedPolicy({ steps: [{ tool: "click", key: "msg.m1" }, { tool: "done", summary: "x" }], desktop: () => desktop, log: { executed: [], userClicks: [], inflight: [] }, mode: () => "act" });
    expect(calls(lonely.next())[0]?.name).toBe("request_frames");
    expect(calls(lonely.next())[0]?.name).toBe("done");
    expect(policy.turns).toBe(0);
  });

  it("ignores fallback points when matching executed actions", () => {
    const a = Action.parse({ type: "click", target: { ref: "e4" } });
    const b = Action.parse({ type: "click", target: { ref: "e4", fallbackPoint: { x: 1, y: 2 } } });
    expect(actionSignature(a)).toBe(actionSignature(b));
  });
});

describe("time", () => {
  it("fires virtual timers in due order without real waiting", async () => {
    const time = new VirtualTime({ start: 0 });
    const order: string[] = [];
    time.setTimeout(() => order.push("b"), 200);
    time.setTimeout(() => order.push("a"), 100);
    const cancelled = time.setTimeout(() => order.push("x"), 150);
    time.clearTimeout(cancelled);
    const started = Date.now();
    const done = await time.runUntil(() => order.length === 2, 10_000);
    expect(done).toBe(true);
    expect(order).toEqual(["a", "b"]);
    expect(time.now()).toBe(200);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("times out runUntil at the deadline and aborts sleeps", async () => {
    const time = new VirtualTime({ start: 0 });
    expect(await time.runUntil(() => false, 5_000)).toBe(false);
    expect(time.now()).toBe(5_000);
    const controller = new AbortController();
    const slept = time.sleep(1_000, controller.signal);
    controller.abort();
    expect(await slept).toBe(false);
  });

  it("produces deterministic random sequences", () => {
    const a = new Rng("seed");
    const b = new Rng("seed");
    const xs = [a.next(), a.next(), a.between(10, 20)];
    expect([b.next(), b.next(), b.between(10, 20)]).toEqual(xs);
    expect(xs[2]).toBeGreaterThanOrEqual(10);
    expect(xs[2]).toBeLessThanOrEqual(20);
  });
});
