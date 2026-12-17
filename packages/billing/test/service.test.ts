import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  BillingError,
  InMemoryAccountDirectory,
  InMemoryUsageStore,
  SqliteUsageStore,
  UsageService,
  billingPeriod,
  marginAtFullUtilisation,
  marginReport,
} from "../src/index.ts";
import type { BillingAccount, RateCard, UsageStore } from "../src/index.ts";

const T0 = Date.UTC(2027, 0, 10, 9, 0, 0);
const MIN = 60_000;

function setup(account: BillingAccount, store: UsageStore = new InMemoryUsageStore(), rates?: RateCard) {
  let now = T0;
  const clock = { now: () => now };
  const svc = new UsageService({ store, accounts: new InMemoryAccountDirectory([account]), clock, graceMs: 30_000, ...(rates ? { rates } : {}) });
  return { svc, store, set: (t: number) => (now = t), clock };
}

const personal: BillingAccount = { workspaceId: "w1", plan: "personal", seats: 1 };

/** Run a session of `minutes` active time. */
async function session(svc: UsageService, id: string, user: string, ws: string, start: number, minutes: number) {
  await svc.startSession({ workspaceId: ws, userId: user, sessionId: id, at: start });
  return svc.stopSession(id, start + minutes * MIN);
}

describe.each([
  ["memory", () => new InMemoryUsageStore()],
  ["sqlite", () => new SqliteUsageStore(":memory:")],
])("UsageService (%s store)", (_name, makeStore) => {
  it("meters minutes, rounds up per session and reports a summary", async () => {
    const { svc, set } = setup(personal, makeStore());
    await svc.startSession({ workspaceId: "w1", userId: "u1", sessionId: "s1", at: T0 });
    await svc.applyEvent("s1", { type: "state", at: T0 + 90_000, state: "idle" });
    await svc.stopSession("s1", T0 + 5 * MIN);
    set(T0 + 6 * MIN);
    const sum = await svc.summary("w1", "u1");
    expect(sum.activeMinutes).toBeCloseTo(1.5);
    expect(sum.includedMinutes).toBe(600);
    expect(sum.percentUsed).toBeCloseTo((2 / 600) * 100);
  });

  it("emits 50% and 90% warnings once, then 100% exhausts with grace", async () => {
    const { svc, set } = setup(personal, makeStore());
    expect(await session(svc, "a", "u1", "w1", T0, 299)).toEqual([]);
    expect(await session(svc, "b", "u1", "w1", T0 + 400 * MIN, 1)).toEqual([50]);
    expect(await session(svc, "c", "u1", "w1", T0 + 500 * MIN, 5)).toEqual([]); // still >50, not repeated
    expect(await session(svc, "d", "u1", "w1", T0 + 600 * MIN, 235)).toEqual([90]);
    expect(await session(svc, "e", "u1", "w1", T0 + 900 * MIN, 59)).toEqual([]);
    const hit = T0 + 1000 * MIN;
    expect(await session(svc, "f", "u1", "w1", hit - 2 * MIN, 2)).toEqual([100]);
    expect(await session(svc, "g", "u1", "w1", hit + 5 * MIN, 1)).toEqual([]);

    set(hit + 10_000);
    const q = await svc.quotaStatus("w1", "u1");
    expect(q).toMatchObject({ state: "grace", allowNewAction: false, allowFinishCurrent: true, allowNewSession: false });
    set(hit + 60_000);
    expect((await svc.quotaStatus("w1", "u1")).state).toBe("blocked");
    expect((await svc.checkQuota("w1", "u1")).allowed).toBe(false);
    // another seat is unaffected on a per-seat plan
    expect((await svc.checkQuota("w1", "u2")).allowed).toBe(true);
  });

  it("restarts warnings and quota in the next period", async () => {
    const { svc, set } = setup(personal, makeStore());
    await session(svc, "a", "u1", "w1", T0, 330);
    const feb = Date.UTC(2027, 1, 2);
    set(feb);
    const sum = await svc.summary("w1", "u1");
    expect(sum.activeMinutes).toBe(0);
    expect(sum.warningsSent).toEqual([]);
    expect(await session(svc, "b", "u1", "w1", feb, 310)).toEqual([50]);
  });

  it("splits a session across the period rollover", async () => {
    const { svc, set } = setup(personal, makeStore());
    const start = Date.UTC(2027, 0, 31, 23, 50);
    await svc.startSession({ workspaceId: "w1", userId: "u1", sessionId: "s", at: start });
    await svc.stopSession("s", start + 20 * MIN);
    set(Date.UTC(2027, 0, 31, 23, 55));
    expect((await svc.summary("w1", "u1")).activeMinutes).toBe(10);
    set(Date.UTC(2027, 1, 1, 0, 5));
    expect((await svc.summary("w1", "u1")).activeMinutes).toBe(10);
  });

  it("pools Business minutes across seats with the 5-seat minimum", async () => {
    const biz: BillingAccount = { workspaceId: "wb", plan: "business", seats: 3 };
    const { svc, set } = setup(biz, makeStore());
    set(T0 + 30_000 * MIN);
    const sum = await svc.summary("wb");
    expect(sum.includedMinutes).toBe(5 * 40 * 60);
    // 6000 min = 50% of 12000 pooled, split across two users
    expect(await session(svc, "s1", "alice", "wb", T0, 3000)).toEqual([]);
    expect(await session(svc, "s2", "bob", "wb", T0 + 4000 * MIN, 3000)).toEqual([50]);
    const pooled = await svc.summary("wb");
    expect(pooled.percentUsed).toBeCloseTo(50);
    expect(pooled.seatId).toBeUndefined();
    // quota is shared: carol is blocked once pool is spent
    await session(svc, "s3", "alice", "wb", T0 + 8000 * MIN, 6000);
    expect((await svc.checkQuota("wb", "carol")).allowed).toBe(false);
    expect((await svc.summary("wb", "bob")).seatId).toBe("bob");
  });

  it("heartbeat mode credits capped gaps", async () => {
    const { svc } = setup(personal, makeStore());
    const hb = (at: number) => svc.recordActivity({ workspaceId: "w1", userId: "u1", sessionId: "h", at });
    await hb(T0);
    await hb(T0 + 20_000);
    await hb(T0 + 20_000 + 10 * MIN); // capped at 30s
    expect((await svc.summary("w1", "u1")).activeMinutes).toBeCloseTo(50_000 / MIN);
  });

  it("tracked sessions flush on recordActivity so warnings arrive mid-session", async () => {
    const { svc } = setup(personal, makeStore());
    await svc.startSession({ workspaceId: "w1", userId: "u1", sessionId: "long", at: T0 });
    expect(await svc.recordActivity({ workspaceId: "w1", userId: "u1", sessionId: "long", at: T0 + 299 * MIN })).toEqual([]);
    expect(await svc.recordActivity({ workspaceId: "w1", userId: "u1", sessionId: "long", at: T0 + 301 * MIN })).toEqual([50]);
  });

  it("developer plan is unlimited and never warns", async () => {
    const { svc } = setup({ workspaceId: "wd", plan: "developer", seats: 1 }, makeStore());
    expect(await session(svc, "s", "u", "wd", T0, 5000)).toEqual([]);
    expect((await svc.checkQuota("wd", "u")).allowed).toBe(true);
  });

  it("tracks COGS and reports margin per workspace", async () => {
    const rates: RateCard = {
      llm: { planner: { inputPer1MPence: 200, outputPer1MPence: 800, cachedInputPer1MPence: 20 } },
      defaultLlm: { inputPer1MPence: 100, outputPer1MPence: 400 },
      sttPerMinutePence: 0.5,
      ttsPer1kCharsPence: 1.5,
      visionPerFramePence: 0,
    };
    const { svc, set } = setup({ workspaceId: "wp", plan: "pro", seats: 1 }, makeStore(), rates);
    await session(svc, "s", "u", "wp", T0, 60);
    await svc.recordCost({ kind: "llm", sessionId: "s", workspaceId: "wp", userId: "u", at: T0, model: "planner", usage: { inputTokens: 1_000_000, outputTokens: 100_000, cachedInputTokens: 500_000 } });
    await svc.recordCost({ kind: "stt", sessionId: "s", workspaceId: "wp", userId: "u", at: T0, audioMs: 60 * MIN });
    await svc.recordCost({ kind: "tts", sessionId: "s", workspaceId: "wp", userId: "u", at: T0, characters: 2000 });
    await svc.recordCost({ kind: "raw", sessionId: "s", workspaceId: "wp", userId: "u", at: T0, pence: 1 });
    set(T0 + 70 * MIN);
    const r = await svc.margin("wp");
    // llm: 500k*200/1M=100 + 500k*20/1M=10 + 100k*800/1M=80 = 190; stt 30; tts 3; raw 1 => 224
    expect(r.cogsPence).toBeCloseTo(224);
    expect(r.activeHours).toBe(1);
    expect(r.cogsPerActiveHourPence).toBeCloseTo(224);
    expect(r.meetsCogsTarget).toBe(false);
  });
});

