import { bridgeProof, ExtendedExtensionToClientMessage } from "@freefall/protocol";
import type { ExtendedClientToExtensionMessage } from "@freefall/protocol";
import { describe, expect, it } from "vitest";
import { BridgeConnection } from "../src/background/bridge.ts";
import type { Transport, TransportHandlers, TransportKind } from "../src/background/transport.ts";
import { PAIRING_TOKEN_KEY, MemoryStore } from "../src/shared/storage.ts";
import { FakeClock } from "./helpers/clock.ts";

/** Scriptable fake transport. */
class FakeTransport implements Transport {
  readonly sent: Array<Record<string, any>> = [];
  closed = false;
  constructor(
    readonly kind: TransportKind,
    readonly handlers: TransportHandlers,
  ) {}
  send(message: object): boolean {
    if (this.closed) return false;
    this.sent.push(message as Record<string, any>);
    return true;
  }
  close(): void {
    this.closed = true;
  }
  receive(message: unknown): void {
    this.handlers.onMessage(message);
  }
}

const flush = async (): Promise<void> => {
  // WebCrypto (pairing proofs) resolves outside the microtask queue.
  for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setTimeout(resolve, 2));
};

const TOKEN = "t".repeat(32);
const welcome = (payload: unknown) => ({ type: "bridge.welcome", seq: 1, ts: 1, payload });

function setup(options: { nativeFails?: boolean; token?: string } = {}) {
  const clock = new FakeClock();
  const store = new MemoryStore();
  if (options.token) store.data.set(PAIRING_TOKEN_KEY, options.token);
  const created: FakeTransport[] = [];
  const received: ExtendedClientToExtensionMessage[] = [];
  let pairedCalls = 0;
  const factory = (kind: TransportKind) => (handlers: TransportHandlers) => {
    const t = new FakeTransport(kind, handlers);
    created.push(t);
    queueMicrotask(() => {
      if (kind === "native" && options.nativeFails) handlers.onClose("Specified native messaging host not found.");
      else handlers.onOpen();
    });
    return t;
  };
  const bridge = new BridgeConnection({
    transports: [
      { kind: "native", create: factory("native") },
      { kind: "websocket", create: factory("websocket") },
    ],
    store,
    browser: "chrome",
    extensionVersion: "0.1.0",
    onMessage: (m) => received.push(m),
    onPaired: () => pairedCalls++,
    clock,
    welcomeTimeoutMs: 1000,
    backoffInitialMs: 500,
  });
  return { bridge, clock, store, created, received, paired: () => pairedCalls };
}

