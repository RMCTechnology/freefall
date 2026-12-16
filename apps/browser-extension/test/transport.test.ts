import { NATIVE_HOST_NAME } from "@freefall/protocol";
import { describe, expect, it } from "vitest";
import { BRIDGE_URL, nativeTransport, webSocketTransport } from "../src/background/transport.ts";
import type { NativeRuntime, TransportHandlers } from "../src/background/transport.ts";
import { describeStatus } from "../src/popup/main.ts";
import { isBridgeStatus, isContentRequest } from "../src/shared/guards.ts";

function recorder(): TransportHandlers & { log: string[]; messages: unknown[] } {
  const log: string[] = [];
  const messages: unknown[] = [];
  return { log, messages, onOpen: () => log.push("open"), onMessage: (m) => messages.push(m), onClose: (r) => log.push(`close:${r}`) };
}

function fakeEvent<T>() {
  const listeners: Array<(arg: T) => void> = [];
  return { addListener: (fn: (arg: T) => void) => listeners.push(fn), fire: (arg: T) => listeners.forEach((fn) => fn(arg)) };
}

describe("nativeTransport", () => {
  it("connects to the registered host, relays messages and reports disconnects", async () => {
    const onMessage = fakeEvent<unknown>();
    const onDisconnect = fakeEvent<void>();
    const posted: unknown[] = [];
    let connectedTo = "";
    const runtime: NativeRuntime = {
      connectNative(name: string) {
        connectedTo = name;
        return { onMessage, onDisconnect, postMessage: (m: unknown) => posted.push(m), disconnect: () => undefined } as unknown as chrome.runtime.Port;
      },
      lastError: { message: "Specified native messaging host not found." },
    };
    const handlers = recorder();
    const transport = nativeTransport(runtime)(handlers);
    await Promise.resolve();
    expect(connectedTo).toBe(NATIVE_HOST_NAME);
    expect(transport.send({ type: "x" })).toBe(true);
    onMessage.fire({ type: "bridge.welcome" });
    onDisconnect.fire();
    expect(posted).toEqual([{ type: "x" }]);
    expect(handlers.messages).toEqual([{ type: "bridge.welcome" }]);
    expect(handlers.log).toEqual(["open", "close:Specified native messaging host not found."]);
    expect(transport.send({ type: "y" })).toBe(false);
  });
});

describe("webSocketTransport", () => {
  it("uses the loopback bridge URL and JSON frames", () => {
    let socket: any;
    class FakeSocket {
      readyState = 0;
      sent: string[] = [];
      onopen?: () => void;
      onmessage?: (e: { data: unknown }) => void;
      onclose?: (e: { code: number }) => void;
      onerror?: () => void;
      constructor(readonly url: string) {
        socket = this;
      }
      send(data: string) {
        this.sent.push(data);
      }
      close() {
        this.readyState = 3;
      }
    }
    const handlers = recorder();
    const transport = webSocketTransport(undefined, FakeSocket as unknown as typeof WebSocket)(handlers);
    expect(socket.url).toBe(BRIDGE_URL);
    expect(BRIDGE_URL).toBe("ws://127.0.0.1:47613/freefall-bridge");
    expect(transport.send({ a: 1 })).toBe(false); // not open yet
    socket.readyState = 1;
    socket.onopen();
    expect(transport.send({ a: 1 })).toBe(true);
    expect(socket.sent).toEqual(['{"a":1}']);
    socket.onmessage({ data: '{"type":"bridge.welcome"}' });
    socket.onmessage({ data: "not json" });
    socket.onmessage({ data: new ArrayBuffer(4) });
    socket.onclose({ code: 1006 });
    expect(handlers.messages).toEqual([{ type: "bridge.welcome" }]);
    expect(handlers.log).toEqual(["open", "close:websocket closed (1006)"]);
  });
});

describe("popup and guards", () => {
  it("describes bridge states", () => {
    const base = { transport: "native" as const, paired: true, blocklistSize: 8 };
    expect(describeStatus({ ...base, state: "paired" })).toMatch(/Connected .* native messaging\. 8 blocked/);
    expect(describeStatus({ ...base, paired: false, state: "pairing_required", rejectReason: "bad_code" })).toMatch(/did not match/);
    expect(describeStatus({ ...base, paired: false, state: "disconnected" })).toMatch(/not running/);
  });

  it("recognizes runtime message shapes", () => {
    expect(isContentRequest({ kind: "snapshot" })).toBe(true);
    expect(isContentRequest({ kind: "eval" })).toBe(false);
    expect(isContentRequest(null)).toBe(false);
    expect(isBridgeStatus({ state: "paired", transport: "native", paired: true })).toBe(true);
    expect(isBridgeStatus({ state: "paired" })).toBe(false);
  });
});
