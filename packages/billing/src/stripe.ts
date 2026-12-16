import { PLANS } from "./plans.ts";
import type { BillingPlanId } from "./plans.ts";

/** A Stripe REST request, ready to send (form-encoded). Contains no secrets. */
export interface StripeRequest {
  method: "POST" | "GET" | "DELETE";
  /** Path starting with /v1. */
  path: string;
  /** Flattened form fields (Stripe's bracket notation for nesting). */
  form: Record<string, string>;
  /** Idempotency key header, when the call must be safe to retry. */
  idempotencyKey?: string;
}

/** Sends a built request. Implemented by the gateway with the secret key from env; mocked in tests. */
export interface StripeTransport {
  send(request: StripeRequest): Promise<{ status: number; body: unknown }>;
}

/** Stripe price ids per plan, supplied by configuration (env), never hard-coded. */
export interface StripePriceMap {
  prices: Partial<Record<BillingPlanId, string>>;
  /** Billing meter event name for developer usage, e.g. "active_minutes". */
  meterEventName: string;
}

/** Flatten nested objects/arrays into Stripe's `a[b][0]=c` form encoding. */
export function flattenForm(input: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (input === undefined || input === null) return out;
  if (Array.isArray(input)) {
    input.forEach((v, i) => flattenForm(v, `${prefix}[${i}]`, out));
  } else if (typeof input === "object") {
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) flattenForm(v, prefix ? `${prefix}[${k}]` : k, out);
  } else {
    out[prefix] = String(input);
  }
  return out;
}

/** URL-encode a form body. */
export function encodeForm(form: Record<string, string>): string {
  return Object.entries(form)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
}

/**
 * Thin Stripe adapter. The `build*` methods are pure and only produce request
 * payloads; `execute` forwards a request to an injected transport.
 */
export class StripeAdapter {
  constructor(
    private readonly config: StripePriceMap,
    private readonly transport?: StripeTransport,
  ) {}

  private priceFor(plan: BillingPlanId): string {
    const id = this.config.prices[plan];
    if (!id) throw new Error(`no Stripe price configured for plan ${plan}`);
    return id;
  }

  /** Checkout session for a subscription. Seats are clamped to the plan minimum. */
  buildCheckoutSession(input: {
    plan: Exclude<BillingPlanId, "developer" | "enterprise">;
    seats: number;
    workspaceId: string;
    customerId?: string;
    customerEmail?: string;
    successUrl: string;
    cancelUrl: string;
  }): StripeRequest {
    const seats = Math.max(PLANS[input.plan].minSeats, Math.floor(input.seats));
    return {
      method: "POST",
      path: "/v1/checkout/sessions",
      form: flattenForm({
        mode: "subscription",
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        customer: input.customerId,
        customer_email: input.customerId ? undefined : input.customerEmail,
        client_reference_id: input.workspaceId,
        line_items: [{ price: this.priceFor(input.plan), quantity: seats }],
        subscription_data: { metadata: { workspace_id: input.workspaceId, plan: input.plan } },
      }),
    };
  }

  /** Change the seat quantity of a subscription item (prorated). */
  buildSeatUpdate(input: { subscriptionItemId: string; plan: BillingPlanId; seats: number }): StripeRequest {
    return {
      method: "POST",
      path: `/v1/subscription_items/${encodeURIComponent(input.subscriptionItemId)}`,
      form: flattenForm({ quantity: Math.max(PLANS[input.plan].minSeats, Math.floor(input.seats)), proration_behavior: "create_prorations" }),
    };
  }

  /** Report billed active minutes for usage-based (developer) billing. The identifier makes retries idempotent. */
  buildUsageReport(input: { customerId: string; activeMinutes: number; at: number; identifier: string }): StripeRequest {
    return {
      method: "POST",
      path: "/v1/billing/meter_events",
      idempotencyKey: input.identifier,
      form: flattenForm({
        event_name: this.config.meterEventName,
        identifier: input.identifier,
        timestamp: Math.floor(input.at / 1000),
        payload: { stripe_customer_id: input.customerId, value: Math.max(0, Math.round(input.activeMinutes)) },
      }),
    };
  }

  /** Customer portal session for self-service invoices and cancellation. */
  buildPortalSession(input: { customerId: string; returnUrl: string }): StripeRequest {
    return { method: "POST", path: "/v1/billing_portal/sessions", form: flattenForm({ customer: input.customerId, return_url: input.returnUrl }) };
  }

  /** Send a built request through the injected transport. */
  async execute(request: StripeRequest): Promise<{ status: number; body: unknown }> {
    if (!this.transport) throw new Error("no Stripe transport configured");
    return this.transport.send(request);
  }
}