describe("BridgeConnection", () => {
  it("prefers native messaging and pairs with the stored token", async () => {
    const { bridge, created, store, paired } = setup({ token: TOKEN });
    bridge.start();
    await flush();
    expect(created.map((t) => t.kind)).toEqual(["native"]);
    const hello = created[0]?.sent[0];
    expect(ExtendedExtensionToClientMessage.safeParse(hello).success).toBe(true);
    expect(hello).toMatchObject({ type: "bridge.hello", seq: 1, payload: { browser: "chrome" } });
    // The token itself never leaves the extension; a proof over a fresh nonce does.
    expect(hello?.payload.pairingToken).toBeUndefined();
    expect(JSON.stringify(hello)).not.toContain(TOKEN);
    expect(hello?.payload.tokenProof).toBe(await bridgeProof(TOKEN, "hello", hello?.payload.clientNonce));
    created[0]?.receive(welcome({ status: "paired", pairingToken: "n".repeat(32) }));
    await flush();
    expect(bridge.ready).toBe(true);
    expect(bridge.status).toMatchObject({ transport: "native", state: "paired", paired: true });
    expect(store.data.get(PAIRING_TOKEN_KEY)).toBe("n".repeat(32));
    expect(paired()).toBe(1);
  });

  it("falls back to the loopback WebSocket when the native host is missing", async () => {
    const { bridge, created } = setup({ nativeFails: true });
    bridge.start();
    await flush();
    expect(created.map((t) => t.kind)).toEqual(["native", "websocket"]);
    expect(created[1]?.sent[0]).toMatchObject({ type: "bridge.hello" });
    expect(created[1]?.sent[0]?.payload.pairingToken).toBeUndefined();
  });

  it("waits for a pairing code after rejection and pairs with it", async () => {
    const { bridge, created, clock, store } = setup({ nativeFails: true, token: TOKEN });
    bridge.start();
    await flush();
    created[1]?.receive(welcome({ status: "rejected", reason: "bad_token" }));
    await flush();
    expect(bridge.status).toMatchObject({ state: "pairing_required", rejectReason: "bad_token" });
    expect(store.data.has(PAIRING_TOKEN_KEY)).toBe(false);
    clock.advance(60_000);
    expect(created).toHaveLength(2); // no reconnect loop while waiting for the user

    bridge.pair("123456");
    await flush();
    const ws = created.at(-1);
    expect(ws?.sent[0]?.payload).toMatchObject({ pairingCode: "123456" });
    ws?.receive(welcome({ status: "paired", pairingToken: TOKEN }));
    await flush();
    expect(bridge.status.state).toBe("paired");
  });

  it("does not report a wrong code when the first-run hello carried none (seen in real Chromium)", async () => {
    const { bridge, created } = setup({ nativeFails: true });
    bridge.start();
    await flush();
    expect(created[1]?.sent[0]?.payload.pairingCode).toBeUndefined();
    created[1]?.receive(welcome({ status: "rejected", reason: "bad_code" }));
    await flush();
    expect(bridge.status.state).toBe("pairing_required");
    expect(bridge.status.rejectReason).toBeUndefined();
    expect("rejectReason" in bridge.status).toBe(false);

    bridge.pair("000000");
    await flush();
    created.at(-1)?.receive(welcome({ status: "rejected", reason: "bad_code" }));
    await flush();
    expect(bridge.status).toMatchObject({ state: "pairing_required", rejectReason: "bad_code" });
  });

  it("refuses a loopback peer that cannot prove it holds the pairing token (security review R-02)", async () => {
    const { bridge, created, store, received } = setup({ nativeFails: true, token: TOKEN });
    bridge.start();
    await flush();
    const impostor = created[1] as FakeTransport;
    expect(impostor.kind).toBe("websocket");
    expect(JSON.stringify(impostor.sent)).not.toContain(TOKEN);
    impostor.receive(welcome({ status: "paired", pairingToken: "x".repeat(32) }));
    await flush();
    expect(bridge.ready).toBe(false);
    expect(impostor.closed).toBe(true);
    expect(store.data.get(PAIRING_TOKEN_KEY)).toBe(TOKEN);
    impostor.receive({ type: "action.cancel", seq: 2, ts: 1, payload: { actionId: "a", reason: "user_stop" } });
    expect(received).toEqual([]);
    expect(bridge.status.lastError).toBe("bridge peer failed authentication");
  });

  it("refuses an unauthenticated loopback peer when the extension has no pairing at all", async () => {
    const { bridge, created } = setup({ nativeFails: true });
    bridge.start();
    await flush();
    created[1]?.receive(welcome({ status: "paired", pairingToken: TOKEN }));
    await flush();
    expect(bridge.ready).toBe(false);
  });

  it("accepts a loopback peer with a valid server proof", async () => {
    const { bridge, created } = setup({ nativeFails: true, token: TOKEN });
    bridge.start();
    await flush();
    const ws = created[1] as FakeTransport;
    const nonce = ws.sent[0]?.payload.clientNonce as string;
    ws.receive(welcome({ status: "paired", pairingToken: TOKEN, serverProof: await bridgeProof("y".repeat(32), "welcome", nonce) }));
    await flush();
    expect(bridge.ready).toBe(false);
    bridge.reconnect();
    await flush();
    const again = created.at(-1) as FakeTransport;
    const nonce2 = again.sent[0]?.payload.clientNonce as string;
    again.receive(welcome({ status: "paired", pairingToken: TOKEN, serverProof: await bridgeProof(TOKEN, "welcome", nonce2) }));
    await flush();
    expect(bridge.ready).toBe(true);
    expect(bridge.status.transport).toBe("websocket");
  });

  it("ignores everything but the welcome before pairing, and invalid messages after", async () => {
    const { bridge, created, received } = setup();
    bridge.start();
    await flush();
    const t = created[0] as FakeTransport;
    const cancel = { type: "action.cancel", seq: 2, ts: 1, payload: { actionId: "a", reason: "user_stop" } };
    t.receive(cancel);
    expect(received).toEqual([]);
    t.receive(welcome({ status: "paired", pairingToken: TOKEN }));
    await flush();
    t.receive({ type: "agent.say", seq: 3, ts: 1, payload: {} });
    t.receive("garbage");
    t.receive(cancel);
    expect(received).toEqual([cancel]);
  });

  it("sequences outbound messages and refuses contract violations", async () => {
    const { bridge, created } = setup();
    expect(bridge.send("bridge.tab", { tabId: 1, url: "https://a.test", title: "A", status: "complete" })).toBe(false);
    bridge.start();
    await flush();
    created[0]?.receive(welcome({ status: "paired", pairingToken: TOKEN }));
    await flush();
    expect(bridge.send("bridge.tab", { tabId: 1, url: "https://a.test", title: "A", status: "complete" })).toBe(true);
    expect(bridge.send("action.result", { actionId: "", status: "ok", latencyMs: -1 } as never)).toBe(false);
    expect(created[0]?.sent.map((m) => [m.type, m.seq])).toEqual([
      ["bridge.hello", 1],
      ["bridge.tab", 2],
    ]);
  });

  it("reconnects with backoff after losing a paired connection", async () => {
    const { bridge, created, clock } = setup();
    bridge.start();
    await flush();
    created[0]?.receive(welcome({ status: "paired", pairingToken: TOKEN }));
    await flush();
    created[0]?.handlers.onClose("host exited");
    expect(bridge.ready).toBe(false);
    expect(bridge.status.state).toBe("disconnected");
    clock.advance(499);
    expect(created).toHaveLength(1);
    clock.advance(1);
    await flush();
    expect(created).toHaveLength(2);
    expect(created[1]?.kind).toBe("native");
    expect(created[1]?.sent[0]?.seq).toBe(1);
  });

  it("tries the next transport when no welcome arrives in time", async () => {
    const { bridge, created, clock } = setup();
    bridge.start();
    await flush();
    clock.advance(1000);
    await flush();
    expect(created[0]?.closed).toBe(true);
    expect(created[1]?.kind).toBe("websocket");
    bridge.stop();
    expect(bridge.status.state).toBe("disconnected");
  });
});
