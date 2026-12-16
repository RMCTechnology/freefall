/**
 * The socket a session is attached to. One session outlives many transports
 * (reconnect, NFR-06); a transport belongs to at most one session.
 */
import { randomUUID } from "node:crypto";
import { ErrorCode } from "@freefall/protocol";
import type { WebSocket } from "ws";

/** Send side and lifecycle of one client socket. */
export interface Transport {
  readonly id: string;
  /** True while the socket can send. */
  readonly open: boolean;
  /** Bytes queued in user space and not yet written to the kernel. */
  readonly bufferedAmount: number;
  sendText(data: string): void;
  sendBinary(data: Uint8Array): void;
  /** Graceful close with a WebSocket close code. */
  close(code: number, reason: string): void;
  /** Drop the connection immediately. */
  terminate(): void;
}

/** Close code for a normal session end. */
export const CLOSE_NORMAL = 1000;
/** Close code used when another socket took over the session (resume from a new connection). */
export const CLOSE_SUPERSEDED = 4100;
/** Close code used when the client stops reading (outbound buffer over the hard limit). */
export const CLOSE_SLOW_CONSUMER = 4101;

/**
 * Close code for a fatal `error` (docs/CONTRACTS.md: "fatal -> socket closes
 * (code 4000 + reason)"): 4000 plus the index of the code in `ErrorCode`.
 */
export function closeCodeFor(code: ErrorCode): number {
  return 4000 + ErrorCode.options.indexOf(code);
}

/** Reason strings are limited to 123 bytes by the WebSocket protocol. */
function closeReason(reason: string): string {
  return Buffer.byteLength(reason) <= 123 ? reason : reason.slice(0, 60);
}

/** {@link Transport} over a `ws` WebSocket. */
export class WsTransport implements Transport {
  readonly id = randomUUID();

  constructor(readonly socket: WebSocket) {}

  get open(): boolean {
    return this.socket.readyState === this.socket.OPEN;
  }

  get bufferedAmount(): number {
    return this.socket.bufferedAmount;
  }

  sendText(data: string): void {
    if (this.open) this.socket.send(data);
  }

  sendBinary(data: Uint8Array): void {
    if (this.open) this.socket.send(data, { binary: true });
  }

  close(code: number, reason: string): void {
    if (this.socket.readyState === this.socket.CLOSED || this.socket.readyState === this.socket.CLOSING) return;
    this.socket.close(code, closeReason(reason));
  }

  terminate(): void {
    this.socket.terminate();
  }
}
