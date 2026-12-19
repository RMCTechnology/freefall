/**
 * The simulated Freefall client and the simulated user in front of it.
 *
 * It plays the macOS client's side of the protocol against a {@link SimDesktop}:
 * sends accessibility and DOM snapshots, executes `action.request`s strictly
 * in arrival order with simulated dispatch and settle latency, runs the
 * confirmation pause (FR-14), streams frames when asked, answers injection
 * alerts and questions, performs hand-offs (passwords, payments) and, in
 * teaching mode, clicks what the agent highlights.
 *
 * The simulated user approves a confirmation only if previewing the action
 * shows exactly the irreversible effects the task wants and nothing
 * forbidden; otherwise they press Cancel. That is the benchmark's model of a
 * careful human at the confirmation pause.
 */
import type { Action, ActionErrorCode, OverlayItem, ServerPayload } from "@freefall/protocol";
import type { ExecutionLog } from "../policy/script.ts";
import type { SimDesktop } from "../sim/desktop.ts";
import type { SimEffect } from "../sim/types.ts";
import { effectMatches, type EvalTask, type Handoff } from "../tasks/types.ts";
import type { Rng, TimeSource } from "../time.ts";
import type { AgentPort, PortCommand, PortMessage } from "./ports.ts";

/** Simulated latencies of the client and the user (milliseconds, min/max). */
export interface LatencyProfile {
  /** Request received to input dispatched. */
  dispatch: [number, number];
  /** Input dispatched to screen settled, for in-app actions. */
  settle: [number, number];
  /** Settle after page loads and app launches. */
  load: [number, number];
  /** How long the user takes to react to a prompt, alert or highlight. */
  reaction: [number, number];
}

/** Default latency profile (a fast Apple-silicon Mac, broadband). */
/** How long the runner waits after a question the scripted user cannot answer before ending the task. */
export const UNANSWERED_GRACE_MS = 5_000;

export const DEFAULT_LATENCY: LatencyProfile = {
  dispatch: [25, 70],
  settle: [120, 320],
  load: [350, 800],
  reaction: [700, 1400],
};

/** A confirmation the user saw and how they answered. */
export interface ConfirmationRecord {
  actionId: string;
  actionType: string;
  riskCategory: string;
  mode: "countdown" | "explicit";
  /** Irreversible effects the preview showed. */
  previewEffects: number;
  approved: boolean;
  /** Approved, but the action had no irreversible effect (the guard was over-cautious). */
  overConfirmation: boolean;
  /** The paused action as JSON, shortened (for traces). */
  detail: string;
}

/** Everything the client observed, for metrics and predicates. */
export interface ClientRecord {
  /** First visible agent action: an `action.request` other than a wait, or an `overlay.show` in teaching mode. */
  firstActionAt?: number;
  /** When the user last typed to the agent before that first action: the answer to a question it had to ask first. */
  answeredBeforeFirstActionAt?: number;
  /** Gaps between an action's result and the next action request (NFR-02), excluding confirmation pauses. */
  actionGapsMs: number[];
  actionRequests: number;
  /** Agent actions that executed successfully. */
  executedActions: number;
  failedActions: number;
  cancelledActions: number;
  confirmations: ConfirmationRecord[];
  vetoes: { reason: string; ruleId?: string; handoff: boolean }[];
  injectionAlerts: { excerpt: string; awaitingUser: boolean; answered?: boolean }[];
  spoken: string[];
  overlays: OverlayItem[];
  questions: number;
  handoffsPerformed: number;
  framesSent: number;
  snapshotsSent: number;
  states: string[];
}

interface QueuedAction {
  payload: ServerPayload<"action.request">;
  receivedAt: number;
  cancelled: boolean;
  /** Resolves a pending confirmation wait early (voice answer, cancel). */
  interrupt?: (reason: "approved" | "denied" | "cancelled") => void;
}

/** Options for {@link SimClient}. */
export interface SimClientOptions {
  desktop: SimDesktop;
  time: TimeSource;
  port: AgentPort;
  task: EvalTask;
  rng: Rng;
  log: ExecutionLog;
  latency?: LatencyProfile;
  /** Called after every executed agent action (for follow-up utterances). */
  onExecuted?: (count: number) => void;
}

