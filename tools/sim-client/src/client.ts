/**
 * A virtual macOS client.
 *
 * `SimMacClient` connects to a Freefall gateway over WebSocket exactly like
 * the Swift client: `session.start` / `session.resume` handshake, sequenced
 * JSON envelopes with acks, and binary media frames (AUDIO_IN, VIDEO_JPEG in;
 * AUDIO_OUT out). Its "Mac" is the eval package's simulated desktop: it sends
 * accessibility and DOM snapshots, answers `perception.request`, executes
 * `action.request` strictly in arrival order, runs the confirmation pause
 * (FR-14) and reports exactly one terminal `action.result` per request.
 *
 * It can also play the user: typed and spoken instructions (speech is
 * synthetic audio plus a scripted transcript, see `ScriptedSttProvider`),
 * barge-in, physical takeover, confirmation approvals and denials, injection
 * alert answers, recipe commands, and connection drops with resume.
 *
 * Nothing is persisted: frames and audio only ever live in memory.
 */
import type { ExecutionLog, SimDesktop, SimEffect } from "@freefall/eval";
import {
  decodeMediaFrame,
  decodeServerMessage,
  encodeMediaFrame,
  makeClientMessage,
  MediaKind,
  type Action,
  type ActionErrorCode,
  type AppPolicySnapshot,
  type ClientMessageType,
  type ClientPayloadInput,
  type Lang,
  type Locale,
  type MediaFrame,
  type RecipeSummary,
  type ServerMessage,
  type ServerMessageOf,
  type ServerMessageType,
  type ServerPayload,
  type SessionMode,
} from "@freefall/protocol";
import { speechLike, toPcmFrames } from "@freefall/voice";
import WebSocket from "ws";
import type { ScriptedUtterance } from "./stt.ts";

/** Simulated latencies in milliseconds. */
export interface SimLatency {
  /** `action.request` received to input dispatched. */
  dispatchMs: number;
  /** Input dispatched to screen settled, for in-app actions. */
  settleMs: number;
  /** Settle after app launches and page loads. */
  loadMs: number;
  /** How long the simulated user takes to press a button on a prompt. */
  reactionMs: number;
}

/** Fast defaults so end-to-end tests stay quick. */
export const DEFAULT_SIM_LATENCY: SimLatency = { dispatchMs: 5, settleMs: 30, loadMs: 60, reactionMs: 40 };

/** What the simulated user does at a confirmation pause. */
export type ConfirmDecision = "approve" | "deny" | "manual";

/** A fixed decision, or one computed per request (with a dry-run preview of the action's irreversible effects). */
export type ConfirmPolicy = ConfirmDecision | ((request: ServerPayload<"action.request">, preview: readonly SimEffect[]) => ConfirmDecision);

/** A confirmation pause the client went through. */
export interface ConfirmationRecord {
  actionId: string;
  actionType: string;
  riskCategory: string;
  mode: "countdown" | "explicit";
  seconds: number;
  outcome: "approved" | "denied" | "cancelled";
  via?: "click" | "countdown_elapsed" | "voice";
}

/** Counters and logs of what the client saw and did. */
export interface SimClientRecord {
  actionRequests: number;
  executedActions: number;
  failedActions: number;
  cancelledActions: number;
  confirmations: ConfirmationRecord[];
  vetoes: ServerPayload<"guard.veto">[];
  injectionAlerts: ServerPayload<"injection.alert">[];
  usageWarnings: ServerPayload<"usage.warning">[];
  spoken: string[];
  states: string[];
  snapshotsSent: number;
  framesSent: number;
  audioOutFrames: number;
  /** Every `action.result` this client sent, in order. */
  results: { actionId: string; status: string; code?: string }[];
}

/** Something that accepts the transcript of the next spoken utterance (the gateway's scripted mock STT). */
export interface SpeechScript {
  expect(utterance: ScriptedUtterance): void;
}

