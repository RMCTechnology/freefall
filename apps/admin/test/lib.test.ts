import { describe, expect, it } from "vitest";
import { STRINGS, translate } from "../src/i18n.tsx";
import { isAtLeastAsStrict, listOverlap, parseBundleId, validateConfirmation } from "../src/lib/policy.ts";
import { configResidency } from "../src/lib/residency.ts";
import { estimateMargin, quotaLevel, usageByDay } from "../src/lib/usage.ts";

describe("confirmation policy", () => {
  it("orders strictness: explicit beats countdown, longer beats shorter", () => {
    expect(isAtLeastAsStrict("explicit", 3, { mode: "countdown", seconds: 10 })).toBe(true);
    expect(isAtLeastAsStrict("countdown", 5, { mode: "countdown", seconds: 3 })).toBe(true);
    expect(isAtLeastAsStrict("countdown", 2, { mode: "countdown", seconds: 3 })).toBe(false);
    expect(isAtLeastAsStrict("countdown", 30, { mode: "explicit", seconds: 3 })).toBe(false);
  });
  it("flags weaker overrides, duplicates and a too-short default", () => {
    const issues = validateConfirmation({
      defaultMode: "explicit",
      defaultSeconds: 3,
      overrides: [
        { riskCategory: "send", mode: "countdown", seconds: 10 },
        { riskCategory: "send", mode: "explicit", seconds: 3 },
      ],
    });
    expect(issues.map((i) => i.key)).toEqual(["confirm.overrideTooLax", "confirm.duplicateRisk"]);
    expect(validateConfirmation({ defaultMode: "countdown", defaultSeconds: 1, overrides: [] })[0]?.key).toBe("confirm.defaultTooLax");
    expect(validateConfirmation({ defaultMode: "countdown", defaultSeconds: 3, overrides: [{ riskCategory: "delete", mode: "explicit", seconds: 3 }] })).toEqual([]);
  });
});

describe("bundle ids and lists", () => {
  it("validates bundle identifiers", () => {
    expect(parseBundleId(" com.apple.mail ")).toEqual({ ok: true, value: "com.apple.mail" });
    expect(parseBundleId("not valid!").ok).toBe(false);
    expect(parseBundleId("").ok).toBe(false);
  });
  it("finds apps on both lists", () => {
    expect(listOverlap(["com.A", "com.b"], ["COM.a"])).toEqual(["com.A"]);
  });
});

describe("usage helpers", () => {
  it("raises warnings at 50 and 90 percent and exhausts at 100", () => {
    expect(quotaLevel(49.9)).toBe("ok");
    expect(quotaLevel(50)).toBe("warn50");
    expect(quotaLevel(90)).toBe("warn90");
    expect(quotaLevel(100)).toBe("exhausted");
    expect(quotaLevel(10, true)).toBe("exhausted");
  });
  it("groups session-end records by UTC day", () => {
    const rec = (at: number, actionCount: number) => ({ id: String(at), workspaceId: "w", at, kind: "session.ended" as const, actor: "system" as const, summary: "x", metadata: { actionCount } });
    const days = usageByDay([rec(Date.UTC(2026, 11, 1, 23), 2), rec(Date.UTC(2026, 11, 1, 1), 3), rec(Date.UTC(2026, 11, 2, 1), 1), { ...rec(5, 9), kind: "session.started" as const }]);
    expect(days).toEqual([
      { day: "2026-12-02", sessions: 1, actions: 1 },
      { day: "2026-12-01", sessions: 2, actions: 5 },
    ]);
  });
  it("estimates gross margin against the BRD bands", () => {
    const base = { seats: 10, plan: "business" as const, pricePerSeatPence: 5900, cogsPerActiveHourPence: 80 };
    expect(estimateMargin({ ...base, activeMinutes: 600 }).band).toBe("launch");
    expect(estimateMargin({ ...base, activeMinutes: 600 * 60 }).band).toBe("below_beta");
    expect(estimateMargin({ ...base, seats: 0, activeMinutes: 1 }).band).toBe("n/a");
  });
});

describe("residency badge", () => {
  const ref = (over: object) => ({ provider: "p", model: "m", hosting: "cloud" as const, ...over });
  const cfg = (over: object) => ({ planner: ref(over), guard: ref(over), voice: ref(over) });
  it("is in_region only when every model is verified", () => {
    expect(configResidency(cfg({ region: "eu" }), "eu")).toBe("in_region");
    expect(configResidency(cfg({}), "eu")).toBe("unverified");
    expect(configResidency(cfg({ hosting: "on_prem", endpoint: "https://x.internal" }), "eu")).toBe("private");
    expect(configResidency({ ...cfg({ region: "eu" }), tts: ref({ region: "us" }) }, "eu")).toBe("unverified");
  });
});

describe("i18n", () => {
  it("has a Turkish string for every English key and interpolates", () => {
    expect(Object.keys(STRINGS.tr).sort()).toEqual(Object.keys(STRINGS.en).sort());
    for (const key of Object.keys(STRINGS.en) as (keyof typeof STRINGS.en)[]) expect(STRINGS.tr[key].trim()).not.toBe("");
    expect(translate("en", "seats.invited", { email: "a@b.co" })).toBe("Invitation created for a@b.co.");
    expect(translate("tr", "common.save")).toBe("Değişiklikleri kaydet");
  });
});
