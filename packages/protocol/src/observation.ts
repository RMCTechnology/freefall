/**
 * Observation model: what the client tells the server about the screen.
 *
 * The accessibility (AX) tree is the primary view (FR-06), the browser DOM is
 * primary for web pages (FR-11) and streamed JPEG frames are the fallback
 * (FR-07). All text captured here is untrusted screen data and must never be
 * treated as instructions by any consumer.
 */
import { z } from "zod";
import { AxRef, BundleId, DomRef, Id, Point, Rect, Timestamp } from "./common.ts";

/** Maximum characters of an AX/DOM value sent over the wire; longer values are truncated. */
export const MAX_VALUE_CHARS = 2000;
/** Maximum nodes in one AX snapshot before the client truncates (sets `truncated`). */
export const MAX_AX_NODES = 1500;
/** Maximum nodes in one DOM snapshot before the extension truncates. */
export const MAX_DOM_NODES = 2500;

/** The frontmost application and window the observation belongs to. */
export const AppContext = z.object({
  bundleId: BundleId,
  name: z.string(),
  pid: z.number().int().nonnegative(),
  windowTitle: z.string().optional(),
});
export type AppContext = z.infer<typeof AppContext>;

/**
 * One accessibility element.
 *
 * - `role`/`subrole` are raw AX roles such as `AXButton`, `AXTextField`.
 * - `label` is the best human label (AXTitle, else AXDescription, else the
 *   linked title element); `description` carries AXHelp/extra description.
 * - `value` is always stringified by the client (numbers, booleans `"0"/"1"`),
 *   truncated to {@link MAX_VALUE_CHARS} with `valueTruncated: true`.
 * - `secure: true` marks secure text fields; their `value` MUST be absent
 *   (redacted on device, NFR-07).
 * - `actions` are raw AX action names, e.g. `AXPress`, `AXShowMenu`.
 */
export interface AXNode {
  ref: AxRef;
  role: string;
  subrole?: string | undefined;
  label?: string | undefined;
  value?: string | undefined;
  valueTruncated?: boolean | undefined;
  description?: string | undefined;
  placeholder?: string | undefined;
  identifier?: string | undefined;
  frame: Rect;
  enabled: boolean;
  focused: boolean;
  selected?: boolean | undefined;
  expanded?: boolean | undefined;
  secure: boolean;
  actions: string[];
  children: AXNode[];
}

const AXNodeBase = z.object({
  ref: AxRef,
  role: z.string().min(1),
  subrole: z.string().optional(),
  label: z.string().optional(),
  value: z.string().max(MAX_VALUE_CHARS).optional(),
  valueTruncated: z.boolean().optional(),
  description: z.string().optional(),
  placeholder: z.string().optional(),
  identifier: z.string().optional(),
  frame: Rect,
  enabled: z.boolean(),
  focused: z.boolean(),
  selected: z.boolean().optional(),
  expanded: z.boolean().optional(),
  secure: z.boolean(),
  actions: z.array(z.string()),
  get children(): z.ZodArray<z.ZodType<AXNode>> {
    return z.array(AXNode);
  },
});

/** Zod schema for {@link AXNode}; rejects secure nodes that carry a value. */
export const AXNode: z.ZodType<AXNode> = AXNodeBase.refine((n) => !(n.secure && n.value !== undefined), {
  message: "secure AX nodes must not carry a value (redact on device)",
  path: ["value"],
}).meta({ id: "AXNode" });

/** A full accessibility snapshot of the focused app (or focused window). */
export const AXSnapshot = z.object({
  /** Client-allocated id; diffs reference it via `baseSnapshotId`. */
  snapshotId: Id,
  app: AppContext,
  focusedRef: AxRef.optional(),
  root: AXNode,
  capturedAt: Timestamp,
  /** True when the tree was cut at {@link MAX_AX_NODES} or a depth limit. */
  truncated: z.boolean(),
  nodeCount: z.number().int().nonnegative().optional(),
});
export type AXSnapshot = z.infer<typeof AXSnapshot>;

/** Partial update of an existing node: every field except `ref` and `children` is optional. */
export const AXNodePatch = AXNodeBase.omit({ ref: true, children: true }).partial();
export type AXNodePatch = z.infer<typeof AXNodePatch>;

/** One change in an {@link AXDiff}. */
export const AXChange = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add"),
    parentRef: AxRef,
    /** Insertion index among the parent's children; omitted = append. */
    index: z.number().int().nonnegative().optional(),
    node: AXNode,
  }),
  z.object({ op: z.literal("remove"), ref: AxRef }),
  z.object({ op: z.literal("update"), ref: AxRef, patch: AXNodePatch }),
]);
export type AXChange = z.infer<typeof AXChange>;

/**
 * Incremental change against a previous snapshot or diff. Diffs form a chain:
 * `baseSnapshotId` is the id of the previous snapshot or diff, `snapshotId`
 * the id of the state after applying this diff. If the server does not hold
 * the base it requests a full snapshot via `perception.request`.
 */
export const AXDiff = z.object({
  snapshotId: Id,
  baseSnapshotId: Id,
  app: AppContext.optional(),
  focusedRef: AxRef.optional(),
  changes: z.array(AXChange),
  capturedAt: Timestamp,
});
export type AXDiff = z.infer<typeof AXDiff>;

/**
 * One DOM element as exposed by the browser extension. Only meaningful
 * elements are included (interactive, labelled, landmark or text-bearing).
 * Password inputs never carry a value (`redacted: true`).
 */