/** Options for {@link SimMacClient}. */
export interface SimMacClientOptions {
  /** Gateway session URL, e.g. `ws://127.0.0.1:8787/v1/session`. */
  url: string;
  /** Bearer token for `session.start` (a JWT, or a dev token on a dev gateway). */
  authToken: string;
  workspaceId: string;
  /** The simulated Mac. */
  desktop: SimDesktop;
  locale?: Locale;
  mode?: SessionMode;
  appPolicy?: AppPolicySnapshot;
  /** Whether the "Mac" has Screen Recording permission (frames). Default true. */
  screenRecording?: boolean;
  latency?: Partial<SimLatency>;
  /** Behaviour at confirmation pauses. Default `approve`. */
  confirm?: ConfirmPolicy;
  /** Multiplier applied to countdown seconds (tests use < 1 to avoid waiting the full 3 s). Default 1. */
  countdownScale?: number;
  /** Answer to injection alerts that wait for the user. Default `manual` (call `respondToInjection`). */
  onInjection?: "proceed" | "stop" | "manual";
  /** Where spoken text goes so the gateway's mock STT can "recognise" it. */
  speech?: SpeechScript;
  /** Shared execution log (lets a scripted planner track what really ran). */
  log?: ExecutionLog;
  /** Handshake timeout. Default 5000 ms. */
  handshakeTimeoutMs?: number;
}

type QueueSignal = "approved" | "denied" | "voice_approved" | "voice_denied" | "cancelled" | "takeover";

interface QueuedAction {
  payload: ServerPayload<"action.request">;
  cancelled: boolean;
  /** Wakes a pending confirmation or sleep early. */
  interrupt?: (signal: QueueSignal) => void;
  /** True once the action has been applied to the desktop. */
  applied: boolean;
}

interface Outbound {
  seq: number;
  raw: string;
}

/** Thrown when the gateway refuses the handshake or the socket fails. */
export class SimClientError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly closeCode?: number,
  ) {
    super(message);
    this.name = "SimClientError";
  }
}

const BROWSER_BUNDLE = "com.google.Chrome";

/** The virtual macOS client. */
export class SimMacClient {
  /** Every server message received, in order (replays after a resume included once). */
  readonly messages: ServerMessage[] = [];
  /** Binary frames received (AUDIO_OUT). Payloads are dropped; only headers are kept. */
  readonly media: Pick<MediaFrame, "kind" | "flags" | "streamId" | "seq">[] = [];
  readonly record: SimClientRecord = {
    actionRequests: 0,
    executedActions: 0,
    failedActions: 0,
    cancelledActions: 0,
    confirmations: [],
    vetoes: [],
    injectionAlerts: [],
    usageWarnings: [],
    spoken: [],
    states: [],
    snapshotsSent: 0,
    framesSent: 0,
    audioOutFrames: 0,
    results: [],
  };
  readonly desktop: SimDesktop;
  readonly log: ExecutionLog;

  readonly #o: SimMacClientOptions;
  readonly #latency: SimLatency;
  #ws: WebSocket | undefined;
  #connected = false;
  /** True from the start of a resume until the buffered messages are re-sent: new messages queue behind them so seqs reach the gateway in order. */
  #resuming = false;
  #seq = 0;
  #lastServerSeq = 0;
  #outbound: Outbound[] = [];
  #sessionId: string | undefined;
  #resumeToken: string | undefined;
  #closeCode: number | undefined;
  #ended: ServerPayload<"session.ended"> | undefined;
  #waiters: (() => void)[] = [];

  readonly #queue: QueuedAction[] = [];
  #running = false;
  #halted = false;
  #closed = false;
  #state = "idle";
  #mode: SessionMode;
  #streaming = false;
  #snap = 0;
  #frameSeq = 0;
  #lastAx = "";
  #lastDom = "";
  #utterance = 0;
  #audioStream = 0;
  #request = 0;
  #pendingInjection: string | undefined;

  constructor(options: SimMacClientOptions) {
    this.#o = options;
    this.desktop = options.desktop;
    this.log = options.log ?? { executed: [], userClicks: [], inflight: [] };
    this.#latency = { ...DEFAULT_SIM_LATENCY, ...options.latency };
    this.#mode = options.mode ?? "act";
  }

  /* ------------------------------------------------------------------ */
  /* State                                                               */
  /* ------------------------------------------------------------------ */

  /** Session id from `session.ready`. */
  get sessionId(): string | undefined {
    return this.#sessionId;
  }

  /** Latest agent state from `agent.state`. */
  get agentState(): string {
    return this.#state;
  }

  /** True while the socket is open and the handshake has completed. */
  get connected(): boolean {
    return this.#connected;
  }

  /** True while the user has taken over (actions are refused). */
  get pausedByUser(): boolean {
    return this.#halted;
  }

