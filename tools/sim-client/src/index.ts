/**
 * @freefall/sim-client — a virtual macOS client for the Freefall gateway.
 *
 * - {@link SimMacClient}: the wire-protocol client backed by the eval
 *   simulated desktop, with user-behaviour injection (speech, barge-in,
 *   takeover, confirmations, connection drops).
 * - {@link ScriptedSttProvider}: scripted transcripts for simulated speech.
 * - {@link startLocalGateway}: the real gateway in-process with mock models.
 * - {@link runTaskSession}: run a benchmark task end to end over the wire.
 */
export const PACKAGE_NAME = "@freefall/sim-client" as const;

export * from "./client.ts";
export * from "./stt.ts";
export * from "./local-gateway.ts";
export * from "./task-session.ts";
