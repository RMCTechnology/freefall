# @freefall/recipes

Save a completed task as a reusable, parameterised recipe and run it again by name (BRD FR-16).

| Module | Purpose |
| --- | --- |
| `trace.ts`, `extract.ts`, `entities.ts` | Turn a session's action trace into a recipe; detect values that should become parameters |
| `template.ts`, `validate.ts` | Parameter templating, validation, import and export |
| `risk.ts` | Mark steps by risk so replay keeps confirmations |
| `plan.ts`, `resolver.ts` | Replay planning: re-resolve selectors against the live screen, fall back to the planner when a step no longer matches |
| `match.ts` | Match a spoken name to a recipe |
| `store.ts`, `sqlite-store.ts` | `InMemoryRecipeStore`, `SqliteRecipeStore` (versioned) |
| `service.ts` | `RecipeService`: save, list, run, delete, import and export, plan entitlement (`defaultPlanEntitlement`: Pro, Business, Enterprise) |

Rules worth knowing:

- Recipes are available on Pro, Business and Enterprise; Personal gets `RecipeEntitlementError`.
- Publishing a shared recipe (`scope: "shared"`) requires an owner or admin actor (`RecipePermissionError` otherwise; security review R-04).
- A replayed recipe is not a shortcut around safety: every step still passes the action gate and confirmations, and the gateway scans the recipe's stored text for prompt injection before each run (`services/gateway/src/recipes.ts`).

```sh
pnpm --filter @freefall/recipes test
```
