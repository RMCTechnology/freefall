import { describe, expect, it } from "vitest";
import { MAX_FPS, MIN_FPS } from "@freefall/protocol";
import { assessAxQuality, recommendFps, recommendFrames } from "../src/index.ts";
import { ax, canvasSnapshot, finderSnapshot, mailComposeSnapshot } from "./fixtures.ts";

describe("assessAxQuality", () => {
  it("rates Mail and Finder as rich", () => {
    for (const snap of [mailComposeSnapshot(), finderSnapshot()]) {
      const a = assessAxQuality(snap.root, snap.app.bundleId);
      expect(a.score).toBeGreaterThan(0.6);
      expect(a.canvasDominant).toBe(false);
      expect(recommendFrames(a).needsFrames).toBe(false);
    }
  });

  it("detects a canvas-dominated window", () => {
    const snap = canvasSnapshot();
    const a = assessAxQuality(snap.root, snap.app.bundleId);
    expect(a.canvasDominant).toBe(true);
    expect(a.metrics.canvasRatio).toBeGreaterThan(0.9);
    expect(a.metrics.largestOpaqueRef).toBe("e6");
    expect(a.metrics.labelledInteractiveCount).toBe(0);
    const rec = recommendFrames(a);
    expect(rec).toMatchObject({ needsFrames: true, reason: "canvas_app" });
    expect(rec.fps).toBeGreaterThanOrEqual(MIN_FPS);
    expect(rec.fps).toBeLessThanOrEqual(MAX_FPS);
  });

  it("flags poorly labelled apps (e.g. a custom-drawn UI)", () => {
    const root = ax("e1", "AXWindow", { label: "Game", frame: { x: 0, y: 0, w: 800, h: 600 } }, [
      ax("e2", "AXButton", { frame: { x: 0, y: 0, w: 40, h: 40 } }),
      ax("e3", "AXButton", { frame: { x: 50, y: 0, w: 40, h: 40 } }),
      ax("e4", "AXButton", { label: "Menu", frame: { x: 100, y: 0, w: 40, h: 40 } }),
    ]);
    const a = assessAxQuality(root, "com.example.game");
    expect(a.score).toBeLessThan(0.4);
    expect(recommendFrames(a)).toMatchObject({ needsFrames: true, reason: "poor_accessibility" });
  });

  it("treats an empty tree (no AX at all) as needing frames", () => {
    const a = assessAxQuality(ax("e1", "AXWindow", { frame: { x: 0, y: 0, w: 800, h: 600 } }), "x.y");
    expect(a.score).toBe(0);
    expect(recommendFrames(a).needsFrames).toBe(true);
  });

  it("knows listed canvas apps", () => {
    const snap = mailComposeSnapshot();
    const a = assessAxQuality(snap.root, "com.figma.Desktop");
    expect(a.knownCanvasApp).toBe(true);
    expect(recommendFrames(a).reason).toBe("canvas_app");
  });

  it("applies hysteresis between start and stop thresholds", () => {
    const a = { score: 0.47, canvasDominant: false, knownCanvasApp: false, metrics: { nodeCount: 10, interactiveCount: 4, labelledInteractiveCount: 2, textCount: 3, canvasRatio: 0 } };
    expect(recommendFrames(a, { currentlyStreaming: false }).needsFrames).toBe(false);
    expect(recommendFrames(a, { currentlyStreaming: true }).needsFrames).toBe(true);
  });

  it("respects policy", () => {
    const snap = canvasSnapshot();
    const rec = recommendFrames(assessAxQuality(snap.root, snap.app.bundleId), { allowFrameStreaming: false });
    expect(rec).toMatchObject({ needsFrames: false, fps: 0 });
  });
});

describe("recommendFps", () => {
  it("is event-driven within 2–10 fps", () => {
    expect(recommendFps("poor_accessibility", { frameChangeRatio: 0.001 })).toBe(MIN_FPS);
    expect(recommendFps("poor_accessibility")).toBe(3);
    expect(recommendFps("canvas_app")).toBe(4);
    expect(recommendFps("canvas_app", { frameChangeRatio: 0.15 })).toBe(6);
    expect(recommendFps("canvas_app", { frameChangeRatio: 0.5, agentActing: true })).toBe(MAX_FPS);
    expect(recommendFps("poor_accessibility", { actionsPerMinute: 40 })).toBe(5);
  });
});
