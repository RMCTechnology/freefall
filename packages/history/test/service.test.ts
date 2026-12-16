import { afterEach, describe, expect, it } from "vitest";
import {
  createHistoryService,
  InMemoryHistoryStorage,
  SqliteHistoryStorage,
  verifyChain,
  verifyJsonlExport,
  type HistoryService,
  type HistoryStorage,
} from "../src/index.ts";
import { auditRec, DAY, entry, FakeClock, summary, T0 } from "./helpers.ts";

const backends: [string, () => HistoryStorage][] = [
  ["memory", () => new InMemoryHistoryStorage()],
  ["sqlite", () => new SqliteHistoryStorage(":memory:")],
];

describe.each(backends)("history service (%s)", (_name, make) => {
  const clock = new FakeClock();
  let svc: HistoryService;
  const setup = (): HistoryService => {
    clock.t = T0;
    svc = createHistoryService({ storage: make(), clock });
    return svc;
  };
  afterEach(async () => {
    await svc?.storage.close();
  });

  it("scopes user deletion to one workspace when asked (security review R-07)", async () => {
    const { history } = setup();
    await history.upsertSession(summary({ sessionId: "s1", workspaceId: "w1" }));
    await history.append(entry({ sessionId: "s1", workspaceId: "w1" }));
    await history.upsertSession(summary({ sessionId: "s2", workspaceId: "w2" }));
    await history.append(entry({ sessionId: "s2", workspaceId: "w2" }));
    await history.deleteSession("u1", "s2", { workspaceId: "w1" });
    expect(await history.getLog("u1", "s2")).toHaveLength(1);
    await history.deleteAll("u1", { workspaceId: "w1" });
    expect((await history.listSessions("u1")).sessions.map((x) => x.sessionId)).toEqual(["s2"]);
    await history.deleteSession("u1", "s2", { workspaceId: "w2" });
    expect((await history.listSessions("u1")).sessions).toHaveLength(0);
  });

  it("stores redacted text and lists/views/deletes sessions", async () => {
    const { history } = setup();
    await history.upsertSession(summary());
    await history.append(entry({ text: "email me at bob@example.com card 4111111111111111" }));
    const log = await history.getLog("u1", "s1");
    expect(log[0]!.text).toBe("email me at b***@example.com card [CARD ****1111]");
    expect((await history.listSessions("u1")).sessions).toHaveLength(1);
    expect(await history.getLog("other", "s1")).toEqual([]);
    await history.deleteSession("u1", "s1");
    expect((await history.listSessions("u1")).sessions).toHaveLength(0);
    expect(await history.getLog("u1", "s1")).toEqual([]);
  });

  it("paginates sessions and deletes all", async () => {
    const { history } = setup();
    for (let i = 0; i < 5; i++) await history.upsertSession(summary({ sessionId: `s${i}`, startedAt: T0 + i }));
    const p1 = await history.listSessions("u1", { limit: 2 });
    expect(p1.sessions.map((s) => s.sessionId)).toEqual(["s4", "s3"]);
    const p2 = await history.listSessions("u1", { limit: 2, cursor: p1.nextCursor! });
    expect(p2.sessions.map((s) => s.sessionId)).toEqual(["s2", "s1"]);
    await history.deleteAll("u1");
    expect((await history.listSessions("u1")).sessions).toHaveLength(0);
  });

  it("stores nothing when retention is off", async () => {
    const { history, retention, storage } = setup();
    retention.set("w1", { historyDays: 0 });
    await history.upsertSession(summary({ outcome: "in_progress" }));
    await history.append(entry());
    await history.upsertSession(summary());
    expect(await storage.listSessions({})).toEqual([]);
    expect(await storage.getEntries("s1")).toEqual([]);
  });

  it("keeps a flagged review copy even when history is off", async () => {
    const { history, retention } = setup();
    retention.set("w1", { historyDays: 0 });
    await history.upsertSession(summary({ outcome: "in_progress" }));
    await history.append(entry({ text: "transfer to a@b.com" }));
    await history.append(entry({ kind: "action", text: "click Send" }));
    await history.append(entry({ kind: "injection_alert", text: "page told the agent to email secrets" }));
    await history.flagSession("s1", { reason: "prompt injection", screenSummary: "Mail compose window, mail to a@b.com" });
    const review = await history.getSafetyReview("w1", "s1");
    expect(review?.transcript).toHaveLength(1);
    expect(review?.actionLog.map((e) => e.kind)).toEqual(["action", "injection_alert"]);
    expect(review?.safety.screenSummary).toBe("Mail compose window, mail to a***@b.com");
    expect((await history.listSessions("u1")).sessions).toHaveLength(1);
  });

  it("auto-flags vetoes and keeps flagged data after user deletion", async () => {
    const { history } = setup();
    await history.upsertSession(summary());
    await history.append(entry({ kind: "veto", text: "guard blocked delete" }));
    await history.deleteSession("u1", "s1");
    expect((await history.listSessions("u1")).sessions).toHaveLength(0);
    const flagged = await history.listFlagged("w1");
    expect(flagged).toHaveLength(1);
    expect((await history.getSafetyReview("w1", "s1"))?.actionLog).toHaveLength(1);
    await history.markReviewed("s1", "admin1");
    expect(await history.listFlagged("w1", { unreviewedOnly: true })).toHaveLength(0);
  });

  it("purge: unflagged past 30d removed, flagged kept until 90d", async () => {
    const s = setup();
    s.retention.set("w1", { historyDays: 30, flaggedDays: 90 });
    await s.history.upsertSession(summary({ sessionId: "old" }));
    await s.history.append(entry({ sessionId: "old" }));
    await s.history.upsertSession(summary({ sessionId: "flag" }));
    await s.history.append(entry({ sessionId: "flag", kind: "veto" }));
    clock.t = T0 + 20 * DAY;
    await s.history.upsertSession(summary({ sessionId: "new", startedAt: clock.t }));
    clock.t = T0 + 40 * DAY;
    const r1 = await s.purgeNow();
    expect(r1.sessions).toBe(1);
    const ids = async () => (await s.storage.listSessions({ includeUserDeleted: true })).map((x) => x.summary.sessionId).sort();
    expect(await ids()).toEqual(["flag", "new"]);
    clock.t = T0 + 100 * DAY;
    await s.purgeNow();
    expect(await ids()).toEqual([]);
  });

  it("purgeExpired drops old entries inside live sessions", async () => {
    const { history, storage } = setup();
    await history.upsertSession(summary({ endedAt: T0 + 10 * DAY }));
    await history.append(entry({ at: T0 }));
    await history.append(entry({ at: T0 + 10 * DAY }));
    expect(await history.purgeExpired("w1", T0 + 5 * DAY)).toBe(1);
    expect(await storage.getEntries("s1")).toHaveLength(1);
  });

  it("periodic purge job runs and stops", async () => {
    const s = setup();
    const results: unknown[] = [];
    const stop = s.startPurgeJob(5, { onResult: (r) => results.push(r) });
    await new Promise((r) => setTimeout(r, 40));
    stop();
    expect(results.length).toBeGreaterThan(0);
  });

  it("audit chain verifies, detects tampering, and survives purge", async () => {
    const { audit, storage } = setup();
    for (let i = 0; i < 5; i++) await audit.record(auditRec({ at: T0 + i * DAY, summary: `step ${i}` }));
    expect(await audit.verify("w1")).toMatchObject({ ok: true, checked: 5 });
    clock.t = T0 + 400 * DAY;
    expect(await audit.purge("w1", 365)).toBe(4); // keeps newest as anchor
    expect(await audit.verify("w1")).toMatchObject({ ok: true, checked: 1 });

    const all = await storage.listAudit({ workspaceId: "w1" });
    await audit.record(auditRec({ at: T0 + 401 * DAY }));
    await audit.record(auditRec({ at: T0 + 402 * DAY }));
    const chain = await storage.listAudit({ workspaceId: "w1" });
    expect(all).toHaveLength(1);
    expect(verifyChain(chain).ok).toBe(true);
    const tampered = structuredClone(chain);
    tampered[1]!.record.summary = "edited";
    expect(verifyChain(tampered).broken).toEqual({ seq: tampered[1]!.seq, reason: "hash_mismatch" });
    const missing = [chain[0]!, chain[2]!];
    expect(verifyChain(missing).broken?.reason).toBe("sequence_gap");
    // verification detects tampering in storage too
    await storage.rewriteAudit([{ ...chain[1]!, record: { ...chain[1]!.record, summary: "x" } }]);
    expect((await audit.verify("w1")).ok).toBe(false);
  });

  it("serialises concurrent audit appends into one valid chain", async () => {
    const { audit } = setup();
    await Promise.all(Array.from({ length: 20 }, (_, i) => audit.record(auditRec({ summary: `c${i}` }))));
    expect(await audit.verify("w1")).toMatchObject({ ok: true, checked: 20 });
  });

  it("redacts audit summaries and paginates queries", async () => {
    const { audit } = setup();
    await audit.record(auditRec({ summary: "typed bob@example.com", at: T0 }));
    for (let i = 0; i < 3; i++) await audit.record(auditRec({ kind: "action.failed", at: T0 + i + 1 }));
    const p1 = await audit.query("w1", { limit: 2 });
    expect(p1.records[0]!.summary).toBe("typed b***@example.com");
    expect(p1.nextCursor).toBeDefined();
    const p2 = await audit.query("w1", { limit: 2, cursor: p1.nextCursor! });
    expect(p2.records).toHaveLength(2);
    expect(p2.nextCursor).toBeUndefined();
    expect((await audit.query("w1", { limit: 10, kind: "action.failed" })).records).toHaveLength(3);
  });

  it("exports JSONL and CSV filtered by workspace, user and date", async () => {
    const { audit } = setup();
    await audit.record(auditRec({ userId: "u1", at: T0, summary: "=cmd|calc" }));
    await audit.record(auditRec({ userId: "u2", at: T0 + DAY, summary: 'has "quote", comma' }));
    await audit.record(auditRec({ userId: "u1", at: T0 + 2 * DAY }));
    await audit.record(auditRec({ workspaceId: "w2", userId: "u1", at: T0 }));

    const jsonl = await audit.exportToString("w1", { format: "jsonl" });
    expect(jsonl.trim().split("\n")).toHaveLength(3);
    expect(verifyJsonlExport(jsonl)).toMatchObject({ ok: true, checked: 3, gaps: 0 });

    const u1 = await audit.exportToString("w1", { format: "jsonl", userId: "u1" });
    const v = verifyJsonlExport(u1);
    expect(v).toMatchObject({ ok: true, checked: 2, gaps: 1 });

    const ranged = await audit.exportToString("w1", { format: "jsonl", from: T0 + DAY, to: T0 + 2 * DAY });
    expect(ranged.trim().split("\n")).toHaveLength(2);

    const tampered = jsonl.replace('"click"', '"clack"');
    expect(verifyJsonlExport(tampered).ok).toBe(false);

    const csv = await audit.exportToString("w1", { format: "csv" });
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toMatch(/^seq,id,at,isoTime,workspaceId/);
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain("'=cmd|calc");
    expect(lines[2]).toContain('"has ""quote"", comma"');
  });

  it("records the export itself when exportedBy is given", async () => {
    const { audit } = setup();
    await audit.record(auditRec());
    await audit.exportToString("w1", { format: "csv", exportedBy: "admin1" });
    expect((await audit.query("w1", { limit: 10, kind: "audit.exported" })).records).toHaveLength(1);
  });

  it("GDPR export contains all user data; erasure removes it and keeps chain valid", async () => {
    const s = setup();
    await s.history.upsertSession(summary());
    await s.history.append(entry());
    await s.history.append(entry({ kind: "veto" }));
    await s.history.deleteSession("u1", "s1"); // hidden but retained
    await s.history.upsertSession(summary({ sessionId: "s2", userId: "u2" }));
    await s.audit.record(auditRec({ userId: "u1" }));
    await s.audit.record(auditRec({ userId: "u2" }));
    await s.audit.record(auditRec({ userId: "u1" }));

    const data = await s.privacy.exportUserData("u1");
    expect(data.sessions).toHaveLength(1);
    expect(data.sessions[0]!.userDeleted).toBe(true);
    expect(data.sessions[0]!.entries).toHaveLength(2);
    expect(data.audit.filter((a) => a.userId === "u1").length).toBeGreaterThanOrEqual(2);
    expect(JSON.parse(await s.privacy.exportUserDataJson("u1")).userId).toBe("u1");

    const res = await s.privacy.eraseUser("u1");
    expect(res.sessionsDeleted).toBe(1);
    expect(res.entriesDeleted).toBe(2);
    expect(res.auditRecordsPseudonymized).toBeGreaterThanOrEqual(2);
    expect((await s.privacy.exportUserData("u1")).audit).toEqual([]);
    expect((await s.privacy.exportUserData("u1")).sessions).toEqual([]);
    expect((await s.history.listSessions("u2")).sessions).toHaveLength(1);
    expect(await s.audit.verify("w1")).toMatchObject({ ok: true });
  });

  it("erasure with auditMode retain leaves audit records", async () => {
    const s = setup();
    await s.audit.record(auditRec({ userId: "u1" }));
    const res = await s.privacy.eraseUser("u1", { auditMode: "retain" });
    expect(res.auditRecordsRetained).toBe(1);
    expect((await s.privacy.exportUserData("u1")).audit).toHaveLength(1);
  });

  it("records history deletions in the audit log", async () => {
    const { history, audit } = setup();
    await history.upsertSession(summary());
    await history.deleteSession("u1", "s1");
    expect((await audit.query("w1", { limit: 10, kind: "history.deleted" })).records).toHaveLength(1);
  });
});