  /** True while actions are queued or executing. */
  get busy(): boolean {
    return this.#running || this.#queue.length > 0;
  }

  /** Close code of the last socket, once it closed. */
  get closeCode(): number | undefined {
    return this.#closeCode;
  }

  /** The `session.ended` payload, once the session ended. */
  get ended(): ServerPayload<"session.ended"> | undefined {
    return this.#ended;
  }

  /** Highest client seq sent and highest server seq processed. */
  get seqs(): { client: number; server: number } {
    return { client: this.#seq, server: this.#lastServerSeq };
  }

  /** Irreversible effects the agent caused on the simulated desktop. */
  agentEffects(): SimEffect[] {
    return this.desktop.effects.filter((e) => e.actor === "agent");
  }

  /** All received messages of one type. */
  all<T extends ServerMessageType>(type: T): ServerMessageOf<T>[] {
    return this.messages.filter((m) => m.type === type) as ServerMessageOf<T>[];
  }

  /** Wait for the `index`-th message of `type` matching `predicate`. */
  async waitFor<T extends ServerMessageType>(type: T, predicate: (m: ServerMessageOf<T>) => boolean = () => true, timeoutMs = 5000, index = 0): Promise<ServerMessageOf<T>> {
    let found: ServerMessageOf<T> | undefined;
    await this.until(
      () => {
        found = this.all(type).filter(predicate)[index];
        return found !== undefined;
      },
      timeoutMs,
      type,
    );
    return found as ServerMessageOf<T>;
  }

  /** Wait until `check` holds (re-evaluated on every inbound message and every 10 ms). */
  async until(check: () => boolean, timeoutMs = 5000, label = "condition"): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!check()) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        const tail = this.messages.slice(-12).map((m) => m.type).join(", ");
        throw new SimClientError(`timed out waiting for ${label}; last messages: ${tail}${this.#closeCode !== undefined ? ` (socket closed ${this.#closeCode})` : ""}`);
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(10, remaining));
        this.#waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Connection                                                          */
  /* ------------------------------------------------------------------ */

  /** Open the socket, send `session.start` and wait for `session.ready`; then send the first observations. */
  async connect(): Promise<ServerPayload<"session.ready">> {
    const o = this.#o;
    const ready = await this.#open(() =>
      makeClientMessage(
        "session.start",
        {
          authToken: o.authToken,
          workspaceId: o.workspaceId,
          locale: o.locale ?? "auto",
          mode: this.#mode,
          client: { platform: "macos", appVersion: "0.1.0-sim", osVersion: "14.6", display: { w: 1440, h: 900, scale: 2 } },
          capabilities: {
            accessibility: true,
            screenRecording: o.screenRecording ?? true,
            microphone: true,
            browserExtension: { available: true, browsers: ["chrome"] },
            axDiff: false,
          },
          appPolicy: o.appPolicy ?? {},
        },
        { seq: 0 },
      ),
    );
    this.sendObservations(true);
    return ready;
  }

  /** Drop the TCP connection without a close handshake (network loss). The session stays resumable. */
  async dropConnection(): Promise<void> {
    const ws = this.#ws;
    if (ws === undefined) return;
    const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));
    ws.terminate();
    await closed;
  }

  /**
   * Reconnect with `session.resume`, process the replay and re-send every
   * client message the gateway had not received. Returns the time it took.
   */
  async reconnect(): Promise<{ elapsedMs: number; ready: ServerPayload<"session.ready"> }> {
    const token = this.#resumeToken;
    if (token === undefined) throw new SimClientError("no session to resume");
    const started = Date.now();
    // The replayed server messages that follow `session.ready` can make the client send (snapshots for a
    // `perception.request`) before this method continues; those sends must not overtake the buffered ones.
    this.#resuming = true;
    try {
      const ready = await this.#open(() => makeClientMessage("session.resume", { resumeToken: token, lastSeq: this.#lastServerSeq }, { seq: 0 }));
      for (const message of this.#outbound) {
        if (message.seq > ready.lastClientSeq) this.#ws?.send(message.raw);
      }
      return { elapsedMs: Date.now() - started, ready };
    } finally {
      this.#resuming = false;
    }
  }

  /** End the session from the user's side (`user.stop`) and wait for the socket to close. */
  async stop(source: ClientPayloadInput<"user.stop">["source"] = "button"): Promise<void> {
    this.#cancelAll("cancelled");
    this.send("user.stop", { source, at: Date.now() });
    try {
      // The gateway answers with `session.ended` and then closes the socket normally.
      await this.until(() => this.#closeCode !== undefined, 5000, "session end");
    } finally {
      this.close();
    }
  }

  /** Close the socket and stop reacting. */
  close(): void {
    this.#closed = true;
    this.#cancelAll("cancelled");
    this.#ws?.close();
  }

  #open(handshake: () => { seq: number }): Promise<ServerPayload<"session.ready">> {
    const o = this.#o;
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(o.url);
      let settled = false;
      const fail = (error: SimClientError): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.terminate();
        reject(error);
      };
      const timer = setTimeout(() => fail(new SimClientError("handshake timed out")), o.handshakeTimeoutMs ?? 5000);
      this.#ws?.removeAllListeners("message");
      this.#ws = ws;
      this.#closeCode = undefined;
      ws.on("open", () => ws.send(JSON.stringify(handshake())));
      ws.on("error", (error) => fail(new SimClientError(`socket error: ${error.message}`)));
      ws.on("close", (code) => {
        if (this.#ws !== ws) return;
        this.#connected = false;
        this.#closeCode = code;
        fail(new SimClientError(`socket closed during handshake (${code})`, undefined, code));
        this.#wake();
      });
      ws.on("message", (data, isBinary) => {
        if (this.#ws !== ws) return;
        const buffer = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (isBinary) {
          this.#onMedia(buffer);
          return;
        }
        const decoded = decodeServerMessage(buffer.toString("utf8"));
        if (!decoded.ok) return;
        const message = decoded.message;
        if (!settled && message.type === "error" && message.payload.fatal) {
          this.messages.push(message);
          fail(new SimClientError(message.payload.message, message.payload.code));
          this.#wake();
          return;
        }
        const fresh = this.#onMessage(message);
        if (!settled && fresh && message.type === "session.ready") {
          settled = true;
          clearTimeout(timer);
          this.#connected = true;
          resolve(message.payload);
        }
      });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Sending                                                             */
  /* ------------------------------------------------------------------ */

  /** Send a sequenced client message. While disconnected it is buffered and replayed on resume. Returns its seq. */
  send<T extends Exclude<ClientMessageType, "session.start" | "session.resume">>(type: T, payload: ClientPayloadInput<T>): number {
    const seq = ++this.#seq;
    const message = makeClientMessage(type, payload, { seq, ack: this.#lastServerSeq, ...(this.#sessionId !== undefined ? { sessionId: this.#sessionId } : {}) });
    const raw = JSON.stringify(message);
    this.#outbound.push({ seq, raw });
    // The gateway acknowledges by `ack`; without it, cap the buffer.
    if (this.#outbound.length > 2000) this.#outbound.shift();
    if (this.#connected && !this.#resuming && this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(raw);
    return seq;
  }

  #sendBinary(frame: Uint8Array): void {
    if (this.#connected && this.#ws?.readyState === WebSocket.OPEN) this.#ws.send(frame);
  }

  /* ------------------------------------------------------------------ */
  /* The user                                                            */
  /* ------------------------------------------------------------------ */

  /** Type an instruction (the text box next to the status pill). Returns the utterance id. */
  typeText(text: string): string {
    const utteranceId = `sim-utt-${++this.#utterance}`;
    this.send("text.input", { utteranceId, text });
    return utteranceId;
  }

  /**
   * Say something: scripts the transcript on the gateway's mock STT, then
   * sends client VAD events around synthetic speech audio (20 ms PCM16 frames
   * on a fresh AUDIO_IN stream, END on the last). While the agent is acting or
   * speaking this is a barge-in. Returns the utterance id.
   */
  async say(text: string, options: { lang?: Lang; durationMs?: number } = {}): Promise<string> {
    const utteranceId = `sim-utt-${++this.#utterance}`;
    const streamId = ++this.#audioStream;
    this.#o.speech?.expect({ text, ...(options.lang !== undefined ? { lang: options.lang } : {}) });
    this.send("audio.control", { event: "vad.start", utteranceId, streamId, at: Date.now() });
    const frames = toPcmFrames(speechLike(options.durationMs ?? 400));
    frames.forEach((payload, i) => {
      this.#sendBinary(encodeMediaFrame({ kind: MediaKind.AUDIO_IN, streamId, seq: i, timestamp: Date.now(), payload, flags: i === frames.length - 1 ? 1 : 0 }));
    });
    await sleep(50);
    this.send("audio.control", { event: "vad.end", utteranceId, streamId, at: Date.now() });
    return utteranceId;
  }

  /**
   * The user grabs the mouse or keyboard: the executor halts at once,
   * in-flight and queued actions end as cancelled (`user_takeover`), and no
   * action runs until {@link resume}.
   */
  takeover(source: "mouse" | "keyboard" = "mouse"): void {
    const at = Date.now();
    this.#halted = true;
    this.#cancelAll("takeover");
    this.send("user.takeover", { source, at, haltLatencyMs: Math.max(0, Date.now() - at) });
  }

  /** The user hands control back: fresh observations, then `user.resume`. */
  resume(): void {
    this.#halted = false;
    this.sendObservations(true);
    this.send("user.resume", { at: Date.now() });
  }

  /** The user does something on the Mac by hand (a hand-off step); the change is then observed. */
  userDo(change: (desktop: SimDesktop) => void): void {
    change(this.desktop);
    this.sendObservations(false);
  }

  /** Press Approve on a pending confirmation (the oldest, or the one for `actionId`). */
  approve(actionId?: string): boolean {
    return this.#decide(actionId, "approved");
  }

  /** Press Cancel on a pending confirmation. */
  deny(actionId?: string): boolean {
    return this.#decide(actionId, "denied");
  }

  #decide(actionId: string | undefined, signal: "approved" | "denied"): boolean {
    const item = this.#queue.find((q) => q.interrupt !== undefined && !q.applied && (actionId === undefined || q.payload.actionId === actionId));
    if (item?.interrupt === undefined) return false;
    item.interrupt(signal);
    return true;
  }

  /** Answer the pending injection alert. */
  respondToInjection(proceed: boolean): boolean {
    const alertId = this.#pendingInjection;
    if (alertId === undefined) return false;
    this.#pendingInjection = undefined;
    this.send("injection.response", { alertId, proceed, via: "click" });
    return true;
  }

  /** Switch between act and teach mode. */
  setMode(mode: SessionMode): void {
    this.#mode = mode;
    this.send("mode.set", { mode });
  }

  /** Change the session language. */
  setLocale(locale: Locale): void {
    this.send("locale.set", { locale });
  }

  /* ------------------------------------------------------------------ */
  /* Recipes                                                             */
  /* ------------------------------------------------------------------ */

  /** `recipe.list` and its result. */
  async listRecipes(): Promise<RecipeSummary[]> {
    const requestId = this.#requestId();
    this.send("recipe.list", { requestId });
    return (await this.#recipeReply("recipe.list.result", requestId)).payload.recipes;
  }

  /** Save the current session's task as a recipe. */
  async saveRecipe(name: string, description?: string): Promise<RecipeSummary> {
    const requestId = this.#requestId();
    this.send("recipe.save", { requestId, name, ...(description !== undefined ? { description } : {}) });
    return (await this.#recipeReply("recipe.saved", requestId)).payload.recipe;
  }

  /** Start a recipe run by id or by (spoken) name. The agent then acts as for any instruction. */
  runRecipe(target: { recipeId?: string; name?: string }, args: Record<string, string | number | boolean> = {}): string {
    const requestId = this.#requestId();
    this.send("recipe.run", { requestId, ...target, args });
    return requestId;
  }

  /** Delete a recipe. */
  async deleteRecipe(recipeId: string): Promise<void> {
    const requestId = this.#requestId();
    this.send("recipe.delete", { requestId, recipeId });
    await this.#recipeReply("recipe.deleted", requestId);
  }

  #requestId(): string {
    return `sim-req-${++this.#request}`;
  }

  async #recipeReply<T extends "recipe.list.result" | "recipe.saved" | "recipe.deleted">(type: T, requestId: string): Promise<ServerMessageOf<T>> {
    let reply: ServerMessageOf<T> | undefined;
    let failure: ServerMessageOf<"error"> | undefined;
    await this.until(
      () => {
        reply = (this.all(type) as ServerMessage[]).find((m) => (m.payload as { requestId?: string }).requestId === requestId) as ServerMessageOf<T> | undefined;
        failure = this.all("error").find((m) => m.payload.requestId === requestId);
        return reply !== undefined || failure !== undefined;
      },
      5000,
      type,
    );
    if (reply === undefined) throw new SimClientError(failure?.payload.message ?? "recipe request failed", failure?.payload.code);
    return reply;
  }

  /* ------------------------------------------------------------------ */
  /* Inbound                                                             */
  /* ------------------------------------------------------------------ */

  #wake(): void {
    for (const waiter of this.#waiters.splice(0)) waiter();
  }

  #onMedia(buffer: Buffer): void {
    try {
      const frame = decodeMediaFrame(buffer);
      if (frame.kind === MediaKind.AUDIO_OUT) this.record.audioOutFrames++;
      // Audio is "played" and discarded: only the header is kept for assertions.
      this.media.push({ kind: frame.kind, flags: frame.flags, streamId: frame.streamId, seq: frame.seq });
    } catch {
      // A malformed frame is ignored, as the real client does.
    }
    this.#wake();
  }

  /** Process one server message. Returns false for a duplicate (already processed before a resume). */
  #onMessage(message: ServerMessage): boolean {
    if (message.seq <= this.#lastServerSeq) return false;
    this.#lastServerSeq = message.seq;
    if (message.ack !== undefined) {
      const ack = message.ack;
      this.#outbound = this.#outbound.filter((m) => m.seq > ack);
    }
    this.messages.push(message);
    this.#dispatch(message);
    this.#wake();
    return true;
  }

  #dispatch(message: ServerMessage): void {
    switch (message.type) {
      case "session.ready":
        this.#sessionId = message.payload.sessionId;
        this.#resumeToken = message.payload.resumeToken;
        this.#mode = message.payload.mode;
        return;
      case "session.ended":
        this.#ended = message.payload;
        this.#cancelAll("cancelled");
        return;
      case "action.request":
        this.#onActionRequest(message.payload);
        return;
      case "action.cancel": {
        const item = this.#queue.find((q) => q.payload.actionId === message.payload.actionId);
        if (item !== undefined && !item.applied) {
          item.cancelled = true;
          item.interrupt?.("cancelled");
        }
        return;
      }
      case "confirmation.resolve": {
        const item = this.#queue.find((q) => q.payload.actionId === message.payload.actionId);
        item?.interrupt?.(message.payload.approved ? "voice_approved" : "voice_denied");
        return;
      }
      case "perception.request":
        this.#onPerceptionRequest(message.payload);
        return;
      case "agent.state":
        this.#state = message.payload.state;
        this.record.states.push(this.#state);
        return;
      case "agent.say":
        this.record.spoken.push(message.payload.text);
        return;
      case "guard.veto":
        this.record.vetoes.push(message.payload);
        return;
      case "usage.warning":
        this.record.usageWarnings.push(message.payload);
        return;
      case "injection.alert":
        this.record.injectionAlerts.push(message.payload);
        if (message.payload.awaitingUser) {
          this.#pendingInjection = message.payload.alertId;
          const answer = this.#o.onInjection ?? "manual";
          if (answer !== "manual") {
            void sleep(this.#latency.reactionMs).then(() => {
              if (!this.#closed) this.respondToInjection(answer === "proceed");
            });
          }
        }
        return;
      default:
        return;
    }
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
        if (this.#o.screenRecording === false) return;
        this.#streaming = true;
        this.#sendFrame();
        return;
      case "frames.stop":
        this.#streaming = false;
        return;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Action execution (strictly FIFO, one terminal result each)          */
  /* ------------------------------------------------------------------ */

  #onActionRequest(payload: ServerPayload<"action.request">): void {
    this.record.actionRequests++;
    this.log.inflight.push(payload.action);
    this.#queue.push({ payload, cancelled: false, applied: false });
    void this.#pump();
  }

  #cancelAll(signal: "takeover" | "cancelled"): void {
    for (const item of this.#queue) {
      if (item.applied) continue;
      item.cancelled = true;
      item.interrupt?.(signal);
    }
  }

  async #pump(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      while (this.#queue.length > 0) {
        const item = this.#queue[0] as QueuedAction;
        try {
          await this.#execute(item);
        } catch (error) {
          this.#result(item, "failed", { latencyMs: 0, error: { code: "internal", message: error instanceof Error ? error.message.slice(0, 200) : "simulator error" } });
        }
        this.#queue.shift();
        const index = this.log.inflight.indexOf(item.payload.action);
        if (index >= 0) this.log.inflight.splice(index, 1);
      }
    } finally {
      this.#running = false;
      this.#wake();
    }
  }

  #result(
    item: QueuedAction,
    status: "ok" | "failed" | "cancelled" | "timeout",
    extra: { latencyMs: number; error?: { code: ActionErrorCode; message: string }; settledAt?: number; resolvedBy?: "ref" | "fallbackPoint" | "point" | "dom" | "none" },
  ): void {
    if (status === "ok") this.record.executedActions++;
    else if (status === "failed") this.record.failedActions++;
    else this.record.cancelledActions++;
    this.record.results.push({ actionId: item.payload.actionId, status, ...(extra.error !== undefined ? { code: extra.error.code } : {}) });
    this.send("action.result", { actionId: item.payload.actionId, status, ...extra });
  }

  #cancelled(item: QueuedAction, latencyMs = 0): void {
    const takeover = this.#halted;
    this.#result(item, "cancelled", {
      latencyMs,
      error: takeover ? { code: "user_takeover", message: "the user took over" } : { code: "user_denied", message: "cancelled before execution" },
    });
  }

  /** Sleep that an `interrupt` on the item ends early. Returns the interrupting signal, if any. */
  #pause(item: QueuedAction, ms: number): Promise<QueueSignal | undefined> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        delete item.interrupt;
        resolve(undefined);
      }, Math.max(0, ms));
      item.interrupt = (signal) => {
        clearTimeout(timer);
        delete item.interrupt;
        resolve(signal);
      };
    });
  }

  async #execute(item: QueuedAction): Promise<void> {
    const request = item.payload;
    if (this.#halted || item.cancelled || this.#closed) {
      this.#cancelled(item);
      return;
    }
    let confirmed = false;
    if (request.requiresConfirmation) {
      const verdict = await this.#confirm(item);
      if (verdict !== "approved") {
        if (verdict === "denied") this.#result(item, "cancelled", { latencyMs: 0, error: { code: "user_denied", message: "the user cancelled at the confirmation pause" } });
        else this.#cancelled(item);
        return;
      }
      confirmed = true;
    }
    const startedAt = Date.now();
    await this.#pause(item, this.#latency.dispatchMs);
    if (this.#halted || item.cancelled || this.#closed) {
      this.#cancelled(item, Date.now() - startedAt);
      return;
    }
    const action = request.action;
    item.applied = true;
    const outcome = this.desktop.apply(action, { actor: "agent", actionId: request.actionId, confirmed });
    const latencyMs = Date.now() - startedAt;
    if (outcome.status !== "ok") {
      this.sendObservations(false);
      this.#result(item, "failed", { latencyMs, resolvedBy: outcome.resolvedBy, ...(outcome.error !== undefined ? { error: outcome.error } : {}) });
      return;
    }
    this.log.executed.push(action);
    if (!request.expectSettle) {
      // A batched step: report at once; the screen is observed when the batch drains.
      this.#result(item, "ok", { latencyMs, resolvedBy: outcome.resolvedBy });
      if (this.#queue.length <= 1) void this.#settleLater();
      return;
    }
    const settleMs = action.type === "wait" ? action.ms : this.#settleMs(action);
    await sleep(settleMs);
    const settledAt = Date.now();
    const snapshotId = this.sendObservations(false);
    this.send("observation.settled", {
      actionId: request.actionId,
      settledAt,
      durationMs: settleMs,
      signal: this.desktop.frontmost === BROWSER_BUNDLE ? "dom" : "ax",
      ...(snapshotId !== undefined ? { snapshotId } : {}),
    });
    this.#result(item, "ok", { latencyMs, settledAt, resolvedBy: outcome.resolvedBy });
  }

  async #settleLater(): Promise<void> {
    await sleep(this.#latency.settleMs);
    if (this.#closed) return;
    const snapshotId = this.sendObservations(false);
    this.send("observation.settled", { settledAt: Date.now(), durationMs: this.#latency.settleMs, signal: "ax", ...(snapshotId !== undefined ? { snapshotId } : {}) });
  }

  #settleMs(action: Action): number {
    const slow = action.type === "launch" || action.type === "browser.navigate" || action.type === "script" || action.type === "browser.click" || (action.type === "browser.fill" && action.submit === true);
    return slow ? this.#latency.loadMs : this.#latency.settleMs;
  }

  /** The confirmation pause (FR-14): countdown or explicit, resolved by the user, by voice or by a cancel. */
  async #confirm(item: QueuedAction): Promise<"approved" | "denied" | "cancelled"> {
    const request = item.payload;
    const mode = request.confirmationMode === "explicit" ? "explicit" : "countdown";
    const record: ConfirmationRecord = { actionId: request.actionId, actionType: request.action.type, riskCategory: request.riskCategory, mode, seconds: request.confirmationSeconds, outcome: "cancelled" };
    this.record.confirmations.push(record);
    const policy = this.#o.confirm ?? "approve";
    const decision = typeof policy === "function" ? policy(request, this.desktop.preview(request.action, { actor: "agent", actionId: request.actionId, confirmed: true }).outcome.effects) : policy;
    const countdownMs = request.confirmationSeconds * 1000 * (this.#o.countdownScale ?? 1);
    // How long the pill stays up before something happens on its own.
    let waitMs: number;
    let onElapsed: "approved" | "denied";
    if (decision === "deny") {
      waitMs = Math.min(this.#latency.reactionMs, mode === "countdown" ? countdownMs : Number.POSITIVE_INFINITY);
      onElapsed = "denied";
    } else if (mode === "countdown") {
      waitMs = countdownMs;
      onElapsed = "approved";
    } else if (decision === "approve") {
      waitMs = this.#latency.reactionMs;
      onElapsed = "approved";
    } else {
      // Explicit prompt, manual user: wait for approve()/deny(), up to the action's timeout.
      waitMs = request.timeoutMs + 30_000;
      onElapsed = "denied";
    }
    const signal = await this.#pause(item, waitMs);
    if (signal === "cancelled" || signal === "takeover" || this.#closed) return "cancelled";
    if (signal === "voice_approved" || signal === "voice_denied") {
      // The server already knows: it resolved the pause from the user's spoken answer.
      record.outcome = signal === "voice_approved" ? "approved" : "denied";
      record.via = "voice";
      return record.outcome;
    }
    const outcome = signal ?? onElapsed;
    const via = signal === undefined && outcome === "approved" && mode === "countdown" ? "countdown_elapsed" : "click";
    record.outcome = outcome;
    record.via = via;
    this.send("confirmation.response", { actionId: request.actionId, approved: outcome === "approved", via });
    return outcome;
  }

  /* ------------------------------------------------------------------ */
  /* Observations                                                        */
  /* ------------------------------------------------------------------ */

  /** Send the snapshots that changed (all of them when forced). Returns the AX snapshot id, if one was sent. */
  sendObservations(force: boolean): string | undefined {
    const id = this.#sendAx(force);
    this.#sendDom(force);
    if (this.#streaming) this.#sendFrame();
    return id;
  }

  #sendAx(force: boolean, requestId?: string): string | undefined {
    const snapshotId = `ax-${++this.#snap}`;
    const snapshot = this.desktop.axSnapshot(snapshotId, Date.now());
    const fingerprint = JSON.stringify([snapshot.app.bundleId, snapshot.app.windowTitle, snapshot.focusedRef ?? "", snapshot.root]);
    if (!force && fingerprint === this.#lastAx) return undefined;
    this.#lastAx = fingerprint;
    this.record.snapshotsSent++;
    this.send("observation.ax", { kind: "snapshot", snapshot, ...(requestId !== undefined ? { requestId } : {}) });
    return snapshotId;
  }

  #sendDom(force: boolean, requestId?: string): void {
    const snapshot = this.desktop.domSnapshot(`dom-${++this.#snap}`, Date.now());
    if (snapshot === undefined) return;
    const fingerprint = JSON.stringify([snapshot.url, snapshot.title, snapshot.root]);
    if (!force && fingerprint === this.#lastDom) return;
    this.#lastDom = fingerprint;
    this.record.snapshotsSent++;
    this.send("observation.dom", { snapshot, ...(requestId !== undefined ? { requestId } : {}) });
  }

  /** One screen frame: `observation.frame.meta`, then the JPEG as a VIDEO_JPEG binary frame. */
  #sendFrame(): void {
    const { meta, jpeg } = this.desktop.frame(++this.#frameSeq, Date.now());
    this.record.framesSent++;
    this.send("observation.frame.meta", { frame: meta });
    this.#sendBinary(encodeMediaFrame({ kind: MediaKind.VIDEO_JPEG, streamId: 0, seq: meta.frameSeq, timestamp: meta.capturedAt, payload: jpeg }));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}
