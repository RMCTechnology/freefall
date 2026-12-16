# @freefall/admin

Business admin console (FR-18, FR-19, FR-20): Vite + React + TypeScript, plain CSS, EN/TR.

```
pnpm --filter @freefall/admin dev        # http://localhost:5173
pnpm --filter @freefall/admin build      # typecheck + dist/
pnpm --filter @freefall/admin test
```

Sign in with a bearer token for an `owner` or `admin` seat (`GET /v1/me` verifies it). The token is kept in
`sessionStorage` only. The gateway must list the console origin in `FREEFALL_CORS_ORIGINS`.

Build-time options (all optional): `VITE_GATEWAY_URL` (default same origin), `VITE_INTERNAL_ADMIN=true` (shows
the gross-margin estimate), `VITE_PRICE_PER_SEAT_PENCE`, `VITE_COGS_PER_HOUR_PENCE`.

Notes: audit records are append-only, so "delete" in History & Audit acts on the signed-in admin's own session
history (`/v1/me/...`). Daily usage is derived from `session.ended` audit records. Recipes use the self-service
`/v1/me/recipes` API (shared scope on import).
