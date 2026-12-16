import { createHash } from "node:crypto";
import type { AuditRecord } from "@freefall/protocol";
import type { ChainedAudit } from "./types.ts";

/** `prevHash` of the first record of every workspace chain. */
export const GENESIS_HASH = "0".repeat(64);

/** Deterministic JSON: object keys sorted, `undefined` dropped. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  const parts: string[] = [];
  for (const key of Object.keys(value).sort()) {
    const v = (value as Record<string, unknown>)[key];
    if (v === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalJson(v)}`);
  }
  return `{${parts.join(",")}}`;
}

/** SHA-256 over the previous hash, the sequence number and the canonical record. */
export function computeEntryHash(prevHash: string, seq: number, record: AuditRecord): string {
  return createHash("sha256").update(`${prevHash}\n${seq}\n${canonicalJson(record)}`).digest("hex");
}

/** Link `record` after `prev` (or at the start of a chain). */
export function chainRecord(prev: ChainedAudit | undefined, record: AuditRecord): ChainedAudit {
  const seq = prev ? prev.seq + 1 : 1;
  const prevHash = prev ? prev.hash : GENESIS_HASH;
  return { seq, prevHash, hash: computeEntryHash(prevHash, seq, record), record };
}

export interface ChainProblem {
  seq: number;
  reason: "hash_mismatch" | "broken_link" | "sequence_gap" | "bad_genesis";
}

export interface ChainVerification {
  ok: boolean;
  /** Number of entries examined. */
  checked: number;
  /** First entry examined (the anchor after retention purges). */
  firstSeq?: number;
  lastSeq?: number;
  /** First problem found, if any. */
  broken?: ChainProblem;
}

/**
 * Verify a contiguous run of one workspace's chain. The first entry is the
 * anchor: its own hash is checked, its `prevHash` is trusted (it may point to
 * records removed by the retention purge) unless it is `seq` 1, which must
 * start at {@link GENESIS_HASH}.
 */
export function verifyChain(entries: Iterable<ChainedAudit>): ChainVerification {
  let prev: ChainedAudit | undefined;
  let checked = 0;
  let firstSeq: number | undefined;
  let lastSeq: number | undefined;
  for (const e of entries) {
    const fail = (reason: ChainProblem["reason"]): ChainVerification => ({
      ok: false,
      checked,
      ...(firstSeq !== undefined ? { firstSeq } : {}),
      ...(lastSeq !== undefined ? { lastSeq } : {}),
      broken: { seq: e.seq, reason },
    });
    if (prev) {
      if (e.seq !== prev.seq + 1) return fail("sequence_gap");
      if (e.prevHash !== prev.hash) return fail("broken_link");
    } else if (e.seq === 1 && e.prevHash !== GENESIS_HASH) {
      return fail("bad_genesis");
    }
    if (computeEntryHash(e.prevHash, e.seq, e.record) !== e.hash) return fail("hash_mismatch");
    firstSeq ??= e.seq;
    lastSeq = e.seq;
    checked++;
    prev = e;
  }
  return { ok: true, checked, ...(firstSeq !== undefined ? { firstSeq } : {}), ...(lastSeq !== undefined ? { lastSeq } : {}) };
}
