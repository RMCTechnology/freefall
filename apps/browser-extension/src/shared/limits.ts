/**
 * Local mirrors of `@freefall/protocol` limits used by the content script and
 * popup. Importing values from the protocol package would pull zod and every
 * schema into a script injected into each page; type-only imports are free.
 * `test/limits.test.ts` asserts these stay equal to the protocol constants.
 */

/** Mirrors `MAX_DOM_NODES`. */
export const MAX_DOM_NODES = 2500;
/** Mirrors `MAX_VALUE_CHARS`. */
export const MAX_VALUE_CHARS = 2000;
/** Mirrors `SETTLE_QUIET_MS`. */
export const SETTLE_QUIET_MS = 120;
/** Mirrors `SETTLE_TIMEOUT_MS`. */
export const SETTLE_TIMEOUT_MS = 3000;
