#if os(macOS)
import AppKit
import FreefallCore
import Observation
import SwiftUI

/// Per-display drawing state (local coordinates: display top-left is 0,0).
@MainActor
@Observable
final class OverlayCanvasModel {
    var scene = OverlayScene()
    var border: BorderStyle = .hidden
    var reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
}

/// Draws the activity border and teaching overlays for one display.
struct OverlayCanvasView: View {
    let model: OverlayCanvasModel

    var body: some View {
        ZStack(alignment: .topLeading) {
            if model.border != .hidden {
                ActivityBorderView(style: model.border, reduceMotion: model.reduceMotion)
            }
            ForEach(model.scene.highlights) { highlight in
                HighlightView(highlight: highlight)
            }
            ForEach(model.scene.captions) { caption in
                CaptionBubbleView(caption: caption)
            }
            ForEach(model.scene.pointers) { pointer in
                TeachingPointerView(pointer: pointer, reduceMotion: model.reduceMotion)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Screen-edge border shown while the agent watches or acts.
struct ActivityBorderView: View {
    let style: BorderStyle
    let reduceMotion: Bool
    @State private var dimmed = false

    var body: some View {
        let width = CGFloat(style.lineWidth)
        Rectangle()
            .inset(by: width / 2)
            .stroke(
                Palette.color(for: style),
                style: StrokeStyle(lineWidth: width, dash: style.isDashed ? [14, 10] : [])
            )
            .opacity(style.pulses && !reduceMotion && dimmed ? 0.45 : 1)
            .onAppear { startPulse() }
            .onChange(of: style) { _, _ in startPulse() }
    }

    private func startPulse() {
        guard style.pulses, !reduceMotion else {
            dimmed = false
            return
        }
        withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) {
            dimmed = true
        }
    }
}

/// A highlighted element with an optional label chip.
struct HighlightView: View {
    let highlight: HighlightLayout

    var body: some View {
        let rect = highlight.rect
        ZStack(alignment: .topLeading) {
            shape
                .frame(width: CGFloat(rect.w), height: CGFloat(rect.h))
                .position(x: CGFloat(rect.x + rect.w / 2), y: CGFloat(rect.y + rect.h / 2))
            if let label = highlight.label, let frame = highlight.labelFrame {
                OverlayLabelChip(text: label)
                    .frame(width: CGFloat(frame.w), height: CGFloat(frame.h))
                    .position(x: CGFloat(frame.x + frame.w / 2), y: CGFloat(frame.y + frame.h / 2))
            }
        }
    }

    @ViewBuilder private var shape: some View {
        switch highlight.shape {
        case .box:
            RoundedRectangle(cornerRadius: 6)
                .fill(Palette.highlight.opacity(0.12))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Palette.highlight, lineWidth: 3))
        case .circle:
            Ellipse()
                .fill(Palette.highlight.opacity(0.12))
                .overlay(Ellipse().stroke(Palette.highlight, lineWidth: 3))
        }
    }
}

/// Small high-contrast label.
struct OverlayLabelChip: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(.white)
            .lineLimit(1)
            .truncationMode(.tail)
            .padding(.horizontal, 8)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .background(Capsule().fill(Palette.highlight))
    }
}

/// A caption bubble.
struct CaptionBubbleView: View {
    let caption: CaptionLayout

    var body: some View {
        let frame = caption.frame
        Text(caption.text)
            .font(.system(size: 15, weight: .medium))
            .foregroundStyle(.white)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(12)
            .frame(width: CGFloat(frame.w), alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 10).fill(Palette.captionBackground))
            .position(x: CGFloat(frame.x + frame.w / 2), y: CGFloat(frame.y + frame.h / 2))
    }
}

/// The teaching pointer: glides from its start to the target, then pulses.
struct TeachingPointerView: View {
    let pointer: PointerLayout
    let reduceMotion: Bool
    @State private var arrived = false
    @State private var pulsing = false

