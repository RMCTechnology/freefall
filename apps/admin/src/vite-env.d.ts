/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Gateway base URL; empty means same origin. */
  readonly VITE_GATEWAY_URL?: string;
  /** "true" enables internal-admin only views (gross margin). */
  readonly VITE_INTERNAL_ADMIN?: string;
  /** Price per seat per month in pence used for the margin estimate. */
  readonly VITE_PRICE_PER_SEAT_PENCE?: string;
  /** Blended cost of goods per active hour in pence used for the margin estimate. */
  readonly VITE_COGS_PER_HOUR_PENCE?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
