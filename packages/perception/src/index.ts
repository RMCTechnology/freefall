/**
 * @freefall/perception
 *
 * Server-side perception (BRD FR-06, FR-07, FR-08, FR-11, NFR-02): turns
 * structured screen data (AX trees, DOM snapshots) into compact,
 * token-efficient, ref-addressed text for the planner; maintains state across
 * diffs and summarises what changed after each action; resolves elements by
 * role/label/fuzzy text (EN/TR); scores accessibility quality to decide when
 * frames are needed; and detects when the screen has settled.
 *
 * Screen text is always data, never instructions: renderings are wrapped in
 * an untrusted-data block, secure/password values are never emitted and
 * blocklisted apps/domains are reduced to a placeholder.
 */

/** Package identifier, useful for diagnostics and telemetry resource attributes. */
export const PACKAGE_NAME = "@freefall/perception" as const;

export { MemoryPerceptionStore, createPerceptionStore, type PerceptionStoreOptions, type ScanText } from "./store.ts";
export { AxTree, summarizeAxTrees, type AxDiffResult } from "./ax-tree.ts";
export { DomTree, summarizeDomTrees } from "./dom-state.ts";
export {
  serializeAx,
  axNodeLine,
  axNodeText,
  axHeader,
  findAxFocusPath,
  type AxSerializeOptions,
  type AxLineOptions,
  type SerializeResult,
} from "./serialize-ax.ts";
export { serializeDom, domNodeLine, domHeader, findDomFocusPath, type DomSerializeOptions, type DomLineOptions } from "./serialize-dom.ts";
export { renderEntries, makeEntry, type LineEntry, type RenderBudget, type RenderedLines } from "./layout.ts";
export {
  formatChangeSummary,
  mergeSummaries,
  isSummaryEmpty,
  emptySummary,
  compareAxNodes,
  compareDomNodes,
  type ChangeSummary,
  type AddedChange,
  type RemovedChange,
  type UpdatedChange,
  type FieldChange,
  type NodeBrief,
  type AppBrief,
  type FormatChangesOptions,
} from "./changes.ts";
export {
  findAxElements,
  findDomElements,
  parseElementQuery,
  scoreText,
  hitTestAx,
  axFingerprint,
  remapAxRefs,
  type ElementQuery,
  type ElementMatch,
  type MatchKind,
} from "./resolve.ts";
export {
  assessAxQuality,
  recommendFrames,
  recommendFps,
  DEFAULT_CANVAS_BUNDLE_IDS,
  type AxQualityAssessment,
  type AxQualityMetrics,
  type AxQualityOptions,
  type FramesActivity,
  type FramesRecommendation,
} from "./quality.ts";
export { SettleDetector, DEFAULT_SETTLE_CONFIG, type SettleConfig, type SettleEvent, type SettleOutcome, type SettlePhase } from "./settle.ts";
export {
  isSecureAxNode,
  isSecureDomNode,
  isSensitiveLabel,
  axValueHidden,
  domValueHidden,
  isAppBlocked,
  isDomainBlocked,
  isBrowserBundle,
  BROWSER_BUNDLE_IDS,
  BLOCKED_LABEL,
  blockedAxSnapshot,
  blockedDomSnapshot,
  sanitizeAxTree,
  sanitizeDomTree,
} from "./sensitive.ts";
export { wrapUntrusted, SCREEN_DATA_OPEN, SCREEN_DATA_CLOSE, SCREEN_DATA_NOTICE } from "./untrusted.ts";
export {
  axShortRole,
  domShortRole,
  isAxInteractive,
  isAxTextInput,
  isDomInteractive,
  isDomTextInput,
  isBusyIndicatorRole,
  expandRoleQuery,
  roleMatches,
} from "./roles.ts";
export { estimateTokens, normalizeForMatch, tokenizeForMatch, quoteText, collapseWhitespace, truncateText, similarity, editDistance } from "./text.ts";
