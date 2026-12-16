#if os(macOS)
import AppKit
import FreefallControl
import FreefallCore
import Observation
import SwiftUI

/// The always-visible status pill during a session (AI Act transparency:
/// "Freefall AI - Listening" etc., text not colour only) with the stop button
/// (FR-01), microphone toggle and "hand back control" after a takeover.
struct StatusPillView: View {
    let model: AppModel

    var body: some View {
        let status = model.status
        HStack(spacing: 10) {
            Image(systemName: status.symbolName)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Palette.color(for: status.tone))
                .accessibilityHidden(true)
            Text(status.label)
                .font(.system(size: 13, weight: .semibold))
                .lineLimit(1)
                .fixedSize()
            if model.isPausedByUser {
                Button(Strings.resume(model.lang)) {
                    Task { await model.resume() }
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .accessibilityHint(Strings.resumeHint(model.lang))
            }
            Button {
                Task { await model.toggleMute() }
            } label: {
                Image(systemName: model.muted ? "mic.slash.fill" : "mic.fill")
            }
            .buttonStyle(.borderless)
            .help(model.muted ? Strings.unmute(model.lang) : Strings.mute(model.lang))
            .accessibilityLabel(model.muted ? Strings.unmute(model.lang) : Strings.mute(model.lang))
            Button(role: .destructive) {
                Task { await model.stopSession(from: .stopButton) }
            } label: {
                Label(Strings.stop(model.lang), systemImage: "stop.fill")
                    .labelStyle(.titleAndIcon)
            }
            .buttonStyle(.bordered)
            .tint(.red)
            .controlSize(.small)
            .help(model.stopHint)
            .accessibilityLabel(Strings.stopSession(model.lang))
            .accessibilityHint(model.stopHint)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(
            Capsule()
                .fill(.regularMaterial)
                .overlay(Capsule().stroke(Palette.color(for: status.tone), lineWidth: 2))
        )
        .fixedSize()
        .accessibilityElement(children: .contain)
        .accessibilityLabel(status.accessibilityLabel)
    }
}

/// Hosting view that accepts the first click without activating the app, so
/// the pill's buttons work while another app stays frontmost.
final class FirstClickHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// Floating, non-activating panel showing `StatusPillView` at the top centre
/// of the main display, below the confirmation pill. Its frame is published as
/// an input exclusion zone so clicking Stop is not treated as a takeover.
@MainActor
public final class StatusPillController {
    /// Exclusion zone id of the pill.
    public static let exclusionZoneId = "freefall.status-pill"

    private let model: AppModel
    private var panel: NSPanel?
    private var zones: InputExclusionZones?
    private var screenObserver: NSObjectProtocol?

    public init(model: AppModel) {
        self.model = model
        observe()
        screenObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.layout() }
        }
    }

    /// The running session's takeover exclusion zones (`nil` between sessions).
    public func setExclusionZones(_ zones: InputExclusionZones?) {
        self.zones?.remove(id: Self.exclusionZoneId)
        self.zones = zones
        publishZone()
    }

    // MARK: - Private

    private func observe() {
        withObservationTracking {
            _ = model.status
            _ = model.isPausedByUser
            _ = model.muted
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.refresh()
                self?.observe()
            }
        }
        refresh()
    }

    private func refresh() {
        if model.status.showsPill {
            let panel = self.panel ?? makePanel()
            self.panel = panel
            layout()
            panel.orderFrontRegardless()
        } else if let panel {
            panel.orderOut(nil)
            zones?.remove(id: Self.exclusionZoneId)
        }
    }

    private func layout() {
        guard let panel, let content = panel.contentView else { return }
        let size = content.fittingSize
        let visible = (NSScreen.main ?? NSScreen.screens.first)?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        // Leave room above for the confirmation pill (52 pt + margins).
        let frame = NSRect(
            x: (visible.midX - size.width / 2).rounded(),
            y: (visible.maxY - 16 - 52 - 12 - size.height).rounded(),
            width: size.width,
            height: size.height
        )
        panel.setFrame(frame, display: true)
        publishZone()
    }

    private func publishZone() {
        guard let zones, let panel, panel.isVisible else { return }
        let margin = 8.0
        let rect = ScreenGeometry.topLeft(panel.frame)
        zones.set(ScreenRect(x: rect.x - margin, y: rect.y - margin, w: rect.w + 2 * margin, h: rect.h + 2 * margin), id: Self.exclusionZoneId)
    }

    private func makePanel() -> NSPanel {
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 360, height: 40),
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
        panel.sharingType = .none
        panel.contentView = FirstClickHostingView(rootView: StatusPillView(model: model))
        return panel
    }
}
#endif