export interface DomNode {
  ref: DomRef;
  tag: string;
  role?: string | undefined;
  name?: string | undefined;
  value?: string | undefined;
  href?: string | undefined;
  inputType?: string | undefined;
  rect: Rect;
  disabled?: boolean | undefined;
  checked?: boolean | undefined;
  editable?: boolean | undefined;
  focused?: boolean | undefined;
  redacted?: boolean | undefined;
  children: DomNode[];
}

const DomNodeBase = z.object({
  ref: DomRef,
  tag: z.string().min(1),
  role: z.string().optional(),
  name: z.string().optional(),
  value: z.string().max(MAX_VALUE_CHARS).optional(),
  href: z.string().optional(),
  inputType: z.string().optional(),
  rect: Rect,
  disabled: z.boolean().optional(),
  checked: z.boolean().optional(),
  editable: z.boolean().optional(),
  focused: z.boolean().optional(),
  redacted: z.boolean().optional(),
  get children(): z.ZodArray<z.ZodType<DomNode>> {
    return z.array(DomNode);
  },
});

/** Zod schema for {@link DomNode}; rejects password inputs that carry a value. */
export const DomNode: z.ZodType<DomNode> = DomNodeBase.refine(
  (n) => !((n.inputType ?? "").toLowerCase() === "password" && n.value !== undefined),
  { message: "password inputs must not carry a value (redact in the extension)", path: ["value"] },
).meta({ id: "DomNode" });

/** Browser the extension runs in. */
export const BrowserKind = z.enum(["chrome", "safari", "edge", "arc", "other"]);
export type BrowserKind = z.infer<typeof BrowserKind>;

/** Snapshot of one tab's document, produced by the browser extension. */
export const DomSnapshot = z.object({
  snapshotId: Id,
  browser: BrowserKind,
  tabId: z.number().int(),
  url: z.string(),
  title: z.string(),
  viewport: z.object({
    w: z.number().nonnegative(),
    h: z.number().nonnegative(),
    scrollX: z.number(),
    scrollY: z.number(),
    devicePixelRatio: z.number().positive().optional(),
  }),
  /** Screen position (global points) of the viewport's top-left, when known. */
  viewportOrigin: Point.optional(),
  root: DomNode,
  capturedAt: Timestamp,
  truncated: z.boolean(),
});
export type DomSnapshot = z.infer<typeof DomSnapshot>;

/**
 * Metadata for one JPEG frame. The JPEG bytes travel in a binary frame of kind
 * `VIDEO_JPEG` whose header `seq` equals `frameSeq`. Blocklisted app windows
 * and secure fields are masked on device before encoding (NFR-07).
 */
export const FrameMeta = z.object({
  frameSeq: z.number().int().nonnegative(),
  capturedAt: Timestamp,
  /** Encoded image size in pixels. */
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  /** Pixels per display point of the encoded image (after any downscaling). */
  scale: z.number().positive(),
  displayId: z.number().int().nonnegative(),
  /** Captured region in global display points. */
  region: Rect,
  app: AppContext.optional(),
  /** Regions (global points) that were masked before upload. */
  maskedRegions: z.array(Rect),
  byteLength: z.number().int().positive(),
  /** Fraction of pixels changed vs. the previous frame (0..1), drives event-driven capture. */
  changeRatio: z.number().min(0).max(1).optional(),
  /** Id of the `perception.request` that started this stream, if any. */
  requestId: Id.optional(),
});
export type FrameMeta = z.infer<typeof FrameMeta>;

/** What signal the client used to decide the screen has settled (FR-08). */
export const SettleSignal = z.enum(["ax", "frames", "dom", "timeout"]);
export type SettleSignal = z.infer<typeof SettleSignal>;

/**
 * Partial update of an existing DOM node: every field except `ref` and
 * `children` is optional. Absent fields are unchanged; fields that disappeared
 * are listed in {@link DomChange} `unset`.
 */
export const DomNodePatch = DomNodeBase.omit({ ref: true, children: true }).partial();
export type DomNodePatch = z.infer<typeof DomNodePatch>;

/** Names of {@link DomNode} fields that a DOM `update` change may clear. */
export const DomNodeField = z.enum([
  "role",
  "name",
  "value",
  "href",
  "inputType",
  "disabled",
  "checked",
  "editable",
  "focused",
  "redacted",
]);
export type DomNodeField = z.infer<typeof DomNodeField>;

/** One change in a {@link DomDiff}. Moves are expressed as `remove` + `add`. */
export const DomChange = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("add"),
    parentRef: DomRef,
    /** Insertion index among the parent's children; omitted = append. */
    index: z.number().int().nonnegative().optional(),
    node: DomNode,
  }),
  z.object({ op: z.literal("remove"), ref: DomRef }),
  z.object({
    op: z.literal("update"),
    ref: DomRef,
    patch: DomNodePatch,
    /** Fields that no longer apply (e.g. `checked` after unchecking is `false`, but `value` after redaction is unset). */
    unset: z.array(DomNodeField).optional(),
  }),
]);
export type DomChange = z.infer<typeof DomChange>;

/**
 * Incremental change to a tab's {@link DomSnapshot}, produced by the browser
 * extension from MutationObserver activity. Same chaining rules as
 * {@link AXDiff}: `baseSnapshotId` is the previous snapshot or diff id.
 */
export const DomDiff = z.object({
  snapshotId: Id,
  baseSnapshotId: Id,
  tabId: z.number().int(),
  /** Present when the URL changed (same-document navigation). */
  url: z.string().optional(),
  /** Present when the title changed. */
  title: z.string().optional(),
  viewport: DomSnapshot.shape.viewport.optional(),
  changes: z.array(DomChange),
  capturedAt: Timestamp,
  /** True when the resulting tree was cut at the node limit. */
  truncated: z.boolean().optional(),
});
export type DomDiff = z.infer<typeof DomDiff>;
