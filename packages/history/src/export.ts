import { AuditRecord } from "@freefall/protocol";
import { computeEntryHash } from "./chain.ts";
import type { ChainedAudit } from "./types.ts";

/** Column order of the CSV audit export. */
export const AUDIT_CSV_COLUMNS = [
  "seq",
  "id",
  "at",
  "isoTime",
  "workspaceId",
  "userId",
  "sessionId",
  "kind",
  "actor",
  "summary",
  "actionId",
  "actionType",
  "actionClass",
  "riskCategory",
  "bundleId",
  "metadata",
  "prevHash",
  "hash",
] as const;

/** One JSONL line: the AuditRecord fields plus a `_chain` object with seq/prevHash/hash. */
export function auditToJsonlLine(e: ChainedAudit): string {
  return `${JSON.stringify({ ...e.record, _chain: { seq: e.seq, prevHash: e.prevHash, hash: e.hash } })}\n`;
}

/** RFC 4180 escaping, plus a leading apostrophe on cells a spreadsheet could execute as a formula. */
export function csvEscape(value: string): string {
  let v = value;
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** CSV header line including the trailing newline. */
export function auditCsvHeader(): string {
  return `${AUDIT_CSV_COLUMNS.join(",")}\r\n`;
}

/** One CSV row including the trailing CRLF. `metadata` is a JSON string. */
export function auditToCsvRow(e: ChainedAudit): string {
  const r = e.record;
  const cells: string[] = [
    String(e.seq),
    r.id,
    String(r.at),
    new Date(r.at).toISOString(),
    r.workspaceId,
    r.userId ?? "",
    r.sessionId ?? "",
    r.kind,
    r.actor,
    r.summary,
    r.actionId ?? "",
    r.actionType ?? "",
    r.actionClass ?? "",
    r.riskCategory ?? "",
    r.bundleId ?? "",
    JSON.stringify(r.metadata ?? {}),
    e.prevHash,
    e.hash,
  ];
  return `${cells.map(csvEscape).join(",")}\r\n`;
}

export interface ExportVerification {
  ok: boolean;
  /** Lines whose own hash was recomputed. */
  checked: number;
  /** Number of places where sequence numbers skip (expected for filtered exports). */
  gaps: number;
  errors: { line: number; seq?: number; reason: string }[];
}

/**
 * Verify a JSONL audit export offline. Every line's hash is recomputed from
 * its record and `prevHash`; consecutive lines must link. Gaps in the
 * sequence (from user/date filters) are counted but are not errors, since the
 * filtered-out records are simply absent.
 */
export function verifyJsonlExport(jsonl: string): ExportVerification {
  const result: ExportVerification = { ok: true, checked: 0, gaps: 0, errors: [] };
  let prev: { seq: number; hash: string } | undefined;
  const lines = jsonl.split("\n");
  lines.forEach((raw, i) => {
    if (raw.trim() === "") return;
    const line = i + 1;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      result.errors.push({ line, reason: "invalid_json" });
      return;
    }
    const { _chain, ...rest } = parsed;
    const chain = _chain as { seq?: unknown; prevHash?: unknown; hash?: unknown } | undefined;
    const rec = AuditRecord.safeParse(rest);
    if (!chain || typeof chain.seq !== "number" || typeof chain.prevHash !== "string" || typeof chain.hash !== "string" || !rec.success) {
      result.errors.push({ line, reason: "malformed" });
      return;
    }
    const { seq, prevHash, hash } = chain as { seq: number; prevHash: string; hash: string };
    if (computeEntryHash(prevHash, seq, rec.data) !== hash) {
      result.errors.push({ line, seq, reason: "hash_mismatch" });
    }
    if (prev) {
      if (seq <= prev.seq) result.errors.push({ line, seq, reason: "sequence_not_increasing" });
      else if (seq === prev.seq + 1 && prevHash !== prev.hash) result.errors.push({ line, seq, reason: "broken_link" });
      else if (seq > prev.seq + 1) result.gaps++;
    }
    result.checked++;
    prev = { seq, hash };
  });
  result.ok = result.errors.length === 0;
  return result;
}
