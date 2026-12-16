import { PLAN_INCLUDED_MINUTES } from "@freefall/protocol";
import type { PlanTier } from "@freefall/protocol";

/** Plan identifiers: the protocol tiers plus the usage-based developer SDK/MCP plan. */
export type BillingPlanId = PlanTier | "developer";

/** How a plan's included minutes are shared. */
export type QuotaScope = "seat" | "workspace" | "none";

/** Static commercial definition of a plan. All money is in integer pence (GBP). */
export interface PlanDefinition {
  id: BillingPlanId;
  name: string;
  /** Monthly price per seat in pence. 0 for contract / usage-based plans. */
  pricePerSeatPence: number;
  /** Minimum billable seats (Business: 5). */
  minSeats: number;
  /** Included active minutes per billable seat per period. 0 when usage-based. */
  includedMinutesPerSeat: number;
  /** Per-seat quota, one pooled quota per workspace, or no quota (usage-based). */
  quotaScope: QuotaScope;
  /** Usage-based price per active minute in pence (developer plan only). */
  pricePerActiveMinutePence?: number;
  /** Contract plans are priced off-platform. */
  contract: boolean;
  features: {
    recipes: boolean;
    adminConsole: boolean;
    euOnlyProcessing: boolean;
    sso: boolean;
  };
}

/**
 * Plan catalogue from the BRD "Commercial model". All prices are draft and
 * must be validated with design partners; they are data, not logic.
 */
export const PLANS: Readonly<Record<BillingPlanId, PlanDefinition>> = {
  personal: {
    id: "personal",
    name: "Personal",
    pricePerSeatPence: 2500,
    minSeats: 1,
    includedMinutesPerSeat: PLAN_INCLUDED_MINUTES.personal,
    quotaScope: "seat",
    contract: false,
    features: { recipes: false, adminConsole: false, euOnlyProcessing: false, sso: false },
  },
  pro: {
    id: "pro",
    name: "Pro",
    pricePerSeatPence: 7900,
    minSeats: 1,
    includedMinutesPerSeat: PLAN_INCLUDED_MINUTES.pro,
    quotaScope: "seat",
    contract: false,
    features: { recipes: true, adminConsole: false, euOnlyProcessing: false, sso: false },
  },
  business: {
    id: "business",
    name: "Business",
    pricePerSeatPence: 5900,
    minSeats: 5,
    includedMinutesPerSeat: PLAN_INCLUDED_MINUTES.business,
    quotaScope: "workspace",
    contract: false,
    features: { recipes: true, adminConsole: true, euOnlyProcessing: true, sso: false },
  },
  enterprise: {
    id: "enterprise",
    name: "Enterprise",
    pricePerSeatPence: 0,
    minSeats: 1,
    includedMinutesPerSeat: PLAN_INCLUDED_MINUTES.enterprise,
    quotaScope: "workspace",
    contract: true,
    features: { recipes: true, adminConsole: true, euOnlyProcessing: true, sso: true },
  },
  developer: {
    id: "developer",
    name: "Developer SDK / MCP",
    pricePerSeatPence: 0,
    minSeats: 1,
    includedMinutesPerSeat: 0,
    quotaScope: "none",
    pricePerActiveMinutePence: 5,
    contract: false,
    features: { recipes: false, adminConsole: false, euOnlyProcessing: false, sso: false },
  },
};

/** A workspace's billing state, supplied by the account directory. */
export interface BillingAccount {
  workspaceId: string;
  plan: BillingPlanId;
  /** Seats purchased (Business is billed for at least `minSeats`). */
  seats: number;
  /** Day of month (1-28, UTC) the billing period starts on. Default 1. */
  periodAnchorDay?: number;
  /** Contract override for total included minutes per period (enterprise). */
  includedMinutesOverride?: number;
  /** Contract override for revenue per period in pence (enterprise). */
  contractRevenuePence?: number;
}

/** Looks up billing accounts. */
export interface AccountDirectory {
  getAccount(workspaceId: string): Promise<BillingAccount | undefined>;
}

/** Simple in-memory directory, handy for tests and single-node deployments. */
export class InMemoryAccountDirectory implements AccountDirectory {
  private readonly accounts = new Map<string, BillingAccount>();

  constructor(accounts: readonly BillingAccount[] = []) {
    for (const a of accounts) this.accounts.set(a.workspaceId, a);
  }

  set(account: BillingAccount): void {
    this.accounts.set(account.workspaceId, account);
  }

  async getAccount(workspaceId: string): Promise<BillingAccount | undefined> {
    return this.accounts.get(workspaceId);
  }
}

/** Seats that are actually billed (applies the plan minimum). */
export function billableSeats(account: BillingAccount): number {
  return Math.max(PLANS[account.plan].minSeats, Math.floor(account.seats));
}

/** Total included minutes of the quota scope for an account. Per-seat plans give one seat's allowance. */
export function includedMinutes(account: BillingAccount): number {
  const plan = PLANS[account.plan];
  if (plan.quotaScope === "none") return 0;
  if (account.includedMinutesOverride !== undefined) return account.includedMinutesOverride;
  if (plan.quotaScope === "workspace") return plan.includedMinutesPerSeat * billableSeats(account);
  return plan.includedMinutesPerSeat;
}

/** Recurring revenue for one period in pence, excluding usage-based revenue. */
export function periodSubscriptionRevenuePence(account: BillingAccount): number {
  const plan = PLANS[account.plan];
  if (plan.contract) return account.contractRevenuePence ?? 0;
  return plan.pricePerSeatPence * billableSeats(account);
}
