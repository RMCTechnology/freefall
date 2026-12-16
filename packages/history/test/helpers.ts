import type { AuditRecord, SessionLogEntry, SessionSummary } from "@freefall/protocol";
import type { Clock } from "@freefall/protocol";

export const DAY = 86_400_000;
export const T0 = Date.UTC(2026, 0, 1);

export class FakeClock implements Clock {
  constructor(public t = T0) {}
  now(): number {
    return this.t;
  }
}

let n = 0;
export function entry(over: Partial<SessionLogEntry> = {}): SessionLogEntry {
  return { id: `e${++n}`, sessionId: "s1", workspaceId: "w1", userId: "u1", at: T0, kind: "instruction", text: "open mail", ...over };
}

export function summary(over: Partial<SessionSummary> = {}): SessionSummary {
  return { sessionId: "s1", workspaceId: "w1", userId: "u1", startedAt: T0, activeMinutes: 1, title: "t", actionCount: 0, outcome: "completed", ...over };
}

export function auditRec(over: Partial<AuditRecord> = {}): Omit<AuditRecord, "id" | "at" | "metadata"> & { at?: number } {
  return { workspaceId: "w1", userId: "u1", kind: "action.executed", actor: "agent", summary: "click", ...over } as never;
}
