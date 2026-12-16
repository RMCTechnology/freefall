import Foundation
import FreefallCore

/// `SettleDetector` driven by accessibility activity (FR-08).
///
/// The screen counts as settled once no change notification has arrived for
/// `quietMs` (120 ms by default), measured from the later of the call and the
/// last notification. On settle (or timeout) the detector asks the
/// `AccessibilityService` to publish the diff describing the settled state and
/// awaits it, so the gateway receives that diff before the `action.result`.
public final class AXSettleDetector: SettleDetector, Sendable {
    private let service: AccessibilityService
    private let clock: any FreefallClock
    private let quietMs: Double

    /// - Parameters:
    ///   - service: The reader whose notifications define activity.
    ///   - clock: Time source (inject a fake in tests).
    ///   - quietMs: Required quiet window; defaults to `Limits.settleQuietMs`.
    public init(service: AccessibilityService, clock: any FreefallClock = SystemClock(), quietMs: Int = Limits.settleQuietMs) {
        self.service = service
        self.clock = clock
        self.quietMs = Double(max(0, quietMs))
    }

    public func waitForSettle(actionId: String?, timeoutMs: Int) async -> SettleReport {
        let start = clock.uptimeMs()
        let deadline = start + Double(max(0, timeoutMs))
        var signal = SettleSignal.ax

        while true {
            let now = clock.uptimeMs()
            let quietAt = max(service.activity.lastActivityUptimeMs, start) + quietMs
            if now >= quietAt { break }
            if now >= deadline {
                signal = .timeout
                break
            }
            let wait = min(quietAt, deadline) - now
            do {
                try await clock.sleep(milliseconds: max(1, Int(wait.rounded(.up))))
            } catch {
                // Cancelled: the caller discards the report; do not capture.
                return SettleReport(settledAt: clock.now(), durationMs: clock.uptimeMs() - start, signal: .timeout)
            }
        }

        let settledAt = clock.now()
        let durationMs = max(0, clock.uptimeMs() - start)
        let snapshotId = await service.flush()
        return SettleReport(settledAt: settledAt, durationMs: durationMs, signal: signal, snapshotId: snapshotId)
    }
}
