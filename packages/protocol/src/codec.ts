/**
 * Encoding/decoding helpers for JSON control messages.
 */
import type { z } from "zod";
import { ClientMessage, type ClientMessageOf, type ClientMessageType, type ClientPayloadInput } from "./client-messages.ts";
import { EnvelopeHeader } from "./envelope.ts";
import {
  ServerMessage,
  type ServerMessageOf,
  type ServerMessageType,
  type ServerPayloadInput,
} from "./server-messages.ts";

/** Result of decoding a message: never throws. */
export type DecodeResult<T> =
  | { ok: true; message: T }
  | {
      ok: false;
      /** `unknown_type` lets receivers ignore messages from newer peers; `invalid` is a protocol error. */
      reason: "invalid_json" | "unknown_type" | "invalid";
      error: string;
      /** Header fields when they could be read (useful for `error.relatesToSeq`). */
      header?: EnvelopeHeader;
    };

function decodeWith<T>(
  schema: z.ZodType<T>,
  knownTypes: ReadonlySet<string>,
  raw: string | unknown,
): DecodeResult<T> {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch (e) {
      return { ok: false, reason: "invalid_json", error: e instanceof Error ? e.message : String(e) };
    }
  }
  const header = EnvelopeHeader.safeParse(value);
  const headerData = header.success ? header.data : undefined;
  if (headerData && !knownTypes.has(headerData.type)) {
    return { ok: false, reason: "unknown_type", error: `unknown message type "${headerData.type}"`, header: headerData };
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "<root>"}: ${i.message}`)
      .join("; ");
    return headerData
      ? { ok: false, reason: "invalid", error: issues, header: headerData }
      : { ok: false, reason: "invalid", error: issues };
  }
  return { ok: true, message: parsed.data };
}

const clientTypes = new Set<string>(ClientMessage.options.map((o) => o.shape.type.value));
const serverTypes = new Set<string>(ServerMessage.options.map((o) => o.shape.type.value));

/** Decode and validate a client -> gateway message (JSON text or already-parsed value). */
export function decodeClientMessage(raw: string | unknown): DecodeResult<ClientMessage> {
  return decodeWith(ClientMessage, clientTypes, raw);
}

/** Decode and validate a gateway -> client message (JSON text or already-parsed value). */
export function decodeServerMessage(raw: string | unknown): DecodeResult<ServerMessage> {
  return decodeWith(ServerMessage, serverTypes, raw);
}

/** Serialise any envelope to JSON text. */
export function encodeMessage(message: ClientMessage | ServerMessage): string {
  return JSON.stringify(message);
}

/** Options for building a message envelope. */
export interface EnvelopeFields {
  seq: number;
  ts?: number;
  sessionId?: string;
  ack?: number;
}

/**
 * Build and validate a client message. Defaults are applied and the result is
 * fully typed; throws a `ZodError` if the payload is invalid.
 */
export function makeClientMessage<T extends ClientMessageType>(
  type: T,
  payload: ClientPayloadInput<T>,
  fields: EnvelopeFields,
): ClientMessageOf<T> {
  return ClientMessage.parse(buildEnvelope(type, payload, fields)) as ClientMessageOf<T>;
}

/**
 * Build and validate a server message. Defaults are applied and the result is
 * fully typed; throws a `ZodError` if the payload is invalid.
 */
export function makeServerMessage<T extends ServerMessageType>(
  type: T,
  payload: ServerPayloadInput<T>,
  fields: EnvelopeFields,
): ServerMessageOf<T> {
  return ServerMessage.parse(buildEnvelope(type, payload, fields)) as ServerMessageOf<T>;
}

function buildEnvelope(type: string, payload: unknown, fields: EnvelopeFields): Record<string, unknown> {
  const env: Record<string, unknown> = { type, seq: fields.seq, ts: fields.ts ?? Date.now(), payload };
  if (fields.sessionId !== undefined) env["sessionId"] = fields.sessionId;
  if (fields.ack !== undefined) env["ack"] = fields.ack;
  return env;
}

/**
 * Per-direction sequence counter. `next()` returns 1, 2, 3...; `restore()`
 * continues numbering after a resume.
 */
export class SeqCounter {
  #last: number;

  constructor(last = 0) {
    this.#last = last;
  }

  /** Allocate the next sequence number. */
  next(): number {
    this.#last += 1;
    return this.#last;
  }

  /** The last allocated sequence number (0 if none). */
  get last(): number {
    return this.#last;
  }

  /** Continue from a known last value. */
  restore(last: number): void {
    this.#last = last;
  }
}

/**
 * Bounded replay buffer for outgoing messages, used to support
 * `session.resume` (NFR-06). Keeps messages until acknowledged.
 */
export class ReplayBuffer<T extends { seq: number }> {
  readonly #items: T[] = [];

  /** @param capacity maximum messages kept; the oldest are dropped first. */
  constructor(private readonly capacity = 512) {}

  /** Remember an outgoing message. */
  push(message: T): void {
    this.#items.push(message);
    if (this.#items.length > this.capacity) this.#items.shift();
  }

  /** Drop everything with `seq <= ack`. */
  ack(ack: number): void {
    while (this.#items.length > 0 && (this.#items[0] as T).seq <= ack) this.#items.shift();
  }

  /**
   * Messages with `seq > afterSeq`, oldest first, or `undefined` if the buffer
   * no longer holds everything needed (the gap was trimmed): resume must fail.
   */
  since(afterSeq: number): T[] | undefined {
    const first = this.#items[0];
    if (first !== undefined && first.seq > afterSeq + 1) return undefined;
    return this.#items.filter((m) => m.seq > afterSeq);
  }

  /** Number of buffered messages. */
  get size(): number {
    return this.#items.length;
  }
}
