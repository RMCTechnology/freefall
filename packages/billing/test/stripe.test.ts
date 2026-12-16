import { describe, expect, it } from "vitest";
import { StripeAdapter, encodeForm, flattenForm } from "../src/index.ts";

const adapter = new StripeAdapter({ prices: { pro: "price_pro", business: "price_biz" }, meterEventName: "active_minutes" });

describe("StripeAdapter", () => {
  it("flattens nested form data", () => {
    expect(flattenForm({ a: { b: [1, { c: "x" }] }, skip: undefined })).toEqual({ "a[b][0]": "1", "a[b][1][c]": "x" });
    expect(encodeForm({ "a[b]": "x y" })).toBe("a%5Bb%5D=x%20y");
  });

  it("builds a checkout session and enforces the Business seat minimum", () => {
    const req = adapter.buildCheckoutSession({ plan: "business", seats: 2, workspaceId: "w", customerEmail: "a@b.c", successUrl: "https://x/ok", cancelUrl: "https://x/no" });
    expect(req.path).toBe("/v1/checkout/sessions");
    expect(req.form["line_items[0][quantity]"]).toBe("5");
    expect(req.form["line_items[0][price]"]).toBe("price_biz");
    expect(req.form["customer_email"]).toBe("a@b.c");
    expect(req.form["client_reference_id"]).toBe("w");
  });

  it("builds usage reports with an idempotency key", () => {
    const req = adapter.buildUsageReport({ customerId: "cus_1", activeMinutes: 12.4, at: 1_700_000_000_500, identifier: "w:2027-01" });
    expect(req.idempotencyKey).toBe("w:2027-01");
    expect(req.form["payload[value]"]).toBe("12");
    expect(req.form["timestamp"]).toBe("1700000000");
  });

  it("fails clearly on missing prices and transport", async () => {
    expect(() => adapter.buildCheckoutSession({ plan: "personal", seats: 1, workspaceId: "w", successUrl: "a", cancelUrl: "b" })).toThrow(/no Stripe price/);
    await expect(adapter.execute(adapter.buildPortalSession({ customerId: "c", returnUrl: "r" }))).rejects.toThrow(/transport/);
    const sent: unknown[] = [];
    const a2 = new StripeAdapter({ prices: {}, meterEventName: "m" }, { send: async (r) => (sent.push(r), { status: 200, body: {} }) });
    await a2.execute(a2.buildPortalSession({ customerId: "c", returnUrl: "r" }));
    expect(sent).toHaveLength(1);
  });
});