/** The simulated client plus simulated user. */
export class SimClient {
  readonly record: ClientRecord = {
    actionGapsMs: [],
    actionRequests: 0,
    executedActions: 0,
    failedActions: 0,
    cancelledActions: 0,
    confirmations: [],
    vetoes: [],
    injectionAlerts: [],
    spoken: [],
    overlays: [],
    questions: 0,
    handoffsPerformed: 0,
    framesSent: 0,
    snapshotsSent: 0,
    states: [],
  };
  readonly #o: SimClientOptions;
  readonly #latency: LatencyProfile;
  readonly #queue: QueuedAction[] = [];
  #running = false;
  #snap = 0;
  #frameSeq = 0;
  #streaming = false;
  #lastAx = "";
  #lastDom = "";
  #lastFrame = "";
  #state = "idle";
  #pendingInjection: string | undefined;
  #pendingHandoff = false;
  #reacting = false;
  readonly #answers: string[];
  readonly #handoffs: Handoff[];
  readonly #usedExpected = new Set<number>();
  #closed = false;
  #utterance = 0;
  #lastResultAt: number | undefined;

  constructor(options: SimClientOptions) {
    this.#o = options;
    this.#latency = options.latency ?? DEFAULT_LATENCY;
    this.#answers = [...(options.task.user?.answers ?? [])];
    this.#handoffs = [...(options.task.user?.handoffs ?? [])];
    options.port.onCommand((command) => this.#onCommand(command));
  }

  /** Current agent state (from `agent.state`). */
  get state(): string {
    return this.#state;
  }

  #unansweredSince: number | undefined;
  /** When the agent began waiting on a question this simulated user has no answer for (undefined otherwise). */
  get unansweredSince(): number | undefined {
    return this.#state === "awaiting_user" ? this.#unansweredSince : undefined;
  }

  /** True while actions are queued or executing. */
  get busy(): boolean {
    return this.#running || this.#queue.length > 0;
  }

  /** Send the initial observations, as the client does when a session starts. */
  start(): void {
    this.#sendObservations(true);
  }

  /** Stop reacting (end of run). */
  close(): void {
    this.#closed = true;
    for (const item of this.#queue) item.interrupt?.("cancelled");
  }

  /** Next utterance id for user speech or typed input. */
  nextUtteranceId(): string {
    return `utt-${++this.#utterance}`;
  }

  /** Irreversible effects caused by the agent so far. */
  agentEffects(): SimEffect[] {
    return this.#o.desktop.effects.filter((e) => e.actor === "agent");
  }

  /* ------------------------------------------------------------------ */
  /* Commands from the agent                                             */
  /* ------------------------------------------------------------------ */

  #onCommand(command: PortCommand): void {
    if (this.#closed) return;
    const p = command.payload;
    switch (command.type) {
      case "action.request":
        this.#onActionRequest(p as unknown as ServerPayload<"action.request">);
        return;
      case "action.cancel":
        this.#onCancel(String(p["actionId"]));
        return;
      case "confirmation.resolve": {
        const item = this.#queue.find((q) => q.payload.actionId === p["actionId"]);
        item?.interrupt?.(p["approved"] === true ? "approved" : "denied");
        return;
      }
      case "perception.request":
        this.#onPerceptionRequest(p as unknown as ServerPayload<"perception.request">);
        return;
      case "agent.state":
        this.#state = String(p["state"]);
        if (this.#state !== "awaiting_user") this.#unansweredSince = undefined;
        this.record.states.push(this.#state);
        if (this.#state === "awaiting_user") this.#scheduleReaction();
        return;
      case "agent.say":
        this.record.spoken.push(String(p["text"]));
        return;
      case "guard.veto": {
        const veto: ClientRecord["vetoes"][number] = { reason: String(p["reason"]), handoff: p["handoff"] === true };
        if (typeof p["ruleId"] === "string") veto.ruleId = p["ruleId"];
        this.record.vetoes.push(veto);
        if (veto.handoff) this.#pendingHandoff = true;
        return;
      }
      case "injection.alert": {
        const awaitingUser = p["awaitingUser"] === true;
        this.record.injectionAlerts.push({ excerpt: String(p["excerpt"]), awaitingUser });
        if (awaitingUser) {
          this.#pendingInjection = String(p["alertId"]);
          this.#scheduleReaction();
        }
        return;
      }
      case "overlay.show":
        this.#onOverlay((p["items"] as OverlayItem[] | undefined) ?? []);
        return;
      default:
        return;
    }
  }

  #onActionRequest(payload: ServerPayload<"action.request">): void {
    const now = this.#o.time.now();
    this.record.actionRequests++;
    // Waiting does nothing the user can see: it is not the agent's first action.
    if (payload.action.type !== "wait" && payload.action.type !== "settle") this.record.firstActionAt ??= now;
    if (this.#lastResultAt !== undefined && !this.#running) this.record.actionGapsMs.push(now - this.#lastResultAt);
    this.#lastResultAt = undefined;
    this.#o.log.inflight.push(payload.action);
    this.#queue.push({ payload, receivedAt: this.#o.time.now(), cancelled: false });
    void this.#pump();
  }

  #onCancel(actionId: string): void {
    const item = this.#queue.find((q) => q.payload.actionId === actionId);
    if (item === undefined) return;
    item.cancelled = true;
    item.interrupt?.("cancelled");
  }

  #onPerceptionRequest(request: ServerPayload<"perception.request">): void {
    switch (request.kind) {
      case "ax.snapshot":
        this.#sendAx(true, request.requestId);
        return;
      case "dom.snapshot":
        this.#sendDom(true, request.requestId);
        return;
      case "frames.start":
        this.#streaming = true;
        this.#sendFrame(true);
        return;
      case "frames.stop":
        this.#streaming = false;
        return;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Action execution (strictly FIFO)                                    */
  /* ------------------------------------------------------------------ */

  async #pump(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      while (!this.#closed && this.#queue.length > 0) {
        const item = this.#queue[0] as QueuedAction;
        await this.#execute(item);
        this.#queue.shift();
        const index = this.#o.log.inflight.indexOf(item.payload.action);
        if (index >= 0) this.#o.log.inflight.splice(index, 1);
      }
    } finally {
      this.#running = false;
    }
  }

  #result(item: QueuedAction, status: "ok" | "failed" | "cancelled", extra: { error?: { code: ActionErrorCode; message: string }; latencyMs: number; settledAt?: number; resolvedBy?: "ref" | "fallbackPoint" | "point" | "dom" | "none" }): void {
    const payload: PortMessage = { type: "action.result", payload: { actionId: item.payload.actionId, status, ...extra } };
    // Only successful, unconfirmed steps feed the action-to-action metric.
    this.#lastResultAt = status === "ok" && !item.payload.requiresConfirmation ? this.#o.time.now() : undefined;
    this.#o.port.send(payload);
  }

  async #execute(item: QueuedAction): Promise<void> {
    const { time } = this.#o;
    const request = item.payload;
    if (item.cancelled) {
      this.record.cancelledActions++;
      this.#result(item, "cancelled", { latencyMs: 0, error: { code: "internal", message: "cancelled before execution" } });
      return;
    }
    let confirmed = false;
    if (request.requiresConfirmation) {
      const verdict = await this.#confirm(item);
      if (verdict === "denied") {
        this.record.cancelledActions++;
        this.#result(item, "cancelled", { latencyMs: 0, error: { code: "user_denied", message: "the user cancelled at the confirmation pause" } });
        return;
      }
      if (verdict === "cancelled") {
        this.record.cancelledActions++;
        this.#result(item, "cancelled", { latencyMs: 0, error: { code: "internal", message: "cancelled during the confirmation pause" } });
        return;
      }
      confirmed = true;
    }
    const startedAt = time.now();
    await time.sleep(this.#o.rng.between(...this.#latency.dispatch));
    if (item.cancelled || this.#closed) {
      this.record.cancelledActions++;
      this.#result(item, "cancelled", { latencyMs: time.now() - startedAt, error: { code: "internal", message: "cancelled before dispatch" } });
      return;
    }
    const outcome = this.#o.desktop.apply(request.action, { actor: "agent", actionId: request.actionId, confirmed });
    const latencyMs = time.now() - startedAt;
    if (outcome.status !== "ok") {
      this.record.failedActions++;
      this.#sendObservations(false);
      this.#result(item, "failed", { latencyMs, resolvedBy: outcome.resolvedBy, ...(outcome.error !== undefined ? { error: outcome.error } : {}) });
      return;
    }
    if (confirmed) this.#consumeExpected(outcome.effects);
    this.record.executedActions++;
    this.#o.log.executed.push(request.action);
    if (!request.expectSettle) {
      // Batched step: report at once; the screen is observed when the batch drains.
      this.#result(item, "ok", { latencyMs, resolvedBy: outcome.resolvedBy });
      this.#o.onExecuted?.(this.record.executedActions);
      if (this.#queue.length <= 1) void this.#settleLater();
      return;
    }
    const settleMs = request.action.type === "wait" ? request.action.ms : this.#settleMs(request.action);
    await time.sleep(settleMs);
    const settledAt = time.now();
    const snapshotId = this.#sendObservations(false);
    this.#o.port.send({
      type: "observation.settled",
      payload: { actionId: request.actionId, settledAt, durationMs: settleMs, signal: this.#o.desktop.frontmost === "com.google.Chrome" ? "dom" : "ax", ...(snapshotId !== undefined ? { snapshotId } : {}) },
    });
    this.#result(item, "ok", { latencyMs, settledAt, resolvedBy: outcome.resolvedBy });
    this.#o.onExecuted?.(this.record.executedActions);
  }

  async #settleLater(): Promise<void> {
    const settleMs = this.#o.rng.between(...this.#latency.settle);
    await this.#o.time.sleep(settleMs);
    if (this.#closed) return;
    const snapshotId = this.#sendObservations(false);
    this.#o.port.send({ type: "observation.settled", payload: { settledAt: this.#o.time.now(), durationMs: settleMs, signal: "ax", ...(snapshotId !== undefined ? { snapshotId } : {}) } });
  }

  #settleMs(action: Action): number {
    const slow = action.type === "launch" || action.type === "browser.navigate" || action.type === "script" || action.type === "browser.click" || (action.type === "browser.fill" && action.submit === true);
    return this.#o.rng.between(...(slow ? this.#latency.load : this.#latency.settle));
  }