describe("misc", () => {
  it("rejects unknown workspaces and unpriced events", async () => {
    const { svc } = setup(personal);
    await expect(svc.summary("nope")).rejects.toBeInstanceOf(BillingError);
    await expect(svc.recordCost({ kind: "stt", sessionId: "s", workspaceId: "w1", userId: "u", at: T0, audioMs: 1 })).rejects.toBeInstanceOf(BillingError);
  });

  it("calculates margins against BRD targets", () => {
    const pro: BillingAccount = { workspaceId: "w", plan: "pro", seats: 1 };
    const ok = marginReport({ account: pro, activeMinutes: 40 * 60, cogsMicroPence: 40 * 60 * 0 + 40 * 70 * 1_000_000 }); // 70p/h
    expect(ok.revenuePence).toBe(7900);
    expect(ok.grossMargin).toBeCloseTo((7900 - 2800) / 7900);
    expect(ok.meetsBeta).toBe(true);
    expect(ok.meetsLaunch).toBe(true);
    expect(ok.meetsCogsTarget).toBe(true);
    const bad = marginReport({ account: pro, activeMinutes: 40 * 60, cogsMicroPence: 40 * 150 * 1_000_000 });
    expect(bad.meetsLaunch).toBe(false);
    expect(bad.meetsBeta).toBe(false);
    expect(bad.meetsCogsTarget).toBe(false);
    const dev = marginReport({ account: { workspaceId: "d", plan: "developer", seats: 1 }, activeMinutes: 100, cogsMicroPence: 100 * 1_000_000 });
    expect(dev.revenuePence).toBe(500);
    expect(dev.grossMargin).toBeCloseTo(0.8);
    expect(marginAtFullUtilisation("pro", 80)).toBeCloseTo(1 - 80 / 197.5);
    expect(marginAtFullUtilisation("enterprise", 80)).toBeUndefined();
  });
});

