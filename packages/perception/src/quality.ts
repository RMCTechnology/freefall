/**
 * Accessibility-quality scoring (FR-07): decide when an app's AX data is too
 * poor to act on (few labelled controls, canvas-dominated window) so the
 * gateway should request frame streaming, and at what rate (2–10 fps,
 * event-driven).
 */
import type { AXNode } from "@freefall/protocol";
import { MAX_FPS, MIN_FPS } from "@freefall/protocol";
import { intersectRect, isEmptyRect, rectArea } from "./geometry.ts";
import { isAxInteractive, isAxOpaqueRole, isAxTextInput, isAxTextRole } from "./roles.ts";

/** Raw measurements of one AX tree. */
export interface AxQualityMetrics {
  /** Visible nodes considered. */
  nodeCount: number;
  interactiveCount: number;
  /** Interactive elements with a usable name (label, description or placeholder). */
  labelledInteractiveCount: number;
  /** Static text / headings with text. */
  textCount: number;
  /** Fraction (0..1) of the window covered by opaque, childless elements (canvas, video, game views). */
  canvasRatio: number;
  /** Ref of the largest opaque element, if any. */
  largestOpaqueRef?: string | undefined;
}

/** Quality assessment of one AX tree. */
export interface AxQualityAssessment {
  /** 0 (unusable) .. 1 (rich). */
  score: number;
  metrics: AxQualityMetrics;
  /** The window is dominated by an opaque canvas-like element. */
  canvasDominant: boolean;
  /** The app is on the known-canvas list. */
  knownCanvasApp: boolean;
}

/** Tuning for {@link assessAxQuality} and {@link recommendFrames}. */
export interface AxQualityOptions {
  /** Labelled controls (+ text/4) needed for full structure credit (default 6). */
  minUsefulNodes?: number | undefined;
  /** Start streaming below this score (default 0.4). */
  startThreshold?: number | undefined;
  /** Stop streaming only above this score (hysteresis, default 0.55). */
  stopThreshold?: number | undefined;
  /** Canvas coverage at which the app counts as canvas-dominant (default 0.5). */
  canvasRatioThreshold?: number | undefined;
  /** Bundle ids always treated as canvas apps. */
  canvasBundleIds?: readonly string[] | undefined;
}

/** Apps whose main content is a canvas with no AX structure. */
export const DEFAULT_CANVAS_BUNDLE_IDS: readonly string[] = ["com.figma.Desktop"];

/** Activity signals that raise the event-driven frame rate. */
export interface FramesActivity {
  /** Latest frame-diff ratio (0..1) reported by the client. */
  frameChangeRatio?: number | undefined;
  /** Agent actions in the last minute. */
  actionsPerMinute?: number | undefined;
  /** The agent is currently executing actions in this app. */
  agentActing?: boolean | undefined;
}

/** What the gateway should do about frame streaming. */
export interface FramesRecommendation {
  needsFrames: boolean;
  /** Recommended fps within [MIN_FPS, MAX_FPS] when `needsFrames`, else 0. */
  fps: number;
  /** Matches `perception.request frames.start` `reason`. */
  reason?: "poor_accessibility" | "canvas_app" | undefined;
  score: number;
  /** Short human-readable explanation (no screen content). */
  explanation: string;
  metrics?: AxQualityMetrics | undefined;
}

function hasName(node: AXNode): boolean {
  return (
    (node.label !== undefined && node.label.trim() !== "") ||
    (node.description !== undefined && node.description.trim() !== "") ||
    (node.placeholder !== undefined && node.placeholder.trim() !== "") ||
    (isAxTextInput(node) && node.identifier !== undefined && node.identifier !== "")
  );
}

/** Pick the content window area: the root if it is a window, else the largest window child. */
function windowRect(root: AXNode): AXNode["frame"] | undefined {
  if (!isEmptyRect(root.frame) && root.role !== "AXApplication") return root.frame;
  let best: AXNode["frame"] | undefined;
  for (const c of root.children) {
    if ((c.role === "AXWindow" || c.role === "AXSheet") && !isEmptyRect(c.frame) && (best === undefined || rectArea(c.frame) > rectArea(best))) best = c.frame;
  }
  return best ?? (isEmptyRect(root.frame) ? undefined : root.frame);
}

