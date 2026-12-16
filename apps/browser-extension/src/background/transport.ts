/**
 * Transports between the extension and the macOS client.
 *
 * 1. Chrome/Safari native messaging (preferred): the browser launches the
 *    host registered as {@link NATIVE_HOST_NAME} and only lets extension ids
 *    in the host manifest's `allowed_origins` connect. Messages are JSON
 *    objects (host -> extension at most {@link NATIVE_MESSAGE_MAX_BYTES}).
 * 2. Loopback WebSocket (fallback): `ws://127.0.0.1:BRIDGE_PORT/BRIDGE_PATH`,
 *    authenticated by the per-install pairing token in `bridge.hello`.
 *
 * Both carry the same envelope messages (`@freefall/protocol` bridge).
 */
import { BRIDGE_PATH, BRIDGE_PORT, NATIVE_HOST_NAME, NATIVE_MESSAGE_MAX_BYTES } from "@freefall/protocol";

/** Which transport a connection uses. */
export type TransportKind = "native" | "websocket";

/** Callbacks a transport reports to. */
export interface TransportHandlers {
  /** The transport is ready to send. */
  onOpen(): void;
  /** One decoded message (a JSON value, not yet validated). */
  onMessage(data: unknown): void;
  /** The transport closed; `reason` is diagnostic only. */
  onClose(reason: string): void;
}

/** An open connection to the client. */
export interface Transport {
  readonly kind: TransportKind;
  /** Sends one message object. Returns false if the transport is closed. */
  send(message: object): boolean;
  /** Closes the transport (no `onClose` callback is made for a local close). */
  close(): void;
}

/** Creates a transport and starts connecting. */
export type TransportFactory = (handlers: TransportHandlers) => Transport;

/** Loopback bridge URL. */
export const BRIDGE_URL = `ws://127.0.0.1:${BRIDGE_PORT}${BRIDGE_PATH}`;

/** Minimal `chrome.runtime` surface used for native messaging. */
export interface NativeRuntime {
  connectNative(application: string): chrome.runtime.Port;
  readonly lastError: { message?: string } | undefined;
}

/** Native messaging transport over `chrome.runtime.connectNative`. */
export function nativeTransport(runtime: NativeRuntime = chrome.runtime): TransportFactory {
  return (handlers) => {
    let open = true;
    const port = runtime.connectNative(NATIVE_HOST_NAME);
    port.onMessage.addListener((message: unknown) => {
      if (open) handlers.onMessage(message);
    });
    port.onDisconnect.addListener(() => {
      if (!open) return;
      open = false;
      handlers.onClose(runtime.lastError?.message ?? "native host disconnected");
    });
    // A native port is usable immediately; failures surface as onDisconnect.
    queueMicrotask(() => {
      if (open) handlers.onOpen();
    });
    return {
      kind: "native",
      send(message) {
        if (!open) return false;
        try {
          port.postMessage(message);
          return true;
        } catch {
          return false;
        }
      },
      close() {
        if (!open) return;
        open = false;
        port.disconnect();
      },
    };
  };
}

/** Minimal WebSocket constructor surface (the global `WebSocket` in the service worker). */
export type WebSocketCtor = new (url: string) => WebSocket;

/** Loopback WebSocket transport. Inbound frames larger than {@link NATIVE_MESSAGE_MAX_BYTES} are dropped. */
export function webSocketTransport(url: string = BRIDGE_URL, Ctor: WebSocketCtor = WebSocket): TransportFactory {
  return (handlers) => {
    let open = true;
    const socket = new Ctor(url);
    socket.onopen = () => {
      if (open) handlers.onOpen();
    };
    socket.onmessage = (event: MessageEvent) => {
      if (!open || typeof event.data !== "string" || event.data.length > NATIVE_MESSAGE_MAX_BYTES) return;
      try {
        handlers.onMessage(JSON.parse(event.data));
      } catch {
        // Ignore frames that are not JSON.
      }
    };
    socket.onclose = (event: CloseEvent) => {
      if (!open) return;
      open = false;
      handlers.onClose(`websocket closed (${event.code})`);
    };
    socket.onerror = () => {
      // onclose follows; nothing else to do.
    };
    return {
      kind: "websocket",
      send(message) {
        if (!open || socket.readyState !== 1 /* OPEN */) return false;
        socket.send(JSON.stringify(message));
        return true;
      },
      close() {
        if (!open) return;
        open = false;
        socket.close(1000, "closing");
      },
    };
  };
}