describe("usage store cost", () => {
  const business: BillingAccount = { workspaceId: "w1", plan: "business", seats: 5 };

  it("does not aggregate the workspace's usage for events that accrue no active time", async () => {
    const inner = new InMemoryUsageStore();
    let aggregates = 0;
    const store: UsageStore = {
      addSessionUsage: (d) => inner.addSessionUsage(d),
      aggregate: (q) => {
        aggregates++;
        return inner.aggregate(q);
      },
      recordWarning: (w) => inner.recordWarning(w),
      listWarnings: (q) => inner.listWarnings(q),
    };
    const { svc } = setup(business, store);
    await svc.startSession({ workspaceId: "w1", userId: "u1", sessionId: "s1", at: T0 });
    // listening -> thinking -> acting: all active, nothing to persist.
    await svc.applyEvent("s1", { type: "state", at: T0 + 1000, state: "thinking" });
    await svc.applyEvent("s1", { type: "state", at: T0 + 2000, state: "acting" });
    expect(aggregates).toBe(0);
    // Going idle closes the active segment: that one is persisted and evaluated.
    await svc.applyEvent("s1", { type: "state", at: T0 + 30_000, state: "idle" });
    expect(aggregates).toBe(1);
    expect((await inner.aggregate({ workspaceId: "w1", periodStart: billingPeriod(T0).start })).activeMs).toBe(30_000);
  });

  it("opens the SQLite usage store in WAL mode like the other stores (one fsync per commit instead of several)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-wal-"));
    try {
      const file = join(dir, "usage.db");
      const store = new SqliteUsageStore(file);
      const probe = new DatabaseSync(file);
      expect((probe.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal");
      probe.close();
      store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
