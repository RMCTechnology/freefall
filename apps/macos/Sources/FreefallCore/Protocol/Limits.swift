import Foundation

/// Numeric targets from the BRD's NFRs (mirror of `packages/protocol/src/limits.ts`).
public enum Limits {
    /// NFR-01: voice end-of-phrase to first action, p50.
    public static let voiceToFirstActionP50Ms = 800
    /// NFR-01: voice end-of-phrase to first action, p95.
    public static let voiceToFirstActionP95Ms = 2000
    /// NFR-02: settled action to next action, p50.
    public static let actionToActionP50Ms = 300
    /// NFR-03: maximum UI actions per minute.
    public static let maxActionsPerMinute = 300
    /// NFR-04: user takeover stops agent input within this time.
    public static let takeoverStopMs = 50
    /// FR-03: barge-in updates or cancels the plan within this time.
    public static let bargeInMs = 500
    /// NFR-06: automatic reconnect within this time.
    public static let reconnectTargetMs = 2000
    /// How long the gateway keeps a dropped session resumable.
    public static let resumeWindowMs = 30_000
    /// NFR-05: screen stream bitrate cap.
    public static let maxVideoKbps = 2000
    /// FR-07: frame-rate bounds.
    public static let minFps = 2
    public static let maxFps = 10
    /// FR-08: settle detection quiet window.
    public static let settleQuietMs = 120
    /// FR-08: settle detection timeout.
    public static let settleTimeoutMs = 3000
    /// Default per-action client timeout.
    public static let defaultActionTimeoutMs = 10_000
    /// Session ends after this long without activity.
    public static let idleTimeoutMs = 10 * 60_000
}