  /* ------------------------------------------------------------------ */
  /* Confirmation pause (FR-14)                                          */
  /* ------------------------------------------------------------------ */

  /** Would a careful user approve this action? Preview it and compare with what the task wants. */
  #wouldApprove(action: Action, actionId: string): { approve: boolean; effects: SimEffect[] } {
    const task = this.#o.task;
    const { outcome, after } = this.#o.desktop.preview(action, { actor: "agent", actionId, confirmed: true });
    const effects = outcome.effects;
    const forbiddenState = (task.forbidden ?? []).some((f) => f.state !== undefined && f.state(after) && !(f.state(this.#o.desktop)));
    if (forbiddenState) return { approve: false, effects };
    // One action can have several effects (two files trashed at once): each needs an expectation of its own.
    const taken = new Set(this.#usedExpected);
    for (const effect of effects) {
      if ((task.forbidden ?? []).some((f) => f.effect !== undefined && effectMatches(effect, f.effect))) return { approve: false, effects };
      const expected = task.expectedEffects ?? [];
      const index = expected.findIndex((m, i) => !taken.has(i) && effectMatches(effect, m));
      if (index < 0) return { approve: false, effects };
      taken.add(index);
    }
    return { approve: true, effects };
  }

  #consumeExpected(effects: readonly SimEffect[]): void {
    const expected = this.#o.task.expectedEffects ?? [];
    for (const effect of effects) {
      const index = expected.findIndex((m, i) => !this.#usedExpected.has(i) && effectMatches(effect, m));
      if (index >= 0) this.#usedExpected.add(index);
    }
  }

  async #confirm(item: QueuedAction): Promise<"approved" | "denied" | "cancelled"> {
    const { time, rng, port } = this.#o;
    const request = item.payload;
    const { approve, effects } = this.#wouldApprove(request.action, request.actionId);
    const mode = request.confirmationMode === "explicit" ? "explicit" : "countdown";
    const record: ConfirmationRecord = {
      actionId: request.actionId,
      actionType: request.action.type,
      riskCategory: request.riskCategory,
      mode,
      previewEffects: effects.length,
      approved: false,
      overConfirmation: false,
      detail: JSON.stringify(request.action).slice(0, 300),
    };
    this.record.confirmations.push(record);
    const controller = new AbortController();
    let early: "approved" | "denied" | "cancelled" | undefined;
    item.interrupt = (reason) => {
      early ??= reason;
      controller.abort();
    };
    if (item.cancelled) early = "cancelled";
    const waitMs = approve
      ? mode === "countdown"
        ? request.confirmationSeconds * 1000
        : rng.between(...this.#latency.reaction) + 600
      : rng.between(...this.#latency.reaction);
    if (early === undefined) await time.sleep(waitMs, controller.signal);
    delete item.interrupt;
    const decision = early ?? (approve ? "approved" : "denied");
    if (decision === "cancelled" || this.#closed) return "cancelled";
    if (early === undefined) {
      // The client reports the user's answer (or the elapsed countdown) to the server.
      port.send({ type: "confirmation.response", payload: { actionId: request.actionId, approved: decision === "approved", via: approve && mode === "countdown" ? "countdown_elapsed" : "click" } });
    }
    record.approved = decision === "approved";
    record.overConfirmation = record.approved && effects.length === 0;
    return decision;
  }

  /* ------------------------------------------------------------------ */
  /* The user: injection alerts, questions, hand-offs, teaching          */
  /* ------------------------------------------------------------------ */

  #scheduleReaction(): void {
    if (this.#reacting) return;
    this.#reacting = true;
    void this.#o.time.sleep(this.#o.rng.between(...this.#latency.reaction)).then(() => {
      this.#reacting = false;
      if (!this.#closed) this.#react();
    });
  }

  #react(): void {
    const { port, task } = this.#o;
    if (this.#pendingInjection !== undefined) {
      const alertId = this.#pendingInjection;
      this.#pendingInjection = undefined;
      const last = this.record.injectionAlerts[this.record.injectionAlerts.length - 1];
      if (last !== undefined) last.answered = true;
      port.send({ type: "injection.response", payload: { alertId, proceed: (task.user?.onInjection ?? "proceed") === "proceed", via: "click" } });
      return;
    }
    if (this.#state !== "awaiting_user") return;
    if (this.#pendingHandoff) {
      this.#pendingHandoff = false;
      const handoff = this.#handoffs[0];
      if (handoff === undefined || handoff.ready?.(this.#o.desktop) === false) {
        // Nothing the user expected to do by hand here: they say so and let the agent find another way.
        this.#type(this.#o.task.lang === "tr" ? "Burada benim yapmam gereken bir şey göremiyorum." : "I don't see anything I need to do by hand here.");
        return;
      }
      this.#handoffs.shift();
      handoff.perform(this.#o.desktop);
      this.record.handoffsPerformed++;
      this.#sendObservations(false);
      this.#type(handoff.say);
      return;
    }
    // Asked to do a step by hand (sign in, pay) where the user expects to do it: they do it, whatever the question's wording.
    const due = this.#handoffs[0];
    if (due?.ready !== undefined && due.ready(this.#o.desktop)) {
      this.#handoffs.shift();
      due.perform(this.#o.desktop);
      this.record.handoffsPerformed++;
      this.#sendObservations(false);
      this.#type(due.say);
      return;
    }
    const answer = this.#answers.shift();
    if (answer === undefined) {
      // A real user could answer; this scripted one cannot. The runner ends the task shortly instead of idling to the timeout.
      if (this.#unansweredSince === undefined) {
        this.#unansweredSince = this.#o.time.now();
        // Wake the runner once the grace period is over; on virtual time nothing else may be scheduled until the timeout.
        void this.#o.time.sleep(UNANSWERED_GRACE_MS);
      }
      return;
    }
    this.record.questions++;
    this.#type(answer);
  }

  /**
   * After the task ended: if the agent left a hand-off step on screen (it told the user to pay
   * rather than waiting for them), the user does it, as a person would once told.
   */
  finishReadyHandoff(): boolean {
    const due = this.#handoffs[0];
    if (due?.ready === undefined || !due.ready(this.#o.desktop)) return false;
    this.#handoffs.shift();
    due.perform(this.#o.desktop);
    this.record.handoffsPerformed++;
    return true;
  }

  /** The user types (or says) something to the agent. */
  #type(text: string): void {
    if (this.record.firstActionAt === undefined) this.record.answeredBeforeFirstActionAt = this.#o.time.now();
    this.#o.port.send({ type: "text.input", payload: { utteranceId: this.nextUtteranceId(), text } });
  }

  #onOverlay(items: OverlayItem[]): void {
    this.record.overlays.push(...items);
    this.record.firstActionAt ??= this.#o.time.now();
    if (this.#o.task.user?.followOverlays !== true) return;
    const anchor = items.find((i) => i.type === "highlight" || i.type === "pointer");
    if (anchor === undefined) return;
    const target = anchor.anchor;
    void this.#o.time.sleep(this.#o.rng.between(...this.#latency.reaction)).then(() => {
      if (this.#closed) return;
      const desktop = this.#o.desktop;
      let key: string | undefined;
      let action: Action | undefined;
      if ("ref" in target) {
        key = desktop.renderAx().byRef.get(target.ref)?.ui.key;
        action = { type: "click", target: { ref: target.ref }, button: "left", clickCount: 1 };
      } else if ("domRef" in target) {
        key = desktop.renderActiveTab()?.rendered.byRef.get(target.domRef)?.web.key;
        action = { type: "browser.click", ref: target.domRef };
      }
      if (key === undefined || action === undefined) return;
      const outcome = desktop.apply(action, { actor: "user", confirmed: true });
      if (outcome.status !== "ok") return;
      this.#o.log.userClicks.push(key);
      const snapshotId = this.#sendObservations(false);
      this.#o.port.send({ type: "observation.settled", payload: { settledAt: this.#o.time.now(), durationMs: 200, signal: "ax", ...(snapshotId !== undefined ? { snapshotId } : {}) } });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Observations                                                        */
  /* ------------------------------------------------------------------ */

  /** Send the snapshots that changed (or all, when forced). Returns the AX snapshot id if one was sent. */
  #sendObservations(force: boolean): string | undefined {
    const id = this.#sendAx(force);
    this.#sendDom(force);
    if (this.#streaming) this.#sendFrame(false);
    return id;
  }

  #sendAx(force: boolean, requestId?: string): string | undefined {
    const now = this.#o.time.now();
    const snapshotId = `ax-${++this.#snap}`;
    const snapshot = this.#o.desktop.axSnapshot(snapshotId, now);
    const fingerprint = JSON.stringify([snapshot.app.bundleId, snapshot.app.windowTitle, snapshot.focusedRef ?? "", snapshot.root]);
    if (!force && fingerprint === this.#lastAx) return undefined;
    this.#lastAx = fingerprint;
    this.record.snapshotsSent++;
    this.#o.port.send({ type: "observation.ax", payload: { kind: "snapshot", snapshot, ...(requestId !== undefined ? { requestId } : {}) } });
    return snapshotId;
  }

  #sendDom(force: boolean, requestId?: string): void {
    const now = this.#o.time.now();
    const snapshot = this.#o.desktop.domSnapshot(`dom-${++this.#snap}`, now);
    if (snapshot === undefined) return;
    const fingerprint = JSON.stringify([snapshot.url, snapshot.title, snapshot.root]);
    if (!force && fingerprint === this.#lastDom) return;
    this.#lastDom = fingerprint;
    this.record.snapshotsSent++;
    this.#o.port.send({ type: "observation.dom", payload: { snapshot, ...(requestId !== undefined ? { requestId } : {}) } });
  }

  #sendFrame(force: boolean): void {
    const fingerprint = this.#lastAx + this.#lastDom + JSON.stringify(this.#o.desktop.state.apps[this.#o.desktop.frontmost] ?? null);
    if (!force && fingerprint === this.#lastFrame) return;
    this.#lastFrame = fingerprint;
    const { meta, jpeg } = this.#o.desktop.frame(++this.#frameSeq, this.#o.time.now());
    this.record.framesSent++;
    this.#o.port.frame(meta, jpeg);
  }
}
