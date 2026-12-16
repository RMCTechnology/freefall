#if os(macOS)
import AppKit
import ApplicationServices
import Foundation
import FreefallCore

// MARK: - AXBackend

extension MacAXEngine: AXBackend {
    public func frontmostApp() async -> AppContext? {
        currentFrontmostApp()
    }

    public func capture(_ request: AXCaptureRequest) async throws -> AXCapturedTree {
        let result: Result<AXCapturedTree, AXReaderError> = await onAXQueue { self.captureOnQueue(request) }
        return try result.get()
    }

    public func liveNode(ref: AxRef, allowing: @escaping AppFilter) async -> AXLookup {
        await onAXQueue {
            guard let key = self.refs.element(for: ref) else { return .missing }
            return self.lookup(key, ref: ref, allowing: allowing)
        }
    }

    public func focusedNode(allowing: @escaping AppFilter) async -> AXLookup {
        guard let app = currentFrontmostApp() else { return .missing }
        guard allowing(app.bundleId) else { return .blocked(bundleId: app.bundleId) }
        return await onAXQueue {
            let appElement = self.applicationElement(pid: pid_t(app.pid))
            guard let focused = AXRead.element(AXRead.copy(appElement, AXAttributeName.focusedUIElement).value) else {
                return .missing
            }
            let key = AXElementKey(focused)
            return self.lookup(key, ref: self.refs.ref(for: key), allowing: allowing)
        }
    }

    public func startNotifications(_ handler: @escaping @Sendable (AXChangeEvent) -> Void) async {
        await onMain {
            self.removeWorkspaceObservers()
            self.notificationHandler = handler
            let center = NSWorkspace.shared.notificationCenter
            let activated = center.addObserver(
                forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
            ) { [weak self] note in
                guard let self,
                      let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
                      app.processIdentifier != self.ownPid
                else { return }
                self.rememberExternalApp(app)
                self.notificationHandler?(AXChangeEvent(kind: .appActivated, pid: Int(app.processIdentifier)))
            }
            let terminated = center.addObserver(
                forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main
            ) { [weak self] note in
                guard let self,
                      let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
                else { return }
                let pid = app.processIdentifier
                if self.observedPid == pid { self.detachObserver() }
                self.axQueue.async { self.forgetProcess(pid) }
            }
            self.workspaceTokens = [activated, terminated]
        }
    }

    public func observeApplication(pid: Int?) async {
        await onMain {
            let target = pid.map { pid_t($0) }
            guard target != self.observedPid else { return }
            self.detachObserver()
            if let target { self.attachObserver(pid: target) }
        }
    }

    public func stopNotifications() async {
        await onMain {
            self.detachObserver()
            self.removeWorkspaceObservers()
            self.notificationHandler = nil
        }
    }
}

// MARK: - Capture (axQueue)

extension MacAXEngine {
    private func captureOnQueue(_ request: AXCaptureRequest) -> Result<AXCapturedTree, AXReaderError> {
        guard AXIsProcessTrusted() else { return .failure(.permissionDenied) }
        let pid = pid_t(request.app.pid)
        // Guard against pid reuse: the process must still be the requested app.
        guard pid != ownPid, let running = NSRunningApplication(processIdentifier: pid), !running.isTerminated,
              (Self.bundleId(of: running) ?? Self.unidentifiedBundleId) == request.app.bundleId
        else { return .failure(.appUnavailable) }

        let appElement = applicationElement(pid: pid)
        let window = focusedWindow(of: appElement)
        let menuBar = AXRead.element(AXRead.copy(appElement, AXAttributeName.menuBar).value)

        var options = request.options
        let root: AXUIElement
        var rootChildren: [AXElementKey]?
        switch request.scope {
        case .focusedWindow:
            root = appElement
            if let window {
                // The focused window plus the menu bar; closed menus are
                // collapsed by the walker, open ones are captured.
                rootChildren = ([window] + (menuBar.map { [$0] } ?? [])).map(AXElementKey.init)
            }
        case .focusedApp:
            root = appElement
        case .menuBar:
            guard let menuBar else { return .failure(.appUnavailable) }
            root = menuBar
            options.collapseClosedMenus = false
        }

        let focused = AXRead.element(AXRead.copy(appElement, AXAttributeName.focusedUIElement).value)
        let deadline = DispatchTime.now() + .milliseconds(max(50, request.timeoutMs))
        refs.beginGeneration()
        let capture = AXTreeWalker.walk(
            root: AXElementKey(root),
            rootChildren: rootChildren,
            focusedElement: focused.map(AXElementKey.init),
            source: MacAXTreeSource(),
            refs: &refs,
            options: options,
            isPastDeadline: { DispatchTime.now() >= deadline }
        )
        refs.prune()
        guard let capture else { return .failure(.appUnavailable) }

        var app = request.app
        if let window, let title = AXRead.string(AXRead.copy(window, AXAttributeName.title).value), !title.isEmpty {
            app.windowTitle = String(title.prefix(500))
        }
        return .success(AXCapturedTree(app: app, tree: capture))
    }

