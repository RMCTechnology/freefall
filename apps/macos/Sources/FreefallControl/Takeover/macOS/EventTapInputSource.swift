#if os(macOS)
import CoreGraphics
import Darwin
import Foundation
import FreefallAX
import FreefallCore

/// Listen-only CGEvent tap feeding `InputSample`s to the takeover engine.
///
/// The tap runs on a dedicated high-priority thread with its own run loop, so
/// a busy main thread never delays takeover detection (NFR-04). It is created
/// at the HID level (earliest point, lowest latency) and falls back to the
/// session level. Listen-only taps cannot modify or swallow events. When the
/// system disables the tap (callback too slow, or secure input), it is
/// re-enabled immediately and the occurrence is counted.
///
/// Requires the Input Monitoring permission (`CGPreflightListenEventAccess`).
public final class EventTapInputSource: InputEventSource, @unchecked Sendable {
    /// Where the tap is installed.
    public enum Placement: Sendable, Hashable {
        /// HID level first, session level as a fallback.
        case hidThenSession
        /// Session level only.
        case session
    }

    private let clock: any FreefallClock
    private let placement: Placement
    private let requestPermission: Bool
    private let timebase: mach_timebase_info_data_t

    private let lock = NSLock()
    private var port: CFMachPort?
    private var runLoop: CFRunLoop?
    private var thread: Thread?
    private var retainedSelf: Unmanaged<EventTapInputSource>?
    private var onSample: (@Sendable (InputSample) -> Void)?
    private var onTapReenabled: (@Sendable () -> Void)?

    /// - Parameters:
    ///   - clock: clock whose `uptimeMs()` timestamps the samples (the engine's clock).
    ///   - placement: tap location preference.
    ///   - requestPermission: ask for Input Monitoring when it is missing.
    public init(clock: any FreefallClock = SystemClock(), placement: Placement = .hidThenSession, requestPermission: Bool = true) {
        self.clock = clock
        self.placement = placement
        self.requestPermission = requestPermission
        var info = mach_timebase_info_data_t()
        mach_timebase_info(&info)
        self.timebase = info
    }

    deinit {
        stop()
    }

    /// Whether the process may listen to input events.
    public static var hasPermission: Bool { CGPreflightListenEventAccess() }

    /// Ask for Input Monitoring (shows the system prompt once). Returns the current state.
    @discardableResult
    public static func requestPermissionPrompt() -> Bool { CGRequestListenEventAccess() }

    // MARK: - InputEventSource

