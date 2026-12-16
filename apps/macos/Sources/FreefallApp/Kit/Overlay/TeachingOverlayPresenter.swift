import Foundation
import FreefallCore

/// What the overlay windows draw.
public struct OverlayRenderState: Sendable, Hashable {
    /// Teaching overlays in global top-left points.
    public var scene: OverlayScene
    /// Activity border.
    public var border: BorderStyle

    public init(scene: OverlayScene = OverlayScene(), border: BorderStyle = .hidden) {
        self.scene = scene
        self.border = border
    }

    /// True when nothing needs to be on screen.
    public var isEmpty: Bool { scene.isEmpty && border == .hidden }
}

/// Draws overlay state on screen (macOS: transparent, click-through windows).
public protocol OverlayRendering: Sendable {
    /// Display frames in global top-left points, primary display first.
    func displayFrames() async -> [ScreenRect]
    /// Draw `state`, replacing what was drawn before.
    func render(_ state: OverlayRenderState) async
}

/// `OverlayPresenter` for teaching mode (FR-15) and the activity border.
///
/// Keeps the overlay groups (`overlay.show` / `overlay.clear`, `ttlMs`),
/// resolves anchors against the live AX tree, lays them out and hands the
/// result to an `OverlayRendering`. While overlays are visible, anchors are
/// re-resolved every `refreshIntervalMs` so highlights follow moving windows.
public actor TeachingOverlayPresenter: OverlayPresenter {
    private let renderer: any OverlayRendering
    private let clock: any FreefallClock
    private let refreshIntervalMs: Int
    private let metrics: OverlayLayoutEngine.Metrics

    private var resolver: any OverlayAnchorResolving = StaticAnchorResolver()
    private var store = OverlayStore()
    private var border: BorderStyle = .hidden
    private var scene = OverlayScene()
    private var lastPointerTip: ScreenPoint?
    private var lastRendered: OverlayRenderState?
    private var refreshTask: Task<Void, Never>?
    private var refreshToken: UInt64 = 0
    private var generation: UInt64 = 0

    /// - Parameters:
    ///   - renderer: draws the state.
    ///   - clock: time source for `ttlMs` and refreshes.
    ///   - refreshIntervalMs: anchor re-resolution period while overlays are shown.
    public init(renderer: any OverlayRendering, clock: any FreefallClock = SystemClock(), refreshIntervalMs: Int = 400, metrics: OverlayLayoutEngine.Metrics = .init()) {
        self.renderer = renderer
        self.clock = clock
        self.refreshIntervalMs = max(50, refreshIntervalMs)
        self.metrics = metrics
    }

    /// Use `resolver` for anchors (per session: AX reader + DOM bridge); `nil` resets to geometric anchors only.
    public func setResolver(_ resolver: (any OverlayAnchorResolving)?) async {
        self.resolver = resolver ?? StaticAnchorResolver()
        await relayout()
    }

    /// The groups currently shown (for tests and diagnostics).
    public var groups: [OverlayGroup] { store.groups }

    /// The current border.
    public var borderStyle: BorderStyle { border }

    /// The current laid-out scene.
    public var currentScene: OverlayScene { scene }

    // MARK: - OverlayPresenter

    public func show(_ overlay: OverlayShowPayload) async {
        store.show(overlay, nowMs: clock.uptimeMs())
        await relayout()
        scheduleRefresh()
    }

    public func clear(overlayId: String?) async {
        guard store.clear(overlayId: overlayId) || overlayId == nil else { return }
        if store.isEmpty { lastPointerTip = nil }
        await relayout()
        scheduleRefresh()
    }

    public func setActivity(_ activity: AgentActivity) async {
        let style = BorderStyle(activity: activity)
        guard style != border else { return }
        border = style
        await publish()
    }

    /// Stop the refresh loop and remove everything from screen.
    public func shutdown() async {
        refreshTask?.cancel()
        refreshTask = nil
        store = OverlayStore()
        border = .hidden
        scene = OverlayScene()
        lastPointerTip = nil
        await publish()
    }

    // MARK: - Private

    private func relayout() async {
        generation &+= 1
        let current = generation
        store.expire(nowMs: clock.uptimeMs())
        let groups = store.groups
        let anchors = await resolver.resolveAll(in: groups)
        let displays = await renderer.displayFrames()
        // A newer show/clear ran while this one was resolving: let it win.
        guard current == generation else { return }
        let laidOut = OverlayLayoutEngine.layout(groups: store.groups, anchors: anchors, displays: displays, previousPointer: lastPointerTip, metrics: metrics)
        if let tip = laidOut.pointers.last?.tip { lastPointerTip = tip }
        scene = laidOut
        await publish()
    }

    private func publish() async {
        let state = OverlayRenderState(scene: scene, border: border)
        guard state != lastRendered else { return }
        lastRendered = state
        await renderer.render(state)
    }

    private func scheduleRefresh() {
        guard !store.isEmpty else {
            refreshTask?.cancel()
            refreshTask = nil
            return
        }
        guard refreshTask == nil else { return }
        refreshToken &+= 1
        let token = refreshToken
        refreshTask = Task { [weak self] in
            await self?.refreshLoop(token: token)
        }
    }

    private func refreshLoop(token: UInt64) async {
        while !Task.isCancelled, !store.isEmpty {
            let now = clock.uptimeMs()
            var wait = Double(refreshIntervalMs)
            if let expiry = store.nextExpiryMs { wait = max(1, min(wait, expiry - now)) }
            do {
                try await clock.sleep(milliseconds: Int(wait.rounded(.up)))
            } catch {
                break
            }
            await relayout()
        }
        if token == refreshToken { refreshTask = nil }
    }
}