/** Measure and score an AX tree. */
export function assessAxQuality(root: AXNode, bundleId: string | undefined, options: AxQualityOptions = {}): AxQualityAssessment {
  const minUseful = options.minUsefulNodes ?? 6;
  const canvasThreshold = options.canvasRatioThreshold ?? 0.5;
  const canvasIds = options.canvasBundleIds ?? DEFAULT_CANVAS_BUNDLE_IDS;
  const win = windowRect(root);
  const winArea = win !== undefined ? rectArea(win) : 0;

  let nodeCount = 0;
  let interactive = 0;
  let labelled = 0;
  let text = 0;
  let opaqueArea = 0;
  let largestOpaque: AXNode | undefined;
  let largestOpaqueArea = 0;

  const visit = (node: AXNode, isRoot: boolean): void => {
    const visible = !isEmptyRect(node.frame);
    if (visible || isRoot) nodeCount++;
    if (isAxInteractive(node)) {
      interactive++;
      if (hasName(node)) labelled++;
    } else if (isAxTextRole(node.role) && ((node.value ?? node.label ?? "").trim() !== "")) {
      text++;
    }
    if (!isRoot && node.children.length === 0 && visible && isAxOpaqueRole(node.role) && winArea > 0) {
      const area = rectArea(win !== undefined ? intersectRect(node.frame, win) : node.frame);
      if (area >= winArea * 0.1) {
        opaqueArea += area;
        if (area > largestOpaqueArea) {
          largestOpaqueArea = area;
          largestOpaque = node;
        }
      }
    }
    for (const c of node.children) visit(c, false);
  };
  visit(root, true);

  const canvasRatio = winArea > 0 ? Math.min(1, opaqueArea / winArea) : 0;
  const structure = Math.min(1, (labelled + 0.25 * text) / minUseful);
  const labelRatio = interactive === 0 ? (text >= minUseful ? 0.5 : 0) : labelled / interactive;
  const score = Math.max(0, Math.min(1, (0.6 * structure + 0.4 * labelRatio) * (1 - 0.8 * canvasRatio)));
  const knownCanvasApp = bundleId !== undefined && canvasIds.some((id) => id.toLowerCase() === bundleId.toLowerCase());

  return {
    score,
    canvasDominant: canvasRatio >= canvasThreshold,
    knownCanvasApp,
    metrics: {
      nodeCount,
      interactiveCount: interactive,
      labelledInteractiveCount: labelled,
      textCount: text,
      canvasRatio,
      largestOpaqueRef: largestOpaque?.ref,
    },
  };
}

/**
 * Event-driven frame rate: a low base rate when the screen is quiet, raised
 * by screen motion and by the agent acting. Always within [MIN_FPS, MAX_FPS].
 */
export function recommendFps(reason: "poor_accessibility" | "canvas_app", activity: FramesActivity = {}): number {
  let fps = reason === "canvas_app" ? 4 : 3;
  const change = activity.frameChangeRatio;
  if (change !== undefined) {
    if (change >= 0.3) fps += 4;
    else if (change >= 0.1) fps += 2;
    else if (change < 0.01 && activity.agentActing !== true) fps = MIN_FPS;
  }
  if (activity.agentActing === true || (activity.actionsPerMinute ?? 0) >= 20) fps += 2;
  return Math.max(MIN_FPS, Math.min(MAX_FPS, Math.round(fps)));
}

/**
 * Turn an assessment into a streaming recommendation, with hysteresis:
 * streaming starts below `startThreshold` and stops only above
 * `stopThreshold`, so a borderline app does not flap.
 */
export function recommendFrames(
  assessment: AxQualityAssessment,
  context: { currentlyStreaming?: boolean | undefined; activity?: FramesActivity | undefined; allowFrameStreaming?: boolean | undefined } = {},
  options: AxQualityOptions = {},
): FramesRecommendation {
  const start = options.startThreshold ?? 0.4;
  const stop = options.stopThreshold ?? 0.55;
  const { score, metrics } = assessment;
  if (context.allowFrameStreaming === false) {
    return { needsFrames: false, fps: 0, score, explanation: "frame streaming disabled by policy", metrics };
  }
  if (assessment.canvasDominant || assessment.knownCanvasApp) {
    return {
      needsFrames: true,
      fps: recommendFps("canvas_app", context.activity),
      reason: "canvas_app",
      score,
      explanation: assessment.knownCanvasApp ? "known canvas app" : `canvas covers ${Math.round(metrics.canvasRatio * 100)}% of the window`,
      metrics,
    };
  }
  const threshold = context.currentlyStreaming === true ? stop : start;
  if (score < threshold) {
    return {
      needsFrames: true,
      fps: recommendFps("poor_accessibility", context.activity),
      reason: "poor_accessibility",
      score,
      explanation: `${metrics.labelledInteractiveCount} of ${metrics.interactiveCount} controls labelled, ${metrics.textCount} text elements`,
      metrics,
    };
  }
  return { needsFrames: false, fps: 0, score, explanation: "accessibility data sufficient", metrics };
}
