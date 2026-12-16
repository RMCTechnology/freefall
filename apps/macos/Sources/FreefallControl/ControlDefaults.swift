import FreefallCore

/// Default tunables of the user-control layer (FR-01, FR-13, FR-14, NFR-04).
public enum ControlDefaults {
    /// Two physical Esc presses within this window end the session (FR-01).
    ///
    /// Configure `SessionControllerOptions.escapeTwiceWindowMs` with the same
    /// value so the controller's own detector and this layer agree.
    public static let doubleEscapeWindowMs: Double = 400
    /// Net pointer displacement (points) that counts as deliberate movement.
    /// Smaller wobbles (trackpad noise, a resting hand) are ignored.
    public static let movementThresholdPoints: Double = 4
    /// Pointer displacement accumulates while samples arrive closer together
    /// than this; a longer pause starts a fresh measurement.
    public static let movementWindowMs: Double = 250
    /// Scroll distance (points) that counts as deliberate scrolling.
    public static let scrollThresholdPoints: Double = 2
    /// After a takeover report, further reports are suppressed for this long so
    /// a continuous gesture produces one report, not hundreds.
    public static let reportCooldownMs: Double = 150
    /// NFR-04 budget: physical input to agent input halted.
    public static let haltBudgetMs = Double(Limits.takeoverStopMs)
    /// Toggle hotkey (FR-01): Option-Space.
    public static let toggleHotkey = "⌥Space"
    /// Confirmation countdown length (FR-14).
    public static let confirmationSeconds = ActionLimits.defaultConfirmationSeconds
    /// Repeated start/stop requests from the same entry point within this
    /// window are ignored (hotkey auto-repeat, double clicks).
    public static let toggleDebounceMs: Double = 350
}
