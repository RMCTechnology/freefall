/// Summary statistics of a latency series, in milliseconds.
public struct LatencySummary: Sendable, Hashable {
    /// Samples recorded since creation (not limited by the window).
    public var count: Int
    /// Most recent sample.
    public var lastMs: Double?
    /// Largest sample in the window.
    public var maxMs: Double?
    /// Median of the window.
    public var p50Ms: Double?
    /// 95th percentile of the window.
    public var p95Ms: Double?
    /// Samples (since creation) above `budgetMs`.
    public var overBudgetCount: Int
    /// The budget the series is judged against.
    public var budgetMs: Double

    /// True when no recorded sample exceeded the budget.
    public var isWithinBudget: Bool { overBudgetCount == 0 }

    public static func empty(budgetMs: Double) -> LatencySummary {
        LatencySummary(count: 0, lastMs: nil, maxMs: nil, p50Ms: nil, p95Ms: nil, overBudgetCount: 0, budgetMs: budgetMs)
    }
}

/// Rolling latency statistics over the most recent `capacity` samples.
public struct LatencyRecorder: Sendable, Hashable {
    public let capacity: Int
    public let budgetMs: Double

    private var window: [Double] = []
    private var next = 0
    private var total = 0
    private var overBudget = 0
    private var last: Double?

    public init(capacity: Int = 256, budgetMs: Double = ControlDefaults.haltBudgetMs) {
        self.capacity = max(1, capacity)
        self.budgetMs = budgetMs
    }

    /// Record one sample; negative or non-finite values are clamped/ignored.
    public mutating func record(_ milliseconds: Double) {
        guard milliseconds.isFinite else { return }
        let value = max(0, milliseconds)
        if window.count < capacity {
            window.append(value)
        } else {
            window[next] = value
        }
        next = (next + 1) % capacity
        total += 1
        if value > budgetMs { overBudget += 1 }
        last = value
    }

    /// Current statistics.
    public var summary: LatencySummary {
        guard !window.isEmpty else { return .empty(budgetMs: budgetMs) }
        let sorted = window.sorted()
        return LatencySummary(
            count: total,
            lastMs: last,
            maxMs: sorted.last,
            p50Ms: Self.percentile(sorted, 0.50),
            p95Ms: Self.percentile(sorted, 0.95),
            overBudgetCount: overBudget,
            budgetMs: budgetMs
        )
    }

    /// Nearest-rank percentile of an ascending, non-empty array.
    static func percentile(_ sorted: [Double], _ fraction: Double) -> Double {
        let rank = Int((fraction * Double(sorted.count)).rounded(.up))
        let index = min(sorted.count - 1, max(0, rank - 1))
        return sorted[index]
    }
}

/// Takeover latency figures exposed by the monitor (NFR-04).
public struct TakeoverLatencyReport: Sendable, Hashable {
    /// Physical input to agent input halted (synchronous halt in the tap).
    public var halt: LatencySummary
    /// Physical input to the controller being called (`handleInput` invoked).
    public var signal: LatencySummary
    /// Physical input to the controller having processed the event.
    public var handled: LatencySummary
    /// How often the event tap was disabled by the system and re-enabled.
    public var tapReenableCount: Int
    /// Provisional halts released because the controller did not pause.
    public var releasedHaltCount: Int

    public init(halt: LatencySummary, signal: LatencySummary, handled: LatencySummary, tapReenableCount: Int, releasedHaltCount: Int) {
        self.halt = halt
        self.signal = signal
        self.handled = handled
        self.tapReenableCount = tapReenableCount
        self.releasedHaltCount = releasedHaltCount
    }
}
