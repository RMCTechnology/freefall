/**
 * The JSON envelope shared by every control message in both directions.
 */
import { z } from "zod";
import { Id, Seq, Timestamp } from "./common.ts";

/**
 * Build an envelope schema for a message `type` with the given payload schema.
 *
 * Envelope fields (binding):
 * - `type`: dotted message name, the discriminator.
 * - `seq`: per-direction counter starting at 1, strictly increasing by 1,
 *   continuing across `session.resume`. Handshake messages (`session.start`,
 *   `session.resume`) and errors sent before a session exists use `seq: 0`
 *   and are outside the sequence. Binary media frames have their own
 *   per-stream counters and do not consume envelope `seq` numbers.
 * - `ts`: sender wall clock, epoch ms.
 * - `sessionId`: set on every message once `session.ready` has been sent/received.
 * - `ack`: optional highest `seq` received from the peer, letting it trim its replay buffer.
 * - `payload`: the type-specific body.
 */
export function envelope<const T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.object({
    type: z.literal(type),
    seq: Seq,
    ts: Timestamp,
    sessionId: Id.optional(),
    ack: Seq.optional(),
    payload,
  });
}

/** Envelope header fields without the payload, for generic routing and logging. */
export const EnvelopeHeader = z.object({
  type: z.string().min(1),
  seq: Seq,
  ts: Timestamp,
  sessionId: Id.optional(),
  ack: Seq.optional(),
});
export type EnvelopeHeader = z.infer<typeof EnvelopeHeader>;
