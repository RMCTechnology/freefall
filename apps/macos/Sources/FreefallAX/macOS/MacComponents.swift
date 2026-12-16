#if os(macOS)
import Foundation
import FreefallCore

extension FreefallAX {
    /// The accessibility and input stack for one session, wired together.
    public struct Components: Sendable {
        /// Shared platform engine (AX reads, input injection, automation).
        public let engine: MacAXEngine
        /// `AccessibilityReader` for `SessionDependencies.accessibility`.
        public let reader: AccessibilityService
        /// `SettleDetector` for `SessionDependencies.settle`.
        public let settle: AXSettleDetector
        /// `ActionExecutor` for `SessionDependencies.executor`.
        public let executor: AXActionExecutor
        /// Stop switch shared by the executor and the engine. The takeover
        /// monitor calls `haltFlag.halt()` from its event tap.
        public let haltFlag: HaltFlag
    }

    /// Build the macOS stack.
    ///
    /// - Parameters:
    ///   - clock: Session clock (the same one handed to `SessionController`).
    ///   - haltFlag: Stop switch shared with the takeover monitor.
    ///   - browser: Executor for `browser.*` actions (extension bridge), if any.
    ///   - policy: Initial effective app policy; updated later through
    ///     `AccessibilityReader.updatePolicy`.
    ///   - engineOptions: Engine tuning.
    public static func makeComponents(
        clock: any FreefallClock = SystemClock(),
        haltFlag: HaltFlag = HaltFlag(),
        browser: (any ActionExecutor)? = nil,
        policy: EffectivePolicy = EffectivePolicy(),
        engineOptions: MacAXEngineOptions = MacAXEngineOptions()
    ) -> Components {
        let engine = MacAXEngine(haltFlag: haltFlag, clock: clock, options: engineOptions)
        let reader = AccessibilityService(backend: engine, clock: clock, policy: policy)
        let settle = AXSettleDetector(service: reader, clock: clock)
        let executor = AXActionExecutor(backend: engine, clock: clock, haltFlag: haltFlag, browser: browser)
        return Components(engine: engine, reader: reader, settle: settle, executor: executor, haltFlag: haltFlag)
    }
}
#endif