    var body: some View {
        let position = arrived || reduceMotion ? pointer.tip : pointer.start
        ZStack(alignment: .topLeading) {
            Circle()
                .stroke(Palette.highlight, lineWidth: 3)
                .frame(width: 34, height: 34)
                .scaleEffect(pulsing ? 1.35 : 0.85)
                .opacity(arrived ? (pulsing ? 0.2 : 0.9) : 0)
                .position(x: CGFloat(pointer.tip.x), y: CGFloat(pointer.tip.y))
            Image(systemName: "cursorarrow")
                .font(.system(size: 30, weight: .bold))
                .foregroundStyle(.white, Palette.highlight)
                .shadow(color: .black.opacity(0.5), radius: 2, x: 0, y: 1)
                // The arrow's hot spot is its top-left corner.
                .position(x: CGFloat(position.x) + 9, y: CGFloat(position.y) + 13)
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.7), value: position)
            if let label = pointer.label, let frame = pointer.labelFrame {
                OverlayLabelChip(text: label)
                    .frame(width: CGFloat(frame.w), height: CGFloat(frame.h))
                    .position(x: CGFloat(frame.x + frame.w / 2), y: CGFloat(frame.y + frame.h / 2))
                    .opacity(arrived || reduceMotion ? 1 : 0)
            }
        }
        .onAppear {
            arrived = true
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true).delay(0.7)) {
                pulsing = true
            }
        }
    }
}

/// A borderless, transparent, click-through window covering one display,
/// on all Spaces and excluded from screen capture.
final class OverlayWindow: NSWindow {
    init(frame: NSRect) {
        super.init(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        ignoresMouseEvents = true
        isReleasedWhenClosed = false
        // Below the status and confirmation pills, above ordinary windows.
        level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue - 1)
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        sharingType = .none
        animationBehavior = .none
        setAccessibilityElement(false)
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// `OverlayRendering` with one `OverlayWindow` per display.
///
/// Windows exist only while something is drawn, and are rebuilt when the
/// display configuration changes. New captions are announced to VoiceOver.
@MainActor
public final class ScreenOverlayRenderer: OverlayRendering {
    private struct Entry {
        let window: OverlayWindow
        let model: OverlayCanvasModel
        let frame: ScreenRect
    }

    private var entries: [UInt32: Entry] = [:]
    private var state = OverlayRenderState()
    private var announcedCaptions = Set<String>()
    private var screenObserver: NSObjectProtocol?

    public nonisolated init() {}

    public func displayFrames() async -> [ScreenRect] {
        NSScreen.screens.map(ScreenGeometry.topLeftFrame(of:))
    }

    public func render(_ newState: OverlayRenderState) async {
        startObservingScreensIfNeeded()
        state = newState
        sync()
        announceNewCaptions(newState.scene.captions)
    }

    // MARK: - Private

    private func sync() {
        guard !state.isEmpty else {
            for entry in entries.values { entry.window.orderOut(nil) }
            entries.removeAll()
            return
        }
        let reduceMotion = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        var seen = Set<UInt32>()
        for screen in NSScreen.screens {
            let id = ScreenGeometry.displayId(of: screen)
            let frame = ScreenGeometry.topLeftFrame(of: screen)
            seen.insert(id)
            let entry: Entry
            if let existing = entries[id], existing.frame == frame {
                entry = existing
            } else {
                entries[id]?.window.orderOut(nil)
                let model = OverlayCanvasModel()
                let window = OverlayWindow(frame: screen.frame)
                window.contentView = NSHostingView(rootView: OverlayCanvasView(model: model))
                window.setFrame(screen.frame, display: false)
                entry = Entry(window: window, model: model, frame: frame)
                entries[id] = entry
            }
            entry.model.reduceMotion = reduceMotion
            entry.model.border = state.border
            entry.model.scene = state.scene.localized(to: frame)
            entry.window.orderFrontRegardless()
        }
        for (id, entry) in entries where !seen.contains(id) {
            entry.window.orderOut(nil)
            entries.removeValue(forKey: id)
        }
    }

    private func announceNewCaptions(_ captions: [CaptionLayout]) {
        let ids = Set(captions.map { "\($0.id)|\($0.text)" })
        for caption in captions where !announcedCaptions.contains("\(caption.id)|\(caption.text)") {
            NSAccessibility.post(
                element: NSApp as Any,
                notification: .announcementRequested,
                userInfo: [
                    .announcement: caption.text,
                    .priority: NSAccessibilityPriorityLevel.high.rawValue,
                ]
            )
        }
        announcedCaptions = ids
    }

    private func startObservingScreensIfNeeded() {
        guard screenObserver == nil else { return }
        screenObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.sync()
            }
        }
    }
}
#endif