    public func start(
        onSample: @escaping @Sendable (InputSample) -> Void,
        onTapReenabled: @escaping @Sendable () -> Void
    ) throws {
        stop()
        guard Self.hasPermission else {
            if requestPermission { Self.requestPermissionPrompt() }
            throw InputMonitorError.permissionDenied
        }

        let retained = Unmanaged.passRetained(self)
        let locations: [CGEventTapLocation] = placement == .hidThenSession ? [.cghidEventTap, .cgSessionEventTap] : [.cgSessionEventTap]
        var created: CFMachPort?
        for location in locations {
            created = CGEvent.tapCreate(
                tap: location,
                place: .headInsertEventTap,
                options: .listenOnly,
                eventsOfInterest: Self.eventMask,
                callback: eventTapCallback,
                userInfo: retained.toOpaque()
            )
            if created != nil { break }
        }
        guard let port = created else {
            retained.release()
            throw InputMonitorError.tapUnavailable
        }

        lock.withLock {
            self.port = port
            self.retainedSelf = retained
            self.onSample = onSample
            self.onTapReenabled = onTapReenabled
        }

        let ready = DispatchSemaphore(value: 0)
        let thread = Thread { [weak self] in
            guard let self, let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0) else {
                ready.signal()
                return
            }
            let loop = CFRunLoopGetCurrent()
            CFRunLoopAddSource(loop, source, .commonModes)
            self.lock.withLock { self.runLoop = loop }
            CGEvent.tapEnable(tap: port, enable: true)
            ready.signal()
            CFRunLoopRun()
            CFRunLoopRemoveSource(loop, source, .commonModes)
        }
        thread.name = "Freefall.TakeoverTap"
        thread.qualityOfService = .userInteractive
        lock.withLock { self.thread = thread }
        thread.start()
        ready.wait()
    }

    public func stop() {
        let state = lock.withLock { () -> (CFMachPort?, CFRunLoop?, Unmanaged<EventTapInputSource>?) in
            let captured = (port, runLoop, retainedSelf)
            port = nil
            runLoop = nil
            thread = nil
            retainedSelf = nil
            onSample = nil
            onTapReenabled = nil
            return captured
        }
        if let port = state.0 {
            CGEvent.tapEnable(tap: port, enable: false)
            CFMachPortInvalidate(port)
        }
        if let loop = state.1 { CFRunLoopStop(loop) }
        state.2?.release()
    }

    // MARK: - Callback

    fileprivate func handle(type: CGEventType, event: CGEvent) {
        switch type {
        case .tapDisabledByTimeout, .tapDisabledByUserInput:
            let (port, reenabled) = lock.withLock { (self.port, self.onTapReenabled) }
            if let port {
                CGEvent.tapEnable(tap: port, enable: true)
                reenabled?()
            }
            return
        default:
            break
        }
        guard let kind = Self.kind(of: type, event: event) else { return }
        let handler = lock.withLock { onSample }
        guard let handler else { return }

        let nowUptime = clock.uptimeMs()
        let ageMs = EventTimestampConverter.ageMs(
            rawTimestamp: event.timestamp,
            nowNanoseconds: DispatchTime.now().uptimeNanoseconds,
            timebaseNumer: timebase.numer,
            timebaseDenom: timebase.denom
        ) ?? 0
        let marker = event.getIntegerValueField(.eventSourceUserData)
        let sourcePID = event.getIntegerValueField(.eventSourceUnixProcessID)
        let location = event.location
        let sample = InputSample(
            kind: kind,
            location: ScreenPoint(x: Double(location.x), y: Double(location.y)),
            uptimeMs: nowUptime - ageMs,
            isSynthetic: SyntheticEventMarker.isSynthetic(userData: marker, sourceProcessID: sourcePID)
        )
        handler(sample)
    }

    /// Reduce a `CGEvent` to the fields takeover detection needs.
    static func kind(of type: CGEventType, event: CGEvent) -> PhysicalInputKind? {
        switch type {
        case .mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged:
            return .mouseMove(
                dx: event.getDoubleValueField(.mouseEventDeltaX),
                dy: event.getDoubleValueField(.mouseEventDeltaY)
            )
        case .leftMouseDown:
            return .mouseDown(.left)
        case .rightMouseDown:
            return .mouseDown(.right)
        case .otherMouseDown:
            return .mouseDown(.other(Int(event.getIntegerValueField(.mouseEventButtonNumber))))
        case .leftMouseUp:
            return .mouseUp(.left)
        case .rightMouseUp:
            return .mouseUp(.right)
        case .otherMouseUp:
            return .mouseUp(.other(Int(event.getIntegerValueField(.mouseEventButtonNumber))))
        case .scrollWheel:
            let momentum = event.getIntegerValueField(.scrollWheelEventMomentumPhase)
            return .scroll(
                dx: event.getDoubleValueField(.scrollWheelEventPointDeltaAxis2),
                dy: event.getDoubleValueField(.scrollWheelEventPointDeltaAxis1),
                isMomentum: momentum != 0
            )
        case .keyDown:
            return .keyDown(
                keyCode: UInt16(truncatingIfNeeded: event.getIntegerValueField(.keyboardEventKeycode)),
                modifiers: modifiers(of: event),
                isRepeat: event.getIntegerValueField(.keyboardEventAutorepeat) != 0
            )
        case .keyUp:
            return .keyUp(keyCode: UInt16(truncatingIfNeeded: event.getIntegerValueField(.keyboardEventKeycode)))
        case .flagsChanged:
            return .modifiersChanged(modifiers(of: event))
        default:
            return nil
        }
    }

    private static func modifiers(of event: CGEvent) -> KeyModifiers {
        KeyModifiers(rawValue: event.flags.rawValue).intersection([.command, .option, .control, .shift, .function])
    }

    /// The event types the tap listens to.
    static let eventMask: CGEventMask = {
        let types: [CGEventType] = [
            .mouseMoved, .leftMouseDown, .leftMouseUp, .rightMouseDown, .rightMouseUp,
            .leftMouseDragged, .rightMouseDragged, .otherMouseDown, .otherMouseUp, .otherMouseDragged,
            .scrollWheel, .keyDown, .keyUp, .flagsChanged,
        ]
        return types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << CGEventMask($1.rawValue)) }
    }()
}

/// C callback of the event tap; `userInfo` is the retained `EventTapInputSource`.
private func eventTapCallback(
    proxy: CGEventTapProxy,
    type: CGEventType,
    event: CGEvent,
    userInfo: UnsafeMutableRawPointer?
) -> Unmanaged<CGEvent>? {
    if let userInfo {
        let source = Unmanaged<EventTapInputSource>.fromOpaque(userInfo).takeUnretainedValue()
        source.handle(type: type, event: event)
    }
    // Listen-only: the event passes through unchanged regardless.
    return Unmanaged.passUnretained(event)
}
#endif
