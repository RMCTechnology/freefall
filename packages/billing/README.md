# @freefall/billing

Usage metering by active minute, plan catalogue, quotas and Stripe request building (BRD FR-19). Implements the `UsageMeter` port from `@freefall/protocol`.

| Module | Purpose |
| --- | --- |
| `plans.ts` | Plan catalogue from the BRD (Personal, Pro, Business, Enterprise, Developer SDK/MCP) in integer pence; all prices are draft |
| `meter.ts` | `SessionMeter`: turns agent state changes into billable active time (`BILLABLE_AGENT_STATES`, 1 s minimum, rounded to minutes) |
| `service.ts` | `UsageService`: session trackers, quota status (`ok`, `warning`, `grace`, `blocked`), 50 %, 90 % and 100 % warnings (once per scope and period, persisted), hard stop with a grace window, COGS recording |
| `period.ts` | Billing periods |
| `store.ts` | `UsageStore`: `InMemoryUsageStore`, `SqliteUsageStore` |
| `cogs.ts` | Cost-of-goods and gross-margin calculation against a rate card |
| `stripe.ts` | Builders for Stripe REST requests (`StripeRequest`, `StripeTransport`, price map from configuration) |

Quota scope: Personal and Pro are per seat, Business and Enterprise are pooled per workspace, Developer is usage-billed.

The gateway wires `UsageService` for metering, quotas and `GET /v1/workspaces/:id/usage`. **Stripe is not wired into the gateway**: the request builders are tested but nothing sends them, so checkout, invoicing and subscription sync are not implemented. Stripe price ids and keys must come from configuration and the environment.

```sh
pnpm --filter @freefall/billing test
```