    private func focusedWindow(of appElement: AXUIElement) -> AXUIElement? {
        if let window = AXRead.element(AXRead.copy(appElement, AXAttributeName.focusedWindow).value) { return window }
        if let window = AXRead.element(AXRead.copy(appElement, AXAttributeName.mainWindow).value) { return window }
        return AXRead.elements(AXRead.copy(appElement, AXAttributeName.windows).value).first
    }

    /// Read one element after checking its owner against `allowing`. Must run on `axQueue`.
    func lookup(_ key: AXElementKey, ref: AxRef, allowing: AppFilter) -> AXLookup {
        guard let pid = key.pid else {
            refs.remove(ref: ref)
            return .missing
        }
        let bundleId = bundleId(ofPid: pid)
        guard allowing(bundleId) else { return .blocked(bundleId: bundleId) }
        guard let raw = MacAXTreeSource().attributes(of: key, wantChildren: false) else {
            // The element is gone (or its app stopped answering).
            return .missing
        }
        var node = AXTreeWalker.makeNode(ref: ref, raw: raw)
        node.children = []
        return .found(AXLiveNode(node: node, pid: Int(pid), bundleId: bundleId))
    }
}

// MARK: - AXObserver (main thread)

/// C callback for `AXObserver`; forwards to the `ObserverBox` passed as refcon.
private let observerCallback: AXObserverCallback = { _, element, notification, refcon in
    guard let refcon else { return }
    let box = Unmanaged<ObserverBox>.fromOpaque(refcon).takeUnretainedValue()
    box.handler(notification as String, element)
}

extension MacAXEngine {
    private func attachObserver(pid: pid_t) {
        guard AXIsProcessTrusted() else { return }
        var created: AXObserver?
        guard AXObserverCreate(pid, observerCallback, &created) == .success, let created else { return }

        let box = ObserverBox { [weak self] notification, element in
            guard let self else { return }
            let kind = AXChangeKind(notification: notification)
            if kind == .elementDestroyed {
                // Drop the ref of a destroyed element so it stops resolving.
                let key = AXElementKey(element)
                self.axQueue.async {
                    if let ref = self.refs.existingRef(for: key) { self.refs.remove(ref: ref) }
                }
            }
            self.notificationHandler?(AXChangeEvent(kind: kind, pid: Int(pid)))
        }
        let refcon = Unmanaged.passUnretained(box).toOpaque()
        let appElement = AXUIElementCreateApplication(pid)
        for name in AXNotificationName.observed {
            // Unsupported notifications are reported per call and can be ignored.
            _ = AXObserverAddNotification(created, appElement, name as CFString, refcon)
        }
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(created), .commonModes)

        observer = created
        observerBox = box // keeps the refcon alive for as long as the observer exists
        observedPid = pid
        // Make sure the app exposes its tree (Electron) before the first capture.
        axQueue.async { _ = self.applicationElement(pid: pid) }
    }

    private func detachObserver() {
        if let observer {
            if let pid = observedPid {
                let appElement = AXUIElementCreateApplication(pid)
                for name in AXNotificationName.observed {
                    _ = AXObserverRemoveNotification(observer, appElement, name as CFString)
                }
            }
            CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
        }
        observer = nil
        observerBox = nil
        observedPid = nil
    }

    private func removeWorkspaceObservers() {
        let center = NSWorkspace.shared.notificationCenter
        for token in workspaceTokens { center.removeObserver(token) }
        workspaceTokens = []
    }
}
#endif
