#if os(macOS)
import AppKit
import FreefallAX
import FreefallCore
import SwiftUI

/// The confirmation countdown pill (FR-14): a ring counting down, the title
/// ("Sending in 3"), the action description, and Cancel / approve buttons.
///
/// The view re-renders ten times a second from the countdown model; it never
/// decides anything itself (the controller owns the timer).
public struct ConfirmationPillView: View {
    public let presentation: ConfirmationPresentation

    public init(presentation: ConfirmationPresentation) {
        self.presentation = presentation
    }

    public var body: some View {
        TimelineView(.periodic(from: Date(), by: 0.1)) { context in
            pill(now: Timestamp((context.date.timeIntervalSince1970 * 1000).rounded()))
        }
    }

    private func pill(now: Timestamp) -> some View {
        let countdown = presentation.countdown
        let isCountdown = countdown.prompt.mode == .countdown
        return HStack(spacing: 12) {
            CountdownRing(
                fraction: countdown.fractionRemaining(at: now),
                label: isCountdown ? "\(countdown.remainingSeconds(at: now))" : nil
            )
            .frame(width: 30, height: 30)

            VStack(alignment: .leading, spacing: 2) {
                Text(presentation.title(at: now))
                    .font(.system(size: 13, weight: .semibold))
                Text(presentation.detail)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .frame(maxWidth: 280, alignment: .leading)

            Button(presentation.denyLabel, action: presentation.onDeny)
                .controlSize(.regular)
            Button(presentation.approveLabel, action: presentation.onApprove)
                .buttonStyle(.borderedProminent)
                .controlSize(.regular)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(.regularMaterial, in: Capsule())
        .overlay(Capsule().strokeBorder(Color.orange.opacity(0.8), lineWidth: 1))
        .fixedSize()
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(presentation.spokenPrompt))
    }
}

/// A ring that empties as the countdown runs out.
struct CountdownRing: View {
    let fraction: Double
    let label: String?

    var body: some View {
        ZStack {
            Circle()
                .stroke(Color.secondary.opacity(0.25), lineWidth: 3)
            Circle()
                .trim(from: 0, to: CGFloat(fraction))
                .stroke(Color.orange, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                .rotationEffect(.degrees(-90))
                .animation(.linear(duration: 0.1), value: fraction)
            if let label {
                Text(label)
                    .font(.system(size: 12, weight: .bold, design: .rounded))
                    .monospacedDigit()
            }
        }
    }
}

/// Hosting view that reacts to the first click even though the panel never
/// becomes key (so the frontmost app keeps focus).
final class FirstMouseHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// `ConfirmationDisplay` showing `ConfirmationPillView` in a floating,
/// non-activating panel at the top centre of the screen under the pointer.
///
/// The panel never takes focus from the app the agent is working in. Its
/// frame (plus a margin) is published to `InputExclusionZones`, so clicking
/// the pill's buttons is not mistaken for a takeover.
@MainActor
public final class ConfirmationPillPanel: ConfirmationDisplay {
    /// Exclusion zone id used for the pill.
    public nonisolated static let exclusionZoneId = "freefall.confirmation-pill"
    /// Extra margin around the pill treated as Freefall UI.
    public nonisolated static let exclusionMargin: Double = 12

    private let exclusionZones: InputExclusionZones?
    private var panel: NSPanel?
    private var shownActionId: String?

    /// - Parameter exclusionZones: the takeover monitor's zones (`TakeoverMonitor.exclusionZones`).
    public nonisolated init(exclusionZones: InputExclusionZones? = nil) {
        self.exclusionZones = exclusionZones
    }

    public func show(_ presentation: ConfirmationPresentation) async {
        let panel = self.panel ?? makePanel()
        self.panel = panel
        let hosting = FirstMouseHostingView(rootView: ConfirmationPillView(presentation: presentation))
        panel.contentView = hosting
        let size = hosting.fittingSize
        let frame = Self.frame(for: size, on: Self.screenUnderPointer())
        panel.setFrame(frame, display: true)
        panel.orderFrontRegardless()
        shownActionId = presentation.actionId
        publishExclusionZone(for: frame)
    }

    public func hide(actionId: String) async {
        guard shownActionId == actionId else { return }
        shownActionId = nil
        panel?.orderOut(nil)
        panel?.contentView = nil
        exclusionZones?.remove(id: Self.exclusionZoneId)
    }

    // MARK: - Private

    private func makePanel() -> NSPanel {
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 360, height: 52),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: true
        )
        panel.isFloatingPanel = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.isMovableByWindowBackground = false
        panel.isReleasedWhenClosed = false
        return panel
    }

    private func publishExclusionZone(for frame: NSRect) {
        guard let exclusionZones else { return }
        let primaryHeight = Double(NSScreen.screens.first?.frame.height ?? 0)
        let margin = Self.exclusionMargin
        let appKitRect = ScreenRect(
            x: Double(frame.origin.x) - margin,
            y: Double(frame.origin.y) - margin,
            w: Double(frame.width) + 2 * margin,
            h: Double(frame.height) + 2 * margin
        )
        exclusionZones.set(CoordinateSpace.flip(appKitRect, primaryDisplayHeight: primaryHeight), id: Self.exclusionZoneId)
    }

    private static func screenUnderPointer() -> NSScreen? {
        let pointer = NSEvent.mouseLocation
        return NSScreen.screens.first { NSMouseInRect(pointer, $0.frame, false) } ?? NSScreen.main
    }

    private static func frame(for size: NSSize, on screen: NSScreen?) -> NSRect {
        let visible = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let width = max(1, size.width)
        let height = max(1, size.height)
        return NSRect(
            x: (visible.midX - width / 2).rounded(),
            y: (visible.maxY - height - 16).rounded(),
            width: width,
            height: height
        )
    }
}
#endif
