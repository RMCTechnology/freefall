import { describe, expect, it } from "vitest";
import { PACKAGE_NAME, PLANS, billableSeats, includedMinutes, periodSubscriptionRevenuePence } from "../src/index.ts";

describe("plans", () => {
  it("matches the BRD commercial model", () => {
    expect(PACKAGE_NAME).toBe("@freefall/billing");
    expect(PLANS.personal).toMatchObject({ pricePerSeatPence: 2500, includedMinutesPerSeat: 600 });
    expect(PLANS.pro).toMatchObject({ pricePerSeatPence: 7900, includedMinutesPerSeat: 2400 });
    expect(PLANS.pro.features.recipes).toBe(true);
    expect(PLANS.business).toMatchObject({ pricePerSeatPence: 5900, minSeats: 5, quotaScope: "workspace" });
    expect(PLANS.business.features.euOnlyProcessing).toBe(true);
    expect(PLANS.developer.pricePerActiveMinutePence).toBeGreaterThan(0);
  });

  it("applies seat minimums and overrides", () => {
    const biz = { workspaceId: "w", plan: "business" as const, seats: 2 };
    expect(billableSeats(biz)).toBe(5);
    expect(includedMinutes(biz)).toBe(12_000);
    expect(periodSubscriptionRevenuePence(biz)).toBe(29_500);
    const ent = { workspaceId: "e", plan: "enterprise" as const, seats: 50, includedMinutesOverride: 99, contractRevenuePence: 1000 };
    expect(includedMinutes(ent)).toBe(99);
    expect(periodSubscriptionRevenuePence(ent)).toBe(1000);
  });
});
