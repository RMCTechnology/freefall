/**
 * Shared primitives used across every Freefall contract.
 *
 * Conventions (binding):
 * - Timestamps are Unix epoch milliseconds (integer, UTC).
 * - Durations are milliseconds unless the field name says otherwise.
 * - Screen geometry is in global display points: origin at the top-left of the
 *   primary display, y grows downwards (the macOS Accessibility convention).
 *   DOM geometry is in CSS pixels relative to the tab viewport.
 * - Object schemas strip unknown keys on parse so that newer peers can add
 *   optional fields without breaking older ones.
 */
import { z } from "zod";

/** Wire protocol version spoken by this package. Major bumps are breaking. */
export const PROTOCOL_VERSION = "1.0" as const;

/** Unix epoch milliseconds. */
export const Timestamp = z.number().int().nonnegative().describe("Unix epoch milliseconds (UTC)");
export type Timestamp = z.infer<typeof Timestamp>;

/** Non-negative duration in milliseconds. */
export const DurationMs = z.number().nonnegative().describe("Duration in milliseconds");
export type DurationMs = z.infer<typeof DurationMs>;

/** Generic opaque identifier (session ids, action ids, request ids, ...). */
export const Id = z.string().min(1).max(128);
export type Id = z.infer<typeof Id>;

/** Per-direction message sequence number; starts at 1 for a session and survives resume. */
export const Seq = z.number().int().nonnegative();
export type Seq = z.infer<typeof Seq>;

/**
 * Locale requested by the client. `auto` lets the voice pipeline detect English
 * vs. Turkish per utterance (FR-04).
 */
export const Locale = z.enum(["en", "tr", "auto"]);
export type Locale = z.infer<typeof Locale>;

/** A concrete spoken/written language (never `auto`). */
export const Lang = z.enum(["en", "tr"]);
export type Lang = z.infer<typeof Lang>;

/** Session mode: `act` operates the computer, `teach` only draws overlays (FR-15). */
export const SessionMode = z.enum(["act", "teach"]);
export type SessionMode = z.infer<typeof SessionMode>;

/** A point in global display points (or CSS pixels for DOM-relative contexts). */
export const Point = z.object({
  x: z.number(),
  y: z.number(),
});
export type Point = z.infer<typeof Point>;

/** An axis-aligned rectangle: top-left corner plus width and height. */
export const Rect = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number().nonnegative(),
  h: z.number().nonnegative(),
});
export type Rect = z.infer<typeof Rect>;

/** macOS bundle identifier, e.g. `com.apple.mail`. */
export const BundleId = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[A-Za-z0-9][A-Za-z0-9.\-_]*$/, "invalid bundle identifier");
export type BundleId = z.infer<typeof BundleId>;

/**
 * Stable short reference to an accessibility element, e.g. `e42`.
 * Refs are allocated by the client, are unique within a session and stay
 * stable for the same underlying element across snapshots (best effort).
 */
export const AxRef = z.string().regex(/^e[0-9]+$/, "AX refs look like e42");
export type AxRef = z.infer<typeof AxRef>;

/**
 * Stable short reference to a DOM element, e.g. `d17`, allocated by the
 * browser extension and unique within a tab for the life of the document.
 */
export const DomRef = z.string().regex(/^d[0-9]+$/, "DOM refs look like d17");
export type DomRef = z.infer<typeof DomRef>;

/** Flat, content-free attribute bag used by telemetry and audit metadata. */
export const Attributes = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));
export type Attributes = z.infer<typeof Attributes>;
