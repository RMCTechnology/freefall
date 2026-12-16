import Foundation

/// Per-direction sequence counter: `next()` returns 1, 2, 3, ... (mirror of `SeqCounter`).
public struct SeqCounter: Sendable, Hashable {
    /// The last allocated sequence number (0 if none).
    public private(set) var last: Seq

    public init(last: Seq = 0) { self.last = last }

    /// Allocate the next sequence number.
    public mutating func next() -> Seq {
        last += 1
        return last
    }

    /// Continue numbering from a known last value.
    public mutating func restore(_ last: Seq) { self.last = last }
}

/// Bounded buffer of sent messages kept until acknowledged, for `session.resume`
/// (mirror of `ReplayBuffer`).
public struct ReplayBuffer<Element: Sendable>: Sendable {
    private var items: [(seq: Seq, element: Element)] = []
    /// Maximum messages kept; the oldest are dropped first.
    public let capacity: Int

    public init(capacity: Int = 512) {
        self.capacity = max(1, capacity)
    }

    /// Remember an outgoing message.
    public mutating func push(seq: Seq, _ element: Element) {
        items.append((seq, element))
        if items.count > capacity { items.removeFirst(items.count - capacity) }
    }

    /// Drop everything with `seq <= ack`.
    public mutating func ack(_ ack: Seq) {
        items.removeAll { $0.seq <= ack }
    }

    /// Messages with `seq > afterSeq`, oldest first, or `nil` if the gap was trimmed
    /// (resume is then impossible).
    public func since(_ afterSeq: Seq) -> [Element]? {
        if let first = items.first, first.seq > afterSeq + 1 { return nil }
        return items.filter { $0.seq > afterSeq }.map(\.element)
    }

    /// Number of buffered messages.
    public var count: Int { items.count }
}

/// Classification of an inbound sequenced message.
public enum InboundDisposition: Sendable, Equatable {
    /// `seq` is exactly last + 1: process it.
    case process
    /// `seq: 0` handshake or pre-session error: process it outside the sequence.
    case outOfBand
    /// `seq <= last`: a duplicate (e.g. replay overlap), drop it.
    case duplicate
    /// `seq > last + 1`: messages were lost; the connection must be resumed.
    case gap(expected: Seq, got: Seq)
}

/// Tracks the highest processed peer `seq` and enforces the ordering rule of
/// CONTRACTS section 12.5.
public struct InboundSequencer: Sendable, Equatable {
    /// Highest peer `seq` processed (0 before any).
    public private(set) var lastProcessed: Seq

    public init(lastProcessed: Seq = 0) { self.lastProcessed = lastProcessed }

    /// Classify `seq` and, if it is to be processed in sequence, record it.
    public mutating func accept(_ seq: Seq) -> InboundDisposition {
        if seq == 0 { return .outOfBand }
        if seq <= lastProcessed { return .duplicate }
        if seq == lastProcessed + 1 {
            lastProcessed = seq
            return .process
        }
        return .gap(expected: lastProcessed + 1, got: seq)
    }

    /// Restart numbering (new session).
    public mutating func reset() { lastProcessed = 0 }
}

/// Exponential reconnect schedule (NFR-06: reconnect within 2 s).
///
/// The default retries immediately, then after 250 ms, 500 ms and 1 s (the
/// schedule in docs/ARCHITECTURE.md section 5), so four attempts fit in the
/// 2 s target; later attempts repeat at the cap until the server's resume
/// window expires.
public struct ReconnectPolicy: Sendable, Hashable {
    /// Delay before the first attempt.
    public var initialDelayMs: Int
    /// Delay before the second attempt; doubled for each later attempt.
    public var baseDelayMs: Int
    /// Upper bound on any single delay.
    public var maxDelayMs: Int
    /// Give up on one attempt (connect + resume handshake) after this long.
    public var attemptTimeoutMs: Int

    public init(initialDelayMs: Int = 0, baseDelayMs: Int = 250, maxDelayMs: Int = 1000, attemptTimeoutMs: Int = 1500) {
        self.initialDelayMs = max(0, initialDelayMs)
        self.baseDelayMs = max(1, baseDelayMs)
        self.maxDelayMs = max(self.baseDelayMs, maxDelayMs)
        self.attemptTimeoutMs = max(1, attemptTimeoutMs)
    }

    /// Delay before attempt `attempt` (0-based).
    public func delayMs(forAttempt attempt: Int) -> Int {
        if attempt <= 0 { return initialDelayMs }
        let exponent = min(attempt - 1, 20)
        let delay = baseDelayMs.multipliedReportingOverflow(by: 1 << exponent)
        return delay.overflow ? maxDelayMs : min(delay.partialValue, maxDelayMs)
    }

    /// Sum of the delays before the first `attempts` attempts.
    public func cumulativeDelayMs(attempts: Int) -> Int {
        (0..<max(0, attempts)).reduce(0) { $0 + delayMs(forAttempt: $1) }
    }
}
